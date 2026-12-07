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
    { key: 'co2_ppm', name: 'CO₂ level', unit: 'ppm', dec: 0, minSpan: 150,
      good: [0, 800], fair: [0, 1200], empty: [400, 1000], bandText: 'fresh air below 800 ppm',
      labels: ['', '', 'Fresh', 'Stuffy', 'Ventilate'] },
    // Living room light: the chart has no comfort band; the tile rates it for house plants (see LIGHT_LEVELS)
    { key: 'lux', name: 'Light (living room)', unit: 'lx', dec: 0, minSpan: 20, plain: true,
      empty: [0, 100], bandText: 'living room light' },
    // Living room soil moisture (first HW390 sensor); same ratings as MOIST_LEVELS
    { key: 'soil', name: 'Soil moisture (living room)', unit: '%', dec: 0, minSpan: 10,
      good: [30, 60], fair: [30, 100], empty: [0, 100], bandText: 'OK for most house plants 30–60 %',
      labels: ['Dry', 'Dry', 'OK', 'Wet', 'Wet'] }
];
var NS = SERIES.length;

// Plant-friendly ratings for the living-room tiles: [upper bound (exclusive), word, level].
var LIGHT_LEVELS = [[50, 'Dark', 'poor'], [500, 'Dim', 'fair'], [2000, 'Moderate', 'good'],
                    [10000, 'Bright', 'good'], [Infinity, 'Very bright', 'fair']];
var MOIST_LEVELS = [[30, 'Dry', 'poor'], [60, 'OK', 'good'], [Infinity, 'Wet', 'fair']];
function rate(table, v) {
    for (var i = 0; i < table.length; i++) if (v < table[i][0]) return table[i];
    return table[table.length - 1];
}
var MAX_SOIL = 8;

var DAY = 86400;          // chart window, seconds
var BUCKET = 60;          // one stored point per minute
// Break the line only where there were no readings at all: longer than one
// empty 5-minute history slot (the hub was unplugged or had no sensor).
var GAP = 7 * 60;
var OFFLINE_S = 90;        // hub publishes every 60 s: offline/stale after 90 s without a message
var STORE_KEY = 'livelab.history.v1';

var hubOnline = null, lastMsg = 0, latest = SERIES.map(function () { return null; }), living = { online: false, age_s: null }, fresh = { env: false, living: false };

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
var PLAUSIBLE = [[-40, 125], [0, 100], [300, 1100], [0, 40000], [0, 100000], [0, 100]];  // same order as SERIES

function warn(what, detail) { console.warn('[live] rejected ' + what, detail === undefined ? '' : detail); }

function ranged(v, lo, hi) { v = num(v); return v !== null && v >= lo && v <= hi ? v : null; }

function text(s, max) {
    return typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : '';
}

function isObj(o) { return o !== null && typeof o === 'object' && !Array.isArray(o); }

