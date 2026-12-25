// Must match CONFIG_APP_MQTT_TOPIC_PREFIX in the hub firmware
var BROKER = 'wss://broker.hivemq.com:8884/mqtt';
var PREFIX = 'bbzorba/home-hub/v1';

// Room values: where they come from in the state message, and their ranges.
// good = green, fair = yellow, anything outside fair = red. Labels go
// [far below, below, in range, above, far above].
// Pressure is the sensor's raw (station) pressure, about 60 hPa below
// sea-level pressure at Munich's ~520 m; the ranges are set for that.
var SERIES = [
    { key: 'temp_c', name: 'Temperature', unit: '°C', dec: 1, minSpan: 2,
      good: [21, 25], fair: [18, 27], empty: [18, 27], bandText: 'comfortable 21–25 °C',
      labels: ['Cold', 'Cool', 'Comfortable', 'Warm', 'Hot'] },
    { key: 'humidity', name: 'Humidity', unit: '%', dec: 1, minSpan: 6,
      good: [40, 50], fair: [30, 60], empty: [30, 60], bandText: 'comfortable 40–50 %',
      labels: ['Very dry', 'Dry', 'Comfortable', 'Humid', 'Very humid'] },
    { key: 'pressure_hpa', name: 'Pressure', unit: 'hPa', dec: 1, minSpan: 4,
      good: [940, 975], fair: [925, 990], empty: [940, 975], bandText: 'normal 940–975 hPa',
      labels: ['Very low', 'Low', 'Normal', 'High', 'Very high'] },
    // CO₂: German Umweltbundesamt (AIR 2008, ASR A3.6) grades indoor air
    // < 1000 ppm harmless, 1000–2000 ppm elevated, > 2000 ppm unacceptable
    // (outdoor air is ~420 ppm). Bedroom sleep studies (DTU) also say to keep
    // it below ~1000 ppm. https://www.umweltbundesamt.de/bild/leitwerte-fuer-die-innenraumluft
    { key: 'co2_ppm', name: 'CO₂ level', unit: 'ppm', dec: 0, minSpan: 150,
      good: [0, 1000], fair: [0, 2000], empty: [400, 1000], bandText: 'fresh air below 1000 ppm',
      labels: ['', '', 'Fresh', 'Stuffy', 'Ventilate'] },
    // Living room light: the tile rates it for house plants (see LIGHT_LEVELS);
    // the chart shades the 'good' part of that table (Moderate + Bright)
    { key: 'lux', name: 'Light (living room)', unit: 'lx', dec: 0, minSpan: 20, plain: true,
      band: [500, 10000], empty: [0, 100], bandText: 'good for house plants 500–10\u202f000 lx' },
    // Living room soil moisture: one chart, one line per plant (see PLANTS)
    { key: 'soil', name: 'Soil moisture (living room)', unit: '%', dec: 0, minSpan: 10, multi: true,
      empty: [0, 100] },
    // Bedroom (BME688), bathroom (BME680, off since firmware 2.3.7): the hub sends the gas sensor's resistance in kOhm, the
    // page shows it as an index 0..500, see gasIndex()
    { key: 'gas_kohm', name: 'Air quality (VOC)', unit: '/ 500', dec: 0, minSpan: 50, plain: true, gas: true,
      band: [0, 50], empty: [0, 100], bandText: 'lower is better, good up to 50' }
];
var GAS = 6;                        // its index in SERIES
var BATH_COLS = [0, 1, 2, GAS];    // the bathroom's stored columns: index in SERIES
// Sensor-health checks (SYS_STATUS names, see MAV_SENSORS) that are EXPECTED to fail
// on the current bench setup: name -> reason. They show grey with the reason, not red,
// and do not count as failing. Remove an entry once the hardware is fitted.
var EXPECTED_BENCH_FAILS = {
    'AHRS': 'no GPS fix',
    'Battery': 'no monitor wired',
    'Pre-arm': 'setup incomplete',
    'GPS': 'no fix indoors',
    'RC receiver': 'none connected'
};

var NB = 5;               // single-value series (SERIES[0..4]); the plants follow them in each stored row

// Living-room plants, one per soil sensor: index = sensor index (S1..S6) =
// index in living_room.moisture[]. Moisture is % from a capacitive sensor
// calibrated 0 % = dry, in air and 100 % = in water. The plant's OK range is
// dry..wet; below it is 'Dry', above it 'Wet'. dryLvl/wetLvl say how bad each
// side is: 'poor' = red, 'fair' = yellow.
//
// S1 Snake Plant, Dracaena (formerly Sansevieria) trifasciata.
// A succulent: let the soil dry out (almost) completely between waterings;
// too much water, or standing in water, rots the roots. Sources:
//   RHS, How to grow sansevieria: https://www.rhs.org.uk/plants/sansevieria/growing-guide
//   NYBG, How should I water a snake plant?: https://libanswers.nybg.org/faq/272887
//   Clemson HGIC, Indoor plants: watering: https://hgic.clemson.edu/factsheet/indoor-plants-watering/
// On this scale dry potting mix reads about 5–20 % and freshly watered mix
// 60–80 %, so: OK 10–35 %, above 35 % too wet (red, the risky side), below
// 10 % bone dry (yellow: it copes for weeks, water soon).
// S2 Money Tree (Pachira aquatica): a generic house-plant range of 30–60 %.
// S3 Peace Lily (Spathiphyllum): keep evenly moist, never soggy; water when the
// top 1–2 inches (2.5–5 cm) are dry; it wilts fast when dry. Sources:
//   NC State Extension plant toolbox: https://plants.ces.ncsu.edu/plants/spathiphyllum/
//   Ask Extension (NC): https://ask.extension.org/kb/faq.php?id=922140
//   Clemson HGIC, Peace lily: https://hgic.clemson.edu/factsheet/peace-lily/
// -> OK 40–70 %, dry side red (wilting), wet side yellow (fine just after watering).
// S4 Monstera (Monstera deliciosa): let the top 2–3 inches (5–8 cm) dry between
// waterings, prone to root rot when kept wet. Source:
//   UConn Home & Garden Education Center: https://homegarden.cahnr.uconn.edu/factsheets/monstera-deliciosa
// -> OK 25–55 %, too wet red (rot), too dry yellow (copes, water soon).
// S5, S6 unnamed for now: generic 30–60 %.
var PLANTS = [
    { name: 'Snake Plant', dry: 10, wet: 35, dryLvl: 'fair', wetLvl: 'poor' },
    { name: 'Money Tree', dry: 30, wet: 60, dryLvl: 'poor', wetLvl: 'fair' },
    { name: 'Peace Lily', dry: 40, wet: 70, dryLvl: 'poor', wetLvl: 'fair' },
    { name: 'Monstera', dry: 25, wet: 55, dryLvl: 'fair', wetLvl: 'poor' },
    { name: 'Plant 4', dry: 30, wet: 60, dryLvl: 'poor', wetLvl: 'fair' },
    { name: 'Plant 5', dry: 30, wet: 60, dryLvl: 'poor', wetLvl: 'fair' }
];
var NP = PLANTS.length;   // at most this many moisture entries are used
var ROW_GAS = NB + NP;    // the bedroom's gas resistance, last in the row: rows stored before 2026-12-25 end without it
var NV = ROW_GAS + 1;     // values per stored row: [temp, hum, pres, co2, lux, plant 1..6, gas]
// Each plant's line also has its own dash pattern (CSS .p0-.p5) and marker
// shape, so the lines are told apart without colour.
var MARKS = ['circle', 'square', 'triangle', 'diamond', 'down', 'cross'];

// Plant-friendly ratings for the living-room light tile: [upper bound (exclusive), word, level].
var LIGHT_LEVELS = [[50, 'Dark', 'poor'], [500, 'Dim', 'fair'], [2000, 'Moderate', 'good'],
                    [10000, 'Bright', 'good'], [Infinity, 'Very bright', 'fair']];
// Bluetooth signal of the living-room node as the hub receives it (dBm; hub sends 0 = unknown).
var BLE_LEVELS = [[-85, 'Weak', 'poor'], [-70, 'Fair', 'fair'], [Infinity, 'Good', 'good']];
var WIFI_LEVELS = [[-80, 'Weak', 'poor'], [-67, 'Fair', 'fair'], [Infinity, 'Good', 'good']];
function signalTile(rssi, wifi) {
    var v = ranged(rssi, -127, -1), r = v === null ? null : rate(wifi ? WIFI_LEVELS : BLE_LEVELS, v);
    return [wifi ? 'Wi-Fi signal' : 'Bluetooth signal', v === null ? 'N/A' : v + ' dBm', r ? 'lvl-' + r[2] : 'na', r ? r[1] : 'not available'];
}
function rate(table, v) {
    for (var i = 0; i < table.length; i++) if (v < table[i][0]) return table[i];
    return table[table.length - 1];
}

var DAY = 86400;          // chart window, seconds
var BUCKET = 60;          // one stored point per minute
// Break the line only where there were no readings at all: longer than one
// empty 5-minute history slot (the hub was unplugged or had no sensor).
var GAP = 7 * 60;
var OFFLINE_S = 90;        // hub publishes every 60 s: offline/stale after 90 s without a message
var STORE_KEY = 'livelab.history.v2';     // rows [ts, NV values]
var CACHE_KEY = 'livelab.last.v1';        // last hub state message + arrival time (instant first paint)
var STORE_KEY_V1 = 'livelab.history.v1';  // old rows [ts, temp, hum, pres, co2, lux, soil]: soil = plant 1

function blank() { var a = []; for (var i = 0; i < NV; i++) a.push(null); return a; }

// The hub's clock is the reference for the time axis: if this browser's clock
// is off (seen: an hour behind), hub timestamps would land in the "future".
// skew = hub time - browser time, seconds, learned from the hub's messages.
var skew = 0;
function nowS() { return Date.now() / 1000 + skew; }

var cachedView = null, brokerErr = false;   // cachedView = state shown from localStorage until live data arrives
var hubOnline = null, lastMsg = 0, latest = blank(), living = { online: false, age_s: null }, fresh = { env: false, living: false, rover: false };

function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
}

function fixed(v, d) { return Number(v).toFixed(d); }

function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }

// Everything from MQTT is untrusted (anyone can publish to a public broker):
// check types and plausible ranges, drop unknown fields, log what is rejected.
var MAX_PAYLOAD = 65536;
var PLAUSIBLE = [[-40, 125], [0, 100], [300, 1100], [0, 40000], [0, 100000]];  // same order as SERIES[0..4]

function warn(what, detail) { console.warn('[live] rejected ' + what, detail === undefined ? '' : detail); }

function ranged(v, lo, hi) { v = num(v); return v !== null && v >= lo && v <= hi ? v : null; }

function text(s, max) {
    return typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : '';
}

function isObj(o) { return o !== null && typeof o === 'object' && !Array.isArray(o); }

// Soil moisture %: 0..100, anything else (-1, 255, null, missing, > 100) = no reading
function moist(v) { return ranged(v, 0, 100); }
function noReading(v) { return v === null || v === undefined || v === -1 || v === 255; }

// [level, word] for plant k at moisture v (%), or null if there is no reading
function plantLevel(k, v) {
    var p = PLANTS[k];
    v = moist(v);
    if (!p || v === null) return null;
    if (v < p.dry) return [p.dryLvl, 'Dry'];
    if (v <= p.wet) return ['good', 'OK'];
    return [p.wetLvl, 'Wet'];
}

// Returns a new object with only the known, valid fields of a state message
function cleanState(m) {
    if (!isObj(m)) return null;
    var out = { ts: num(m.ts) };
    if (isObj(m.env)) {
        out.env = {
            ok: m.env.ok === false ? false : undefined,
            co2_ok: m.env.co2_ok === false ? false : undefined,
            temp_c: m.env.temp_c, humidity: m.env.humidity,
            pressure_hpa: m.env.pressure_hpa, co2_ppm: m.env.co2_ppm, gas_kohm: m.env.gas_kohm
        };
    }
    if (isObj(m.living_room)) {
        var lr = m.living_room;
        if (typeof lr.online !== 'boolean') warn('living_room.online', lr.online);
        out.living_room = {
            online: lr.online === true, lux: ranged(lr.lux, 0, 100000), age_s: ranged(lr.age_s, 0, 1e7),
            rssi: ranged(lr.rssi, -127, -1),   // dBm; 0 / missing = unknown
            // MQ-2 (newer node/hub firmware only): output mV (-1 / missing = N/A), alarm and warm-up flags
            gas_mv: ranged(lr.gas_mv, 0, 10000),
            gas_alarm: typeof lr.gas_alarm === 'boolean' ? lr.gas_alarm : null,
            gas_warmup: typeof lr.gas_warmup === 'boolean' ? lr.gas_warmup : null
        };
        if (lr.gas_mv !== undefined && lr.gas_mv !== null && lr.gas_mv !== -1 && out.living_room.gas_mv === null) warn('living_room.gas_mv', lr.gas_mv);
        // soil moisture percent per sensor (S1..S6); 0..100, anything else (-1, 255) = no reading
        out.living_room.moisture = Array.isArray(lr.moisture)
            ? lr.moisture.slice(0, NP).map(function (x, k) {
                var v = moist(x);
                if (v === null && !noReading(x)) warn('living_room.moisture[' + k + ']', x);
                return v;
            }) : [];
        if (lr.moisture !== undefined && !Array.isArray(lr.moisture)) warn('living_room.moisture', 'not an array');
        if (lr.lux !== undefined && lr.lux !== null && !(lr.lux < 0) && out.living_room.lux === null) warn('living_room.lux', lr.lux);
        if (lr.age_s !== undefined && lr.age_s !== null && out.living_room.age_s === null) warn('living_room.age_s', lr.age_s);
    }
    if (isObj(m.hub)) {
        var h = m.hub;
        out.hub = {
            chip_temp_c: ranged(h.chip_temp_c, -60, 200), cpu_load_pct: ranged(h.cpu_load_pct, 0, 100),
            ram_pct: ranged(h.ram_pct, 0, 100),   // RAM in use (system heap), %
            rssi: ranged(h.rssi, -150, 0), uptime_s: ranged(h.uptime_s, 0, 1e10)
        };
    }
    if (isObj(m.nodes) && Array.isArray(m.nodes.nodes)) {
        out.nodes = { nodes: m.nodes.nodes.slice(0, 16).filter(isObj).map(function (n) {
            return {
                id: text(n.id, 32), model: text(n.model, 64), online: n.online === true,
                sensors: (Array.isArray(n.sensors) ? n.sensors.slice(0, 64) : []).filter(isObj)   // rover/state: ~45
                    .map(function (x) { return { name: text(x.name, 48), unit: text(x.unit, 16), value: ranged(x.value, -1e9, 4294967295) }; })
                    .filter(function (x) { return x.value !== null; })
            };
        }) };
    }
    return out;
}

function duration(s) {
    if (s < 60) return Math.floor(s) + ' s';
    if (s < 3600) return Math.floor(s / 60) + ' min';
    if (s < 86400) return Math.floor(s / 3600) + ' h ' + Math.floor(s % 3600 / 60) + ' min';
    return Math.floor(s / 86400) + ' d ' + Math.floor(s % 86400 / 3600) + ' h';
}

// Distinct OK ranges [dry, wet] of the given plant lines, in plant order
function plantBands(lines) {
    var seen = {}, out = [];
    lines.forEach(function (l) {
        var p = PLANTS[l.k], key = p.dry + '-' + p.wet;
        if (!seen[key]) { seen[key] = 1; out.push([p.dry, p.wet]); }
    });
    return out;
}

// Axis [lo, hi] stretched so that band b (if any) is at least partly visible:
// past its nearest edge by a fifth of the stretched span
function fitBand(lo, hi, b) {
    if (!b) return [lo, hi];
    if (b[0] >= hi) hi = b[0] + (b[0] - lo) / 4;
    else if (b[1] <= lo) lo = b[1] - (hi - b[1]) / 4;
    return [lo, hi];
}

function fmtVal(i, v) { return v === null ? 'N/A' : fixed(v, SERIES[i].dec) + ' ' + SERIES[i].unit; }

// 'good' | 'fair' | 'poor' and a word for the tile, or null if no value
function level(i, v) {
    var s = SERIES[i];
    if (v !== null && s.key === 'lux') { var t = rate(LIGHT_LEVELS, v); return [t[2], t[1]]; }
    if (v === null || s.plain) return null;
    if (v < s.fair[0]) return ['poor', s.labels[0]];
    if (v < s.good[0]) return ['fair', s.labels[1]];
    if (v <= s.good[1]) return ['good', s.labels[2]];
    if (v <= s.fair[1]) return ['fair', s.labels[3]];
    return ['poor', s.labels[4]];
}

/* ---------- the Wi-Fi plant node (publishes directly to the broker) ---------- */

var NODE_STALE_S = 180;   // node publishes every 60 s: fresh for ~3 min (ts, or receive time if its clock is not synced yet)

// <prefix>/living_room/state: {"ts"?,"fw","lux","moisture":[6],"rssi","uptime_s"}; -1 = no reading
function cleanNode(m) {
    if (!isObj(m)) return null;
    var out = { ts: ranged(m.ts, 1.6e9, 4e9), fw: text(m.fw, 16), lux: ranged(m.lux, 0, 100000),
                rssi: ranged(m.rssi, -127, -1), uptime_s: ranged(m.uptime_s, 0, 1e10), moisture: [] };
    if (m.ts !== undefined && m.ts !== null && out.ts === null) warn('living_room/state.ts', m.ts);
    if (m.lux !== undefined && m.lux !== null && !noReading(m.lux) && out.lux === null) warn('living_room/state.lux', m.lux);
    if (m.rssi !== undefined && m.rssi !== null && out.rssi === null) warn('living_room/state.rssi', m.rssi);
    if (Array.isArray(m.moisture)) {
        out.moisture = m.moisture.slice(0, NP).map(function (x, k) {
            var v = moist(x);
            if (v === null && !noReading(x)) warn('living_room/state.moisture[' + k + ']', x);
            return v;
        });
    } else if (m.moisture !== undefined) warn('living_room/state.moisture', 'not an array');
    return out;
}

// <prefix>/living_room/status payload -> 'online' | 'offline' | null
function cleanNodeStatus(s) {
    s = String(s).trim();
    if (s === 'online' || s === 'offline') return s;
    warn('living_room/status', s.slice(0, 20));
    return null;
}

// Which data the Living room shows: the node's own (fresh, not 'offline') wins over the hub's copy.
// o = { node: cleanNode() + rx (receive time, ms), status, hub: state.living_room, nowS, nowMs }
// -> { src: 'wifi' | 'hub' | 'none', lr: { online, lux, age_s, moisture, rssi } | undefined }
function pickLiving(o) {
    var n = o.node, fresh = !!n && o.status !== 'offline' &&
        (n.ts !== null ? o.nowS - n.ts < NODE_STALE_S : o.nowMs - n.rx < NODE_STALE_S * 1000);
    if (fresh) return { src: 'wifi', lr: { online: true, lux: n.lux, age_s: n.ts !== null ? Math.max(0, o.nowS - n.ts) : (o.nowMs - n.rx) / 1000,
                                         moisture: n.moisture, rssi: n.rssi } };
    return o.hub ? { src: 'hub', lr: o.hub } : { src: 'none', lr: undefined };
}

