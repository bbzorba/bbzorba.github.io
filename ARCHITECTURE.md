# Website architecture

How [bbzorba.github.io](https://bbzorba.github.io) is built, deployed and
fed with live data. Editing, preview and adding content:
[README.md](README.md).

## 1. What we built

The site is fully static: GitHub Pages serves plain HTML, CSS and
JavaScript, and there is no server of my own. Everything dynamic happens
either at **build time** (Python + Jinja2 in GitHub Actions) or in the
**visitor's browser** (live sensor data over MQTT, the contact form).

```mermaid
flowchart LR
    subgraph REPO["GitHub repo bbzorba.github.io"]
        direction TB
        DATA["data/*.json<br/>CV, hardware, project groups, blog"]
        TPL["templates/*.html<br/>Jinja2"]
        STATIC["static/<br/>CSS, images"]
        BUILD["build.py"]
        DATA --> BUILD
        TPL --> BUILD
        STATIC --> BUILD
    end
    GHAPI["GitHub REST API<br/>my repositories"] -->|"at build time"| BUILD
    BUILD -->|"_site/"| ACTIONS["GitHub Actions<br/>pages.yml"]
    ACTIONS -->|deploy| PAGES["GitHub Pages CDN"]
    PAGES -->|"HTML, CSS, JS"| VISITOR["Visitor's browser"]

    subgraph EXT["Third-party services used from the browser"]
        BROKER[("MQTT broker<br/>broker.hivemq.com")]
        FORM["FormSubmit<br/>formsubmit.co"]
    end
    HUB["ESP32-C6 Home Hub<br/>(my home network)"] -->|"MQTT publish every 10 s"| BROKER
    BROKER -->|"WebSocket subscribe"| VISITOR
    VISITOR -->|"contact form POST"| FORM
    FORM -->|e-mail| INBOX["My inbox"]
```

| Page | URL | Content source |
|---|---|---|
| Home | `/` | `templates/home.html` |
| Resume | `/resume` | `data/cv_data.json` |
| Projects | `/my_projects` | `data/projects.json` (groups, titles) + GitHub API (links, languages, dates) |
| Hardware | `/hardware` | `data/hardware.json` |
| Drones | `/drones` | `templates/drones.html` |
| Live Lab | `/live` | MQTT, in the browser; 24 h charts from the browser's own history plus the hub's `history` topic |
| Travel | `/travel_blog` | `data/blog_posts.json` |
| Contact | `/contact` | FormSubmit, in the browser |
| Sports | `/sports/...` | templates |

## 2. Build and deploy

```mermaid
sequenceDiagram
    autonumber
    actor Me
    participant GH as GitHub repo
    participant A as GitHub Actions
    participant API as GitHub REST API
    participant P as GitHub Pages

    Me->>GH: git push (or daily 04:00 UTC cron, or "Run workflow")
    GH->>A: start pages.yml
    A->>A: pip install jinja2, python build.py
    A->>API: GET /users/bbzorba/repos
    API-->>A: repositories
    A->>A: group repos (data/projects.json), render all pages to _site/
    A->>P: upload artifact + deploy
    P-->>Me: live in about a minute
```

The daily run picks up new repositories. Any repository not listed in
`data/projects.json` appears under "Other projects" until it gets a group.
Asset URLs carry a build id (`style.css?v=...`) so browsers fetch fresh CSS
after each deploy.

## 3. Live Lab: publish/subscribe

The page subscribes to the hub's MQTT topics straight from the browser
(MQTT.js over secure WebSocket). The topics are retained, so a visitor
sees the latest values immediately instead of waiting for the next
10-second publish.

The sensors themselves are not on MQTT: the hub polls the BME688 (and
later the SCD40) over I2C on its 10-second sampler tick, and the client
nodes POST their readings to the hub over HTTP. MQTT is only the hop from
the hub to the browsers.

```mermaid
sequenceDiagram
    autonumber
    participant V as Visitor's browser
    participant P as GitHub Pages
    participant B as MQTT broker
    participant H as Home Hub

    V->>P: GET /live/
    P-->>V: HTML + MQTT.js
    V->>V: load this browser's saved 24 h history (localStorage)
    V->>B: CONNECT (wss://broker.hivemq.com:8884/mqtt)
    V->>B: SUBSCRIBE .../state, .../status, .../history
    B-->>V: retained status, last state, last history
    loop every 10 s
        H->>B: PUBLISH state {ts, hub, env, nodes}
        B-->>V: state
        V->>V: update tiles, add a point to the charts
    end
    Note over V: no message for 30 s → "No update for x s"<br/>status "offline" (hub's last will) → greyed out
```

### 3.1 Topics and payloads

| Topic | Retained | Content |
|---|---|---|
| `<prefix>/status` | yes | `online`, or the last will `offline` |
| `<prefix>/state` | yes | every 10 s, below |
| `<prefix>/history` | yes | optional: the last 24 h, below |

`state`:

```json
{
  "ts": 1764424800,
  "hub":   {"chip_temp_c": 24.6, "cpu_load_pct": 1.2, "uptime_s": 1110, "rssi": -53},
  "env":   {"ok": true, "temp_c": 22.47, "humidity": 43.5, "pressure_hpa": 963.3,
            "co2_ok": true, "co2_ppm": 612},
  "nodes": {"now": 1110, "nodes": [{"model": "...", "online": true,
            "sensors": [{"name": "...", "value": 48.2, "unit": "°C"}]}]}
}
```

- `ts`: Unix time in seconds (UTC) from the hub's SNTP-synced clock.
  Optional. Without it the page timestamps a reading when it arrives, and
  it skips the retained `state` on connect for the charts because that
  message may be hours old.
- `env.ok: false`: no BME688. Temperature, humidity and pressure show N/A.
- `co2_ppm`: SCD40 CO₂ as an integer in ppm. CO₂ shows N/A if the field is
  missing, null, 0 or below, or if `co2_ok` is false.
- `nodes[]` is rendered generically, one card per node with whatever
  sensors it reports. A new node added on the hub side (see the hub's
  [README.md](https://github.com/bbzorba/ESP32C6-Zephyr-IoT-Projects/blob/main/applications/web_app/README.md), §6)
  shows up here without a website change. The i.MX 8M Plus node lives in
  [FRDM-iMX8MPlus-Yocto](https://github.com/bbzorba/FRDM-iMX8MPlus-Yocto/tree/main/apps/home_hub_node).

The Drone/Rover tab also shows a ROS 2 panel from the retained topic
`<prefix>/rover/ros` (`source: "ros2"`, published by the board's `/fc_mqtt` node only on
change). It is greyed when the node's last will (`node_online: false`) arrives, the rover
is offline, or `ts` is older than 10 min. No position is ever published or shown.

`history`, oldest value first, the last one taken at `end`; `null` for a
missing reading:

```json
{"step": 300, "end": 1764424800,
 "temp_c": [21.9, 22.0, ...], "humidity": [...], "pressure_hpa": [...], "co2_ppm": [...]}
```

At a 5-minute step that is 288 values per series, about 6 KB.

### 3.2 Where the 24 h charts get their data

The site has no server or database, so the charts combine two sources:

1. **The hub's `history` topic** (firmware 1.2.6 and later): 5-minute
   averages for the last 24 h, retained, so every visitor gets the whole
   day at once. The hub keeps it across restarts by reading its own
   retained copy back after connecting.
2. **This browser's live readings**: one point per minute, kept in
   `localStorage` for 24 h.

For each 5-minute slot the chart uses the live points if this browser has
any there, otherwise the hub's average, plotted at the middle of the
slot. The line breaks only where a slot has no reading at all, i.e. the
hub was unplugged or the sensor missing; a gap of a few minutes in one
browser's data is filled from the history.

Value colours (green, yellow, red) and the comfortable bands are set in
`SERIES` at the top of the script in `templates/live.html`. Pressure is
the sensor's station pressure (about 60 hPa below sea level at Munich),
and its range is set for that.

The Dashboard tab also draws the home network as an SVG "mesh topology" (house
with Bedroom, Living room, Study room, Bathroom and Workshop; hub, plant
node, bathroom node, study room node, Drone/Rover node, its flight controller (Cortex-M7) and the MQTT
broker, with Wi-Fi, BLE, RPMsg and MQTT links). It uses only the data the
page already has (`meshModel()` in `static/live.js`, no extra topics);
hovering, focusing or tapping a node shows its current readings.

### Dashboard tab and the 24 h value lists

The first tab (`#dashboard`, the page without a hash; the old `#hub` leads there too) has one column per node with its
online state and current values (`dashModel()`, part of `meshModel()`, so columns and drawing cannot disagree), then the
home network drawing and the hub's own values. A column's head opens the room's tab.

A value's name opens `/live/values/#<room>/<sensor>` (`templates/live_values.html`, same `live.js`: `LISTS`, `listRows()`,
`startList()`): all 5-minute averages of the last 24 h, newest first, with latest/lowest/highest/average. It reads the same
retained history topics as the charts; slots the nodes have no value for come from what this browser received live, the rest
says "no reading". Only 24 h exist anywhere, so older dates cannot be shown. Lists: bedroom temperature, humidity, pressure,
CO2; living room light and six plants; bathroom temperature, humidity, pressure; rover flight controller and sensor health.
Values without a history (gas, signal strength, uptime, rover attitude/power) have no list.

### Living room gas sensor (MQ-2 on the plant node)

The BLE plant node carries an MQ-2 gas sensor. The hub forwards it in
`living_room`: `gas_mv` (output millivolts, -1 = N/A), `gas_alarm` (bool),
`gas_warmup` (bool). All three are optional (older firmware): the "Gas
(MQ-2)" tile then shows N/A. `gasTile()` gives mV plus Warming up / OK /
ALARM; an alarm also marks the Living room card. The
topology shows MQ-2 on the plant node. No history chart.

### Bathroom tab (RX140 + ESP-01S bathroom node)

The bathroom node (Renesas RX140 + ESP-01S Wi-Fi module + BME680; 2026-12-24 to 2026-12-25 it was the study room node) measures
temperature, humidity and pressure. Firmware: `bathroom_node` 2.x. It measures once a minute; every 5 min, or when a
value has changed, it publishes over MQTT/TLS (no hub involved), says goodbye and sleeps; the page subscribes to three topics (the third is the history, below):

- `<prefix>/bathroom/status`: retained `online` / `offline` (last will; stays `online` while the node sleeps).
- `<prefix>/bathroom/state`: retained JSON every `period_s` seconds or sooner:
  `{"node","fw","uptime_s","ts"?,"rssi" (0 = unknown),"period_s","env":{"ok","temp_c","humidity","pressure_hpa","gas_kohm"?,"diag"}}`,
  without the values when `ok` is false.

`cleanBath()` validates every field (types, ranges, unknown fields dropped, payload size capped like the others).
`pickBath()` decides online/offline: offline on the last will or when the state is older than 2 * `period_s` + 60 s (180 s without `period_s`). A report received
live is as old as the time since it arrived; a retained one is dated by its `ts` (hub-synchronised clock), and a retained
one without `ts` has an unknown age, so the node shows offline until a live report arrives. `bathTiles()` builds the tiles:
temperature, humidity and pressure rated like the bedroom's, Wi-Fi signal, uptime (last report + its age,
also on the topology card). The node appears in the Bathroom of the topology with a direct MQTT link to the broker.

24 h charts (temperature, humidity, pressure; the bedroom's chart code with its own data): the node keeps 5-minute
averages in its own flash and publishes all of them, retained, on `<prefix>/bathroom/history` whenever a new
5-minute slot starts: `{"step":300,"end","temp_c":[..],"humidity":[..],"pressure_hpa":[..],"gas_kohm":[..]}`, null = no value (at most
~6 KB; `gas_kohm` since firmware 2.3.0). `setBathHistory()` validates it with the hub's `parseHistory()` and replaces the previous message;
`addBathPoint()` adds the live reports in between. The charts stay while the node is offline or unplugged; a power
cut loses at most the running 5 minutes.

Air quality (VOC) = resistance of the room's gas sensor (`gas_kohm`, lower = more vapours): bedroom BME688 (hub 1.6.0+,
`env.gas_kohm` + `history/gas_kohm`, last value `ROW_GAS` of each stored row, list `#bedroom/voc`), bathroom BME680. Each room is rated on its own. No absolute scale, so
`gasIndex()` turns it into an index 0..500 (lower = better) against the cleanest air of the room's last 24 h (90th percentile =
25; half of that resistance = 93, a tenth = 250): up to 50 good, 100 moderate, 200 poor, above very poor. "Learning" until there are
5 h of values; the first hour of a newly started sensor is left out (it still settles). Not comparable with an official AQI
(vapours, not fine dust). Chart, list (`#bathroom/voc`) and dashboard row only appear when the last 24 h contain a value (`gasSeen()`). Since bathroom firmware 2.3.7 there is
none in the bathroom: the gas measurement is off, the sensor cannot run its heater (see the node's README).

- Rooms are data: `ROOMS` (id, name) plus one rectangle per room in each
  `meshLayout()` (wide/tall). A node goes into a room with `room: '<id>'`
  in `MESH_NODES` and a position in both layouts; a room without nodes is
  drawn with "No nodes yet". The tests check that every room is drawn,
  the rooms tile the house and every node sits inside its room.
- The flight controller's state comes from one function, `m7Status()`:
  the Drone/Rover tab's tile and the topology node both use it, so a
  "Not responding" tile always means a greyed-out node.
- The hub's copy of the Drone/Rover node only counts as online while the
  hub itself is live; the node's own `rover/state` topic counts while its
  `ts` is under 150 s old.

The topic prefix `bbzorba/home-hub/v1` must match `CONFIG_APP_MQTT_TOPIC_PREFIX`
in the hub firmware.

### Study room tab (BeagleBone Black)

The study room node is a BeagleBone Black with its own hardened Yocto system (repo `BeagleBoneBlack-Yocto`), connected by
Ethernet. It has no sensors yet, so the tab shows the state of the system and no charts.

- `<prefix>/study_room/status`: retained `online` / `offline` (last will).
- `<prefix>/study_room/state`: retained JSON every `period_s` seconds:
  `{"node":"study_room","fw":"0.2.0","uptime_s":4000,"ts":1798200000,"period_s":60,"sys":{"slot":"A","cpu_pct":4,"mem_pct":11,"data_pct":2,"net_mbit":100,"boot_s":24},`
  `"net":{"broker_ms":84,"out_min":0,"win_min":1440},"up":{"hub":100,"living_room":98.6,"bathroom":99.9},"sec":{"blocked":7},"upd":{"ok":3,"back":1}}`
  (`net`, `up`, `sec`: last 24 h; `win_min`: minutes it has seen; `up` in % of the minutes in which the broker was reachable; `null` = unknown)

`cleanStudy()` validates it, `pickBath()` decides online/offline by the same rules as for the bathroom node, `studyTiles()` builds the
tiles for the tab, the dashboard and the topology, `watchTiles()` the card "Smart home, last 24 hours".

## 4. Contact form

```mermaid
sequenceDiagram
    autonumber
    participant V as Visitor's browser
    participant F as FormSubmit
    participant M as My inbox

    V->>F: POST /ajax/bbzorba@hotmail.com {name, email, message}
    F->>M: e-mail (reply-to = visitor)
    F-->>V: {"success": "true"} → "Thank you!"
    Note over V,F: on any error the page offers a mailto: link instead
```

FormSubmit needs a one-time activation: the very first message sends a
confirmation e-mail to the inbox, and messages are delivered after the
link in it is clicked. A hidden `_honey` field filters simple spam bots.

## 5. Crucial points

- **No server of my own.** Everything dynamic runs at build time (GitHub
  Actions) or in the visitor's browser, so there is nothing to keep alive
  or patch.
- **Projects page is only as fresh as the last build.** The daily cron
  rebuild picks up new repositories.
- **The 24 h charts are only complete with the hub's help.** Without the
  `history` topic each browser only charts what it saw while the page was
  open; without `ts` in `state`, readings are stamped with the arrival time.
- **A restart can leave a stale `offline` on the status topic.** The
  broker fires the old connection's last will about 90 s after it died,
  which can be after the new connection's `online`. The page therefore
  counts the hub as online whenever it received readings in the last 30 s,
  whatever the status topic says.
- **Live data depends on the public broker.** The topic prefix must match
  the hub's `CONFIG_APP_MQTT_TOPIC_PREFIX`; anyone who knows it could
  publish fake values (a private broker with a read-only user fixes that).
- **The contact form needs FormSubmit's one-time activation**; until then,
  and on any error, the page falls back to a mailto: link.