// Returns a new object with only the known, valid fields of a state message
function cleanState(m) {
    if (!isObj(m)) return null;
    var out = { ts: num(m.ts) };
    if (isObj(m.env)) {
        out.env = {
            ok: m.env.ok === false ? false : undefined,
            co2_ok: m.env.co2_ok === false ? false : undefined,
            temp_c: m.env.temp_c, humidity: m.env.humidity,
            pressure_hpa: m.env.pressure_hpa, co2_ppm: m.env.co2_ppm
        };
    }
    if (isObj(m.living_room)) {
        var lr = m.living_room;
        if (typeof lr.online !== 'boolean') warn('living_room.online', lr.online);
        out.living_room = {
            online: lr.online === true, lux: ranged(lr.lux, 0, 100000), age_s: ranged(lr.age_s, 0, 1e7)
        };
        // soil moisture percent per sensor; 0..100, anything else (-1, 255) = no reading
        out.living_room.moisture = Array.isArray(lr.moisture)
            ? lr.moisture.slice(0, MAX_SOIL).map(function (x) { return ranged(x, 0, 100); }) : [];
        if (lr.lux !== undefined && lr.lux !== null && out.living_room.lux === null) warn('living_room.lux', lr.lux);
        if (lr.age_s !== undefined && lr.age_s !== null && out.living_room.age_s === null) warn('living_room.age_s', lr.age_s);
    }
    if (isObj(m.hub)) {
        var h = m.hub;
        out.hub = {
            chip_temp_c: ranged(h.chip_temp_c, -60, 200), cpu_load_pct: ranged(h.cpu_load_pct, 0, 100),
            rssi: ranged(h.rssi, -150, 0), uptime_s: ranged(h.uptime_s, 0, 1e10)
        };
    }
    if (isObj(m.nodes) && Array.isArray(m.nodes.nodes)) {
        out.nodes = { nodes: m.nodes.nodes.slice(0, 16).filter(isObj).map(function (n) {
            return {
                model: text(n.model, 64), online: n.online === true,
                sensors: (Array.isArray(n.sensors) ? n.sensors.slice(0, 32) : []).filter(isObj)
                    .map(function (x) { return { name: text(x.name, 48), unit: text(x.unit, 16), value: ranged(x.value, -1e9, 1e9) }; })
                    .filter(function (x) { return x.value !== null; })
            };
        }) };
    }
    return out;
}

function duration(s) {
    if (s < 3600) return Math.floor(s / 60) + ' min';
    if (s < 86400) return Math.floor(s / 3600) + ' h ' + Math.floor(s % 3600 / 60) + ' min';
    return Math.floor(s / 86400) + ' d ' + Math.floor(s % 86400 / 3600) + ' h';
}

function fmtVal(i, v) { return v === null ? 'N/A' : fixed(v, SERIES[i].dec) + ' ' + SERIES[i].unit; }

// 'good' | 'fair' | 'poor' and a word for the tile, or null if no value
function level(i, v) {
    var s = SERIES[i];
    if (v === null || s.plain) return null;
    if (v < s.fair[0]) return ['poor', s.labels[0]];
    if (v < s.good[0]) return ['fair', s.labels[1]];
    if (v <= s.good[1]) return ['good', s.labels[2]];
    if (v <= s.fair[1]) return ['fair', s.labels[3]];
    return ['poor', s.labels[4]];
}

// Room values from a state or history object; null where not available.
// env.ok=false means the BME688 is missing; co2_ppm missing, null, <= 0 or
// co2_ok=false means no CO₂ reading.
function envValues(e, lux, soil) {
    e = e || {};
    var P = PLAUSIBLE, bme = e.ok !== false, co2 = ranged(e.co2_ppm, P[3][0], P[3][1]);
    return [bme ? ranged(e.temp_c, P[0][0], P[0][1]) : null, bme ? ranged(e.humidity, P[1][0], P[1][1]) : null,
            bme ? ranged(e.pressure_hpa, P[2][0], P[2][1]) : null, e.co2_ok === false || !(co2 > 0) ? null : co2,
            ranged(lux, P[4][0], P[4][1]), ranged(soil, P[5][0], P[5][1])];
}

/* ---------- 24 h history (per browser, plus the hub's history topic) ---------- */

// points: what this browser received live, one per minute (saved in
// localStorage). hist: the hub's 5-minute averages from <prefix>/history
// (not saved; the broker keeps the latest copy). The charts use the live
// points where this browser has them and the hub's averages everywhere else,
// so time the page was closed is filled in.
var points = {}, hist = {}, histStep = 300, rows = null;  // slot start (s) -> [v0..v3]

function prune() {
    var cut = Date.now() / 1000 - DAY - histStep;
    for (var k in points) if (+k < cut) delete points[k];
    for (var h in hist) if (+h < cut) delete hist[h];
    rows = null;
}

function liveRows() {
    return Object.keys(points).map(Number).sort(function (a, b) { return a - b; })
        .map(function (k) { return [k].concat(points[k]); });
}