/* ---------- the bathroom node (RX140 + ESP-01S + BME680, publishes directly to the broker) ---------- */

// <prefix>/bathroom/state: {"node","fw","uptime_s","ts"?,"rssi" (0 = unknown),"period_s",
//                             "env":{"ok":bool,"temp_c","humidity","pressure_hpa","diag"}} (no values when ok is false)
function cleanBath(m) {
    if (!isObj(m)) return null;
    var e = isObj(m.env) && m.env.ok === true ? m.env : {};
    var out = { fw: text(m.fw, 16), uptime_s: ranged(m.uptime_s, 0, 1e10), ts: ranged(m.ts, 1.6e9, 4e9),
                rssi: ranged(m.rssi, -127, -1), period_s: ranged(m.period_s, 20, 3600), env: BATH_COLS.map(function (i) {
                    var k = SERIES[i].key, v = i === GAS ? gasValue(e[k]) : ranged(e[k], PLAUSIBLE[i][0], PLAUSIBLE[i][1]);
                    if (e[k] !== undefined && e[k] !== null && v === null) warn('bathroom/state.' + k, e[k]);
                    return v;
                }) };
    if (m.ts !== undefined && m.ts !== null && out.ts === null) warn('bathroom/state.ts', m.ts);
    if (m.rssi !== undefined && m.rssi !== null && m.rssi !== 0 && out.rssi === null) warn('bathroom/state.rssi', m.rssi);
    if (m.uptime_s !== undefined && m.uptime_s !== null && out.uptime_s === null) warn('bathroom/state.uptime_s', m.uptime_s);
    return out;
}

// The node says how often it reports at least (period_s): two reports may get lost before it counts as offline
function bathStaleS(n) { return n && n.period_s ? 2 * n.period_s + 60 : NODE_STALE_S; }

// Online = a status other than 'offline' and a state that is not older than bathStaleS(). The node sleeps between
// its reports and says goodbye first, so its status stays 'online' meanwhile.
// Age: a report received live is as old as its arrival (right even with a wrong browser clock); a retained one can only
// be dated by its ts (hub-synchronised clock), and without one its age is unknown.
// o = { node: cleanBath() + rx (receive time in ms, null = retained), status, nowS, nowMs } -> cleanBath() fields + { online, age_s } | { online: false, age_s: null | s }
function pickBath(o) {
    var n = o.node;
    if (!n) return { online: false, age_s: null };
    var age = n.rx !== null ? Math.max(0, (o.nowMs - n.rx) / 1000) : n.ts !== null ? Math.max(0, o.nowS - n.ts) : null;
    var sel = { online: o.status !== 'offline' && age !== null && age < bathStaleS(n), age_s: age };
    if (sel.online) for (var k in n) if (k !== 'rx') sel[k] = n[k];
    return sel;
}

/* ---------- the study room node (BeagleBone Black with its own Linux, publishes directly to the broker) ---------- */

// <prefix>/study_room/state: {"node","fw","uptime_s","ts","period_s","sys":{"slot":"A"|"B","cpu_pct","mem_pct","data_pct","net_mbit"}}
// (cpu_pct: average since the last report; slot: which of the two installed systems runs), plus what it notices about the smart
// home in the last 24 h ("net":{"broker_ms","out_min","win_min"},"up":{"hub","living_room","bathroom"} in %,"sec":{"blocked"},
// "upd":{"ok","back"}); win_min: how many of the 1440 minutes it has seen
function cleanStudy(m) {
    if (!isObj(m)) return null;
    var y = isObj(m.sys) ? m.sys : {}, out = { fw: text(m.fw, 16), uptime_s: ranged(m.uptime_s, 0, 1e10), ts: ranged(m.ts, 1.6e9, 4e9),
        period_s: ranged(m.period_s, 20, 3600), slot: y.slot === 'A' || y.slot === 'B' ? y.slot : null,
        cpu_pct: ranged(y.cpu_pct, 0, 100), mem_pct: ranged(y.mem_pct, 0, 100), data_pct: ranged(y.data_pct, 0, 100), net_mbit: ranged(y.net_mbit, 1, 1000),
        boot_s: ranged(y.boot_s, 1, 3600) };
    var net = isObj(m.net) ? m.net : {}, up = isObj(m.up) ? m.up : {}, sec = isObj(m.sec) ? m.sec : {}, upd = isObj(m.upd) ? m.upd : {};
    out.broker_ms = ranged(net.broker_ms, 0, 600000); out.out_min = ranged(net.out_min, 0, 1440); out.win_min = ranged(net.win_min, 0, 1440);
    out.up_hub = ranged(up.hub, 0, 100); out.up_living = ranged(up.living_room, 0, 100); out.up_bath = ranged(up.bathroom, 0, 100);
    out.blocked = ranged(sec.blocked, 0, 1e9); out.upd_ok = ranged(upd.ok, 0, 1e6); out.upd_back = ranged(upd.back, 0, 1e6);
    ['cpu_pct', 'mem_pct', 'data_pct', 'net_mbit'].forEach(function (k) {
        if (y[k] !== undefined && y[k] !== null && out[k] === null) warn('study_room/state.' + k, y[k]);
    });
    return out;
}

// The Study room tiles from pickBath() of a cleanStudy(): [[name, value, class, word]]
function studyTiles(sel) {
    var on = !!(sel && sel.online);
    function t(name, v, word) { return [name, v === null ? 'N/A' : v, v === null ? 'na' : '', v === null ? 'not available' : word || '']; }
    function pct(name, v, high) {
        if (!on || v === null) return t(name, null);
        return [name, fixed(v, 0) + ' %', v >= high ? 'lvl-fair' : 'lvl-good', v >= high ? 'High' : 'Normal'];
    }
    return [t('System', on && sel.fw ? sel.fw : null, on && sel.slot ? 'from slot ' + sel.slot : ''), pct('CPU load', on ? sel.cpu_pct : null, 90),
        pct('Memory in use', on ? sel.mem_pct : null, 85), pct('Data partition', on ? sel.data_pct : null, 85),
        t('Ethernet', on && sel.net_mbit !== null ? sel.net_mbit + ' Mbit/s' : null), t('Uptime', on && sel.uptime_s !== null ? bathUptime(sel) : null,
            on && num(sel.boot_s) !== null ? 'started in ' + fixed(sel.boot_s, 0) + ' s' : '')];
}

// What the study room node noticed about the other nodes and the internet connection in the last 24 h: [[name, value, class, word]]
function watchTiles(sel) {
    var on = !!(sel && sel.online);
    function get(k) { return on ? num(sel[k]) : null; }
    function t(name, v, cls, word) { return v === null ? [name, 'N/A', 'na', 'not available'] : [name, v, cls, word]; }
    function up(name, k) {
        var v = get(k);
        return t(name, v === null ? null : (v === 100 ? '100' : fixed(v, 1)) + ' %', v >= 99 ? 'lvl-good' : v >= 90 ? 'lvl-fair' : 'lvl-poor', 'of the time online');
    }
    var o = get('out_min'), w = get('win_min'), ms = get('broker_ms'), b = get('blocked'), g = get('upd_ok'), r = get('upd_back');
    return [up('Bedroom hub', 'up_hub'), up('Living room node', 'up_living'), up('Bathroom node', 'up_bath'),
        t('Internet connection', o === null || !w ? null : o ? duration(o * 60) : 'No outage', o ? 'lvl-fair' : 'lvl-good', o ? 'without connection' : 'all the time'),
        t('Answer of the MQTT broker', ms === null ? null : ms < 10000 ? fixed(ms, 0) + ' ms' : fixed(ms / 1000, 0) + ' s', ms < 1000 ? 'lvl-good' : 'lvl-fair', ms < 1000 ? 'median of the last hour' : 'Slow'),
        t('Blocked access attempts', b === null ? null : fixed(b, 0), '', 'by the firewall'),
        t('System updates', g === null || r === null ? null : fixed(g, 0) + ' installed', '', r === null ? '' : fixed(r, 0) + ' taken back'),
        t('Watching since', w === null ? null : w >= 1439 ? '24 h' : duration(w * 60), '', w >= 1439 ? 'or longer' : 'the values cover this time')];
}

function gasValue(v) { return ranged(v, 0.1, 10000); }

// Air quality index 0..500 (lower = better) from the resistance of a room's gas sensor. That resistance has no absolute scale
// (it differs from sensor to sensor and drifts), so it is compared with the cleanest air of the room's own last 24 h: ref =
// the 90th percentile of its 5-minute values = index 25. Half of it = 93, a third = 132, a tenth = 250. The first hour of a
// newly started sensor (no value in the hour before) is left out: the resistance still settles. ref is null with less than 5 h
// of values after that ("Learning").
var GAS_MIN = 60, GAS_RUN_IN = 3600, gasMemo = {};
function gasStats(room) {
    var bath = room === 'bathroom', m = gasMemo[room], n = bath ? Object.keys(bathPoints).length : 0, src = bath ? bathHist : sortedRows();
    if (!m || m.src !== src || m.n !== n) {
        var from = nowS() - DAY, col = (bath ? 3 : ROW_GAS) + 1, slot = {}, skip = [], prev = from, any = false;
        (bath ? bathRows() : src).forEach(function (r) {
            if (r[0] < from || num(r[col]) === null) return;
            if (r[0] - prev >= GAS_RUN_IN) skip.push([r[0], r[0] + GAS_RUN_IN]);
            prev = r[0]; any = true;
            if (!skip.length || r[0] >= skip[skip.length - 1][1]) slot[Math.floor(r[0] / 300)] = r[col];
        });
        var v = Object.keys(slot).map(function (k) { return slot[k]; }).sort(function (a, b) { return a - b; });
        var wait = skip.length ? Math.max(0, skip[skip.length - 1][1] - nowS()) : 0;
        m = gasMemo[room] = { src: src, n: n, any: any, skip: skip, ref: v.length < GAS_MIN ? null : v[Math.floor(v.length * 0.9)],
                              ready: nowS() + wait + (GAS_MIN - v.length) * 300 };
    }
    return m;
}
// Air quality is only shown when the last 24 h have a value (older firmware or a gas sensor that does not work: none)
function gasSeen(room) { return gasStats(room).any; }
// Chart and list: only when there is an index
function gasReady(room) { return gasStats(room).ref !== null; }

// Index of a resistance (kOhm), t (optional) = its time or the start of its 5 minutes; null while learning or in the sensor's first hour
function gasIndex(room, v, t) {
    var m = gasStats(room);
    if (num(v) === null || m.ref === null) return null;
    if (t !== undefined && m.skip.some(function (x) { return t >= x[0] - 300 && t < x[1]; })) return null;
    return Math.round(Math.min(500, Math.max(0, 25 + 225 * Math.log(m.ref / v) / Math.LN10)));
}
function gasLevel(x) {
    return x === null ? null : x <= 50 ? ['good', 'Good'] : x <= 100 ? ['fair', 'Moderate'] : x <= 200 ? ['poor', 'Poor'] : ['poor', 'Very poor'];
}

function vocTile(on, v, room) {
    var name = SERIES[GAS].name, x, l;
    if (!on || num(v) === null) return [name, 'N/A', 'na', 'not available'];
    if (!gasReady(room)) return [name, 'Learning', '', 'index from about ' + fmtHM.format(new Date(gasStats(room).ready * 1000))];
    x = gasIndex(room, v); l = gasLevel(x);
    return [name, fmtVal(GAS, x), 'lvl-' + l[0], l[1]];
}

// Uptime now = the last report plus its age (the node reports every few minutes)
function bathUptime(sel) {
    return sel && sel.uptime_s !== null ? duration(sel.uptime_s + (num(sel.age_s) || 0)) : 'N/A';
}

// The Bathroom tiles from pickBath(): [[name, value, class, word]]; the climate is rated like the bedroom's
function bathTiles(sel) {
    var on = !!(sel && sel.online);
    return [0, 1, 2].map(function (i) {
        var v = on ? sel.env[i] : null, lv = level(i, v);
        return [SERIES[i].name, fmtVal(i, v), lv ? 'lvl-' + lv[0] : 'na', lv ? lv[1] : 'not available'];
    }).concat(gasSeen('bathroom') ? [vocTile(on, on ? sel.env[3] : null, 'bathroom')] : [], [signalTile(on ? sel.rssi : null, true),
        ['Uptime', bathUptime(on ? sel : null)]]);
}

// Living room "Gas (MQ-2)" tile from a cleaned living_room object (gas fields may be missing: N/A)
function gasTile(lr) {
    var on = !!(lr && lr.online);
    if (!on || !lr || (lr.gas_mv === null || lr.gas_mv === undefined) && lr.gas_alarm !== true && lr.gas_warmup !== true)
        return ['Gas (MQ-2)', 'N/A', 'na', 'not available'];
    var v = lr.gas_mv === null || lr.gas_mv === undefined ? 'N/A' : fixed(lr.gas_mv, 0) + ' mV';
    if (lr.gas_alarm === true) return ['Gas (MQ-2)', v, 'lvl-poor', 'ALARM'];
    if (lr.gas_warmup === true) return ['Gas (MQ-2)', v, 'lvl-fair', 'Warming up'];
    return ['Gas (MQ-2)', v, v === 'N/A' ? 'na' : 'lvl-good', v === 'N/A' ? 'not available' : 'OK'];
}

// Room values (NV of them) from a state object; null where not available.
// env.ok=false means the BME688 is missing; co2_ppm missing, null, <= 0 or
// co2_ok=false means no CO₂ reading. moisture: one entry per plant.
function envValues(e, lux, moisture) {
    e = e || {};
    var P = PLAUSIBLE, bme = e.ok !== false, co2 = ranged(e.co2_ppm, P[3][0], P[3][1]);
    var out = [bme ? ranged(e.temp_c, P[0][0], P[0][1]) : null, bme ? ranged(e.humidity, P[1][0], P[1][1]) : null,
               bme ? ranged(e.pressure_hpa, P[2][0], P[2][1]) : null, e.co2_ok === false || !(co2 > 0) ? null : co2,
               ranged(lux, P[4][0], P[4][1])];
    for (var k = 0; k < NP; k++) out.push(Array.isArray(moisture) ? moist(moisture[k]) : null);
    out.push(bme ? gasValue(e.gas_kohm) : null);
    return out;
}

// One history value for row index i (0..NV-1), or null if not plausible
function histValue(i, v) {
    if (i === ROW_GAS) return gasValue(v);
    if (i >= NB) return moist(v);
    var r = ranged(v, PLAUSIBLE[i][0], PLAUSIBLE[i][1]);
    return i === 3 && !(r > 0) ? null : r;
}

/* ---------- 24 h history (per browser, plus the hub's history topic) ---------- */

// points: what this browser received live, one per minute (saved in
// localStorage). hist: the hub's 5-minute averages from <prefix>/history
// (not saved; the broker keeps the latest copy). The charts use the live
// points where this browser has them and the hub's averages everywhere else,
// so time the page was closed is filled in.
var keepS = DAY;   // the value list keeps older history too, to name the last value
var points = {}, hist = {}, histStep = 300, rows = null;  // slot start (s) -> [NV values]

function prune() {
    var cut = nowS() - keepS - histStep;
    for (var k in points) if (+k < cut) delete points[k];
    for (var h in hist) if (+h < cut) delete hist[h];
    for (var s in bathPoints) if (+s < cut) delete bathPoints[s];
    rows = null;
}

function rowsOf(pts) {
    return Object.keys(pts).map(Number).sort(function (a, b) { return a - b; })
        .map(function (k) { return [k].concat(pts[k]); });
}
function liveRows() { return rowsOf(points); }

// true if a live point (sorted keys) lies in [from, to)
function hasLive(keys, from, to) {
    var lo = 0, hi = keys.length;
    while (lo < hi) { var m = (lo + hi) >> 1; if (keys[m] < from) lo = m + 1; else hi = m; }
    return lo < keys.length && keys[lo] < to;
}

// Live rows [ts, values..] plus the averages (slot start -> values) of the slots without a live row, sorted by time
function mergeRows(live, slots, step) {
    var keys = live.map(function (r) { return r[0]; }), out = live.slice();
    for (var h in slots) {
        var b = +h;
        // an average over [b, b + step) is plotted at the middle of its slot,
        // but never later than now (the newest slot is still running)
        if (!hasLive(keys, b, b + step)) out.push([Math.min(b + step / 2, nowS())].concat(slots[h]));
    }
    return out.sort(function (a, b) { return a[0] - b[0]; });
}

function sortedRows() {
    if (!rows) rows = mergeRows(liveRows(), hist, histStep);
    return rows;
}

function addPoint(ts, vals) {
    if (!vals.some(function (v) { return v !== null; })) return;
    points[Math.floor(ts / BUCKET) * BUCKET] = vals;
    rows = null;
}

// A stored row as NV values. v1 rows held 6 values, the last one the single
// soil sensor, which is plant 1 (index NB) in v2, so they keep their order.
function storedRow(r, v) {
    var n = v === 1 ? NB + 1 : NV;
    return r.slice(1, 1 + n).concat(blank()).slice(0, NV).map(function (x, i) { return i === ROW_GAS ? gasValue(x) : i >= NB ? moist(x) : num(x); });
}

// Stored points from a parsed store object {v, p: rows}; {} if unusable
function storedPoints(o) {
    var out = {};
    if (!o || (o.v !== 1 && o.v !== 2) || !Array.isArray(o.p)) return out;
    o.p.forEach(function (r) { if (Array.isArray(r) && num(r[0]) !== null) out[r[0]] = storedRow(r, o.v); });
    return out;
}

function loadStore() {
    var migrate = false;
    try {
        var o = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
        if (!o) { o = JSON.parse(localStorage.getItem(STORE_KEY_V1) || 'null'); migrate = !!o; }
        points = storedPoints(o);
    } catch (err) { points = {}; /* private mode or corrupt: start empty */ }
    prune();
    // keep the v1 copy until the v2 one is saved
    if (migrate && saveStore()) try { localStorage.removeItem(STORE_KEY_V1); } catch (err) { }
}

// Last state message, kept so a page refresh shows data at once ("cached")
// instead of waiting for the broker. Re-validated by cleanState on load.
function saveLast(msg) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), s: msg })); } catch (err) { }
}
function loadLast() {
    try {
        var o = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
        var t = o && num(o.t), st = t !== null && o.t > 1.6e12 ? cleanState(o.s) : null;
        return st ? { t: o.t, s: st } : null;
    } catch (err) { return null; }
}

function saveStore() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ v: 2, p: liveRows() })); return true; } catch (err) { return false; }
}