// true if a live point (sorted keys) lies in [from, to)
function hasLive(keys, from, to) {
    var lo = 0, hi = keys.length;
    while (lo < hi) { var m = (lo + hi) >> 1; if (keys[m] < from) lo = m + 1; else hi = m; }
    return lo < keys.length && keys[lo] < to;
}

function sortedRows() {
    if (!rows) {
        var live = liveRows(), keys = live.map(function (r) { return r[0]; });
        rows = live;
        for (var h in hist) {
            var b = +h;
            // an average over [b, b + step) is plotted at the middle of its slot
            if (!hasLive(keys, b, b + histStep)) rows.push([b + histStep / 2].concat(hist[h]));
        }
        rows.sort(function (a, b) { return a[0] - b[0]; });
    }
    return rows;
}

function addPoint(ts, vals) {
    if (!vals.some(function (v) { return v !== null; })) return;
    points[Math.floor(ts / BUCKET) * BUCKET] = vals;
    rows = null;
}

function loadStore() {
    try {
        var o = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
        if (o && o.v === 1) o.p.forEach(function (r) { points[r[0]] = r.slice(1, 1 + NS).concat([null, null, null, null, null]).slice(0, NS).map(function (v) { return num(v); }); });
    } catch (err) { /* private mode or corrupt: start empty */ }
    prune();
}

function saveStore() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, p: liveRows() })); } catch (err) { }
}

// Time of a state message: the hub's own clock if it sends one (Unix
// seconds in "ts"), else the arrival time. A retained message without
// "ts" may be hours old, so it is shown but not charted.
function stamp(state, retained) {
    var ts = num(state.ts) || 0;
    if (ts > 1e12) ts /= 1000;
    if (ts > 1.6e9 && ts < Date.now() / 1000 + 600) return ts;
    return retained ? null : Date.now() / 1000;
}

// <prefix>/history: {"step":300,"end":<unix s>,"temp_c":[..],"humidity":[..],
// "pressure_hpa":[..],"co2_ppm":[..]}, oldest first; each value is the
// average of one step-long slot, the newest slot starting at "end"; null
// where the hub took no reading. Each message replaces the previous one.
function setHistory(h) {
    if (!isObj(h)) { warn('history', 'not an object'); return; }
    var step = num(h.step), end = num(h.end);
    if (!(step >= 1 && step <= 86400) || !(end > 1.6e9 && end < 4e9)) { warn('history', 'bad step/end'); return; }
    var next = {};
    SERIES.forEach(function (s, i) {
        var col = Array.isArray(h[s.key]) ? h[s.key].slice(-1000) : [];
        col.forEach(function (v, j) {
            var b = end - (col.length - 1 - j) * step;
            var o = {}; o[s.key] = v; if (i < 3) o.ok = true;
            var val = i === 4 ? envValues({}, v)[i] : i === 5 ? envValues({}, null, v)[i] : envValues(o)[i];
            if (val === null) { if (v !== null) warn('history ' + s.key, v); return; }
            (next[b] || (next[b] = SERIES.map(function () { return null; })))[i] = val;
        });
    });
    hist = next; histStep = step;
    prune();
}

/* ---------- tiles ---------- */

function tiles(items) {
    return items.map(function (t) {
        return '<div class="' + (t[2] || (t[1] === 'N/A' ? 'na' : '')) + '"><div class="live-k">' + esc(t[0]) +
            '</div><div class="live-v">' + esc(t[1]) + '</div>' +
            (t[3] !== undefined ? '<div class="live-lvl">' + esc(t[3]) + '</div>' : '') + '</div>';
    }).join('');
}

function renderEnv() {
    document.getElementById('env').innerHTML = tiles(SERIES.slice(0, 4).map(function (s, i) {
        var v = latest[i], lv = level(i, v);
        return [s.name, fmtVal(i, v), lv ? 'lvl-' + lv[0] : 'na', lv ? lv[1] : 'not available'];
    }));
}