// Time of a state message: the hub's own clock if it sends one (Unix
// seconds in "ts"), else the arrival time. A retained message without
// "ts" may be hours old, so it is shown but not charted.
function stamp(state, retained) {
    var ts = num(state.ts) || 0;
    if (ts > 1e12) ts /= 1000;
    if (ts > 1.6e9) {
        var d = ts - Date.now() / 1000;
        // a fresh message is the hub's "now": learn the clock difference from it.
        // A retained one may be old, so it can only move the clock forward.
        if (!retained && Math.abs(d) < DAY) skew = d;
        else if (retained && d > skew && d < DAY) skew = d;
        if (ts < nowS() + 600) return ts;
    }
    return retained ? null : nowS();
}

// History column of plant k, or null if the message has none. Accepted
// forms: "moisture":[[..S1..],[..S2..],..], or "soil1".."soil6", or (plant 1
// only) "soil". A missing key just leaves that plant to the live points.
function plantColumn(h, k) {
    if (Array.isArray(h.moisture) && Array.isArray(h.moisture[k])) return h.moisture[k];
    if (Array.isArray(h['soil' + (k + 1)])) return h['soil' + (k + 1)];
    if (k === 0 && Array.isArray(h.soil)) return h.soil;
    return null;
}

// <prefix>/history: {"step":300,"end":<unix s>,"temp_c":[..],"humidity":[..],
// "pressure_hpa":[..],"co2_ppm":[..],"lux":[..], plant moisture (see
// plantColumn)}, oldest first; each value is the average of one step-long
// slot, the newest slot starting at "end"; null where the hub took no
// reading. Each message replaces the previous one. Returns the slots.
function parseHistory(h) {
    if (!isObj(h)) { warn('history', 'not an object'); return null; }
    var step = num(h.step), end = num(h.end);
    if (!(step >= 1 && step <= 86400) || !(end > 1.6e9 && end < 4e9)) { warn('history', 'bad step/end'); return null; }
    var next = {};
    for (var i = 0; i < NV; i++) {
        var single = i < NB || i === ROW_GAS, name = single ? SERIES[i === ROW_GAS ? GAS : i].key : 'moisture ' + (i - NB + 1);
        var col = single ? (Array.isArray(h[name]) ? h[name] : null) : plantColumn(h, i - NB);
        if (!col) continue;
        col = col.slice(-1000);
        col.forEach(function (v, j) {
            var b = end - (col.length - 1 - j) * step, val = histValue(i, v);
            if (val === null) { if (!noReading(v)) warn('history ' + name, v); return; }
            (next[b] || (next[b] = blank()))[i] = val;
        });
    }
    return { step: step, end: end, slots: next };
}

function setHistory(h) {
    var r = parseHistory(h);
    if (!r) return;
    // merge: the hub sends one message per series (history/<key>, 1.3.18+),
    // older hubs one message with all of them
    Object.keys(r.slots).forEach(function (b) {
        var row = hist[b] || (hist[b] = blank());
        r.slots[b].forEach(function (v, i) { if (v !== null) row[i] = v; });
    });
    histStep = r.step; rows = null;
    // the newest slot starts at "end" on the hub's clock, so "end" in the
    // browser's future means the browser clock is behind (never the reverse:
    // an old history says nothing about the clock)
    var d = r.end - Date.now() / 1000;
    if (d > skew && d < DAY) skew = d;
    prune();
}

// Bathroom: the node stores its own 24 h (in its flash, so a power cut does not lose them) and publishes them retained on
// <prefix>/bathroom/history, same format as the hub's: the broker still has them while the node is unplugged. Every
// message is complete and replaces the previous one. In between, the live reports are added.
var bathPoints = {}, bathHist = { step: 300, slots: {} };   // slot start (s) -> values in the order of BATH_COLS
function setBathHistory(h) {
    var r = parseHistory(h), out = {};
    if (!r) return;
    for (var b in r.slots) {
        var v = r.slots[b].slice(0, 3).concat(r.slots[b][ROW_GAS]);
        if (v.some(function (x) { return x !== null; })) out[b] = v;
    }
    bathHist = { step: r.step, slots: out };
}
// node = cleanBath(); a retained report without a time may be old: shown, but not charted
function addBathPoint(node, retained) {
    var ts = node.ts !== null ? node.ts : retained ? null : nowS();
    if (ts === null || ts > nowS() + 600 || !node.env.some(function (v) { return v !== null; })) return;
    bathPoints[Math.floor(ts / BUCKET) * BUCKET] = node.env.slice(0, 4);
}
function bathRows() { return mergeRows(rowsOf(bathPoints), bathHist.slots, bathHist.step); }

// Chart data for the plants: the lines of the plants with at least one
// reading at or after x0 (others are left out), and every time any of them
// has a reading. rows: sorted [ts, NV values]. active (optional): per plant,
// false = leave its line out (the plant reports N/A now).
function plantSeries(rows, x0, active) {
    var lines = PLANTS.map(function (p, k) { return { k: k, pts: [] }; });
    rows.forEach(function (r) {
        if (r[0] < x0) return;
        for (var k = 0; k < NP; k++) {
            if (active && !active[k]) continue;
            var v = r[1 + NB + k];
            if (v !== null && v !== undefined) lines[k].pts.push([r[0], v]);
        }
    });
    lines = lines.filter(function (l) { return l.pts.length; });
    return { lines: lines, ts: times(lines) };
}

// sorted, unique times of the points of some lines
function times(lines) {
    var seen = {}, ts = [];
    lines.forEach(function (l) { l.pts.forEach(function (p) { if (!seen[p[0]]) { seen[p[0]] = 1; ts.push(p[0]); } }); });
    return ts.sort(function (a, b) { return a - b; });
}

// index of the item (sorted [t, ...]) nearest to time t, or null if none
function nearestIn(a, t) {
    var lo = 0, hi = a.length - 1;
    if (!a.length) return null;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (a[m][0] < t) lo = m; else hi = m; }
    return Math.abs(a[lo][0] - t) <= Math.abs(a[hi][0] - t) ? lo : hi;
}

// Each line's value at time t: its nearest point within GAP, else null
function valuesAt(lines, t) {
    return lines.map(function (l) {
        var j = nearestIn(l.pts, t), p = j === null ? null : l.pts[j];
        return { k: l.k, v: p && Math.abs(p[0] - t) <= GAP ? p[1] : null };
    });
}

// Header for the moisture chart from the latest plant values: [text, level]
function moistSummary(vals) {
    var n = { poor: 0, fair: 0, good: 0 }, dry = 0, wet = 0, any = false;
    vals.forEach(function (v, k) {
        var lv = plantLevel(k, v);
        if (!lv) return;
        any = true; n[lv[0]]++;
        if (lv[1] === 'Dry') dry++; else if (lv[1] === 'Wet') wet++;
    });
    if (!any) return ['N/A', null];
    if (!dry && !wet) return ['All OK', 'good'];
    return [[dry ? dry + ' dry' : '', wet ? wet + ' wet' : ''].filter(String).join(' · '), n.poor ? 'poor' : 'fair'];
}

/* ---------- tiles ---------- */

// The same tiles, their names linked to the 24 h lists: ids[i] = id in LISTS, or nothing
function linked(items, ids) {
    return items.map(function (t, i) { t = t.slice(); t[5] = ids[i]; return t; });
}

function tiles(items) {
    return items.map(function (t) {
        return '<div class="' + (t[2] || (t[1] === 'N/A' ? 'na' : '')) + '"><div class="live-k">' + (t[5] ? listLink(t[5], t[0]) : esc(t[0])) +
            '</div><div class="live-v">' + esc(t[1]) + '</div>' +
            (t[3] !== undefined ? '<div class="live-lvl">' + esc(t[3]) + '</div>' : '') +
            (t[4] !== undefined ? '<div class="live-lvl live-note">' + esc(t[4]) + '</div>' : '') + '</div>';
    }).join('');
}

// One tile per moisture entry the hub sent (at least one, at most NP), each
// rated against its own plant's range: [name, value, class, word]
function plantTiles(moisture) {
    var m = Array.isArray(moisture) ? moisture.slice(0, NP) : [], out = [];
    for (var k = 0; k < Math.max(1, m.length); k++) {
        var v = moist(m[k]), lv = plantLevel(k, v), p = PLANTS[k];
        out.push([p.name, v === null ? 'N/A' : fixed(v, 0) + ' %', lv ? 'lvl-' + lv[0] : 'na',
                  lv ? lv[1] + ' · ' + p.dry + '–' + p.wet + ' %' : 'not available']);
    }
    return out;
}

function renderEnv() {
    document.getElementById('env').innerHTML = tiles(linked(SERIES.slice(0, 4).map(function (s, i) {
        var v = latest[i], lv = level(i, v);
        return [s.name, fmtVal(i, v), lv ? 'lvl-' + lv[0] : 'na', lv ? lv[1] : 'not available'];
    }).concat(gasSeen('bedroom') ? [vocTile(true, latest[ROW_GAS], 'bedroom')] : []),
        ['bedroom/temperature', 'bedroom/humidity', 'bedroom/pressure', 'bedroom/co2'].concat(gasReady('bedroom') ? ['bedroom/voc'] : [])));
    var note = document.getElementById('bedroom-gas-note');
    if (note) note.hidden = !gasSeen('bedroom');
}

var lastState = {};
var nodeLiving = null, nodeStatus = null, livingSel = { src: 'none' }, livingKey = '';

// Living room: the Wi-Fi node's data when fresh, else the hub's copy (BLE node)
function applyLiving(force) {
    var sel = pickLiving({ node: nodeLiving, status: nodeStatus, hub: lastState.living_room, nowS: nowS(), nowMs: Date.now() });
    var key = JSON.stringify(sel);
    if (!force && key === livingKey) return false;
    livingKey = key; livingSel = sel;
    var lr = sel.lr, wifi = sel.src === 'wifi';
    living = lr ? { online: lr.online, age_s: lr.age_s } : { online: false, age_s: null };
    latest = envValues(lastState.env, lr && lr.online ? lr.lux : null, lr && lr.online ? lr.moisture : null);
    renderEnv();
    var rows = [];
    var lx = latest[4], lt = lx === null ? null : rate(LIGHT_LEVELS, lx);
    rows.push(['Light', lx === null ? 'N/A' : fmtVal(4, lx), lt ? 'lvl-' + lt[2] : 'na', lt ? lt[1] : 'not available']);
    var pt = plantTiles(lr && lr.online ? lr.moisture : null);
    document.getElementById('living').innerHTML = tiles(linked(rows, ['living/light'])
        .concat(linked(pt, pt.map(function (t, k) { return 'living/soil-' + (k + 1); })),
                [gasTile(lr), signalTile(lr ? lr.rssi : null, wifi)]));
    var galarm = !!(lr && lr.online && lr.gas_alarm === true);
    var gal = document.getElementById('living-alarm'), lcard = document.getElementById('living-card');
    if (gal) { gal.textContent = galarm ? 'GAS ALARM' : ''; gal.hidden = !galarm; }
    if (lcard) lcard.classList.toggle('alarm', galarm);
    var src = document.getElementById('living-src');
    if (src) src.textContent = wifi ? 'via Wi-Fi (direct)' : sel.src === 'hub' ? 'via hub (BLE)' : '';
    fresh.living = !!(lr && lr.online);
    return true;
}

var nodeBath = null, bathStatus = null, bathSel = { online: false, age_s: null }, bathKey = '';

// Bathroom card: the node publishes on its own; offline on its last will or after bathStaleS() without a state
function applyBath(force) {
    var sel = pickBath({ node: nodeBath, status: bathStatus, nowS: nowS(), nowMs: Date.now() });
    var t = bathTiles(sel), key = JSON.stringify([sel.online, nodeBath && nodeBath.rx, t]);
    var age = document.getElementById('bathroom-age');
    if (age) age.textContent = sel.age_s === null ? '' : 'updated ' + agoText(sel.age_s);
    if (!force && key === bathKey) return false;
    bathKey = key; bathSel = sel;
    var el = document.getElementById('bathroom');
    if (el) el.innerHTML = tiles(linked(t, ['bathroom/temperature', 'bathroom/humidity', 'bathroom/pressure'].concat(gasReady('bathroom') ? ['bathroom/voc'] : [])));
    setBadge('badge-bathroom', sel.online);
    var note = document.getElementById('bathroom-gas-note');
    if (note) note.hidden = !gasSeen('bathroom');
    renderMesh();
    return true;
}

function render(state) {
    lastState = state;
    var h = state.hub || {};
    applyLiving(true);
    fresh.env = !!(state.env && state.env.ok !== false);
    document.getElementById('hub').innerHTML = tiles([
        ['Chip temperature', num(h.chip_temp_c) === null ? 'N/A' : fixed(h.chip_temp_c, 1) + ' °C'],
        ['CPU load', num(h.cpu_load_pct) === null ? 'N/A' : fixed(h.cpu_load_pct, 1) + ' %'],
        ['RAM in use', num(h.ram_pct) === null ? 'N/A' : fixed(h.ram_pct, 1) + ' %'],
        ['Wi-Fi signal', num(h.rssi) === null ? 'N/A' : h.rssi + ' dBm'],
        ['Uptime', num(h.uptime_s) === null ? 'N/A' : duration(h.uptime_s)]
    ]);
    var nodes = (state.nodes && state.nodes.nodes) || [];
    hubRover = nodes.filter(isRover)[0] || null;
    renderRover();
    document.getElementById('nodes').innerHTML = nodes.filter(function (n) { return !isRover(n); }).map(function (n) {
        return '<section class="live-card' + (n.online ? '' : ' stale') + '"><h3>🖥️ ' + esc(n.model) +
            (n.online ? '' : ' <small>(offline)</small>') + '</h3><div class="live-grid">' +
            tiles(n.sensors.map(function (s) {
                var v = Math.abs(s.value) >= 100 || Number.isInteger(s.value) ? fixed(s.value, 0) : fixed(s.value, 1);
                return [s.name, v + (s.unit ? ' ' + s.unit : '')];
            })) + '</div></section>';
    }).join('');
}

/* ---------- Drone/Rover node (i.MX 8M Plus, ArduPilot on its Cortex-M7) ---------- */

// The i.MX board reports through the hub's /api/node: Linux values plus the M7's
// MAVLink values (sent only while the M7 answers). See home_hub_node on the board.
function isRover(n) {
    return !!n && (/imx8mplus/i.test(n.model || '') || /imx8mp/i.test(n.id || '') ||
        (n.sensors || []).some(function (s) { return s.name === 'M7 online'; }));
}

var hubRover = null, directRover = null;   // the node as the hub relays it / as it publishes itself

// The i.MX's own rover/state message: {"ts":<unix s>,"id","model","sensors":[..]}
// (same sensors[] as /api/node). Online while ts is less than 150 s old.
function cleanRover(m) {
    if (!isObj(m)) return null;
    var c = cleanState({ nodes: { nodes: [m] } }), n = c.nodes && c.nodes.nodes[0];
    if (!n) return null;
    n.ts = ranged(m.ts, 1.6e9, 4e9);
    return n.ts === null ? null : n;
}

// The rover as the page shows it everywhere (Drone/Rover tab, badge, topology):
// its own topic while that is fresh, else the hub's copy. The hub's copy only
// counts as online while the hub itself is live: a state message that stopped
// coming (or a hub that went offline) must not keep the node, or its M7, 'up'.
function currentRover() {
    var viaHub = !!(hubRover && hubRover.online && hubLive());
    if (directRover) {
        directRover.online = nowS() - directRover.ts < 150;
        if (directRover.online || !viaHub) return directRover;
    }
    if (hubRover && hubRover.online && !viaHub) {
        var copy = {};
        for (var k in hubRover) copy[k] = hubRover[k];
        copy.online = false;
        return copy;
    }
    return hubRover;
}

var roverKey = '';   // what the Drone/Rover tab shows now (redrawn only when it changes)

function renderRover() {
    var rover = currentRover();
    fresh.rover = !!(rover && rover.online);
    var rp = document.getElementById('rover'), groups = roverGroups(rover), key = JSON.stringify(groups);
    if (rp && key !== roverKey) {
        roverKey = key;
        rp.innerHTML = groups.map(function (g, gi) {
            return '<section class="live-card"><h3>' + esc(g[0]) + '</h3><div class="live-grid">' + tiles(gi ? g[1] : linked(g[1], ['rover/flight-controller', 'rover/sensor-health'])) + '</div></section>';
        }).join('');
    }
    renderMesh();
    renderRos();
}

var GPS_FIX = ['No GPS', 'No fix', '2D fix', '3D fix', 'DGPS', 'RTK float', 'RTK fixed'];
// MAV_SYS_STATUS_SENSOR bits (MAVLink common.xml), for the unhealthy mask
var MAV_SENSORS = ['Gyro', 'Accel', 'Compass', 'Baro', 'Airspeed', 'GPS', 'Optical flow', 'Vision', 'Laser',
    'Ground truth', 'Rate control', 'Attitude control', 'Yaw control', 'Altitude control', 'Position control',
    'Motors', 'RC receiver', 'Gyro 2', 'Accel 2', 'Compass 2', 'Geofence', 'AHRS', 'Terrain', 'Reverse motor',
    'Logging', 'Battery', 'Proximity', 'Satcom', 'Pre-arm', 'Obstacle avoidance', 'Propulsion', 'Extension'];

// Names of the set bits of an unhealthy mask, e.g. 0x12200000 -> ['AHRS', 'Battery', 'Pre-arm']
function unhealthyNames(mask) {
    var out = [];
    for (var b = 0; b < 32; b++) if ((mask >>> b) & 1) out.push(MAV_SENSORS[b]);
    return out;
}

// Split an unhealthy mask into { bad: unexpected names, expected: 'AHRS (no GPS fix), ...' names with reasons }
function splitHealth(mask) {
    var bad = [], exp = [];
    unhealthyNames(mask).forEach(function (nm) {
        if (Object.prototype.hasOwnProperty.call(EXPECTED_BENCH_FAILS, nm)) exp.push(nm + ' (' + EXPECTED_BENCH_FAILS[nm] + ')');
        else bad.push(nm);
    });
    return { bad: bad, expected: exp };
}

// The flight controller's (Cortex-M7, ArduPilot) state from the node's 'M7 online'
// and 'M7 data age' values. The only place that decides it: the Drone/Rover tab's
// tile and the Dashboard tab's topology both use it, so they cannot disagree.
// -> { state: 'running' | 'down' (node up, M7 silent) | 'unknown' (node offline),
//      running, word (tile value), status (topology word), detail (tile line), data (age of its data) }
function m7Status(n) {
    var v = {};
    ((n && n.sensors) || []).forEach(function (s) { v[s.name] = s.value; });
    if (!(n && n.online)) return { state: 'unknown', running: false, word: 'N/A', status: 'offline', detail: 'node offline', data: 'N/A' };
    var age = num(v['M7 data age']);
    if (num(v['M7 online']) === 1) {
        var old = fixed(age === null ? 0 : age, 0) + ' s old';
        return { state: 'running', running: true, word: 'Running', status: 'running', detail: 'ArduPilot · data ' + old, data: old };
    }
    var none = age === null || age < 0;
    return { state: 'down', running: false, word: 'Not responding', status: 'not responding',
             detail: none ? 'no data since boot' : 'last data ' + duration(age) + ' ago', data: none ? 'none since boot' : duration(age) + ' ago' };
}

// Sensor health tile for a non-zero mask: red only for unexpected failures,
// grey when everything failing is on the bench list (EXPECTED_BENCH_FAILS)
function healthTile(mask) {
    var h = splitHealth(mask), note = h.expected.length ? 'Expected on the bench: ' + h.expected.join(', ') : undefined;
    if (!h.bad.length) return ['Sensor health', h.expected.length + ' expected', 'na', note];
    return ['Sensor health', h.bad.length + ' check' + (h.bad.length > 1 ? 's' : '') + ' failing', 'lvl-poor', h.bad.join(', '), note];
}

// [[group title, tiles]] for the Drone/Rover tab; N/A where a value is missing
function roverGroups(n) {
    var v = {}, online = !!(n && n.online);
    ((n && n.sensors) || []).forEach(function (s) { v[s.name] = s.value; });
    function get(k) { return online && num(v[k]) !== null ? v[k] : null; }
    var ms = m7Status(n), fc = ms.running;
    var why = !online ? 'node offline' : fc ? '' : 'no data from the M7';
    function t(name, val, fmt, d) {
        if (!fc && name !== null && d !== 'board') val = null;   // MAVLink values only while the M7 runs
        return [name, val === null ? 'N/A' : fmt(val), val === null ? 'na' : '', val === null ? (d === 'board' ? 'not available' : why || (d === 'nobat' ? 'no battery monitor' : 'not available')) : undefined];
    }
    function u(unit, dec) { return function (x) { return fixed(x, dec) + (unit ? ' ' + unit : ''); }; }
    var fcTile = ['Flight controller (M7)', ms.word, { running: 'lvl-good', down: 'lvl-poor', unknown: 'na' }[ms.state], ms.detail];
    var bad = get('Sensors unhealthy');
    var health = !fc ? ['Sensor health', 'N/A', 'na', why || 'not available']
        : bad === null ? ['Sensor health', 'N/A', 'na', 'not available']
        : bad === 0 ? ['Sensor health', 'All OK', 'lvl-good', 'ArduPilot self-check']
        : healthTile(bad);
    // no battery monitor fitted: ArduPilot reports 0 V / 0 A
    var vb = get('Battery voltage'), nobat = vb !== null && vb < 0.5;
    function bat(k) { return nobat ? null : get(k); }
    var fix = get('GPS fix');
    return [
        ['🛰️ Flight controller', [fcTile, health]],
        ['📍 Position', [
            t('GPS fix', fix, function (x) { return GPS_FIX[x] || 'Type ' + x; }),
            t('GPS satellites', get('GPS satellites'), u('', 0)),
            t('Altitude', get('Altitude'), u('m', 1)),
            t('Air pressure', get('Pressure'), u('hPa', 1))]],
        ['🧭 Attitude', [
            t('Roll', get('Roll'), u('°', 1)),
            t('Pitch', get('Pitch'), u('°', 1)),
            t('Heading (yaw)', get('Yaw'), u('°', 0))]],
        ['🔋 Power', [
            t('Battery voltage', bat('Battery voltage'), u('V', 2), nobat ? 'nobat' : undefined),
            t('Battery current', bat('Battery current'), u('A', 2), nobat ? 'nobat' : undefined),
            t('Battery power', bat('Battery power'), u('W', 1), nobat ? 'nobat' : undefined)]],
        ['🖥️ Board (i.MX 8M Plus, Linux)', [
            t('CPU temperature', get('CPU temperature'), u('°C', 0), 'board'),
            t('Wi-Fi signal', get('Wi-Fi RSSI'), u('dBm', 0), 'board'),
            t('Uptime', get('Board uptime'), function (x) { return duration(x * 60); }, 'board')]]
    ];
}

/* ---------- ROS 2 panel (retained topic <prefix>/rover/ros, published by the board's /fc_mqtt node) ---------- */

var ROS_STALE_S = 600;   // published only on change (max 1 per 5 s), so it can be old: grey it after 10 min
var directRos = null;

function rosText(v, max) { v = text(v, max); return v === '' ? null : v; }

// {"source":"ros2","ts","fc_online","mode","armed","system_status","roll_deg",...,"unhealthy":[..],"statustext"}
// or the last will {"source":"ros2","node_online":false}. Unknown fields are dropped; no position fields exist.
function cleanRos(m) {
    if (!isObj(m) || m.source !== 'ros2') return null;
    if (m.node_online === false) return { nodeOnline: false, ts: ranged(m.ts, 1.6e9, 4e9) };
    var ts = ranged(m.ts, 1.6e9, 4e9);
    if (ts === null) return null;
    var fix = ranged(m.gps_fix, 0, 8), sats = ranged(m.gps_sats, 0, 99);
    return {
        nodeOnline: true, ts: ts, fcOnline: m.fc_online === true,
        mode: rosText(m.mode, 24), armed: typeof m.armed === 'boolean' ? m.armed : null,
        status: rosText(m.system_status, 24),
        roll: ranged(m.roll_deg, -180, 180), pitch: ranged(m.pitch_deg, -180, 180), yaw: ranged(m.yaw_deg, 0, 360),
        batV: ranged(m.battery_v, 0, 100), batA: ranged(m.battery_a, -500, 500), batPct: ranged(m.battery_pct, 0, 100),
        gpsFix: fix === null ? null : Math.round(fix), gpsSats: sats === null ? null : Math.round(sats),
        load: ranged(m.load_pct, 0, 100),
        unhealthy: Array.isArray(m.unhealthy) ? m.unhealthy.slice(0, 16).map(function (x) { return text(x, 24); }).filter(String) : [],
        statustext: rosText(m.statustext, 120)
    };
}

function agoText(s) {
    s = Math.max(0, Math.round(s));
    return s < 5 ? 'just now' : s < 60 ? s + ' s ago' : duration(s) + ' ago';
}

// -> { state: 'live' | 'stale' | 'offline' | 'none', age: s or null }
// offline = the ROS node said so (last will) or the rover itself is offline; stale = last update too old
function rosStatus(ros, roverOnline, now) {
    if (!ros) return { state: 'none', age: null };
    var age = ros.ts === null ? null : Math.max(0, now - ros.ts);
    if (!ros.nodeOnline || !roverOnline) return { state: 'offline', age: age };
    return { state: age !== null && age <= ROS_STALE_S ? 'live' : 'stale', age: age };
}

// [[label, value, class, note]] for the ROS 2 panel; N/A where a value is missing
function rosTiles(ros, st) {
    var ok = !!ros && ros.nodeOnline && (st.state === 'live' || st.state === 'stale');
    function g(k) { return ok && ros[k] !== null && ros[k] !== undefined ? ros[k] : null; }
    function f(v, d, unit) { return v === null ? 'N/A' : fixed(v, d) + unit; }
    function na(v) { return v === null ? 'na' : ''; }
    var mode = g('mode'), armed = g('armed'), fix = g('gpsFix'), sats = g('gpsSats'), stt = g('status');
    var bad = ok ? ros.unhealthy : [], batV = g('batV'), batA = g('batA'), pct = g('batPct');
    return [
        ['Mode', mode === null ? 'N/A' : mode, na(mode), armed === null ? '' : armed ? 'armed' : 'disarmed'],
        ['Status', stt === null ? 'N/A' : stt, na(stt), ok ? (ros.fcOnline ? 'FC heartbeat OK' : 'no FC heartbeat') : ''],
        ['Roll', f(g('roll'), 1, ' °'), na(g('roll')), ''],
        ['Pitch', f(g('pitch'), 1, ' °'), na(g('pitch')), ''],
        ['Yaw', f(g('yaw'), 0, ' °'), na(g('yaw')), ''],
        ['Battery', f(batV, 2, ' V'), na(batV), [batA === null ? '' : fixed(batA, 2) + ' A', pct === null ? '' : fixed(pct, 0) + ' %'].filter(String).join(' · ')],
        ['GPS', fix === null ? 'N/A' : (GPS_FIX[fix] || 'Type ' + fix), na(fix), sats === null ? '' : sats + ' satellites'],
        ['CPU load (M7)', f(g('load'), 1, ' %'), na(g('load')), ''],
        ['Unhealthy sensors', ok ? (bad.length ? bad.join(', ') : 'none') : 'N/A', !ok ? 'na' : bad.length ? 'lvl-fair' : 'lvl-good', '']
    ];
}

function mkEl(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt !== undefined) e.textContent = txt;
    return e;
}

var rosKey = '';
function renderRos() {
    var card = document.getElementById('ros-card');
    if (!card) return;
    var rover = currentRover();
    var st = rosStatus(directRos, !!(rover && rover.online), nowS());
    var tl = rosTiles(directRos, st), age = st.age === null ? '' : agoText(st.age);
    var sub = !directRos ? 'Waiting for the ROS 2 node…' : st.state === 'offline'
        ? (directRos.nodeOnline ? 'Rover offline' : 'ROS 2 node offline') + (age ? ', last update ' + age : '')
        : st.age === null ? 'No timestamp' : (st.state === 'live' ? 'Last update ' : 'Stale, last update ') + age;
    var stx = st.state !== 'none' && directRos && directRos.nodeOnline && directRos.statustext ? 'Last status text: ' + directRos.statustext : '';
    var key = JSON.stringify([st.state, sub, tl, stx]);
    if (key === rosKey) return;
    rosKey = key;
    card.classList.toggle('stale', st.state !== 'live');
    var b = document.getElementById('badge-ros');
    b.className = 'live-badge ' + (st.state === 'live' ? 'on' : 'off');
    b.textContent = st.state === 'live' ? 'Online' : st.state === 'stale' ? 'Stale' : 'Offline';
    document.getElementById('ros-sub').textContent = sub;
    var grid = document.getElementById('ros-grid');
    grid.textContent = '';
    tl.forEach(function (x) {
        var d = mkEl('div', x[2]);
        d.appendChild(mkEl('div', 'live-k', x[0]));
        d.appendChild(mkEl('div', 'live-v', x[1]));
        if (x[3]) d.appendChild(mkEl('div', 'live-lvl live-note', x[3]));
        grid.appendChild(d);
    });
    document.getElementById('ros-text').textContent = stx;
}

/* 24 h strips of the M7 state and the sensor health, from the hub's history
 * message: "m7" / "health" = one character per 5-minute slot, oldest first,
 * '1' = OK, '0' = not OK (at least once in the slot), '-' = no data. */
var roverHist = null;

var roverHistOwn = false;   // true once the i.MX's own rover/history arrived

// Two slot strings merged by absolute slot time (both end-aligned, same step):
// the result ends at the later end and is as long as the longer one; a '-'
// slot takes the other's value, '0' wins over '1' (same rule as the i.MX node).
function mergeSlots(a, aEnd, b, bEnd, step) {
    var end = Math.max(aEnd, bEnd), n = Math.max(a.length, b.length), out = '';
    function at(s, sEnd, t) {
        var k = s.length - 1 - (sEnd - t) / step;
        return k >= 0 && k < s.length ? s.charAt(k) : '-';
    }
    for (var i = 0; i < n; i++) {
        var t = end - (n - 1 - i) * step, x = at(a, aEnd, t), y = at(b, bEnd, t);
        out += x === '-' ? y : y === '-' ? x : (x === '0' || y === '0') ? '0' : '1';
    }
    return out;
}

// own = from the i.MX's rover/history topic (wins over the hub's copy). Each
// own message is merged into what is already shown, by slot time, so a
// shorter or emptier history (e.g. right after a board restart) never wipes
// the strips.
function setRoverHistory(h, own) {
    var step = num(h && h.step), end = num(h && h.end);
    if (!(step >= 1 && step <= 86400) || !(end > 1.6e9 && end < 4e9)) return;
    if (roverHistOwn && !own) return;
    function valid(k) { return typeof h[k] === 'string' && /^[01-]{1,2000}$/.test(h[k]) ? h[k] : ''; }
    var prev = roverHist;
    if (own && roverHistOwn && prev && prev.step === step && (prev.end - end) % step === 0) {
        var merged = { step: step, end: Math.max(prev.end, end), m7: '', health: '' };
        ['m7', 'health'].forEach(function (k) {
            merged[k] = mergeSlots(prev[k] || '', prev.end, k in h ? valid(k) : '', end, step);
        });
        roverHist = merged;
        return;
    }
    var out = prev && prev.step === step && prev.end === end && !(own && !roverHistOwn)
        ? prev : { step: step, end: end, m7: '', health: '' };
    ['m7', 'health'].forEach(function (k) {
        if (k in h) out[k] = valid(k);
    });
    roverHist = out;
    if (own) roverHistOwn = true;
}

// Runs of equal state inside [t0, t1]: [{ from, to, ok }], '-' slots left out
function statusRuns(str, end, step, t0, t1) {
    var runs = [], n = (str || '').length;
    for (var i = 0; i < n; i++) {
        var c = str.charAt(i), a = end - (n - 1 - i) * step, b = a + step;
        if (c === '-' || b <= t0 || a >= t1) continue;
        a = Math.max(a, t0); b = Math.min(b, t1);
        var last = runs[runs.length - 1];
        if (last && last.ok === (c === '1') && last.to === a) last.to = b;
        else runs.push({ from: a, to: b, ok: c === '1' });
    }
    return runs;
}

var fmtHM = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

function statusStrip(key, okWord, badWord) {
    var t1 = nowS(), t0 = t1 - DAY, W = 1000, H = 44, top = 4, bh = 26;
    var runs = roverHist ? statusRuns(roverHist[key], roverHist.end, roverHist.step, t0, t1) : [];
    function x(t) { return ((t - t0) / DAY * W).toFixed(1); }
    var known = 0, good = 0;
    var bars = runs.map(function (r) {
        known += r.to - r.from; if (r.ok) good += r.to - r.from;
        return '<rect class="' + (r.ok ? 'st-ok' : 'st-bad') + '" x="' + x(r.from) + '" y="' + top + '" width="' +
            Math.max(1, (r.to - r.from) / DAY * W).toFixed(1) + '" height="' + bh + '"><title>' +
            esc(fmtHM.format(new Date((r.from - skew) * 1000)) + '–' + fmtHM.format(new Date((r.to - skew) * 1000)) +
                ' · ' + (r.ok ? okWord : badWord)) + '</title></rect>';
    }).join('');
    var ticks = '';
    // every 6 h on local time (00, 06, 12, 18), like the other charts
    var off = -new Date().getTimezoneOffset() * 60, first = Math.ceil((t0 - skew + off) / 21600) * 21600 - off + skew;
    for (var h = first; h < t1; h += 21600) {
        ticks += '<line class="st-tick" x1="' + x(h) + '" x2="' + x(h) + '" y1="' + top + '" y2="' + (top + bh + 3) + '"/>' +
            '<text class="c-label" x="' + x(h) + '" y="' + (H - 1) + '" text-anchor="middle">' +
            esc(fmtHM.format(new Date((h - skew) * 1000))) + '</text>';
    }
    var summary = known ? Math.round(good / known * 100) + ' % ' + okWord.toLowerCase() : 'no data yet';
    return '<svg class="st-svg" viewBox="0 0 ' + W + ' ' + (H + 2) + '" preserveAspectRatio="none" role="img" aria-label="' +
        esc(okWord + ' over the last 24 hours: ' + summary) + '"><rect class="st-track" x="0" y="' + top + '" width="' + W +
        '" height="' + bh + '"/>' + bars + ticks + '</svg><p class="chart-meta">' + esc(summary) +
        ' · green ' + esc(okWord.toLowerCase()) + (key === 'health' ? ' (checks expected to fail on the bench count as healthy)' : '') + ', red ' + esc(badWord.toLowerCase()) + ', empty no data</p>';
}

function renderRoverCharts() {
    var el = document.getElementById('rover-charts');
    if (!el) return;
    el.innerHTML = '<section class="live-card"><h3>M7 flight controller · last 24 hours</h3>' +
        statusStrip('m7', 'Responding', 'Not responding') + '</section>' +
        '<section class="live-card"><h3>Sensor health · last 24 hours</h3>' +
        statusStrip('health', 'Healthy', 'Unhealthy') + '</section>';
}

var nodeStudy = null, studyStatus = null, studySel = { online: false, age_s: null }, studyKey = '';

// Study room card: online and offline by the same rules as the bathroom node
function applyStudy(force) {
    var sel = pickBath({ node: nodeStudy, status: studyStatus, nowS: nowS(), nowMs: Date.now() });
    var t = studyTiles(sel), w = watchTiles(sel), key = JSON.stringify([sel.online, nodeStudy && nodeStudy.rx, t, w]);
    var age = document.getElementById('study-age');
    if (age) age.textContent = sel.age_s === null ? '' : 'updated ' + agoText(sel.age_s);
    if (!force && key === studyKey) return;
    studyKey = key; studySel = sel;
    var el = document.getElementById('study');
    if (el) el.innerHTML = tiles(t);
    el = document.getElementById('study-watch');
    if (el) el.innerHTML = tiles(w);
    setBadge('badge-study', sel.online);
    renderMesh();
}

/* ---------- Dashboard tab: mesh topology of the home network ---------- */

// The rooms of the house. A node goes into a room by its 'room' id in MESH_NODES
// (plus a position in both meshLayout()s); a room without nodes is drawn empty
// with 'No nodes yet'. Each room's rectangle is in meshLayout().rooms.
var ROOMS = [
    { id: 'bedroom', name: 'Bedroom' },
    { id: 'living', name: 'Living room' },
    { id: 'study', name: 'Study room' },
    { id: 'bathroom', name: 'Bathroom' },
    { id: 'workshop', name: 'Workshop' }
];

function roomName(id) {
    var r = ROOMS.filter(function (x) { return x.id === id; })[0];
    return r ? r.name : 'Internet';   // room null = outside the house
}

// The nodes as the Dashboard tab draws them (constant text only; values come from meshModel)
var MESH_NODES = [
    { id: 'hub', name: 'Home Hub', chip: 'ESP32-C6', hw: 'ESP32-C6 · BME688 + SCD40', room: 'bedroom', icon: '📶' },
    { id: 'living', name: 'Plant node', chip: 'nRF54L15', hw: 'nRF54L15 · light + soil + MQ-2 gas sensors', room: 'living', icon: '🌿' },
    { id: 'bathroom', name: 'Bathroom node', chip: 'RX140', hw: 'Renesas RX140 + ESP-01S Wi-Fi · BME680 climate sensor', room: 'bathroom', icon: '🛁' },
    { id: 'study', name: 'Study room node', chip: 'AM335x', hw: 'BeagleBone Black · own Yocto Linux', room: 'study', icon: '📚' },
    { id: 'rover', name: 'Drone/Rover', chip: 'i.MX 8M Plus', hw: 'NXP i.MX 8M Plus · Linux on the A53s', room: 'workshop', icon: '🚁' },
    { id: 'm7', name: 'Flight controller', chip: 'M7', hw: 'Cortex-M7 of the i.MX 8M Plus · ArduPilot', room: 'workshop', icon: '🛩️' },
    { id: 'broker', name: 'MQTT broker', chip: 'internet', hw: 'broker.hivemq.com · this page’s uplink', room: null, icon: '☁️' }
];
var MESH_LINKS = [
    { id: 'hub-living', a: 'hub', b: 'living', type: 'ble' },
    { id: 'living-broker', a: 'living', b: 'broker', type: 'mqtt' },   // only drawn while the Wi-Fi node publishes itself
    { id: 'bathroom-broker', a: 'bathroom', b: 'broker', type: 'mqtt' },   // Wi-Fi (ESP-01S) -> MQTT/TLS, no hub involved
    { id: 'study-broker', a: 'study', b: 'broker', type: 'mqtt' },   // Ethernet -> MQTT/TLS
    { id: 'rover-hub', a: 'rover', b: 'hub', type: 'wifi' },
    { id: 'rover-m7', a: 'rover', b: 'm7', type: 'rpmsg' },
    { id: 'hub-broker', a: 'hub', b: 'broker', type: 'mqtt' },
    { id: 'rover-broker', a: 'rover', b: 'broker', type: 'mqtt' }
];