function render(state) {
    var h = state.hub || {};
    var lr = state.living_room;
    living = lr ? { online: lr.online, age_s: lr.age_s } : { online: false, age_s: null };
    latest = envValues(state.env, lr && lr.online ? lr.lux : null,
                      lr && lr.online && lr.moisture && lr.moisture.length ? lr.moisture[0] : null);
    renderEnv();
    var rows = [];
    var lx = latest[4], lt = lx === null ? null : rate(LIGHT_LEVELS, lx);
    rows.push(['Light', lx === null ? 'N/A' : fmtVal(4, lx), lt ? 'lvl-' + lt[2] : 'na', lt ? lt[1] : 'not available']);
    var soil = lr && lr.online && lr.moisture ? lr.moisture : [];
    if (!soil.length) soil = [null];
    soil.forEach(function (m, i) {
        var mt = m === null ? null : rate(MOIST_LEVELS, m);
        rows.push([soil.length > 1 ? 'Soil moisture ' + (i + 1) : 'Soil moisture', m === null ? 'N/A' : fixed(m, 0) + ' %',
                   mt ? 'lvl-' + mt[2] : 'na', mt ? mt[1] : 'not available']);
    });
    document.getElementById('living').innerHTML = tiles(rows);
    fresh.env = !!(state.env && state.env.ok !== false);
    fresh.living = !!(lr && lr.online);
    document.getElementById('hub').innerHTML = tiles([
        ['Chip temperature', num(h.chip_temp_c) === null ? 'N/A' : fixed(h.chip_temp_c, 1) + ' °C'],
        ['CPU load', num(h.cpu_load_pct) === null ? 'N/A' : fixed(h.cpu_load_pct, 1) + ' %'],
        ['Wi-Fi signal', num(h.rssi) === null ? 'N/A' : h.rssi + ' dBm'],
        ['Uptime', num(h.uptime_s) === null ? 'N/A' : duration(h.uptime_s)]
    ]);
    var nodes = (state.nodes && state.nodes.nodes) || [];
    document.getElementById('nodes').innerHTML = nodes.map(function (n) {
        return '<section class="live-card' + (n.online ? '' : ' stale') + '"><h3>🖥️ ' + esc(n.model) +
            (n.online ? '' : ' <small>(offline)</small>') + '</h3><div class="live-grid">' +
            tiles(n.sensors.map(function (s) {
                var v = Math.abs(s.value) >= 100 || Number.isInteger(s.value) ? fixed(s.value, 0) : fixed(s.value, 1);
                return [s.name, v + (s.unit ? ' ' + s.unit : '')];
            })) + '</div></section>';
    }).join('');
}

/* ---------- charts (plain SVG, one per room value) ---------- */

var charts = [];
var fmtTime = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
var fmtDay = new Intl.DateTimeFormat('en-GB', { weekday: 'short' });