// The house rooms with the ids of the nodes in each ([] = empty room)
function meshRooms() {
    return ROOMS.map(function (r) {
        return { id: r.id, name: r.name, nodes: MESH_NODES.filter(function (n) { return n.room === r.id; }).map(function (n) { return n.id; }) };
    });
}

// Geometry of the drawing in SVG units: 'wide' (desktop) or 'tall' (phones).
// rooms: id -> [x, y, w, h, corner of its name: 'tl' | 'tr' | 'bl' | 'br'], tiling the
// house body (inner walls are drawn from them); nodes: [x, y, label side];
// bend: control point of a link's curve (none = straight);
// at: where on a link its label sits (0..1 from its first node, default the middle).
function meshLayout(kind) {
    if (kind === 'tall') return {
        w: 360, h: 715, r: 24,
        roof: [[12, 205], [180, 122], [348, 205]], chimney: [258, 130, 24, 60],
        body: [28, 205, 304, 495],
        rooms: { bedroom: [28, 205, 204, 140, 'tl'], bathroom: [232, 205, 100, 140, 'bl'],
                 living: [28, 345, 152, 180, 'bl'], study: [180, 345, 152, 180, 'br'],
                 workshop: [28, 525, 304, 175, 'bl'] },
        nodes: { hub: [180, 275, 'left'], living: [104, 425, 'below'], rover: [300, 575, 'left'],
                 m7: [300, 655, 'left'], broker: [290, 60, 'left'], bathroom: [282, 246, 'below'], study: [266, 425, 'below'] },
        bend: { 'study-broker': [158, 250], 'rover-broker': [400, 300], 'living-broker': [215, 420], 'rover-hub': [165, 560] }, at: { 'rover-hub': 0.33, 'hub-living': 0.62, 'rover-broker': 0.85, 'living-broker': 0.28, 'study-broker': 0.13, 'bathroom-broker': 0.24 }
    };
    return {
        w: 680, h: 490, r: 24,
        roof: [[18, 150], [278, 40], [538, 150]], chimney: [400, 62, 24, 60],
        body: [36, 150, 484, 325],
        rooms: { bedroom: [36, 150, 184, 170, 'bl'], living: [220, 150, 300, 170, 'tl'],
                 bathroom: [36, 320, 110, 155, 'bl'], study: [146, 320, 110, 155, 'bl'],
                 workshop: [256, 320, 264, 155, 'bl'] },
        nodes: { hub: [128, 228, 'below'], living: [345, 225, 'right'], rover: [320, 368, 'below'],
                 m7: [450, 400, 'below'], broker: [610, 98, 'above'], bathroom: [91, 385, 'below'], study: [201, 385, 'below'] },
        bend: { 'hub-broker': [260, 60], 'rover-broker': [575, 300], 'study-broker': [455, 310], 'bathroom-broker': [250, 180] }, at: { 'rover-broker': 0.6, 'living-broker': 0.55, 'study-broker': 0.5, 'bathroom-broker': 0.7 }
    };
}

// Where room rm = [x, y, w, h, corner] puts its name and, below/above it, the
// 'No nodes yet' line: { name: [x, y], empty: [x, y], anchor }
function roomText(rm) {
    var right = rm[4] === 'tr' || rm[4] === 'br', top = rm[4] === 'tl' || rm[4] === 'tr';
    var x = right ? rm[0] + rm[2] - 14 : rm[0] + 14, y = top ? rm[1] + 23 : rm[1] + rm[3] - 10;
    return { name: [x, y], empty: [x, top ? y + 16 : y - 16], anchor: right ? 'end' : 'start' };
}

// Inner walls: the room edges that are not on the outline of the house body
function meshWalls(L) {
    var b = L.body, out = [], seen = {};
    Object.keys(L.rooms).forEach(function (id) {
        var r = L.rooms[id], x0 = r[0], y0 = r[1], x1 = r[0] + r[2], y1 = r[1] + r[3];
        [[x0, y0, x1, y0], [x0, y1, x1, y1], [x0, y0, x0, y1], [x1, y0, x1, y1]].forEach(function (w) {
            var key = w.join(',');
            var outer = (w[1] === w[3] && (w[1] === b[1] || w[1] === b[1] + b[3])) ||
                        (w[0] === w[2] && (w[0] === b[0] || w[0] === b[0] + b[2]));
            if (!outer && !seen[key]) { seen[key] = 1; out.push(w); }
        });
    });
    return out;
}

// Point at t (0..1) on link l of layout L (quadratic curve through its bend point)
function meshPoint(L, l, t) {
    var a = L.nodes[l.a], b = L.nodes[l.b], c = L.bend[l.id] || [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    var u = 1 - t;
    return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
}

function dBm(v) { return v === null ? 'N/A' : fixed(v, 0) + ' dBm'; }

// What the topology shows, from the page's current data (no DOM):
// o = { hubLive, brokerUp, env: latest (NV values), hub: state.hub, lr: state.living_room,
//       rover: node, roverViaHub: hub's copy online, roverDirect: own topic online, age: s since the last state }
// -> { nodes: { id: { online, status, sub, rows: [[key, value]], label } }, links: { id: { up, text } } }
function meshModel(o) {
    o = o || {};
    var env = o.env || blank(), h = o.hub || {}, lr = o.lr || null, hubOn = !!o.hubLive;
    var viaWifi = o.livingSrc === 'wifi';   // the plant node's own Wi-Fi/MQTT data, not the hub's BLE copy
    var livOn = (viaWifi || hubOn) && !!(lr && lr.online), roverDirect = !!o.roverDirect, roverHub = hubOn && !!o.roverViaHub;
    var roverOn = roverDirect || roverHub, brokerOn = !!o.brokerUp;
    var st = o.bath && o.bath.online ? o.bath : null, sm = bathTiles(st);
    var bb = o.study && o.study.online ? o.study : null, bt = studyTiles(bb);
    var bleRssi = lr ? ranged(lr.rssi, -127, -1) : null, hubRssi = ranged(h.rssi, -150, 0);
    function pct(v) { v = ranged(v, 0, 100); return v === null ? 'N/A' : fixed(v, 0) + ' %'; }
    var plants = [];
    for (var k = 0; k < NP; k++) {
        var mv = livOn ? moist(env[NB + k]) : null;
        if (mv !== null) plants.push([PLANTS[k].name, fixed(mv, 0) + ' %']);
    }
    if (!plants.length) plants.push(['Soil moisture', 'N/A']);
    // the rover's values as the Drone/Rover tab rates them, a few of them
    var rv = { online: roverOn, sensors: (o.rover && o.rover.sensors) || [] }, tiles = {};
    roverGroups(rv).forEach(function (g) { g[1].forEach(function (t) { tiles[t[0]] = t[1]; }); });
    var wifi = null;
    rv.sensors.forEach(function (s) { if (s.name === 'Wi-Fi RSSI') wifi = ranged(s.value, -150, 0); });
    if (!roverOn) wifi = null;
    var age = num(o.age);
    // the flight controller: the same m7Status() as the Drone/Rover tab's tile
    var fc = m7Status(rv);
    var rows = {
        hub: [['Temperature', fmtVal(0, env[0])], ['Humidity', fmtVal(1, env[1])], ['CO₂', fmtVal(3, env[3])],
              ['Pressure', fmtVal(2, env[2])]].concat(gasSeen('bedroom') ? [['Air quality', vocTile(true, env[ROW_GAS], 'bedroom')[1]]] : [], [['RAM in use', pct(h.ram_pct)], ['Wi-Fi signal', dBm(hubRssi)],
              ['Uptime', ranged(h.uptime_s, 0, 1e10) === null ? 'N/A' : duration(h.uptime_s)]]),
        living: plants.concat([['Light', livOn ? fmtVal(4, env[4]) : 'N/A'], [viaWifi ? 'Wi-Fi signal' : 'BLE signal', dBm(livOn ? bleRssi : null)]]),
        bathroom: [['Temperature', sm[0][1]], ['Humidity', sm[1][1]], ['Pressure', sm[2][1]]].concat(gasSeen('bathroom') ? [['Air quality', sm[3][1]]] : [], [['Wi-Fi signal', dBm(st ? st.rssi : null)], ['Uptime', bathUptime(st)]]),
        study: bt.map(function (t) { return [t[0], t[1]]; }),
        rover: [['M7', tiles['Flight controller (M7)']], ['Health', tiles['Sensor health']], ['Battery', tiles['Battery voltage']],
                ['GPS', tiles['GPS fix']], ['CPU', tiles['CPU temperature']], ['Wi-Fi signal', tiles['Wi-Fi signal']]],
        m7: [['State', fc.word], ['Last data', fc.data], ['Health', tiles['Sensor health']]],
        broker: [['This page', brokerOn ? 'Connected (WSS)' : 'Not connected'], ['Hub uplink', hubOn ? 'MQTT over TLS' : 'Offline'],
                 ['Last state', age === null ? 'none yet' : age < 2 ? 'just now' : age < 120 ? Math.round(age) + ' s ago' : duration(age) + ' ago']]
    };
    var online = { hub: hubOn, living: livOn, bathroom: !!st, study: !!bb, rover: roverOn, m7: fc.running, broker: brokerOn };
    var out = { nodes: {}, links: {}, dash: dashModel(o, { hub: hubOn, living: livOn, bath: st, study: bb, rover: roverOn, tiles: roverGroups(rv), viaWifi: viaWifi }) };
    MESH_NODES.forEach(function (n) {
        var on = online[n.id];
        var word = n.id === 'broker' ? (on ? 'connected' : 'not connected') : n.id === 'm7' ? fc.status : on ? 'online' : 'offline';
        out.nodes[n.id] = { online: on, status: word, sub: n.chip + ' · ' + word, rows: rows[n.id],
            label: n.name + ' (' + n.hw + ', ' + roomName(n.room) + '), ' + word + '. ' +
                rows[n.id].map(function (r) { return r[0] + ' ' + r[1]; }).join(', ') };
    });
    var lk = {
        'hub-living': [livOn && !viaWifi, 'BLE' + (livOn && !viaWifi && bleRssi !== null ? ' · ' + bleRssi + ' dBm' : '')],
        'living-broker': [livOn && viaWifi, 'MQTT' + (livOn && viaWifi && bleRssi !== null ? ' · Wi-Fi ' + bleRssi + ' dBm' : '')],
        'bathroom-broker': [!!st, 'MQTT' + (st && st.rssi !== null ? ' · Wi-Fi ' + st.rssi + ' dBm' : '')],
        'study-broker': [!!bb, 'MQTT · Ethernet'],
        'rover-hub': [roverHub, 'Wi-Fi' + (roverHub && wifi !== null ? ' · ' + fixed(wifi, 0) + ' dBm' : '')],
        'rover-m7': [fc.running, 'RPMsg'],
        'hub-broker': [hubOn, 'MQTT' + (hubOn && hubRssi !== null ? ' · Wi-Fi ' + hubRssi + ' dBm' : '')],
        'rover-broker': [roverDirect, 'MQTT']
    };
    MESH_LINKS.forEach(function (l) {
        out.links[l.id] = { up: lk[l.id][0], text: lk[l.id][1] };
        // the plant node has either the BLE link to the hub or the direct MQTT link: draw only the one in use
        if (l.id === 'hub-living' && viaWifi || l.id === 'living-broker' && !viaWifi) out.links[l.id].hidden = true;
    });
    return out;
}

/* ---------- Dashboard tab: one column per node ---------- */

// The columns from the page's current data (no DOM). o: like meshModel(); on: what it found out about the nodes.
// -> [{ id, tab, icon, name, hw, online, rows: [{ k, v, lvl, word, list }] }]
function dashModel(o, on) {
    var env = o.env || blank(), h = o.hub || {}, lr = o.lr || null, st = on.bath;
    function row(k, v, lv, list) { return { k: k, v: v, lvl: v !== 'N/A' && lv ? lv[0] : null, word: v !== 'N/A' && lv ? lv[1] : '', list: list || null }; }
    function room(k, i, v, list) { return row(k, fmtVal(i, v), level(i, v), list); }
    function tile(t, k, list) { return row(k || t[0], t[1], /^lvl-/.test(t[2]) ? [t[2].slice(4), t[3] && t[3].length < 14 ? t[3] : ''] : null, list); }
    function up(v) { v = ranged(v, 0, 1e10); return row('Uptime', v === null ? 'N/A' : duration(v)); }
    var hubEnv = on.hub ? env : blank(), t = {};
    on.tiles.forEach(function (g) { g[1].forEach(function (x) { t[x[0]] = x; }); });
    var plants = env.slice(NB, ROW_GAS).map(function (v) { return on.living ? v : null; }), living = [room('Light', 4, on.living ? env[4] : null, 'living/light')];
    plants.forEach(function (v, k) { if (v !== null) living.push(row(PLANTS[k].name, fixed(v, 0) + ' %', plantLevel(k, v), 'living/soil-' + (k + 1))); });
    if (living.length === 1) living.push(row('Soil moisture', 'N/A'));
    return [
        { id: 'hub', tab: 'bedroom', icon: '🛏️', name: 'Bedroom', hw: 'Home hub · ESP32-C6', online: on.hub, rows: [
            room('Temperature', 0, hubEnv[0], 'bedroom/temperature'), room('Humidity', 1, hubEnv[1], 'bedroom/humidity'),
            room('Pressure', 2, hubEnv[2], 'bedroom/pressure'), room('CO₂', 3, hubEnv[3], 'bedroom/co2')]
            .concat(gasSeen('bedroom') ? [tile(vocTile(on.hub, hubEnv[ROW_GAS], 'bedroom'), null, gasReady('bedroom') ? 'bedroom/voc' : undefined)] : [],
                [tile(signalTile(on.hub ? h.rssi : null, true)), up(on.hub ? h.uptime_s : null)]) },
        { id: 'living', tab: 'living', icon: '🛋️', name: 'Living room', hw: 'Plant node · nRF54L15', online: on.living, rows:
            living.concat([tile(gasTile(on.living ? lr : null)), tile(signalTile(on.living ? lr.rssi : null, on.viaWifi), on.viaWifi ? null : 'Bluetooth')]) },
        { id: 'bathroom', tab: 'bathroom', icon: '🛁', name: 'Bathroom', hw: 'Climate node · RX140', online: !!st, rows: [
            room('Temperature', 0, st ? st.env[0] : null, 'bathroom/temperature'), room('Humidity', 1, st ? st.env[1] : null, 'bathroom/humidity'),
            room('Pressure', 2, st ? st.env[2] : null, 'bathroom/pressure')].concat(gasSeen('bathroom') ? [tile(vocTile(!!st, st ? st.env[3] : null, 'bathroom'), null, gasReady('bathroom') ? 'bathroom/voc' : undefined)] : [], [tile(signalTile(st ? st.rssi : null, true)),
            row('Uptime', bathUptime(st))]) },
        { id: 'study', tab: 'study', icon: '📚', name: 'Study room', hw: 'Linux node · BeagleBone Black', online: !!on.study,
            rows: studyTiles(on.study).map(function (x) { return tile(x); }) },
        { id: 'rover', tab: 'rover', icon: '🚁', name: 'Drone/Rover', hw: 'Linux + ArduPilot · i.MX 8M Plus', online: on.rover, rows: [
            tile(t['Flight controller (M7)'], 'Flight controller', 'rover/flight-controller'), tile(t['Sensor health'], null, 'rover/sensor-health'),
            tile(t['Battery voltage'], 'Battery'), tile(t['CPU temperature']), tile(t['Wi-Fi signal']), tile(t['Uptime'])] }
    ];
}

var dashKey = '';
function renderDash(cols) {
    var el = document.getElementById('dash'), key = JSON.stringify(cols);
    if (!el || key === dashKey) return;
    dashKey = key;
    // a list link that has the focus keeps it
    var act = document.activeElement, focus = act && el.contains(act) ? act.getAttribute('href') : null;
    el.innerHTML = cols.map(function (c) {
        return '<section class="dash-col ' + (c.online ? 'on' : 'off') + '"><a class="dash-head" href="#' + c.tab + '"><span class="dash-icon" aria-hidden="true">' + c.icon +
            '</span><span class="dash-title"><b>' + esc(c.name) + '</b><small>' + esc(c.hw) + '</small></span><span class="live-badge ' + (c.online ? 'on' : 'off') + '">' +
            (c.online ? 'Online' : 'Offline') + '</span></a><dl>' + c.rows.map(function (r) {
                return '<div class="dash-row' + (r.v === 'N/A' ? ' na' : r.lvl ? ' lvl-' + r.lvl : '') + '"><dt>' + (r.list ? listLink(r.list, r.k) : esc(r.k)) + '</dt><dd>' + esc(r.v) +
                    (r.word ? '<small>' + esc(r.word) + '</small>' : '') + '</dd></div>';
            }).join('') + '</dl></section>';
    }).join('');
    if (focus) Array.prototype.forEach.call(el.querySelectorAll('a'), function (a) { if (a.getAttribute('href') === focus) a.focus(); });
    var on = cols.filter(function (c) { return c.online; }).length;
    document.getElementById('dash-sum').textContent = on + ' of ' + cols.length + ' nodes online';
}

var mesh = null, brokerUp = false;   // mesh: { el, kind, key, open, pinned }
var SVGNS = 'http://www.w3.org/2000/svg';

function svgEl(name, attrs, parent) {
    var e = document.createElementNS(SVGNS, name);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
}

// Draws the (constant) house and the nodes/links of one layout; values are filled in by renderMesh
function buildMesh(kind) {
    var L = meshLayout(kind), el = mesh.el, r = L.r;
    var empty = meshRooms().filter(function (rm) { return !rm.nodes.length; }).map(function (rm) { return rm.name; });
    var svg = svgEl('svg', { viewBox: '0 0 ' + L.w + ' ' + L.h, class: 'mesh-svg mesh-' + kind, role: 'group',
        'aria-label': 'Home network: the hub, its nodes and the MQTT broker' + (empty.length ? '. No nodes yet in: ' + empty.join(', ') : '') });
    var house = svgEl('g', { class: 'mesh-house', 'aria-hidden': 'true' }, svg);
    var c = L.chimney, b = L.body;
    svgEl('rect', { class: 'mesh-chimney', x: c[0], y: c[1], width: c[2], height: c[3], rx: 3 }, house);
    svgEl('polygon', { class: 'mesh-roof', points: L.roof.map(function (p) { return p.join(','); }).join(' ') }, house);
    svgEl('rect', { class: 'mesh-body', x: b[0], y: b[1], width: b[2], height: b[3], rx: 6 }, house);
    meshWalls(L).forEach(function (w) { svgEl('line', { class: 'mesh-wall', x1: w[0], y1: w[1], x2: w[2], y2: w[3] }, house); });
    meshRooms().forEach(function (rm) {
        var g = L.rooms[rm.id];
        if (!g) return;
        var t = roomText(g);
        svgEl('text', { class: 'mesh-room', x: t.name[0], y: t.name[1], 'text-anchor': t.anchor }, house).textContent = rm.name;
        if (!rm.nodes.length) svgEl('text', { class: 'mesh-empty', x: t.empty[0], y: t.empty[1], 'text-anchor': t.anchor }, house).textContent = 'No nodes yet';
    });
    var links = svgEl('g', { class: 'mesh-links', 'aria-hidden': 'true' }, svg), labels = svgEl('g', { 'aria-hidden': 'true' });
    MESH_LINKS.forEach(function (l) {
        var a = L.nodes[l.a], z = L.nodes[l.b], q = L.bend[l.id];
        svgEl('path', { class: 'mesh-link mesh-' + l.type, 'data-link': l.id,
            d: 'M' + a[0] + ' ' + a[1] + (q ? ' Q' + q[0] + ' ' + q[1] + ' ' : ' L') + z[0] + ' ' + z[1] }, links);
        var m = meshPoint(L, l, L.at[l.id] || 0.5), g = svgEl('g', { class: 'mesh-ll mesh-' + l.type, 'data-ll': l.id,
            transform: 'translate(' + m[0].toFixed(1) + ' ' + m[1].toFixed(1) + ')' }, labels);
        svgEl('rect', { y: -9, height: 18, rx: 9 }, g);
        svgEl('text', { y: 4, 'text-anchor': 'middle' }, g);
    });
    svg.appendChild(labels);
    MESH_NODES.forEach(function (n) {
        var p = L.nodes[n.id], side = p[2];
        var g = svgEl('g', { class: 'mesh-node', 'data-id': n.id, tabindex: '0', role: 'button', transform: 'translate(' + p[0] + ' ' + p[1] + ')' }, svg);
        svgEl('circle', { class: 'mesh-halo', r: r }, g);
        svgEl('circle', { class: 'mesh-hit', r: r + 10 }, g);
        svgEl('circle', { class: 'mesh-ring', r: r }, g);
        svgEl('text', { class: 'mesh-icon', y: 8, 'text-anchor': 'middle' }, g).textContent = n.icon;
        svgEl('circle', { class: 'mesh-st', cx: r * 0.72, cy: -r * 0.72, r: 5 }, g);
        var tx = side === 'right' ? r + 10 : side === 'left' ? -r - 10 : 0;
        var ty = side === 'below' ? r + 18 : side === 'above' ? -r - 24 : -2;
        var anchor = side === 'right' ? 'start' : side === 'left' ? 'end' : 'middle';
        svgEl('text', { class: 'mesh-name', x: tx, y: ty, 'text-anchor': anchor }, g).textContent = n.name;
        svgEl('text', { class: 'mesh-sub', x: tx, y: ty + 15, 'text-anchor': anchor }, g);
    });
    var old = el.querySelector('svg');
    if (old) el.replaceChild(svg, old); else el.insertBefore(svg, el.firstChild);
    mesh.kind = kind; mesh.key = '';
}

function hubLive() {
    var age = lastMsg ? (Date.now() - lastMsg) / 1000 : null;
    return hubOnline !== false && age !== null && age < OFFLINE_S;
}

function currentMesh() {
    var r = currentRover();
    return meshModel({ hubLive: hubLive(), brokerUp: brokerUp, env: latest, hub: lastState.hub, lr: livingSel.lr, livingSrc: livingSel.src, bath: bathSel, study: studySel,
        rover: r, roverDirect: !!(directRover && directRover.online), roverViaHub: !!(hubRover && hubRover.online),
        age: lastMsg ? Math.max(0, (Date.now() - lastMsg) / 1000) : null });
}

function renderMesh() {
    if (!mesh) return;
    var w = mesh.el.clientWidth, kind = w && w < 560 ? 'tall' : w ? 'wide' : mesh.kind || 'wide';
    if (kind !== mesh.kind) buildMesh(kind);
    var m = currentMesh(), key = JSON.stringify(m);
    if (key === mesh.key) return;
    mesh.key = key;
    renderDash(m.dash);
    var svg = mesh.el.querySelector('svg');
    MESH_NODES.forEach(function (n) {
        var g = svg.querySelector('[data-id="' + n.id + '"]'), d = m.nodes[n.id];
        g.setAttribute('class', 'mesh-node ' + (d.online ? 'on' : 'off'));
        g.setAttribute('aria-label', d.label);
        g.querySelector('.mesh-sub').textContent = d.sub;
    });
    MESH_LINKS.forEach(function (l) {
        var d = m.links[l.id];
        svg.querySelector('[data-link="' + l.id + '"]').setAttribute('class', 'mesh-link mesh-' + l.type + (d.up ? ' up' : ' down') + (d.hidden ? ' hidden' : ''));
        var g = svg.querySelector('[data-ll="' + l.id + '"]'), t = g.querySelector('text'), rc = g.querySelector('rect');
        g.setAttribute('class', 'mesh-ll mesh-' + l.type + (d.up ? ' up' : ' down') + (d.hidden ? ' hidden' : ''));
        t.textContent = d.text;
        var tw = 0;
        try { tw = t.getComputedTextLength(); } catch (err) { }
        tw = (tw || d.text.length * 6) + 16;
        rc.setAttribute('x', (-tw / 2).toFixed(1)); rc.setAttribute('width', tw.toFixed(1));
    });
    if (mesh.open) fillMeshCard(mesh.open, m);
}

function fillMeshCard(id, m) {
    var n = MESH_NODES.filter(function (x) { return x.id === id; })[0], d = m.nodes[id], pop = mesh.pop;
    pop.textContent = '';
    var head = document.createElement('div'), nm = document.createElement('b'), st = document.createElement('span');
    head.className = 'mesh-pop-head';
    nm.textContent = n.icon + ' ' + n.name;
    st.className = 'live-badge ' + (d.online ? 'on' : 'off');
    st.textContent = d.status.charAt(0).toUpperCase() + d.status.slice(1);
    head.appendChild(nm); head.appendChild(st); pop.appendChild(head);
    var hw = document.createElement('div');
    hw.className = 'mesh-pop-hw';
    hw.textContent = n.hw + (n.room ? ' · ' + roomName(n.room) : '');
    pop.appendChild(hw);
    var dl = document.createElement('dl');
    d.rows.forEach(function (r) {
        var dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = r[0]; dd.textContent = r[1];
        if (r[1] === 'N/A') dd.className = 'na';
        dl.appendChild(dt); dl.appendChild(dd);
    });
    pop.appendChild(dl);
}

function openMesh(id, pin) {
    var svg = mesh.el.querySelector('svg'), g = svg.querySelector('[data-id="' + id + '"]');
    if (!g) return;
    mesh.open = id; mesh.pinned = !!pin;
    fillMeshCard(id, currentMesh());
    var pop = mesh.pop;
    pop.hidden = false;
    // beside the node: below it in the upper half, above it in the lower half, kept inside the box
    var L = meshLayout(mesh.kind), p = L.nodes[id], box = mesh.el.getBoundingClientRect(), sr = svg.getBoundingClientRect();
    var sc = sr.width / L.w, x = sr.left - box.left + p[0] * sc, y = sr.top - box.top + p[1] * sc, rr = (L.r + 8) * sc;
    var pw = pop.offsetWidth, ph = pop.offsetHeight, W = mesh.el.clientWidth;
    pop.style.left = Math.max(4, Math.min(W - pw - 4, x - pw / 2)) + 'px';
    pop.style.top = (p[1] < L.h / 2 ? y + rr : Math.max(0, y - rr - ph)) + 'px';
}

function closeMesh() {
    if (!mesh || !mesh.open) return;
    mesh.open = null; mesh.pinned = false;
    mesh.pop.hidden = true;
}

function initMesh() {
    var el = document.getElementById('mesh');
    if (!el) return;
    var pop = document.createElement('div');
    pop.className = 'mesh-pop'; pop.id = 'mesh-pop'; pop.hidden = true;
    // the card repeats the node's aria-label (all its readings), so screen readers skip it
    pop.setAttribute('aria-hidden', 'true');
    el.appendChild(pop);
    mesh = { el: el, pop: pop, kind: null, key: '', open: null, pinned: false };
    function nodeOf(t) { return t && t.closest ? t.closest('.mesh-node') : null; }
    el.addEventListener('pointerover', function (ev) {
        var g = nodeOf(ev.target);
        if (g && ev.pointerType === 'mouse' && !mesh.pinned) openMesh(g.getAttribute('data-id'), false);
    });
    el.addEventListener('pointerout', function (ev) {
        var g = nodeOf(ev.target);
        if (g && ev.pointerType === 'mouse' && !mesh.pinned && !g.contains(ev.relatedTarget)) closeMesh();
    });
    // a click/tap pins the card; on the open node it closes it
    el.addEventListener('click', function (ev) {
        var g = nodeOf(ev.target);
        if (!g) return;
        var id = g.getAttribute('data-id');
        if (mesh.open === id && mesh.pinned) closeMesh(); else openMesh(id, true);
    });
    el.addEventListener('focusin', function (ev) {
        var g = nodeOf(ev.target);
        if (g && mesh.open !== g.getAttribute('data-id')) openMesh(g.getAttribute('data-id'), false);
    });
    el.addEventListener('focusout', function (ev) {
        if (!nodeOf(ev.relatedTarget) && !mesh.pinned) closeMesh();
    });
    el.addEventListener('keydown', function (ev) {
        var g = nodeOf(ev.target);
        if (!g) return;
        if (ev.key === 'Escape') { closeMesh(); return; }
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        var id = g.getAttribute('data-id');
        if (mesh.open === id && mesh.pinned) closeMesh(); else openMesh(id, true);
    });
    // a tap anywhere else closes the card
    document.addEventListener('pointerdown', function (ev) {
        if (mesh.open && !nodeOf(ev.target) && !pop.contains(ev.target)) closeMesh();
    });
    // also runs when the Dashboard tab is shown: redraw so the link labels are measured
    function resized() { closeMesh(); mesh.key = ''; renderMesh(); }
    if (window.ResizeObserver) new ResizeObserver(resized).observe(el);
    else window.addEventListener('resize', resized);
    renderMesh();
}

var TABS = ['dashboard', 'bedroom', 'living', 'bathroom', 'study', 'rover'];   // the first one is the start page

function showTab(name) {
    TABS.forEach(function (k) {
        var b = document.getElementById('tab-' + k);
        document.getElementById('panel-' + k).hidden = k !== name;
        b.setAttribute('aria-selected', String(k === name));
        b.tabIndex = k === name ? 0 : -1;
    });
    // charts in a hidden panel have no size: draw them once they are visible
    if (charts.length) drawCharts();
    renderRoverCharts();
}

function initTabs() {
    TABS.forEach(function (k, i) {
        var b = document.getElementById('tab-' + k);
        b.addEventListener('click', function () {
            showTab(k);
            history.replaceState(null, '', i ? '#' + k : location.pathname);
        });
        // arrow keys move between tabs (WAI-ARIA tabs pattern)
        b.addEventListener('keydown', function (ev) {
            var d = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
            if (!d) return;
            var n = TABS[(i + d + TABS.length) % TABS.length];
            showTab(n);
            history.replaceState(null, '', n === TABS[0] ? location.pathname : '#' + n);
            document.getElementById('tab-' + n).focus();
        });
    });
    // also for the dashboard's links and the back button; unknown names (and #hub, a tab until 2026-12-24) = dashboard
    function fromHash() {
        var h = location.hash.slice(1);
        showTab(TABS.indexOf(h) >= 0 ? h : TABS[0]);
    }
    window.addEventListener('hashchange', fromHash);
    fromHash();
}

/* ---------- charts (plain SVG, one per room value; one for all plants) ---------- */

var charts = [];
var fmtTime = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
var fmtDay = new Intl.DateTimeFormat('en-GB', { weekday: 'short' });

function niceStep(raw) {
    var p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

// SVG marker of plant k at (x, y), radius about r
function marker(k, x, y, r, cls) {
    var m = MARKS[k % MARKS.length], a = '<' + (m === 'circle' ? 'circle' : m === 'square' ? 'rect' : 'polygon') + ' class="' + cls + '" ';
    if (m === 'circle') return a + 'r="' + r + '" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '"/>';
    if (m === 'square') return a + 'x="' + (x - r * 0.9).toFixed(1) + '" y="' + (y - r * 0.9).toFixed(1) + '" width="' + (r * 1.8).toFixed(1) + '" height="' + (r * 1.8).toFixed(1) + '"/>';
    var P = m === 'triangle' ? [[0, -1.3], [1.15, 0.75], [-1.15, 0.75]]
          : m === 'down' ? [[0, 1.3], [1.15, -0.75], [-1.15, -0.75]]
          : m === 'diamond' ? [[0, -1.3], [1.3, 0], [0, 1.3], [-1.3, 0]]
          : [[-.4, -1.2], [.4, -1.2], [.4, -.4], [1.2, -.4], [1.2, .4], [.4, .4], [.4, 1.2], [-.4, 1.2], [-.4, .4], [-1.2, .4], [-1.2, -.4], [-.4, -.4]];
    return a + 'points="' + P.map(function (q) { return (x + q[0] * r).toFixed(1) + ',' + (y + q[1] * r).toFixed(1); }).join(' ') + '"/>';
}

function buildCharts() {
    // id: suffix of the element ids; i: index into SERIES; the bathroom has the bedroom's first three and its gas sensor, with its own data (col: column of its rows)
    // bedroom: temperature, humidity, pressure, CO₂, gas; living room: light, soil
    var own = [0, 1, 2, 3, GAS, 4, 5].map(function (i) { return { id: String(i), i: i, col: i === GAS ? ROW_GAS : i, bath: false }; });
    var defs = own.concat(BATH_COLS.map(function (i, k) { return { id: 'S' + k, i: i, col: k, bath: true }; }));
    var html = defs.map(function (d) {
        var s = SERIES[d.i], i = d.id;
        return '<section class="live-card chart-card' + (s.multi ? ' chart-wide' : '') + '">' +
            '<div class="chart-head"><h3>' + (s.multi ? esc(s.name) : listLink((d.bath ? 'bathroom/' : i === '4' ? 'living/' : 'bedroom/') + (d.i === GAS ? 'voc' : LIST_KEYS[d.i]), s.name)) + '</h3><div class="chart-now na" id="now' + i + '">N/A</div></div>' +
            '<p class="chart-meta" id="meta' + i + '">&nbsp;</p>' +
            '<div class="chart' + (s.multi ? ' chart-multi' : '') + '" id="chart' + i + '" tabindex="0" role="img" aria-label="' + esc(s.name) + ', last 24 hours">' +
            '<svg aria-hidden="true"></svg><div class="chart-tip" hidden></div></div>' +
            (s.multi ? '<div class="chart-legend" id="legend' + i + '" role="group" aria-label="Plants"></div>' : '') + '</section>';
    });
    // room values under the Bedroom tab, light and soil under the Living room tab
    document.getElementById('charts-bedroom').innerHTML = html.slice(0, 5).join('');
    document.getElementById('charts-living').innerHTML = html.slice(5, own.length).join('');
    document.getElementById('charts-bathroom').innerHTML = html.slice(own.length).join('');
    defs.forEach(function (d) {
        var s = SERIES[d.i], i = d.id, el = document.getElementById('chart' + i);
        var c = { i: d.i, col: d.col, id: d.id, bath: d.bath, el: el, svg: el.querySelector('svg'), tip: el.querySelector('.chart-tip'),
                  data: [], active: null, x: null, y: null, hl: null, hidden: {}, lines: [], legendKey: '' };
        charts.push(c);
        el.addEventListener('pointerdown', function (ev) { point(c, ev); });
        el.addEventListener('pointermove', function (ev) {
            if (ev.pointerType === 'mouse' || ev.buttons) point(c, ev);
        });
        el.addEventListener('pointerleave', function (ev) { if (ev.pointerType === 'mouse') hide(c); });
        el.addEventListener('focus', function () { if (c.active === null && c.data.length) show(c, c.data.length - 1); });
        el.addEventListener('blur', function () { hide(c); });
        el.addEventListener('keydown', function (ev) {
            if (!c.data.length) return;
            var j = c.active === null ? c.data.length - 1 : c.active;
            var stepN = ev.shiftKey ? 10 : 1;
            if (ev.key === 'ArrowLeft') j = Math.max(0, j - stepN);
            else if (ev.key === 'ArrowRight') j = Math.min(c.data.length - 1, j + stepN);
            else if (ev.key === 'Home') j = 0;
            else if (ev.key === 'End') j = c.data.length - 1;
            else if (ev.key === 'Escape') { hide(c); return; }
            else return;
            ev.preventDefault();
            show(c, j);
        });
        if (s.multi) {
            c.legend = document.getElementById('legend' + i);
            // a legend entry cycles: shown -> highlighted (with its OK band) -> hidden -> shown
            c.legend.addEventListener('click', function (ev) {
                var btn = ev.target.closest ? ev.target.closest('.lg-item') : null;
                if (!btn) return;
                var k = +btn.getAttribute('data-k');
                if (!(k >= 0 && k < NP)) return;
                if (c.hidden[k]) delete c.hidden[k];
                else if (c.hl === k) { c.hl = null; c.hidden[k] = true; }
                else c.hl = k;
                draw(c);
                var again = c.legend.querySelector('[data-k="' + k + '"]');
                if (again) again.focus();
            });
        }
    });
    // Touch: a tap elsewhere on the page closes the open readout
    document.addEventListener('pointerdown', function (ev) {
        charts.forEach(function (c) { if (!c.el.contains(ev.target)) hide(c); });
    });
    if (window.ResizeObserver) {
        var ro = new ResizeObserver(function () { drawCharts(); });
        charts.forEach(function (c) { ro.observe(c.el); });
    } else {
        window.addEventListener('resize', drawCharts);
    }
}

function drawCharts() { charts.forEach(draw); }

// path through [t, v] points, broken where readings are missing
function linePath(pts, X, Y) {
    var path = '', prev = null;
    pts.forEach(function (p) {
        path += (prev === null || p[0] - prev > GAP ? 'M' : 'L') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1);
        prev = p[0];
    });
    return path;
}

// points with no neighbour within GAP (invisible as a path), except the last one
function isolated(pts) {
    return pts.filter(function (p, j) {
        var a = pts[j - 1], z = pts[j + 1];
        return (!a || p[0] - a[0] > GAP) && (!z || z[0] - p[0] > GAP) && j !== pts.length - 1;
    });
}

function renderLegend(c) {
    var key = c.lines.map(function (l) { return l.k + (c.hidden[l.k] ? 'h' : c.hl === l.k ? '*' : ''); }).join(',');
    if (key === c.legendKey) return;
    c.legendKey = key;
    c.legend.innerHTML = c.lines.map(function (l) {
        var k = l.k, name = PLANTS[k].name, st = c.hidden[k] ? 'hidden' : c.hl === k ? 'hl' : 'shown';
        var tip = st === 'shown' ? 'highlight ' + name : st === 'hl' ? 'hide ' + name : 'show ' + name;
        return '<button type="button" class="lg-item ' + st + '" data-k="' + k + '" aria-pressed="' + (st === 'hl') + '" title="' + esc(tip) + '"' +
            ' aria-label="' + esc(name + (st === 'hl' ? ', highlighted' : st === 'hidden' ? ', hidden' : '') + '. Select to ' + tip.split(' ')[0]) + '">' +
            '<svg class="lg-sw" viewBox="0 0 30 12" aria-hidden="true"><line class="c-pl p' + k + '" x1="1" x2="29" y1="6" y2="6"/>' +
            marker(k, 15, 6, 4, 'c-mk p' + k) + '</svg><span>' + esc(name) + '</span></button>';
    }).join('');
}

// Y axis [lo, hi, tick step] for a chart: always contains the data (vs) and,
// where it is part of the picture, the optimal band(s); rounded ticks.
function yDomain(s, vs, bands) {
    var lo, hi;
    if (vs.length) {
        lo = Math.min.apply(null, vs); hi = Math.max.apply(null, vs);
        if (s.multi) bands.forEach(function (b) { lo = Math.min(lo, b[0]); hi = Math.max(hi, b[1]); });
    } else {
        lo = s.empty[0]; hi = s.empty[1];
    }
    if (hi - lo < s.minSpan) { var mid = (hi + lo) / 2; lo = mid - s.minSpan / 2; hi = mid + s.minSpan / 2; }
    // keep the optimal range in view: stretch the axis to its nearest edge
    var fit = fitBand(lo, hi, bands[0]);
    lo = fit[0]; hi = fit[1];
    var st = +niceStep((hi - lo) / 3).toPrecision(3);
    lo = Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st;
    // physical limits (never cut the data: it is inside them)
    if (s.key === 'co2_ppm' || s.key === 'humidity') lo = Math.max(0, lo);
    if (s.gas) { lo = Math.max(0, lo); hi = Math.min(500, hi); }
    if (s.key === 'humidity') hi = Math.min(100, hi);
    if (s.key === 'lux') lo = 0;
    if (s.multi) { lo = Math.max(0, lo); hi = Math.min(100, hi); }
    return [lo, hi, st];
}

function draw(c) {
    var room = c.bath ? 'bathroom' : 'bedroom';
    if (c.i === GAS) c.el.parentNode.hidden = !gasReady(room);
    var s = SERIES[c.i], W = c.el.clientWidth, H = c.el.clientHeight;
    if (!W || !H) return;
    var now = nowS(), x0 = now - DAY;
    var L = 40, R = 8, T = 8, B = 22, pw = W - L - R, ph = H - T - B;
    var nowEl = document.getElementById('now' + c.id), vs = [], bands = [], meta, shown = [], empty = '';

    if (s.multi) {
        // one line per plant with readings in the window; hidden ones are not drawn
        // living room online and a plant N/A now (no sensor): its old history is not shown
        var active = living.online ? latest.slice(NB, ROW_GAS).map(function (v) { return v !== null; }) : null;
        var ms = plantSeries(sortedRows(), x0, active);
        c.lines = ms.lines;
        if (c.hl !== null && !ms.lines.some(function (l) { return l.k === c.hl; })) c.hl = null;
        shown = ms.lines.filter(function (l) { return !c.hidden[l.k]; });
        c.shown = shown;
        c.data = times(shown).map(function (t) { return [t]; });
        shown.forEach(function (l) { l.pts.forEach(function (p) { vs.push(p[1]); }); });
        var plantNow = latest.slice(NB, ROW_GAS);
        if (c.hl !== null) {
            var hp = PLANTS[c.hl], hv = plantNow[c.hl], hlv = plantLevel(c.hl, hv);
            bands = [[hp.dry, hp.wet]];
            nowEl.textContent = hp.name + ' ' + (hv === null ? 'N/A' : fixed(hv, 0) + ' %');
            nowEl.className = 'chart-now ' + (hlv ? 'lvl-' + hlv[0] : 'na');
            var hpts = ms.lines.filter(function (l) { return l.k === c.hl; })[0].pts.map(function (p) { return p[1]; });
            meta = hp.name + ': min ' + fixed(Math.min.apply(null, hpts), 0) + ' · max ' + fixed(Math.max.apply(null, hpts), 0) +
                ' % · shaded: OK\u00a0' + hp.dry + '\u2060–\u2060' + hp.wet + '\u00a0%';
        } else {
            var sum = moistSummary(plantNow);
            nowEl.textContent = sum[0];
            nowEl.className = 'chart-now ' + (sum[1] ? 'lvl-' + sum[1] : 'na');
            // no plant highlighted: shade the OK range of every plant drawn (once per distinct range)
            bands = plantBands(shown.length ? shown : ms.lines);
            meta = ms.lines.length ? ms.lines.length + (ms.lines.length === 1 ? ' plant' : ' plants') +
                ' · shaded: OK ' + bands.map(function (b) { return b[0] + '\u2060–\u2060' + b[1]; }).join(', ') + '\u00a0%' +
                (ms.lines.length > 1 ? ' · select a name to highlight it' : '') : 'one line per plant';
        }
        renderLegend(c);
        empty = !ms.lines.length ? 'No soil readings yet' : !shown.length ? 'All plants hidden' : '';
    } else {
        // light: living room online but the sensor N/A now: the old zeros are not shown
        var noLight = s.key === 'lux' && living.online && latest[4] === null;
        var cur = c.bath ? (bathSel.online && bathSel.env ? bathSel.env[c.col] : null) : latest[c.col];
        c.data = noLight ? [] : (c.bath ? bathRows() : sortedRows()).filter(function (r) { return r[0] >= x0 && r[0] <= now && num(r[c.col + 1]) !== null; })
            .map(function (r) { return [r[0], r[c.col + 1]]; });
        if (c.i === GAS) {
            c.data = c.data.map(function (d) { return [d[0], gasIndex(room, d[1], d[0])]; }).filter(function (d) { return d[1] !== null; });
            cur = gasIndex(room, cur);
        }
        vs = c.data.map(function (d) { return d[1]; });
        bands = s.band ? [s.band] : s.plain ? [] : [s.good];
        // Header: current value with its level, and 24 h min/max
        var lv = c.i === GAS ? gasLevel(cur) : level(c.i, cur);
        nowEl.textContent = fmtVal(c.i, cur);
        nowEl.className = 'chart-now ' + (lv ? 'lvl-' + lv[0] : (s.plain && cur !== null ? '' : 'na'));
        meta = s.bandText;
        if (c.data.length)
            meta = 'min ' + fixed(Math.min.apply(null, vs), s.dec) + ' · max ' + fixed(Math.max.apply(null, vs), s.dec) +
                ' ' + s.unit + ' · ' + s.bandText;
        else
            empty = s.key === 'co2_ppm' && latest[3] === null ? 'No CO₂ readings yet' : s.key === 'lux' && latest[4] === null ? (living.online ? 'Light sensor not available' : 'No light readings yet') : 'Collecting readings…';
    }
    document.getElementById('meta' + c.id).textContent = meta;

    var dom = yDomain(s, vs, bands), lo = dom[0], hi = dom[1], st = dom[2];
    var X = function (t) { return L + (t - x0) / DAY * pw; };
    var Y = function (v) { return T + (1 - (v - lo) / (hi - lo)) * ph; };
    c.x = X; c.y = Y;

    var out = [];
    // optimal range band(s), clipped to the plot
    bands.forEach(function (b) {
        var b0 = Math.max(lo, b[0]), b1 = Math.min(hi, b[1]);
        if (b1 > b0) out.push('<rect class="c-band" x="' + L + '" width="' + pw + '" y="' + Y(b1) + '" height="' + (Y(b0) - Y(b1)) + '"/>');
    });
    // horizontal grid + y labels
    var dec = (String(st).split('.')[1] || '').length;
    for (var v = lo; v <= hi + st / 2; v += st) {
        out.push('<line class="c-grid" x1="' + L + '" x2="' + (L + pw) + '" y1="' + Y(v) + '" y2="' + Y(v) + '"/>');
        out.push('<text class="c-label" x="' + (L - 6) + '" y="' + (Y(v) + 4) + '" text-anchor="end">' + fixed(v, dec) + '</text>');
    }
    // x ticks every 6 h on local time; midnight shows the weekday
    var d = new Date(x0 * 1000); d.setMinutes(0, 0, 0);
    do { d.setHours(d.getHours() + 1); } while (d.getHours() % 6);
    for (; d.getTime() / 1000 <= now; d.setHours(d.getHours() + 6)) {
        var tx = X(d.getTime() / 1000), hr = d.getHours();
        out.push('<line class="c-axis" x1="' + tx + '" x2="' + tx + '" y1="' + (T + ph) + '" y2="' + (T + ph + 4) + '"/>');
        out.push('<text class="c-label" x="' + tx + '" y="' + (H - 4) + '" text-anchor="middle">' +
            (hr === 0 ? fmtDay.format(d) : (hr < 10 ? '0' : '') + hr + ':00') + '</text>');
    }
    out.push('<line class="c-axis" x1="' + L + '" x2="' + (L + pw) + '" y1="' + (T + ph) + '" y2="' + (T + ph) + '"/>');

    // lines and markers never leave the plot area (a little room for the markers)
    var P = 5;
    out.push('<clipPath id="clip' + c.id + '"><rect x="' + (L - P) + '" y="' + (T - P) + '" width="' + (pw + 2 * P) + '" height="' + (ph + 2 * P) + '"/></clipPath><g clip-path="url(#clip' + c.id + ')">');
    if (s.multi && shown.length) {
        // highlighted line last, so it is drawn on top
        shown.slice().sort(function (a, b) { return (a.k === c.hl) - (b.k === c.hl); }).forEach(function (l) {
            var cls = ' p' + l.k + (c.hl === null ? '' : c.hl === l.k ? ' hl' : ' dim');
            out.push('<path class="c-line c-pl' + cls + '" d="' + linePath(l.pts, X, Y) + '"/>');
            isolated(l.pts).forEach(function (p) { out.push(marker(l.k, X(p[0]), Y(p[1]), 3, 'c-mk' + cls)); });
            var last = l.pts[l.pts.length - 1];
            out.push(marker(l.k, X(last[0]), Y(last[1]), 4.5, 'c-mk' + cls));
        });
    } else if (!s.multi && c.data.length) {
        out.push('<path class="c-line" d="' + linePath(c.data, X, Y) + '"/>');
        isolated(c.data).forEach(function (p) { out.push('<circle class="c-dot" r="2.5" cx="' + X(p[0]) + '" cy="' + Y(p[1]) + '"/>'); });
        var last = c.data[c.data.length - 1];
        out.push('<circle class="c-dot" r="4" cx="' + X(last[0]) + '" cy="' + Y(last[1]) + '"/>');
    }
    out.push('</g>');
    if (!(s.multi ? shown.length : c.data.length)) {
        out.push('<text class="c-empty" x="' + (L + pw / 2) + '" y="' + (T + ph / 2 + 4) + '" text-anchor="middle">' + esc(empty) + '</text>');
    }
    out.push('<g class="c-hover" style="display:none"><line class="c-cross" y1="' + T + '" y2="' + (T + ph) + '"/>' +
        (s.multi ? '<g class="c-hdots"></g>' : '<circle class="c-dot" r="5"/>') + '</g>');
    c.svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    c.svg.innerHTML = out.join('');
    c.el.setAttribute('aria-label', s.name + ', last 24 hours: ' + meta + '. Use the arrow keys to read values.');

    // keep an open readout on the same reading after a redraw
    if (c.active !== null && c.activeTs !== undefined) {
        var k = nearest(c, c.activeTs);
        if (k !== null) show(c, k); else hide(c);
    }
}

function nearest(c, t) { return nearestIn(c.data, t); }

function point(c, ev) {
    if (!c.data.length || !c.x) return;
    var r = c.el.getBoundingClientRect(), W = c.el.clientWidth, L = 40, R = 8;
    var t = nowS() - DAY + (ev.clientX - r.left - L) / (W - L - R) * DAY;
    show(c, nearest(c, t));
}

function show(c, j) {
    var p = c.data[j], s = SERIES[c.i];
    if (!p) return;
    c.active = j; c.activeTs = p[0];
    var x = c.x(p[0]);
    var g = c.svg.querySelector('.c-hover');
    g.style.display = '';
    g.querySelector('line').setAttribute('x1', x); g.querySelector('line').setAttribute('x2', x);
    c.tip.innerHTML = '';
    if (s.multi) {
        // every shown plant's value at this time, named
        var vals = valuesAt(c.shown, p[0]), dots = '';
        var tm = document.createElement('div');
        tm.className = 'tip-time';
        tm.textContent = fmtTime.format(new Date(p[0] * 1000));
        c.tip.appendChild(tm);
        vals.forEach(function (o) {
            var cls = ' p' + o.k + (c.hl === null ? '' : c.hl === o.k ? ' hl' : ' dim');
            if (o.v !== null) dots += marker(o.k, x, c.y(o.v), 4.5, 'c-mk' + cls);
            var row = document.createElement('div'), sw = document.createElement('span'), nm = document.createElement('span'), b = document.createElement('b');
            row.className = 'tip-row' + (c.hl === o.k ? ' hl' : '');
            sw.className = 'tip-sw p' + o.k;
            nm.textContent = PLANTS[o.k].name;
            b.textContent = o.v === null ? 'N/A' : fixed(o.v, 0) + ' %';
            row.appendChild(sw); row.appendChild(nm); row.appendChild(b);
            c.tip.appendChild(row);
        });
        g.querySelector('.c-hdots').innerHTML = dots;
    } else {
        var y = c.y(p[1]);
        g.querySelector('circle').setAttribute('cx', x); g.querySelector('circle').setAttribute('cy', y);
        var b = document.createElement('b');
        b.textContent = fixed(p[1], s.dec) + ' ' + s.unit;
        c.tip.appendChild(b);
        c.tip.appendChild(document.createTextNode(fmtTime.format(new Date(p[0] * 1000))));
    }
    c.tip.hidden = false;
    var tw = c.tip.offsetWidth, W = c.el.clientWidth;
    // beside the crosshair, flipped to the left near the right edge
    c.tip.style.left = (x + 12 + tw <= W ? x + 12 : Math.max(0, x - 12 - tw)) + 'px';
}

function hide(c) {
    c.active = null; c.activeTs = undefined;
    c.tip.hidden = true;
    var g = c.svg.querySelector('.c-hover');
    if (g) g.style.display = 'none';
}

/* ---------- connection status ---------- */

function setBadge(id, on) {
    var el = document.getElementById(id);
    if (!el) return;
    el.className = 'live-badge ' + (on ? 'on' : 'off');
    el.textContent = on ? 'Online' : 'Offline';
}

function showStatus() {
    var dot = document.getElementById('dot'), st = document.getElementById('status');
    var age = lastMsg ? Math.max(0, Math.round((Date.now() - lastMsg) / 1000)) : null;
    if (cachedView) {   // last known state from localStorage, until the broker delivers
        ['bedroom', 'living', 'hub'].forEach(function (k) {
            var p = document.getElementById('panel-' + k);
            if (p) p.classList.add('stale');
        });
        ['badge-env', 'badge-living', 'badge-hub', 'badge-rover'].forEach(function (id) { setBadge(id, false); });
        dot.className = 'live-dot off';
        st.textContent = 'Cached data, updated ' + agoText(Math.max(0, Math.round((Date.now() - cachedView.t) / 1000))) +
            (brokerErr ? '. Cannot reach the broker, retrying…' : ', connecting…');
        return;
    }
    var live = hubOnline !== false && age !== null && age < OFFLINE_S;
    // the hub's own panels show its last readings greyed out once they are stale;
    // the Drone/Rover tab goes N/A by itself (it can also be live on its own topic)
    var stale = hubOnline === false || (age !== null && !live);
    if (applyLiving(false)) drawCharts();   // the Wi-Fi node went stale / came back
    if (applyBath(false)) drawCharts();
    applyStudy(false);
    var wifiLiv = livingSel.src === 'wifi';
    ['bedroom', 'living'].forEach(function (k) {
        var p = document.getElementById('panel-' + k);
        if (p) p.classList.toggle('stale', stale && !(k === 'living' && wifiLiv));
    });
    document.getElementById('hub-card').classList.toggle('stale', stale);
    renderRover();   // also redraws the topology, from the same rover state as the badge
    setBadge('badge-env', live && fresh.env);
    setBadge('badge-living', (wifiLiv || live) && fresh.living);
    setBadge('badge-hub', live);
    setBadge('badge-rover', fresh.rover);
    if (hubOnline === false) {
        dot.className = 'live-dot off';
        st.textContent = 'Hub is offline. Showing its last readings.';
    } else if (age !== null && age < OFFLINE_S) {
        dot.className = 'live-dot on';
        st.textContent = 'Live · updated ' + (age < 2 ? 'just now' : age + ' s ago');
    } else if (age !== null) {
        dot.className = 'live-dot off';
        st.textContent = 'No update for ' + (age < 120 ? age + ' s' : duration(age));
    }
}

/* ---------- /live/values: the last 24 h of one sensor as a list ---------- */

var LIST_KEYS = ['temperature', 'humidity', 'pressure', 'co2', 'light'];   // by index in SERIES
var LIST_ROOMS = [{ id: 'bedroom', name: 'Bedroom' }, { id: 'living', name: 'Living room' }, { id: 'bathroom', name: 'Bathroom' }, { id: 'rover', name: 'Drone/Rover' }];
// id: the page's #hash; i: column of the stored rows; strip: key of the rover's status history
var LISTS = [0, 1, 2, 3].map(function (i) { return { id: 'bedroom/' + LIST_KEYS[i], room: 'bedroom', name: SERIES[i].name, i: i }; })
    .concat([{ id: 'bedroom/voc', room: 'bedroom', name: SERIES[GAS].name, i: ROW_GAS, gas: true }, { id: 'living/light', room: 'living', name: 'Light', i: 4 }],
        PLANTS.map(function (p, k) { return { id: 'living/soil-' + (k + 1), room: 'living', name: p.name, long: p.name + ' soil moisture', i: NB + k }; }),
        [0, 1, 2].map(function (i) { return { id: 'bathroom/' + LIST_KEYS[i], room: 'bathroom', name: SERIES[i].name, i: i }; }),
        [{ id: 'bathroom/voc', room: 'bathroom', name: SERIES[GAS].name, i: 3, gas: true }],
        [{ id: 'rover/flight-controller', room: 'rover', name: 'Flight controller', strip: 'm7', words: ['Not responding', 'Responding'] },
         { id: 'rover/sensor-health', room: 'rover', name: 'Sensor health', strip: 'health', words: ['Unhealthy', 'Healthy'] }]);

function listLink(id, name) {
    return '<a class="list-link" href="/live/values/#' + id + '" title="' + esc(name) + ': all values of the last 24 hours">' + esc(name) + '</a>';
}

// All 5-minute slots of the last 24 h, newest first: { step, rows: [{ t: slot start, v: value or null }], last: newest value before that, or null }.
// A slot's value is the node's own average; where it has none, the average of what this browser received live.
function listRows(def, now) {
    var step = 300, vals = {}, live = {}, i = def.i;
    function put(t, v) { if (v !== null && v !== undefined) vals[Math.floor(t / step) * step] = v; }
    if (def.strip) {
        var rh = roverHist, str = (rh && rh[def.strip]) || '';
        for (var j = 0; j < str.length; j++) if (str.charAt(j) !== '-') put(rh.end - (str.length - 1 - j) * rh.step, +str.charAt(j));
    } else {
        var bath = def.room === 'bathroom', slots = bath ? bathHist.slots : hist, pts = bath ? bathPoints : points;
        for (var b in slots) put(+b, slots[b][i]);
        for (var p in pts) {
            if (pts[p][i] === null || pts[p][i] === undefined) continue;
            var k = Math.floor(+p / step) * step;
            (live[k] || (live[k] = [])).push(pts[p][i]);
        }
        for (var q in live) if (vals[q] === undefined) vals[q] = live[q].reduce(function (a, x) { return a + x; }, 0) / live[q].length;
    }
    if (def.gas) Object.keys(vals).forEach(function (k) { vals[k] = gasIndex(def.room, vals[k], +k); if (vals[k] === null) delete vals[k]; });
    var newest = Math.floor(now / step) * step, first = newest - DAY + step, out = [], last = null;
    for (var t = newest; t >= first; t -= step) out.push({ t: t, v: vals[t] === undefined ? null : vals[t] });
    for (var o in vals) if (+o < first && (!last || +o > last.t)) last = { t: +o, v: vals[o] };
    return { step: step, rows: out, last: last };
}

// [text, level, word] of one list value
function listValue(def, v) {
    if (def.strip) return [def.words[v], v ? 'good' : 'poor', ''];
    if (def.gas) { var g = gasLevel(v); return [fmtVal(GAS, v), g[0], g[1]]; }
    var lv = def.i >= NB ? plantLevel(def.i - NB, v) : level(def.i, v);
    return [def.i >= NB ? fixed(v, 0) + ' %' : fmtVal(def.i, v), lv ? lv[0] : null, lv ? lv[1] : ''];
}

// Rows without a value in a row become one: [{ from, to (end), v }], newest first
function listRuns(l) {
    var out = [];
    l.rows.forEach(function (r) {
        var p = out[out.length - 1];
        if (r.v === null && p && p.v === null) p.from = r.t;
        else out.push({ from: r.t, to: r.t + l.step, v: r.v });
    });
    return out;
}

var listDef = null, listKey = '', listGot = false, listChips = null, listGas = '';
var fmtLong = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

function renderList() {
    var def = listDef, seen = def.room + gasReady(def.room);
    if (listGas !== seen) { listGas = seen; listChips(); }   // the VOC entry appears with the first index
    var now = nowS(), l = listRows(def, now), key = JSON.stringify([def.id, l, listGot]);
    if (key === listKey) return;
    listKey = key;
    function at(t) { return fmtHM.format(new Date(t * 1000)); }
    function day(t) { return fmtLong.format(new Date(t * 1000)); }
    var has = l.rows.filter(function (r) { return r.v !== null; }), today = day(now), yest = day(now - DAY), sum = [], html = [], prev = '', hours = [];
    if (has.length && !def.strip) {
        var lo = has[0], hi = has[0], tot = 0;
        has.forEach(function (r) { if (r.v < lo.v) lo = r; if (r.v > hi.v) hi = r; tot += r.v; });
        sum = [['Latest', has[0].v, at(has[0].t)], ['Lowest', lo.v, at(lo.t)], ['Highest', hi.v, at(hi.t)], ['Average', tot / has.length, has.length + ' values']]
            .map(function (x) { var w = listValue(def, x[1]); return [x[0], w[0], '', x[2]]; });
    } else if (has.length) {
        var good = has.filter(function (r) { return r.v; }).length;
        sum = [['Latest', def.words[has[0].v], '', at(has[0].t)], [def.words[1], fixed(good / has.length * 100, 0) + ' %', '', 'of ' + has.length + ' values']];
    }
    document.getElementById('list-sum').innerHTML = tiles(sum);
    document.getElementById('list-sum').hidden = !sum.length;
    listRuns(l).forEach(function (r) {
        var d = day(r.v === null ? r.to - 1 : r.from), h = at(r.from).slice(0, 2), id = '';
        if (d !== prev) {
            html.push('<tr class="list-day"><th colspan="3" scope="colgroup">' + (d === today ? 'Today, ' : d === yest ? 'Yesterday, ' : '') + esc(d) + '</th></tr>');
            prev = d;
        }
        if (r.v === null) {
            html.push('<tr class="list-gap"><td>' + at(r.from) + '–' + at(Math.min(r.to, now)) + '</td><td colspan="2">no reading</td></tr>');
            return;
        }
        var hk = d + h;
        if (!hours.length || hours[hours.length - 1][0] !== hk) {
            id = ' id="h' + hours.length + '"';
            hours.push([hk, (d === today ? 'Today ' : 'Yesterday ') + h + ':00']);
        }
        var w = listValue(def, r.v);
        html.push('<tr' + id + (w[1] ? ' class="lvl-' + w[1] + '"' : '') + '><td><time datetime="' + new Date(r.from * 1000).toISOString() + '">' + at(r.from) + '</time></td><td>' + esc(w[0]) + '</td><td>' + esc(w[2]) + '</td></tr>');
    });
    document.getElementById('list-body').innerHTML = has.length ? html.join('') : '';
    document.getElementById('list-table').hidden = !has.length;
    var jump = document.getElementById('list-jump'), old = jump.value;
    jump.innerHTML = '<option value="">Latest</option>' + hours.map(function (x, n) { return '<option value="' + n + '">' + esc(x[1]) + '</option>'; }).join('');
    jump.value = old; if (jump.selectedIndex < 0) jump.value = '';
    document.getElementById('list-tools').hidden = !has.length;
    document.getElementById('list-empty').textContent = has.length ? '' : !listGot ? 'Loading…' :
        'No values in the last 24 hours.' + (l.last ? ' The last one was ' + listValue(def, l.last.v)[0] + ' on ' + day(l.last.t) + ' at ' + at(l.last.t) + '.' : ' This sensor has not reported any yet.');
}

function openList() {
    var id = location.hash.slice(1), def = LISTS.filter(function (x) { return x.id === id; })[0] || LISTS[0];
    var room = LIST_ROOMS.filter(function (x) { return x.id === def.room; })[0], title = (def.long || def.name) + ' · ' + room.name;
    listDef = def;
    document.title = title + ' · Barış Berk Zorba';
    document.getElementById('list-title').textContent = title;
    var back = document.getElementById('list-back');
    back.href = '/live/#' + room.id; back.textContent = '← ' + room.name;
    function chips(items) {
        return items.map(function (x) { return '<a href="#' + x[0] + '"' + (x[2] ? ' aria-current="page"' : '') + '>' + esc(x[1]) + '</a>'; }).join('');
    }
    document.getElementById('list-rooms').innerHTML = chips(LIST_ROOMS.map(function (x) {
        return [LISTS.filter(function (y) { return y.room === x.id; })[0].id, x.name, x === room];
    }));
    listChips = function () {
        document.getElementById('list-sensors').innerHTML = chips(LISTS.filter(function (x) { return x.room === def.room && (!x.gas || x === def || gasReady(x.room)); })
            .map(function (x) { return [x.id, x.name, x === def]; }));
    };
    listChips();
    document.getElementById('list-jump').value = '';
    renderList();
}

function startList() {
    keepS = Infinity;
    loadStore();
    openList();
    window.addEventListener('hashchange', function () { openList(); window.scrollTo(0, 0); });
    document.getElementById('list-jump').addEventListener('change', function () {
        var tr = this.value === '' ? document.getElementById('list-title') : document.getElementById('h' + this.value);
        if (tr) tr.scrollIntoView({ block: 'start' });
    });
    var client, timer = null;
    function soon() { if (!timer) timer = setTimeout(function () { timer = null; renderList(); }, 150); }
    try { client = mqtt.connect(BROKER, { clean: true, reconnectPeriod: 2000, connectTimeout: 8000, keepalive: 30 }); }
    catch (err) { warn('mqtt', err && err.message); listGot = true; renderList(); return; }
    client.on('connect', function () {
        client.subscribe([PREFIX + '/state', PREFIX + '/history/+', PREFIX + '/rover/history', PREFIX + '/bathroom/state', PREFIX + '/bathroom/history']);
        // the retained messages come at once: what is missing after that does not exist
        setTimeout(function () { listGot = true; renderList(); }, 4000);
    });
    client.on('error', function () { if (!listGot) document.getElementById('list-empty').textContent = 'Cannot reach the broker.'; });
    client.on('message', function (topic, payload, packet) {
        try {
            if (payload.length > MAX_PAYLOAD) { warn('payload', 'too large on ' + topic); return; }
            if (!payload.length) return;
            var msg = JSON.parse(payload.toString()), kept = !!(packet && packet.retain);
            if (topic === PREFIX + '/bathroom/state') { var n = cleanBath(msg); if (n) addBathPoint(n, kept); }
            else if (topic === PREFIX + '/bathroom/history') setBathHistory(msg);
            else if (topic === PREFIX + '/rover/history') setRoverHistory(msg, true);
            else if (topic === PREFIX + '/state') {
                var st = cleanState(msg), ts = st ? stamp(st, kept) : null, lr = st && st.living_room;
                if (ts !== null) addPoint(ts, envValues(st.env, lr && lr.online ? lr.lux : null, lr && lr.online ? lr.moisture : null));
            } else { setHistory(msg); setRoverHistory(msg); }
            soon();
        } catch (err) { warn('message', err && err.message); }
    });
    setInterval(renderList, 30000);
}

/* ---------- start ---------- */

// Redraw the charts at most once per burst: the broker delivers ~12 retained
// history messages back to back on connect
var drawTimer = null;
function drawSoon() {
    if (drawTimer) return;
    drawTimer = setTimeout(function () { drawTimer = null; drawCharts(); }, 60);
}

function start() {
    // Connect first: the WSS/TLS handshake runs while the page below is built
    var client;
    try { client = mqtt.connect(BROKER, { clean: true, reconnectPeriod: 2000, connectTimeout: 8000, keepalive: 30 }); }
    catch (err) { client = { on: function () { }, subscribe: function () { } }; brokerErr = true; warn('mqtt', err && err.message); }

    initTabs();
    initMesh();
    renderRoverCharts();
    loadStore();
    cachedView = loadLast();
    render(cachedView ? cachedView.s : {});   // last known readings at once, marked "cached"
    applyBath(true);
    applyStudy(true);
    buildCharts();
    drawCharts();
    showStatus();

    client.on('connect', function () {
        brokerErr = false;
        document.getElementById('status').textContent = cachedView ? document.getElementById('status').textContent : 'Connected, waiting for data…';
        brokerUp = true; renderMesh();
        // the hub's state and status first, so they are not queued behind the history parts
        client.subscribe([PREFIX + '/state', PREFIX + '/status']);
        client.subscribe([PREFIX + '/history', PREFIX + '/history/+',
                          PREFIX + '/rover/state', PREFIX + '/rover/history', PREFIX + '/rover/ros',
                          PREFIX + '/living_room/state', PREFIX + '/living_room/status',
                          PREFIX + '/bathroom/state', PREFIX + '/bathroom/status', PREFIX + '/bathroom/history',
                          PREFIX + '/study_room/state', PREFIX + '/study_room/status']);
    });
    client.on('message', function (topic, payload, packet) {
        if (topic === PREFIX + '/living_room/status') {
            if (payload.length <= 32) nodeStatus = cleanNodeStatus(payload); else warn('living_room/status', 'too long');
            applyLiving(false);
        } else if (topic === PREFIX + '/bathroom/status') {
            if (payload.length <= 32) {
                var bs = String(payload).trim();
                if (bs === 'online' || bs === 'offline') bathStatus = bs; else warn('bathroom/status', bs.slice(0, 20));
            } else warn('bathroom/status', 'too long');
            applyBath(false);
        } else if (topic === PREFIX + '/study_room/status') {
            var ss = payload.length <= 32 ? String(payload).trim() : '';
            if (ss === 'online' || ss === 'offline') studyStatus = ss; else warn('study_room/status', ss.slice(0, 20));
            applyStudy(false);
        } else if (topic === PREFIX + '/status') {
            // After a restart the broker can deliver the old connection's last
            // will ("offline") after the new "online". Readings from the last
            // OFFLINE_S (90 s) prove the hub is up, so they outrank that message.
            hubOnline = String(payload) === 'online' || (lastMsg > 0 && Date.now() - lastMsg < OFFLINE_S * 1000);
        } else {
            try {
                if (payload.length > MAX_PAYLOAD) { warn('payload', 'too large on ' + topic); return; }
                if (!payload.length) return;   // a deleted retained message
                var msg = JSON.parse(payload.toString());
                if (topic === PREFIX + '/rover/ros') {
                    var ros = cleanRos(msg);
                    if (ros) directRos = ros; else warn('ros', 'invalid payload');
                    renderRos();
                } else if (topic === PREFIX + '/living_room/state') {
                    var nd = cleanNode(msg);
                    if (nd) { nd.rx = Date.now(); nodeLiving = nd; } else warn('living_room/state', 'invalid payload');
                    applyLiving(false);
                } else if (topic === PREFIX + '/bathroom/state') {
                    var nb = cleanBath(msg);
                    if (nb) { nb.rx = packet && packet.retain ? null : Date.now(); nodeBath = nb; addBathPoint(nb, packet && packet.retain); } else warn('bathroom/state', 'invalid payload');
                    applyBath(false);
                } else if (topic === PREFIX + '/study_room/state') {
                    var ny = cleanStudy(msg);
                    if (ny) { ny.rx = packet && packet.retain ? null : Date.now(); nodeStudy = ny; } else warn('study_room/state', 'invalid payload');
                    applyStudy(false);
                } else if (topic === PREFIX + '/bathroom/history') {
                    setBathHistory(msg);
                } else if (topic === PREFIX + '/rover/state') {
                    directRover = cleanRover(msg) || directRover;
                    renderRover(); showStatus();
                } else if (topic === PREFIX + '/rover/history') {
                    setRoverHistory(msg, true);
                    renderRoverCharts();
                } else if (topic === PREFIX + '/history' || topic.indexOf(PREFIX + '/history/') === 0) {
                    setHistory(msg);
                    if (msg.gas_kohm) renderEnv();
                    setRoverHistory(msg);
                    renderRoverCharts();
                    prune(); drawSoon(); showStatus();
                    return;
                } else {
                    msg = cleanState(msg);
                    if (!msg) { warn('state', 'not an object'); return; }
                    cachedView = null;
                    saveLast(msg);
                    render(msg);
                    var ts = stamp(msg, packet && packet.retain);
                    if (ts !== null) addPoint(ts, latest);
                    lastMsg = ts !== null ? (ts - skew) * 1000 : Date.now();
                    if (Date.now() - lastMsg < OFFLINE_S * 1000) hubOnline = true;
                }
                prune();
                drawCharts();
            } catch (err) {
                warn('message', err && err.message);
            }
        }
        showStatus();
    });
    client.on('close', function () { brokerUp = false; renderMesh(); });
    client.on('error', function () {
        brokerErr = true;
        if (!cachedView) document.getElementById('status').textContent = 'Cannot reach the broker.';
    });
    setInterval(showStatus, 1000);
    setInterval(function () { prune(); drawCharts(); renderRover(); renderRoverCharts(); saveStore(); }, 60000);
    document.addEventListener('visibilitychange', function () { if (document.hidden) saveStore(); });
    window.addEventListener('pagehide', saveStore);
}

// In a browser: run. Under Node (tests/live.test.js): export the pure functions.
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { PLANTS: PLANTS, NB: NB, NP: NP, NV: NV, ROW_GAS: ROW_GAS, gasSeen: gasSeen, gasReady: gasReady, gasStats: gasStats, gasIndex: gasIndex, vocTile: vocTile, GAP: GAP, moist: moist, plantLevel: plantLevel,
        plantTiles: plantTiles, cleanState: cleanState, cleanNode: cleanNode, cleanNodeStatus: cleanNodeStatus, pickLiving: pickLiving, SERIES: SERIES, level: level, fmtVal: fmtVal, cleanStudy: cleanStudy, studyTiles: studyTiles, watchTiles: watchTiles, cleanBath: cleanBath, gasTile: gasTile, pickBath: pickBath, bathTiles: bathTiles, NODE_STALE_S: NODE_STALE_S, envValues: envValues, storedPoints: storedPoints,
        parseHistory: parseHistory, saveLast: saveLast, loadLast: loadLast, plantSeries: plantSeries, valuesAt: valuesAt, moistSummary: moistSummary,
        marker: marker, esc: esc, cleanRos: cleanRos, rosStatus: rosStatus, rosTiles: rosTiles, agoText: agoText, ROS_STALE_S: ROS_STALE_S, signalTile: signalTile, isRover: isRover, roverGroups: roverGroups, cleanRover: cleanRover, statusRuns: statusRuns, setRoverHistory: setRoverHistory,
        statusStrip: statusStrip, getRoverHist: function () { return roverHist; }, unhealthyNames: unhealthyNames, plantBands: plantBands, fitBand: fitBand, yDomain: yDomain, stamp: stamp, setHistory: setHistory, sortedRows: sortedRows, setBathHistory: setBathHistory, addBathPoint: addBathPoint, bathRows: bathRows, addPoint: addPoint, LISTS: LISTS, listRows: listRows, listRuns: listRuns, listValue: listValue, TABS: TABS,
        getSkew: function () { return skew; }, setSkew: function (v) { skew = v; },
        MESH_NODES: MESH_NODES, MESH_LINKS: MESH_LINKS, meshLayout: meshLayout, meshPoint: meshPoint, meshModel: meshModel,
        m7Status: m7Status, healthTile: healthTile, EXPECTED_BENCH_FAILS: EXPECTED_BENCH_FAILS, ROOMS: ROOMS, roomName: roomName, meshRooms: meshRooms, roomText: roomText, meshWalls: meshWalls };
} else if (document.getElementById('list-table')) {
    startList();
} else {
    start();
}