function niceStep(raw) {
    var p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

function buildCharts() {
    var box = document.getElementById('charts');
    box.innerHTML = SERIES.map(function (s, i) {
        return '<section class="live-card chart-card">' +
            '<div class="chart-head"><h3>' + esc(s.name) + '</h3><div class="chart-now na" id="now' + i + '">N/A</div></div>' +
            '<p class="chart-meta" id="meta' + i + '">&nbsp;</p>' +
            '<div class="chart" id="chart' + i + '" tabindex="0" role="img" aria-label="' + esc(s.name) + ', last 24 hours">' +
            '<svg aria-hidden="true"></svg><div class="chart-tip" hidden></div></div></section>';
    }).join('');
    SERIES.forEach(function (s, i) {
        var el = document.getElementById('chart' + i);
        var c = { i: i, el: el, svg: el.querySelector('svg'), tip: el.querySelector('.chart-tip'),
                  data: [], active: null, x: null, y: null };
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

function draw(c) {
    var s = SERIES[c.i], W = c.el.clientWidth, H = c.el.clientHeight;
    if (!W || !H) return;
    var now = Date.now() / 1000, x0 = now - DAY;
    var L = 40, R = 8, T = 8, B = 22, pw = W - L - R, ph = H - T - B;
    c.data = sortedRows().filter(function (r) { return r[0] >= x0 && r[c.i + 1] !== null; })
        .map(function (r) { return [r[0], r[c.i + 1]]; });

    // Header: current value with its level, and 24 h min/max
    var nowEl = document.getElementById('now' + c.i), lv = level(c.i, latest[c.i]);
    nowEl.textContent = fmtVal(c.i, latest[c.i]);
    nowEl.className = 'chart-now ' + (lv ? 'lvl-' + lv[0] : (s.plain && latest[c.i] !== null ? '' : 'na'));
    var meta = s.bandText;
    if (c.data.length) {
        var vs = c.data.map(function (d) { return d[1]; });
        meta = 'min ' + fixed(Math.min.apply(null, vs), s.dec) + ' · max ' + fixed(Math.max.apply(null, vs), s.dec) +
            ' ' + s.unit + ' · ' + s.bandText;
    }
    document.getElementById('meta' + c.i).textContent = meta;

    // Y domain from the data, padded, with a minimum span so noise stays flat
    var lo, hi;
    if (c.data.length) {
        lo = Math.min.apply(null, vs); hi = Math.max.apply(null, vs);
    } else {
        lo = s.empty[0]; hi = s.empty[1];
    }
    if (hi - lo < s.minSpan) { var mid = (hi + lo) / 2; lo = mid - s.minSpan / 2; hi = mid + s.minSpan / 2; }
    var st = +niceStep((hi - lo) / 3).toPrecision(3);
    lo = Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st;
    if (s.key === 'co2_ppm' || s.key === 'humidity') lo = Math.max(0, lo);
    if (s.key === 'lux') lo = 0;
    if (s.key === 'soil') { lo = Math.max(0, lo); hi = Math.min(100, hi); }
    var X = function (t) { return L + (t - x0) / DAY * pw; };
    var Y = function (v) { return T + (1 - (v - lo) / (hi - lo)) * ph; };
    c.x = X; c.y = Y;

    var out = [];
    // comfortable band, clipped to the plot
    var b0 = s.plain ? 0 : Math.max(lo, s.good[0]), b1 = s.plain ? 0 : Math.min(hi, s.good[1]);
    if (b1 > b0) out.push('<rect class="c-band" x="' + L + '" width="' + pw + '" y="' + Y(b1) + '" height="' + (Y(b0) - Y(b1)) + '"/>');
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

    if (c.data.length) {
        // line, broken where readings are missing
        var path = '', prev = null;
        c.data.forEach(function (p) {
            path += (prev === null || p[0] - prev > GAP ? 'M' : 'L') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1);
            prev = p[0];
        });
        out.push('<path class="c-line" d="' + path + '"/>');
        // isolated points (no neighbour within GAP) would be invisible as a path
        c.data.forEach(function (p, j) {
            var a = c.data[j - 1], z = c.data[j + 1];
            if ((!a || p[0] - a[0] > GAP) && (!z || z[0] - p[0] > GAP) && j !== c.data.length - 1)
                out.push('<circle class="c-dot" r="2.5" cx="' + X(p[0]) + '" cy="' + Y(p[1]) + '"/>');
        });
        var last = c.data[c.data.length - 1];
        out.push('<circle class="c-dot" r="4" cx="' + X(last[0]) + '" cy="' + Y(last[1]) + '"/>');
    } else {
        out.push('<text class="c-empty" x="' + (L + pw / 2) + '" y="' + (T + ph / 2 + 4) + '" text-anchor="middle">' +
            (s.key === 'co2_ppm' && latest[3] === null ? 'No CO₂ readings yet' : s.key === 'lux' && latest[4] === null ? 'No light readings yet' : s.key === 'soil' && latest[5] === null ? 'No soil readings yet' : 'Collecting readings…') + '</text>');
    }
    out.push('<g class="c-hover" style="display:none"><line class="c-cross" y1="' + T + '" y2="' + (T + ph) + '"/>' +
        '<circle class="c-dot" r="5"/></g>');
    c.svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    c.svg.innerHTML = out.join('');
    c.el.setAttribute('aria-label', s.name + ', last 24 hours: ' + meta + '. Use the arrow keys to read values.');

    // keep an open readout on the same reading after a redraw
    if (c.active !== null && c.activeTs !== undefined) {
        var k = nearest(c, c.activeTs);
        if (k !== null) show(c, k); else hide(c);
    }
}

function nearest(c, t) {
    var a = c.data, lo = 0, hi = a.length - 1;
    if (!a.length) return null;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (a[m][0] < t) lo = m; else hi = m; }
    return Math.abs(a[lo][0] - t) <= Math.abs(a[hi][0] - t) ? lo : hi;
}

function point(c, ev) {
    if (!c.data.length || !c.x) return;
    var r = c.el.getBoundingClientRect(), W = c.el.clientWidth, L = 40, R = 8;
    var t = Date.now() / 1000 - DAY + (ev.clientX - r.left - L) / (W - L - R) * DAY;
    show(c, nearest(c, t));
}

function show(c, j) {
    var p = c.data[j], s = SERIES[c.i];
    if (!p) return;
    c.active = j; c.activeTs = p[0];
    var x = c.x(p[0]), y = c.y(p[1]);
    var g = c.svg.querySelector('.c-hover');
    g.style.display = '';
    g.querySelector('line').setAttribute('x1', x); g.querySelector('line').setAttribute('x2', x);
    g.querySelector('circle').setAttribute('cx', x); g.querySelector('circle').setAttribute('cy', y);
    c.tip.innerHTML = '';
    var b = document.createElement('b');
    b.textContent = fixed(p[1], s.dec) + ' ' + s.unit;
    c.tip.appendChild(b);
    c.tip.appendChild(document.createTextNode(fmtTime.format(new Date(p[0] * 1000))));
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
    document.getElementById('cards').className = hubOnline === false ? 'stale' : '';
    var live = hubOnline !== false && age !== null && age < OFFLINE_S;
    setBadge('badge-env', live && fresh.env);
    setBadge('badge-living', live && fresh.living);
    setBadge('badge-hub', live);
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

/* ---------- start ---------- */

loadStore();
render({});
buildCharts();
drawCharts();

var client = mqtt.connect(BROKER, { clean: true, reconnectPeriod: 5000 });
client.on('connect', function () {
    document.getElementById('status').textContent = 'Connected, waiting for data…';
    client.subscribe([PREFIX + '/state', PREFIX + '/status', PREFIX + '/history']);
});
client.on('message', function (topic, payload, packet) {
    if (topic === PREFIX + '/status') {
        // After a restart the broker can deliver the old connection's last
        // will ("offline") after the new "online". Readings from the last
        // OFFLINE_S (90 s) prove the hub is up, so they outrank that message.
        hubOnline = String(payload) === 'online' || (lastMsg > 0 && Date.now() - lastMsg < OFFLINE_S * 1000);
    } else {
        try {
            if (payload.length > MAX_PAYLOAD) { warn('payload', 'too large on ' + topic); return; }
            var msg = JSON.parse(payload.toString());
            if (topic === PREFIX + '/history') {
                setHistory(msg);
            } else {
                msg = cleanState(msg);
                if (!msg) { warn('state', 'not an object'); return; }
                render(msg);
                var ts = stamp(msg, packet && packet.retain);
                if (ts !== null) addPoint(ts, latest);
                lastMsg = ts !== null ? ts * 1000 : Date.now();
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
client.on('error', function () {
    document.getElementById('status').textContent = 'Cannot reach the broker.';
});
setInterval(showStatus, 1000);
setInterval(function () { prune(); drawCharts(); saveStore(); }, 60000);
document.addEventListener('visibilitychange', function () { if (document.hidden) saveStore(); });
window.addEventListener('pagehide', saveStore);
