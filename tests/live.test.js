// Tests for the pure functions in static/live.js (no browser, no MQTT).
// Run: node tests/live.test.js
'use strict';
var assert = require('assert');
var path = require('path');
var L = require(path.join(__dirname, '..', 'static', 'live.js'));

var n = 0, failed = 0;
function test(name, fn) {
    n++;
    try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}
var origWarn = console.warn;
function quiet(fn) { console.warn = function () { }; try { return fn(); } finally { console.warn = origWarn; } }

test('PLANTS: 6 plants (English names), S1 Snake Plant is drier than the rest', function () {
    assert.strictEqual(L.NP, 6);
    assert.deepStrictEqual(L.PLANTS.map(function (p) { return p.name; }),
        ['Snake Plant', 'Money Tree', 'Peace Lily', 'Monstera', 'Plant 4', 'Plant 5']);
    assert.deepStrictEqual([L.PLANTS[2].dry, L.PLANTS[2].wet, L.PLANTS[2].dryLvl], [40, 70, 'poor'], 'Peace Lily: moist, dry = red');
    assert.deepStrictEqual([L.PLANTS[3].dry, L.PLANTS[3].wet, L.PLANTS[3].wetLvl], [25, 55, 'poor'], 'Monstera: wet = red');
    [1, 4, 5].forEach(function (i) { assert.deepStrictEqual([L.PLANTS[i].dry, L.PLANTS[i].wet], [30, 60]); });
    assert.ok(L.PLANTS[0].wet < 30 + 10 && L.PLANTS[0].dry < 30, 'snake plant band must be much drier');
    assert.strictEqual(L.PLANTS[0].wetLvl, 'poor', 'too wet is the warning side for the snake plant');
});

test('plantLevel: per-plant rating', function () {
    // snake plant 10..35
    assert.deepStrictEqual(L.plantLevel(0, 5), ['fair', 'Dry']);
    assert.deepStrictEqual(L.plantLevel(0, 10), ['good', 'OK']);
    assert.deepStrictEqual(L.plantLevel(0, 35), ['good', 'OK']);
    assert.deepStrictEqual(L.plantLevel(0, 36), ['poor', 'Wet']);
    assert.deepStrictEqual(L.plantLevel(0, 45), ['poor', 'Wet']);
    // generic 30..60: the same 45 % is fine
    assert.deepStrictEqual(L.plantLevel(1, 45), ['good', 'OK']);
    assert.deepStrictEqual(L.plantLevel(1, 29), ['poor', 'Dry']);
    assert.deepStrictEqual(L.plantLevel(1, 61), ['fair', 'Wet']);
    assert.deepStrictEqual(L.plantLevel(5, 0), ['poor', 'Dry']);
    assert.deepStrictEqual(L.plantLevel(5, 100), ['fair', 'Wet']);
    assert.strictEqual(L.plantLevel(6, 50), null, 'no 7th plant');
});

test('N/A handling: -1, 255, null, undefined, >100, <0, strings, NaN', function () {
    [-1, 255, null, undefined, 101, 100.5, -0.1, '50', NaN, Infinity, {}, []].forEach(function (v) {
        assert.strictEqual(L.moist(v), null, String(v));
        assert.strictEqual(L.plantLevel(0, v), null, String(v));
    });
    assert.strictEqual(L.moist(0), 0);
    assert.strictEqual(L.moist(100), 100);
});

test('cleanState: moisture sanitised and cut to 6 entries', function () {
    var st = quiet(function () {
        return L.cleanState({ living_room: { online: true, lux: 12, age_s: 3, moisture: [22, -1, 255, null, 101, 40, 50, 60] } });
    });
    assert.deepStrictEqual(st.living_room.moisture, [22, null, null, null, null, 40]);
    var bad = quiet(function () { return L.cleanState({ living_room: { online: true, moisture: 'x' } }); });
    assert.deepStrictEqual(bad.living_room.moisture, []);
});

test('plantTiles: one tile per entry sent, N/A for missing, named, rated by own range', function () {
    var t = L.plantTiles([22, null, 70]);
    assert.strictEqual(t.length, 3);
    assert.deepStrictEqual(t[0].slice(0, 3), ['Snake Plant', '22 %', 'lvl-good']);
    assert.ok(/^OK · 10–35 %$/.test(t[0][3]), t[0][3]);
    assert.deepStrictEqual(t[1].slice(0, 3), ['Money Tree', 'N/A', 'na']);
    assert.deepStrictEqual(t[2].slice(0, 3), ['Peace Lily', '70 %', 'lvl-good']);
    assert.deepStrictEqual(L.plantTiles([null, null, 39])[2].slice(1, 3), ['39 %', 'lvl-poor'], 'Peace Lily dry = red');
    assert.strictEqual(L.plantTiles([]).length, 1, 'no entries: one N/A tile');
    assert.strictEqual(L.plantTiles(null)[0][1], 'N/A');
    assert.strictEqual(L.plantTiles([1, 2, 3, 4, 5, 6, 7, 8]).length, 6, 'max 6');
    assert.deepStrictEqual(L.plantTiles([45])[0].slice(1, 3), ['45 %', 'lvl-poor'], 'snake plant at 45 % is too wet');
});

test('envValues: 5 room values + 6 plants + gas', function () {
    var v = L.envValues({ temp_c: 21, humidity: 45, pressure_hpa: 950, co2_ppm: 600 }, 120, [22, -1, 50]);
    assert.strictEqual(v.length, L.NV);
    assert.deepStrictEqual(v, [21, 45, 950, 600, 120, 22, null, 50, null, null, null, null]);
    assert.strictEqual(L.envValues({ temp_c: 21, gas_kohm: 59.4 }, null, null)[L.ROW_GAS], 59.4);
    assert.strictEqual(L.envValues({ ok: false, gas_kohm: 59.4 }, null, null)[L.ROW_GAS], null, 'no sensor, no gas');
    assert.strictEqual(L.envValues({ temp_c: 21, gas_kohm: 'x' }, null, null)[L.ROW_GAS], null);
    assert.deepStrictEqual(L.envValues({}, null, null).slice(L.NB), [null, null, null, null, null, null, null]);
});

test('storage: v1 rows migrate with soil -> plant 1, v2 rows load as is', function () {
    var p = L.storedPoints({ v: 1, p: [[1700000000, 21, 45, 950, 600, 120, 18], [1700000060, 21, 45, 950, 600, 120, null], [1700000120, 21]] });
    assert.deepStrictEqual(p[1700000000], [21, 45, 950, 600, 120, 18, null, null, null, null, null, null]);
    assert.strictEqual(p[1700000060][5], null);
    assert.strictEqual(p[1700000120].length, L.NV);
    var q = L.storedPoints({ v: 2, p: [[1700000000, 21, 45, 950, 600, 120, 18, 40, 255, -1, 50, 60]] });
    assert.deepStrictEqual(q[1700000000], [21, 45, 950, 600, 120, 18, 40, null, null, 50, 60, null]);
    q = L.storedPoints({ v: 2, p: [[1700000000, 21, 45, 950, 600, 120, 18, 40, 255, -1, 50, 60, 59.4]] });
    assert.strictEqual(q[1700000000][L.ROW_GAS], 59.4);
    assert.deepStrictEqual(L.storedPoints({ v: 3, p: [[1, 2]] }), {});
    assert.deepStrictEqual(L.storedPoints(null), {});
    assert.deepStrictEqual(L.storedPoints({ v: 2, p: [null, 'x', [null, 1]] }), {});
});

test('history: missing plant keys are fine; soil / soil1..6 / moisture[[..]] accepted', function () {
    var end = 1700003000;
    var h = L.parseHistory({ step: 300, end: end, temp_c: [20, 21] });
    assert.ok(h);
    assert.deepStrictEqual(h.slots[end].slice(L.NB), [null, null, null, null, null, null, null]);
    h = quiet(function () { return L.parseHistory({ step: 300, end: end, soil: [10, 20] }); });
    assert.strictEqual(h.slots[end][L.NB], 20);
    assert.strictEqual(h.slots[end - 300][L.NB], 10);
    h = quiet(function () { return L.parseHistory({ step: 300, end: end, soil1: [11], soil3: [33, -1], soil6: [300] }); });
    assert.strictEqual(h.slots[end - 300][L.NB + 2], 33);
    assert.strictEqual(h.slots[end][L.NB + 2], null, '-1 = no reading');
    assert.strictEqual(h.slots[end][L.NB + 5], null, '300 % rejected');
    assert.strictEqual(h.slots[end][L.NB], 11);
    h = L.parseHistory({ step: 300, end: end, moisture: [[5], null, [25]] });
    assert.strictEqual(h.slots[end][L.NB], 5);
    assert.strictEqual(h.slots[end][L.NB + 1], null);
    assert.strictEqual(h.slots[end][L.NB + 2], 25);
    assert.strictEqual(quiet(function () { return L.parseHistory({ step: 0, end: end }); }), null);
});

test('plantSeries: one line per plant with data in the window, others left out', function () {
    var b = 1700000000, NB = L.NB;
    function row(t, plants) { return [t, 20, 40, 950, 600, 100].concat(plants); }
    var rows = [
        row(b - 100, [99, 99, null, null, null, null]),          // before the window
        row(b, [20, null, null, 50, null, null]),
        row(b + 60, [21, 40, null, null, null, null]),
        row(b + 120, [null, 41, null, 52, null, null])
    ];
    var ms = L.plantSeries(rows, b);
    assert.deepStrictEqual(ms.lines.map(function (l) { return l.k; }), [0, 1, 3]);
    assert.deepStrictEqual(ms.lines[0].pts, [[b, 20], [b + 60, 21]]);
    assert.deepStrictEqual(ms.lines[1].pts, [[b + 60, 40], [b + 120, 41]]);
    assert.deepStrictEqual(ms.lines[2].pts, [[b, 50], [b + 120, 52]]);
    assert.deepStrictEqual(ms.ts, [b, b + 60, b + 120]);
    assert.strictEqual(L.plantSeries([row(b, [null, null, null, null, null, null])], b).lines.length, 0);
    // tooltip values: named plants at one time, N/A (null) when no point within GAP
    var at = L.valuesAt(ms.lines, b + 60);
    assert.deepStrictEqual(at, [{ k: 0, v: 21 }, { k: 1, v: 40 }, { k: 3, v: 50 }]);
    var far = L.valuesAt(ms.lines, b + 120 + L.GAP + 60);
    assert.deepStrictEqual(far.map(function (o) { return o.v; }), [null, null, null]);
    void NB;
});

test('moistSummary: header text and level', function () {
    assert.deepStrictEqual(L.moistSummary([null, null, null, null, null, null]), ['N/A', null]);
    assert.deepStrictEqual(L.moistSummary([20, 45, null, null, null, null]), ['All OK', 'good']);
    assert.deepStrictEqual(L.moistSummary([50, 45, null, null, null, null]), ['1 wet', 'poor']);
    assert.deepStrictEqual(L.moistSummary([20, 10, 75, null, null, null]), ['1 dry · 1 wet', 'poor']);
    assert.deepStrictEqual(L.moistSummary([20, 45, 75, null, null, null]), ['1 wet', 'fair']);
});

test('signalTile: node Bluetooth RSSI as the hub receives it', function () {
    assert.deepStrictEqual(L.signalTile(-60), ['Bluetooth signal', '-60 dBm', 'lvl-good', 'Good']);
    assert.deepStrictEqual(L.signalTile(-78).slice(2), ['lvl-fair', 'Fair']);
    assert.deepStrictEqual(L.signalTile(-92).slice(1, 4), ['-92 dBm', 'lvl-poor', 'Weak']);
    [0, null, undefined, 5, -200, 'x'].forEach(function (v) { assert.deepStrictEqual(L.signalTile(v).slice(1, 3), ['N/A', 'na'], String(v)); });
    var st = quiet(function () { return L.cleanState({ living_room: { online: true, rssi: -81, moisture: [] } }); });
    assert.strictEqual(st.living_room.rssi, -81);
    st = quiet(function () { return L.cleanState({ living_room: { online: true, rssi: 0, moisture: [] } }); });
    assert.strictEqual(st.living_room.rssi, null, '0 = unknown');
});

test('cleanState: hub RAM in use (ram_pct) kept, out of range dropped', function () {
    var st = quiet(function () { return L.cleanState({ hub: { cpu_load_pct: 1.5, ram_pct: 41.2 } }); });
    assert.strictEqual(st.hub.ram_pct, 41.2);
    st = quiet(function () { return L.cleanState({ hub: { ram_pct: 140 } }); });
    assert.strictEqual(st.hub.ram_pct, null);
});

test('names are escaped; markers are plain SVG', function () {
    assert.strictEqual(L.esc('<b>"x"&'), '&lt;b&gt;&quot;x&quot;&amp;');
    ['circle', 'rect', 'polygon', 'polygon', 'polygon', 'polygon'].forEach(function (tag, k) {
        assert.ok(L.marker(k, 10, 10, 4, 'c-mk p' + k).indexOf('<' + tag + ' class="c-mk p' + k + '"') === 0);
    });
});

test('optimal-range bands stay in view, one per distinct plant range', function () {
    assert.deepStrictEqual(L.fitBand(0, 40, [500, 10000]), [0, 625]);
    assert.deepStrictEqual(L.fitBand(20, 24, [21, 25]), [20, 24]);
    assert.deepStrictEqual(L.fitBand(50, 60, [10, 35]), [35 - 25 / 4, 60]);
    assert.deepStrictEqual(L.fitBand(0, 10, undefined), [0, 10]);
    assert.deepStrictEqual(L.plantBands([{ k: 0 }, { k: 1 }, { k: 4 }]), [[10, 35], [30, 60]]);
});

test('lux -1 (hub: light sensor N/A) -> null, no warning, no band colour', function () {
    var warned = 0, w = console.warn; console.warn = function () { warned++; };
    var st; try { st = L.cleanState({ living_room: { online: true, lux: -1, age_s: 3, moisture: [-1, 40] } }); } finally { console.warn = w; }
    assert.strictEqual(warned, 0);
    assert.strictEqual(st.living_room.lux, null);
    var v = L.envValues({}, st.living_room.lux, st.living_room.moisture);
    assert.strictEqual(v[4], null);
    assert.strictEqual(v[6], 40);
});

test('plantSeries: active[k]=false drops a plant (N/A now) even with history', function () {
    var rows = [[1000, null, null, null, null, null, 100, 69, null, null, null, null], [1060, null, null, null, null, null, 100, 69, null, null, null, null]];
    assert.deepStrictEqual(L.plantSeries(rows, 0).lines.map(function (l) { return l.k; }), [0, 1]);
    var act = [false, true, false, false, false, false];
    var r = L.plantSeries(rows, 0, act);
    assert.deepStrictEqual(r.lines.map(function (l) { return l.k; }), [1]);
    assert.deepStrictEqual(r.ts, [1000, 1060]);
});

test('yDomain: axis always contains the data and rounds ticks (outdoor temp, humidity 100, pressure)', function () {
    var S = { temp_c: { key: 'temp_c', minSpan: 2, empty: [18, 27] }, humidity: { key: 'humidity', minSpan: 6, empty: [30, 60] },
              lux: { key: 'lux', minSpan: 20, empty: [0, 100] }, soil: { key: 'soil', multi: true, minSpan: 10, empty: [0, 100] } };
    var cases = [[S.temp_c, [2.2, 3.1], [[21, 25]]], [S.temp_c, [-1.8, 27.4], [[21, 25]]], [S.humidity, [84, 100], [[40, 50]]],
                 [S.humidity, [34.4, 100], [[40, 50]]], [S.lux, [0, 0], [[500, 10000]]], [S.soil, [69], [[30, 60]]], [S.soil, [100, 5], [[10, 35]]]];
    cases.forEach(function (c) {
        var d = L.yDomain(c[0], c[1], c[2]), lo = d[0], hi = d[1], st = d[2];
        assert.ok(lo <= Math.min.apply(null, c[1]) && hi >= Math.max.apply(null, c[1]), JSON.stringify(c) + ' -> ' + d);
        assert.ok(Math.abs(lo / st - Math.round(lo / st)) < 1e-9 && Math.abs(hi / st - Math.round(hi / st)) < 1e-9, 'rounded ticks ' + d);
    });
    assert.ok(L.yDomain(S.humidity, [84, 100], [[40, 50]])[1] <= 100);
});

test('clock: hub time ahead of the browser (browser clock 1 h behind) never plots in the future', function () {
    var real = Date.now, base = 1.797e9 * 1000;
    L.setSkew(0);
    Date.now = function () { return base; };           // browser clock
    try {
        var hubNow = base / 1000 + 3600;               // hub 1 h ahead
        // fresh state message: its ts is "now" and sets the skew
        assert.strictEqual(L.stamp({ ts: hubNow }, false), hubNow);
        assert.strictEqual(L.getSkew(), 3600);
        // retained message with an older ts may only move the clock forward
        L.setSkew(0);
        L.stamp({ ts: hubNow - 20 }, true);
        assert.strictEqual(L.getSkew(), 3580);
        // a retained ts from yesterday does not pull the skew back
        L.stamp({ ts: hubNow - 86000 }, true);
        assert.strictEqual(L.getSkew(), 3580);
        // history whose "end" is ahead of the browser clock: slots never later than hub now
        L.setSkew(0);
        var end = Math.floor(hubNow / 300) * 300, col = []; for (var i = 0; i < 288; i++) col.push(20);
        L.setHistory({ step: 300, end: end, temp_c: col });
        assert.ok(L.getSkew() >= end - base / 1000 - 1);
        var now = base / 1000 + L.getSkew();
        L.sortedRows().forEach(function (r) { assert.ok(r[0] <= now, 'row in the future: ' + (r[0] - now)); });
        assert.ok(L.sortedRows().length > 280, 'history kept, not discarded as future');
    } finally { Date.now = real; L.setSkew(0); }
});

test('Drone/Rover: i.MX node found, M7 values only while the M7 runs, N/A otherwise', function () {
    var st = L.cleanState({ nodes: { nodes: [{ id: 'imx8mp-lpddr4-frdm', model: 'NXP FRDM-IMX8MPLUS', online: true, sensors: [
        { name: 'M7 online', value: 1, unit: '' }, { name: 'M7 data age', value: 0.4, unit: 's' },
        { name: 'CPU temperature', value: 43, unit: '°C' }, { name: 'Wi-Fi RSSI', value: -71, unit: 'dBm' },
        { name: 'GPS fix', value: 3, unit: '' }, { name: 'GPS satellites', value: 9, unit: '' },
        { name: 'Altitude', value: 512.34, unit: 'm' }, { name: 'Roll', value: -1.25, unit: '°' },
        { name: 'Yaw', value: 271.6, unit: '°' }, { name: 'Battery voltage', value: 12.37, unit: 'V' },
        { name: 'Sensors unhealthy', value: 0, unit: 'mask' }, { name: 'Board uptime', value: 31.4, unit: 'min' }] },
        { id: 'other', model: 'Raspberry Pi', online: true, sensors: [] }] } });
    var ns = st.nodes.nodes;
    assert.ok(L.isRover(ns[0])); assert.ok(!L.isRover(ns[1]));
    function tile(g, name) { var x = null; g.forEach(function (gr) { gr[1].forEach(function (t) { if (t[0] === name) x = t; }); }); return x; }
    var g = L.roverGroups(ns[0]);
    assert.strictEqual(g.length, 5);
    assert.strictEqual(tile(g, 'Flight controller (M7)')[1], 'Running');
    assert.strictEqual(tile(g, 'Sensor health')[1], 'All OK');
    assert.strictEqual(tile(g, 'GPS fix')[1], '3D fix');
    assert.strictEqual(tile(g, 'Altitude')[1], '512.3 m');
    assert.strictEqual(tile(g, 'Heading (yaw)')[1], '272 °');
    assert.strictEqual(tile(g, 'Battery voltage')[1], '12.37 V');
    assert.strictEqual(tile(g, 'Pitch')[1], 'N/A');
    assert.strictEqual(tile(g, 'Uptime')[1], '31 min');
    assert.deepStrictEqual(L.unhealthyNames(0x12200000), ['AHRS', 'Battery', 'Pre-arm']);
    ns[0].sensors[10].value = 0x12200000; ns[0].sensors[9].value = 0;
    g = L.roverGroups(ns[0]);
    // all three are bench-expected: grey, not red
    assert.strictEqual(tile(g, 'Sensor health')[1], '3 expected');
    assert.strictEqual(tile(g, 'Sensor health')[2], 'na');
    assert.strictEqual(tile(g, 'Sensor health')[3], 'Expected on the bench: AHRS (no GPS fix), Battery (no monitor wired), Pre-arm (setup incomplete)');
    // one unexpected (Gyro, bit 0) + expected: red "1 check failing" plus the grey note
    ns[0].sensors[10].value = 0x12200001;
    g = L.roverGroups(ns[0]);
    assert.strictEqual(tile(g, 'Sensor health')[1], '1 check failing');
    assert.strictEqual(tile(g, 'Sensor health')[2], 'lvl-poor');
    assert.strictEqual(tile(g, 'Sensor health')[3], 'Gyro');
    assert.ok(/^Expected on the bench: AHRS/.test(tile(g, 'Sensor health')[4]));
    ns[0].sensors[10].value = 0x12200003;
    assert.strictEqual(tile(L.roverGroups(ns[0]), 'Sensor health')[1], '2 checks failing');
    ns[0].sensors[10].value = 0x12200000;
    g = L.roverGroups(ns[0]);
    assert.strictEqual(tile(g, 'Battery voltage')[1], 'N/A');
    assert.strictEqual(tile(g, 'Battery voltage')[3], 'no battery monitor');
    // M7 frozen (as now): flight values N/A with the reason, board values still shown
    ns[0].sensors[0].value = 0; ns[0].sensors[1].value = 1206.1;
    g = L.roverGroups(ns[0]);
    assert.strictEqual(tile(g, 'Flight controller (M7)')[1], 'Not responding');
    assert.strictEqual(tile(g, 'Flight controller (M7)')[3], 'last data 20 min ago');
    assert.strictEqual(tile(g, 'GPS fix')[1], 'N/A');
    assert.strictEqual(tile(g, 'GPS fix')[3], 'no data from the M7');
    assert.strictEqual(tile(g, 'CPU temperature')[1], '43 °C');
    assert.strictEqual(tile(g, 'Wi-Fi signal')[1], '-71 dBm');
    // node offline or absent: everything N/A
    ns[0].online = false;
    assert.ok(L.roverGroups(ns[0]).every(function (gr) { return gr[1].every(function (t) { return t[1] === 'N/A'; }); }));
    assert.ok(L.roverGroups(null).every(function (gr) { return gr[1].every(function (t) { return t[1] === 'N/A'; }); }));
    // names/units from the hub are escaped (tiles() escapes the strings)
    assert.ok(L.esc('<b>').indexOf('<') < 0);
});

test('Drone/Rover 24 h strips: runs from the hub history strings', function () {
    // 6 slots of 300 s ending at 3000: '-', '1', '1', '0', '-', '1'
    var r = L.statusRuns('-110-1', 3000, 300, 0, 4000);
    assert.deepStrictEqual(r, [{ from: 1800, to: 2400, ok: true }, { from: 2400, to: 2700, ok: false },
                               { from: 3000, to: 3300, ok: true }]);
    // clipped to the window
    assert.deepStrictEqual(L.statusRuns('11', 3000, 300, 2800, 3100), [{ from: 2800, to: 3100, ok: true }]);
    assert.deepStrictEqual(L.statusRuns('', 3000, 300, 0, 4000), []);
    // only 0 / 1 / - strings accepted
    L.setRoverHistory({ step: 300, end: 1797173700, m7: '01-', health: '<script>' });
    assert.strictEqual(L.getRoverHist().m7, '01-');
    assert.strictEqual(L.getRoverHist().health, '');
    L.setRoverHistory({ step: 0, end: 5 });
    assert.strictEqual(L.getRoverHist().m7, '01-', 'bad step/end ignored');
});

test('history parts (hub 1.3.18+): one message per series is merged, not replaced', function () {
    var end = Math.floor(Date.now() / 1000 / 300) * 300 - 7200;   // 2 h ago: no live points there
    try {
        L.setSkew(0);
        L.setHistory({ step: 300, end: end, temp_c: [20, 21] });
        L.setHistory({ step: 300, end: end, humidity: [40, 41] });
        var last = L.sortedRows().filter(function (r) { return r[0] > end && r[0] < end + 300; })[0];
        assert.ok(last, 'slot at end');
        assert.strictEqual(last[1], 21); assert.strictEqual(last[2], 41);
    } finally { L.setSkew(0); }
});

test('Drone/Rover direct topic: rover/state cleaned, rover/history wins over the hub copy', function () {
    var n = L.cleanRover({ ts: 1797173700, id: 'imx8mp-lpddr4-frdm', model: 'NXP FRDM-IMX8MPLUS',
        sensors: [{ name: 'M7 online', value: 1, unit: '' }, { name: '<b>x</b>', value: 'bad', unit: '' }] });
    assert.ok(L.isRover(n)); assert.strictEqual(n.ts, 1797173700); assert.strictEqual(n.sensors.length, 1);
    var many = []; for (var i = 0; i < 70; i++) many.push({ name: 'S' + i, value: i, unit: '' });
    assert.strictEqual(L.cleanRover({ ts: 1797173700, id: 'imx8mp', sensors: many }).sensors.length, 64, 'up to 64 values (i.MX sends ~45)');
    assert.strictEqual(L.cleanRover({ ts: 1797173700, id: "imx8mp", sensors: [{ name: "Sensors present", value: 0x1321FC2F, unit: "mask" }] }).sensors[0].value, 0x1321FC2F, "uint32 masks kept");
    assert.strictEqual(L.cleanRover({ id: 'x', sensors: [] }), null, 'no ts: ignored');
    assert.strictEqual(L.cleanRover('x'), null);
    L.setRoverHistory({ step: 300, end: 1797173700, m7: '11' });          // hub part
    L.setRoverHistory({ step: 300, end: 1797173700, health: '10' });      // hub part, merged
    assert.strictEqual(L.getRoverHist().m7, '11'); assert.strictEqual(L.getRoverHist().health, '10');
    L.setRoverHistory({ step: 300, end: 1797173400, m7: '0-', health: '--' }, true);   // the i.MX's own
    L.setRoverHistory({ step: 300, end: 1797173700, m7: '11' });          // hub copy now ignored
    assert.strictEqual(L.getRoverHist().m7, '0-'); assert.strictEqual(L.getRoverHist().end, 1797173400);
});

test('Drone/Rover rover/history: own messages merged by slot time (a restart never wipes the strips)', function () {
    // continues from the previous test: own history end 1797173400, m7 '0-'
    var E = 1797173400;
    L.setRoverHistory({ step: 300, end: E, m7: '1110-0', health: '111111' }, true);   // longer: grows, '-' filled
    assert.strictEqual(L.getRoverHist().m7, '111000');
    L.setRoverHistory({ step: 300, end: E + 600, m7: '-----1', health: '-----1' }, true);  // board restarted: mostly '-'
    assert.strictEqual(L.getRoverHist().end, E + 600);
    assert.strictEqual(L.getRoverHist().m7, '1000-1', 'aligned by slot time, old slots kept');
    assert.strictEqual(L.getRoverHist().health, '1111-1');
    L.setRoverHistory({ step: 300, end: E + 300, m7: '111111' }, true);                 // older end; 0 wins over 1
    assert.strictEqual(L.getRoverHist().end, E + 600);
    assert.strictEqual(L.getRoverHist().m7, '100011');
    assert.strictEqual(L.getRoverHist().health, '1111-1', 'missing key: kept');
    L.setRoverHistory({ step: 300, end: E + 600, m7: '<b>', health: '' }, true);         // invalid: nothing lost
    assert.strictEqual(L.getRoverHist().m7, '100011');
    assert.strictEqual(L.getRoverHist().health, '1111-1');
    L.setRoverHistory({ step: 300, end: E + 600, m7: '11' });                             // hub copy still ignored
    assert.strictEqual(L.getRoverHist().end, E + 600);
});

function meshInput(over) {
    var env = [21.4, 57, 952.3, 1890, null, null, 63, 83, 24, null, null];
    var o = { hubLive: true, brokerUp: true, env: env, age: 12,
        hub: { ram_pct: 94.2, rssi: -58 },
        lr: { online: true, rssi: -87, lux: null, moisture: [null, 63, 83, 24] },
        rover: { online: true, sensors: [{ name: 'M7 online', value: 1 }, { name: 'M7 data age', value: 0.4 },
            { name: 'Sensors unhealthy', value: 0 }, { name: 'Battery voltage', value: 12.37 }, { name: 'Wi-Fi RSSI', value: -71 },
            { name: 'GPS fix', value: 3 }, { name: 'CPU temperature', value: 43 }] },
        roverViaHub: true, roverDirect: true };
    for (var k in over) o[k] = over[k];
    return o;
}
function rowsOf(m, id) { var o = {}; m.nodes[id].rows.forEach(function (r) { o[r[0]] = r[1]; }); return o; }

test('meshModel: all online, readings and link labels', function () {
    var m = L.meshModel(meshInput({}));
    var h = rowsOf(m, 'hub');
    assert.strictEqual(h.Temperature, '21.4 °C'); assert.strictEqual(h['CO₂'], '1890 ppm');
    assert.strictEqual(h['RAM in use'], '94 %'); assert.strictEqual(h['Wi-Fi signal'], '-58 dBm');
    assert.deepStrictEqual(m.nodes.living.rows, [['Money Tree', '63 %'], ['Peace Lily', '83 %'], ['Monstera', '24 %'],
        ['Light', 'N/A'], ['BLE signal', '-87 dBm']]);
    var r = rowsOf(m, 'rover');
    assert.strictEqual(r.M7, 'Running'); assert.strictEqual(r.Health, 'All OK'); assert.strictEqual(r.Battery, '12.37 V');
    assert.strictEqual(r.GPS, '3D fix');
    ['hub', 'living', 'rover', 'm7', 'broker'].forEach(function (id) { assert.strictEqual(m.nodes[id].online, true, id); });
    assert.deepStrictEqual(m.links['hub-living'], { up: true, text: 'BLE · -87 dBm' });
    assert.deepStrictEqual(m.links['rover-hub'], { up: true, text: 'Wi-Fi · -71 dBm' });
    assert.deepStrictEqual(m.links['hub-broker'], { up: true, text: 'MQTT · Wi-Fi -58 dBm' });
    assert.strictEqual(m.links['rover-broker'].up, true);
    assert.strictEqual(m.nodes.hub.sub, 'ESP32-C6 · online');
    assert.ok(/^Home Hub \(.*Bedroom\), online\. Temperature 21\.4 °C/.test(m.nodes.hub.label), m.nodes.hub.label);
    assert.strictEqual(rowsOf(m, 'broker')['Last state'], '12 s ago');
});

test('meshModel: hub offline takes the living room and the hub links down; rover direct only', function () {
    var m = L.meshModel(meshInput({ hubLive: false, roverViaHub: false }));
    assert.strictEqual(m.nodes.hub.online, false); assert.strictEqual(m.nodes.living.online, false);
    assert.strictEqual(m.nodes.rover.online, true, 'still publishes on its own topic');
    assert.strictEqual(m.nodes.broker.online, true);
    assert.deepStrictEqual(m.links['hub-living'], { up: false, text: 'BLE' }, 'no stale RSSI');
    assert.strictEqual(m.links['rover-hub'].up, false); assert.strictEqual(m.links['hub-broker'].up, false);
    assert.strictEqual(m.links['rover-broker'].up, true);
    assert.deepStrictEqual(rowsOf(m, 'living'), { 'Soil moisture': 'N/A', Light: 'N/A', 'BLE signal': 'N/A' });
    assert.strictEqual(m.nodes.hub.sub, 'ESP32-C6 · offline');
});

test('meshModel: empty input = everything offline / N/A, broker not connected', function () {
    var m = L.meshModel({});
    ['hub', 'living', 'rover', 'm7', 'broker'].forEach(function (id) { assert.strictEqual(m.nodes[id].online, false, id); });
    assert.strictEqual(rowsOf(m, 'rover').M7, 'N/A'); assert.strictEqual(rowsOf(m, 'hub').Temperature, 'N/A');
    assert.strictEqual(rowsOf(m, 'broker')['This page'], 'Not connected');
    assert.strictEqual(rowsOf(m, 'broker')['Last state'], 'none yet');
    assert.strictEqual(m.nodes.broker.status, 'not connected');
    // garbage RSSI never reaches a label
    var g = L.meshModel(meshInput({ lr: { online: true, rssi: '<img>' }, hub: { rssi: 5 } }));
    assert.strictEqual(g.links['hub-living'].text, 'BLE'); assert.strictEqual(g.links['hub-broker'].text, 'MQTT');
});

test('meshLayout: every node inside the drawing, every link between known nodes', function () {
    ['wide', 'tall'].forEach(function (kind) {
        var lay = L.meshLayout(kind);
        L.MESH_NODES.forEach(function (n) {
            var p = lay.nodes[n.id];
            assert.ok(p && p[0] - lay.r >= 0 && p[0] + lay.r <= lay.w && p[1] - lay.r >= 0 && p[1] + lay.r <= lay.h, kind + ' ' + n.id);
        });
        L.MESH_LINKS.forEach(function (l) {
            var a = L.meshPoint(lay, l, 0), b = L.meshPoint(lay, l, 1), mid = L.meshPoint(lay, l, lay.at[l.id] || 0.5);
            assert.deepStrictEqual(a, lay.nodes[l.a].slice(0, 2)); assert.deepStrictEqual(b, lay.nodes[l.b].slice(0, 2));
            assert.ok(mid[0] >= 0 && mid[0] <= lay.w && mid[1] >= 0 && mid[1] <= lay.h, kind + ' ' + l.id);
        });
    });
    assert.strictEqual(L.meshLayout('x').w, L.meshLayout('wide').w, 'unknown = wide');
});

test('M7 status: one source for the Drone/Rover tile and the topology (they always agree)', function () {
    function rover(online, m7, age) {
        var sensors = [{ name: 'CPU temperature', value: 43 }];
        if (m7 !== undefined) sensors.push({ name: 'M7 online', value: m7 });
        if (age !== undefined) sensors.push({ name: 'M7 data age', value: age });
        return { online: online, sensors: sensors };
    }
    function fcTile(n) { var x = null; L.roverGroups(n).forEach(function (g) { g[1].forEach(function (t) { if (t[0] === 'Flight controller (M7)') x = t; }); }); return x; }
    [[true, 1, 0.4], [true, 0, 1206], [true, undefined, undefined], [true, 0, -1], [false, 1, 0.4], [false, 0, 3]].forEach(function (c) {
        var n = rover(c[0], c[1], c[2]), st = L.m7Status(n), tile = fcTile(n);
        var m = L.meshModel(meshInput({ rover: n, roverViaHub: c[0], roverDirect: c[0] }));
        var tag = JSON.stringify(c);
        assert.strictEqual(tile[1], st.word, tag);
        assert.strictEqual(m.nodes.m7.online, st.running, tag + ' node');
        assert.strictEqual(m.nodes.m7.online, tile[1] === 'Running', tag + ' tile vs topology');
        assert.strictEqual(m.links['rover-m7'].up, st.running, tag + ' link');
        assert.strictEqual(rowsOf(m, 'm7').State, tile[1], tag + ' card');
        assert.strictEqual(rowsOf(m, 'rover').M7, tile[1], tag + ' rover card');
    });
});

test('topology: M7 not responding -> flight controller node greyed (off), i.MX node stays online', function () {
    var n = { online: true, sensors: [{ name: 'M7 online', value: 0 }, { name: 'M7 data age', value: 1206.1 },
        { name: 'CPU temperature', value: 43 }, { name: 'Wi-Fi RSSI', value: -71 }] };
    var m = L.meshModel(meshInput({ rover: n }));
    assert.strictEqual(m.nodes.rover.online, true, 'Linux side still reports');
    assert.strictEqual(m.nodes.m7.online, false, 'M7 drawn off (grey)');
    assert.strictEqual(m.nodes.m7.status, 'not responding');
    assert.strictEqual(m.nodes.m7.sub, 'M7 · not responding');
    assert.deepStrictEqual(m.links['rover-m7'], { up: false, text: 'RPMsg' });
    assert.strictEqual(rowsOf(m, 'm7')['Last data'], '20 min ago');
    assert.ok(/^Flight controller \(.*Workshop\), not responding\. State Not responding/.test(m.nodes.m7.label), m.nodes.m7.label);
    // node offline (hub copy stale, no own topic): M7 off too, never 'running'
    m = L.meshModel(meshInput({ rover: { online: true, sensors: [{ name: 'M7 online', value: 1 }] }, roverViaHub: false, roverDirect: false }));
    assert.strictEqual(m.nodes.rover.online, false); assert.strictEqual(m.nodes.m7.online, false);
    assert.strictEqual(m.nodes.m7.status, 'offline'); assert.strictEqual(rowsOf(m, 'm7').State, 'N/A');
    // running
    m = L.meshModel(meshInput({}));
    assert.strictEqual(m.nodes.m7.online, true); assert.strictEqual(m.nodes.m7.status, 'running');
    assert.strictEqual(rowsOf(m, 'm7')['Last data'], '0 s old');
});

test('rooms: every room holds its node, drawn in both layouts', function () {
    var names = L.ROOMS.map(function (r) { return r.name; });
    ['Bedroom', 'Living room', 'Study room', 'Bathroom', 'Workshop'].forEach(function (nm) { assert.ok(names.indexOf(nm) >= 0, nm); });
    var rooms = {}; L.meshRooms().forEach(function (r) { rooms[r.name] = r.nodes; });
    assert.deepStrictEqual(rooms.Bathroom, ['bathroom']); assert.deepStrictEqual(rooms['Study room'], ['study']);
    assert.deepStrictEqual(rooms.Bedroom, ['hub']); assert.deepStrictEqual(rooms.Workshop, ['rover', 'm7']);
    assert.strictEqual(L.roomName('study'), 'Study room'); assert.strictEqual(L.roomName(null), 'Internet');
    // every node is in a known room (or outside: the broker)
    L.MESH_NODES.forEach(function (n) { assert.ok(n.room === null || L.ROOMS.some(function (r) { return r.id === n.room; }), n.id); });
    ['wide', 'tall'].forEach(function (kind) {
        var lay = L.meshLayout(kind), b = lay.body, area = 0;
        L.ROOMS.forEach(function (r) {
            var g = lay.rooms[r.id];
            assert.ok(g, kind + ' ' + r.id + ' has a rectangle');
            assert.ok(g[0] >= b[0] && g[1] >= b[1] && g[0] + g[2] <= b[0] + b[2] && g[1] + g[3] <= b[1] + b[3], kind + ' ' + r.id + ' inside the house');
            area += g[2] * g[3];
            var t = L.roomText(g);
            [t.name, t.empty].forEach(function (p) { assert.ok(p[0] > g[0] && p[0] < g[0] + g[2] && p[1] > g[1] && p[1] < g[1] + g[3], kind + ' ' + r.id + ' text inside'); });
            L.ROOMS.forEach(function (o) {   // no two rooms overlap
                var h = lay.rooms[o.id];
                if (o.id === r.id || !h) return;
                assert.ok(g[0] + g[2] <= h[0] || h[0] + h[2] <= g[0] || g[1] + g[3] <= h[1] || h[1] + h[3] <= g[1], kind + ' ' + r.id + '/' + o.id);
            });
        });
        assert.strictEqual(area, b[2] * b[3], kind + ': rooms fill the house');
        // each node sits inside its own room; the broker outside the house
        L.MESH_NODES.forEach(function (n) {
            var p = lay.nodes[n.id];
            if (!n.room) { assert.ok(p[1] + lay.r < b[1] || p[0] - lay.r > b[0] + b[2] || p[0] + lay.r < b[0], kind + ' ' + n.id + ' outside'); return; }
            var g = lay.rooms[n.room];
            assert.ok(p[0] - lay.r > g[0] && p[0] + lay.r < g[0] + g[2] && p[1] - lay.r > g[1] && p[1] + lay.r < g[1] + g[3], kind + ' ' + n.id + ' in ' + n.room);
        });
        // inner walls only (none on the outline)
        L.meshWalls(lay).forEach(function (w) {
            assert.ok(!(w[1] === w[3] && (w[1] === b[1] || w[1] === b[1] + b[3])) && !(w[0] === w[2] && (w[0] === b[0] || w[0] === b[0] + b[2])), kind + ' wall ' + w);
        });
    });
});

var ROS = { source: 'ros2', ts: 1800000000, t: 'x', node_online: true, fc_online: true, mode: 'STABILIZE', armed: false, system_status: 'STANDBY',
    roll_deg: 1.5, pitch_deg: -2.25, yaw_deg: 359.9, battery_v: 12.37, battery_a: 1.42, battery_pct: 80, gps_fix: 3, gps_sats: 9,
    load_pct: 12.3, unhealthy: ['GPS', 'Battery'], statustext: 'PreArm: Compass not healthy', lat: 48.1, lon: 11.5 };

test('cleanRos: valid payload, unknown/position fields dropped', function () {
    var r = L.cleanRos(ROS);
    assert.strictEqual(r.mode, 'STABILIZE'); assert.strictEqual(r.gpsFix, 3); assert.strictEqual(r.yaw, 359.9);
    assert.deepStrictEqual(r.unhealthy, ['GPS', 'Battery']);
    assert.ok(!('lat' in r) && !('lon' in r) && JSON.stringify(r).indexOf('48.1') < 0);
});

test('cleanRos: rejects wrong source / bad ts, accepts the last will, clamps bad values', function () {
    assert.strictEqual(L.cleanRos(null), null); assert.strictEqual(L.cleanRos([]), null);
    assert.strictEqual(L.cleanRos({ source: 'x', ts: 1800000000 }), null);
    assert.strictEqual(L.cleanRos({ source: 'ros2', ts: 5 }), null);
    assert.strictEqual(L.cleanRos({ source: 'ros2', node_online: false }).nodeOnline, false);
    var r = L.cleanRos({ source: 'ros2', ts: 1800000000, roll_deg: 999, battery_pct: 'x', gps_fix: 77, mode: '<img src=x>\u0007' + 'a'.repeat(50),
        unhealthy: 'GPS', statustext: 5, armed: 'yes' });
    assert.deepStrictEqual([r.roll, r.batPct, r.gpsFix, r.armed, r.statustext], [null, null, null, null, null]);
    assert.deepStrictEqual(r.unhealthy, []);
    assert.ok(r.mode.length <= 24 && r.mode.indexOf('\u0007') < 0);
});

test('rosStatus: live / stale after 10 min / offline (rover or node) / none', function () {
    var r = L.cleanRos(ROS), t = ROS.ts;
    assert.deepStrictEqual(L.rosStatus(null, true, t), { state: 'none', age: null });
    assert.strictEqual(L.rosStatus(r, true, t + 30).state, 'live');
    assert.strictEqual(L.rosStatus(r, true, t + L.ROS_STALE_S).state, 'live');
    assert.strictEqual(L.rosStatus(r, true, t + L.ROS_STALE_S + 1).state, 'stale');
    assert.strictEqual(L.rosStatus(r, false, t + 30).state, 'offline');
    assert.strictEqual(L.rosStatus(L.cleanRos({ source: 'ros2', node_online: false }), true, t).state, 'offline');
    assert.strictEqual(L.rosStatus(r, true, t - 100).age, 0, 'no negative age');
});

test('rosTiles: values live, N/A when offline, no lat/lon tile', function () {
    var r = L.cleanRos(ROS), live = L.rosTiles(r, L.rosStatus(r, true, ROS.ts)), by = {};
    live.forEach(function (x) { by[x[0]] = x; });
    assert.deepStrictEqual([by.Mode[1], by.Mode[3], by.Roll[1], by.Yaw[1], by.Battery[1], by.Battery[3], by.GPS[1], by.GPS[3]],
        ['STABILIZE', 'disarmed', '1.5 °', '360 °', '12.37 V', '1.42 A · 80 %', '3D fix', '9 satellites']);
    assert.strictEqual(by['Unhealthy sensors'][1], 'GPS, Battery');
    assert.ok(!live.some(function (x) { return /lat|lon|position/i.test(x[0]); }));
    var off = L.rosTiles(r, L.rosStatus(r, false, ROS.ts));
    off.forEach(function (x) { assert.strictEqual(x[1], 'N/A'); assert.strictEqual(x[2], 'na'); });
    assert.strictEqual(L.rosTiles(null, L.rosStatus(null, true, 0))[0][1], 'N/A');
});

test('agoText', function () {
    assert.deepStrictEqual([L.agoText(2), L.agoText(42), L.agoText(125), L.agoText(7300)], ['just now', '42 s ago', '2 min ago', '2 h 1 min ago']);
});

/* ---------- Wi-Fi plant node (<prefix>/living_room/state + status) ---------- */

test('cleanNode: good payload, -1 = no reading, missing ts', function () {
    var c = L.cleanNode({ ts: 1790000000, fw: '1.4.0', lux: 320.5, moisture: [10, 40, 55, 30, -1, 255], rssi: -61, uptime_s: 99 });
    assert.deepStrictEqual(c, { ts: 1790000000, fw: '1.4.0', lux: 320.5, rssi: -61, uptime_s: 99, moisture: [10, 40, 55, 30, null, null] });
    var d = L.cleanNode({ fw: '1.4.0', lux: -1, moisture: [-1, -1, -1, -1, -1, -1], rssi: -70 });
    assert.strictEqual(d.ts, null); assert.strictEqual(d.lux, null); assert.deepStrictEqual(d.moisture, [null, null, null, null, null, null]);
    assert.strictEqual(L.cleanNode('x'), null); assert.strictEqual(L.cleanNode([1]), null); assert.strictEqual(L.cleanNode(null), null);
});

test('cleanNode: bad fields rejected, oversize arrays and strings cut', function () {
    var c = quiet(function () {
        return L.cleanNode({ ts: 'x', fw: '1.4.0\n<img src=x>' + new Array(50).join('a'), lux: 1e9, rssi: 5, uptime_s: -3,
                             moisture: [101, 'a', 50, 1e9, 20, 30, 40, 50, 60] });
    });
    assert.strictEqual(c.ts, null); assert.strictEqual(c.lux, null); assert.strictEqual(c.rssi, null); assert.strictEqual(c.uptime_s, null);
    assert.strictEqual(c.fw.length, 16); assert.ok(c.fw.indexOf('\n') < 0);
    assert.deepStrictEqual(c.moisture, [null, null, 50, null, 20, 30], 'sliced to NP, bad values -> null');
    assert.deepStrictEqual(quiet(function () { return L.cleanNode({ moisture: 'wet' }).moisture; }), []);
});

test('cleanNodeStatus', function () {
    assert.strictEqual(L.cleanNodeStatus('online'), 'online'); assert.strictEqual(L.cleanNodeStatus(Buffer.from('offline\n')), 'offline');
    assert.strictEqual(quiet(function () { return L.cleanNodeStatus('<b>hi</b>'); }), null);
});

var HUBLR = { online: true, lux: 100, age_s: 4, moisture: [1, 2, 3, 4, 5, 6], rssi: -80 };
function pick(over) {
    var o = { node: { ts: 1790000000, lux: 5, moisture: [50, 50, 50, 50, 50, 50], rssi: -60, rx: 1790000000000 }, status: 'online',
              hub: HUBLR, nowS: 1790000030, nowMs: 1790000030000 };
    for (var k in over) o[k] = over[k];
    return L.pickLiving(o);
}

test('pickLiving: fresh node wins over the hub copy', function () {
    var s = pick({});
    assert.strictEqual(s.src, 'wifi'); assert.strictEqual(s.lr.online, true); assert.strictEqual(s.lr.rssi, -60);
    assert.strictEqual(s.lr.age_s, 30);
    assert.strictEqual(pick({ status: null }).src, 'wifi', 'no status message yet is fine');
});

test('pickLiving: stale / offline / absent -> hub fallback', function () {
    assert.strictEqual(pick({ nowS: 1790000000 + L.NODE_STALE_S + 1 }).src, 'hub', 'ts too old');
    assert.strictEqual(pick({ nowS: 1790000000 + L.NODE_STALE_S - 1 }).src, 'wifi');
    assert.strictEqual(pick({ status: 'offline' }).src, 'hub', 'last will');
    assert.strictEqual(pick({ node: null }).src, 'hub', 'absent (production today)');
    assert.strictEqual(pick({ node: null }).lr, HUBLR);
    assert.strictEqual(pick({ node: null, hub: undefined }).src, 'none');
    assert.strictEqual(pick({ node: null, hub: undefined }).lr, undefined);
    var noTs = { ts: null, moisture: [], rx: 1790000000000 };
    assert.strictEqual(pick({ node: noTs }).src, 'wifi', 'no ts: receive time counts');
    assert.strictEqual(pick({ node: noTs, nowMs: 1790000000000 + (L.NODE_STALE_S + 1) * 1000 }).src, 'hub');
});

test('signalTile: Wi-Fi variant', function () {
    assert.strictEqual(L.signalTile(-60, true)[0], 'Wi-Fi signal');
    assert.deepStrictEqual(L.signalTile(-60, true).slice(1), ['-60 dBm', 'lvl-good', 'Good']);
    assert.strictEqual(L.signalTile(-85, true)[3], 'Weak');
    assert.strictEqual(L.signalTile(-60)[0], 'Bluetooth signal');
});

test('meshModel: plant node link = direct MQTT when the node publishes itself, BLE otherwise', function () {
    var lr = { online: true, lux: 300, moisture: [null, 63, 83, 24, null, null], rssi: -61 };
    var w = L.meshModel(meshInput({ lr: lr, livingSrc: 'wifi', hubLive: false, env: [null, null, null, null, 300, null, 63, 83, 24, null, null] }));
    assert.strictEqual(w.nodes.living.online, true, 'live without the hub');
    assert.deepStrictEqual(w.links['living-broker'], { up: true, text: 'MQTT · Wi-Fi -61 dBm' });
    assert.strictEqual(w.links['hub-living'].hidden, true); assert.strictEqual(w.links['hub-living'].up, false);
    assert.strictEqual(w.links['living-broker'].hidden, undefined);
    assert.strictEqual(w.nodes.living.rows[w.nodes.living.rows.length - 1][0], 'Wi-Fi signal');
    var b = L.meshModel(meshInput({}));
    assert.strictEqual(b.links['living-broker'].hidden, true); assert.strictEqual(b.links['living-broker'].up, false);
    assert.strictEqual(b.links['hub-living'].hidden, undefined); assert.strictEqual(b.links['hub-living'].up, true);
    var off = L.meshModel(meshInput({ hubLive: false }));
    assert.strictEqual(off.nodes.living.online, false); assert.strictEqual(off.links['hub-living'].up, false);
});

test('layout: living-broker link has both nodes in both layouts', function () {
    ['wide', 'tall'].forEach(function (k) {
        var Lay = L.meshLayout(k);
        assert.ok(Lay.nodes.living && Lay.nodes.broker, k);
        assert.ok(L.MESH_LINKS.some(function (l) { return l.id === 'living-broker' && l.a === 'living' && l.b === 'broker'; }));
    });
});

test('tall layout: living-broker curve and its label avoid room text', function () {
    var Lay = L.meshLayout('tall'), link = L.MESH_LINKS.filter(function (l) { return l.id === 'living-broker'; })[0];
    var boxes = [];
    L.meshRooms().forEach(function (r) {
        var t = L.roomText(Lay.rooms[r.id]), end = t.anchor === 'end';
        [[t.name, 78], [t.empty, r.nodes.length ? 0 : 72]].forEach(function (b) {
            if (!b[1]) return;
            boxes.push([end ? b[0][0] - b[1] : b[0][0], b[0][1] - 12, end ? b[0][0] : b[0][0] + b[1], b[0][1] + 3]);
        });
    });
    for (var i = 0; i <= 100; i++) {
        var p = L.meshPoint(Lay, link, i / 100);
        boxes.forEach(function (b) { assert.ok(!(p[0] > b[0] && p[0] < b[2] && p[1] > b[1] && p[1] < b[3]), 'curve at t=' + i / 100 + ' crosses room text ' + b); });
    }
    var m = L.meshPoint(Lay, link, Lay.at['living-broker']);   // label pill ~ 150 x 18 centred on m
    boxes.forEach(function (b) { assert.ok(m[0] + 75 <= b[0] || m[0] - 75 >= b[2] || m[1] + 9 <= b[1] || m[1] - 9 >= b[3], 'label overlaps room text ' + b); });
});

/* ---------- bathroom node (<prefix>/bathroom/state + status) ---------- */

var BATH = { node: 'bathroom', fw: '2.0.0', uptime_s: 3600, ts: 1790000000, rssi: -58, period_s: 60,
              env: { ok: true, temp_c: 21.97, humidity: 55.33, pressure_hpa: 959.18, diag: 'ok' } };
function spick(over, nodeOver) {
    var node = nodeOver === null ? null : Object.assign(L.cleanBath(Object.assign({}, BATH, nodeOver)), { rx: 1790000000000 });
    var o = { node: node, status: 'online', nowS: 1790000030, nowMs: 1790000030000 };
    for (var k in over) o[k] = over[k];
    return L.pickBath(o);
}
function tileOf(tiles, name) { return tiles.filter(function (t) { return t[0] === name; })[0]; }

test('cleanBath: good payload, unknown fields dropped, 0 rssi = unknown, failed sensor = no values', function () {
    assert.deepStrictEqual(L.cleanBath(Object.assign({ evil: '<script>' }, BATH)),
        { fw: '2.0.0', uptime_s: 3600, ts: 1790000000, rssi: -58, period_s: 60, env: [21.97, 55.33, 959.18, null] });
    var d = L.cleanBath({ fw: '2.0.0', rssi: 0, env: { ok: false, diag: 'no_ack' } });
    assert.deepStrictEqual(d, { fw: '2.0.0', uptime_s: null, ts: null, rssi: null, period_s: null, env: [null, null, null, null] });
    assert.deepStrictEqual(L.cleanBath({ env: { ok: false, temp_c: 20, gas_kohm: 50 } }).env, [null, null, null, null], 'values of a failed reading are ignored');
    assert.deepStrictEqual(L.cleanBath({ env: { temp_c: 20 } }).env, [null, null, null, null], 'ok is required');
    ['x', [1], null].forEach(function (x) { assert.strictEqual(L.cleanBath(x), null); });
});

test('cleanBath: wrong types and out-of-range values rejected, strings cut', function () {
    var c = quiet(function () {
        return L.cleanBath({ fw: '1.0.0\n<img>' + new Array(50).join('a'), uptime_s: -1, ts: 'x', rssi: 12,
                              env: { ok: true, temp_c: '21', humidity: 100.1, pressure_hpa: 1e9, gas_kohm: 1e9 } });
    });
    assert.strictEqual(c.fw.length, 16); assert.ok(c.fw.indexOf('\n') < 0);
    assert.deepStrictEqual([c.uptime_s, c.ts, c.rssi, c.env], [null, null, null, [null, null, null, null]]);
    assert.deepStrictEqual(L.cleanBath({ env: 'x' }).env, [null, null, null, null]);
    assert.deepStrictEqual(L.cleanBath({ env: { ok: true, temp_c: 0, humidity: 0, pressure_hpa: 300, gas_kohm: 0 } }).env, [0, 0, 300, null], 'zero is a reading, but not for the gas resistance');
});

test('pickBath: a live report is as old as its arrival, a retained one as its ts; last will', function () {
    var s = spick({});
    assert.strictEqual(s.online, true); assert.strictEqual(s.age_s, 30); assert.strictEqual(s.env[1], 55.33); assert.strictEqual(s.rx, undefined);
    assert.strictEqual(spick({ status: null }).online, true, 'no status message yet is fine');
    var late = 1790000000000 + (L.NODE_STALE_S + 1) * 1000;
    assert.strictEqual(spick({ nowMs: late }).online, false, 'no state for > 180 s');
    var at = function (s, period) { return spick({ nowMs: 1790000000000 + s * 1000 }, { period_s: period }).online; };
    assert.deepStrictEqual([at(659, 300), at(661, 300), at(179, 60), at(181, 60)], [true, false, true, false], 'the node announces its interval');
    assert.deepStrictEqual([at(179, 1e9), at(181, 1e9), at(181, 'x')], [true, false, false], 'a wrong interval is ignored');
    assert.strictEqual(spick({ status: 'offline' }).online, false, 'last will');
    assert.strictEqual(spick({ status: 'offline' }).env, undefined, 'no old values while offline');
    var none = spick({}, null); assert.deepStrictEqual([none.online, none.age_s], [false, null]);
    assert.strictEqual(spick({}, { ts: undefined }).online, true, 'live without ts');
    assert.strictEqual(spick({ nowMs: late }, { ts: undefined }).online, false);
    // browser clock 10 min ahead, no hub to correct it
    var ahead = spick({ nowS: 1790000630 });
    assert.deepStrictEqual([ahead.online, ahead.age_s], [true, 30]);
});

test('pickBath: retained report', function () {
    var kept = function (over, ts) {
        var node = Object.assign(L.cleanBath(Object.assign({}, BATH, { ts: ts })), { rx: null });
        return L.pickBath(Object.assign({ node: node, status: 'online', nowS: 1790000030, nowMs: 1790000030000 }, over));
    };
    assert.deepStrictEqual([kept({}, BATH.ts).online, kept({}, BATH.ts).age_s], [true, 30]);
    assert.strictEqual(kept({ nowS: 1790000000 + L.NODE_STALE_S - 1 }, BATH.ts).online, true);
    assert.strictEqual(kept({ nowS: 1790000000 + L.NODE_STALE_S + 1 }, BATH.ts).online, false);
    assert.strictEqual(kept({ nowS: 1789999990 }, BATH.ts).age_s, 0, 'node clock ahead is not a negative age');
    var s = kept({}, undefined);
    assert.deepStrictEqual([s.online, s.age_s, s.env], [false, null, undefined], 'no ts: age unknown');
});

test('bathTiles: climate rated like the bedroom, N/A without a reading and while offline', function () {
    var t = L.bathTiles(spick({}));
    [0, 1, 2].forEach(function (i) {
        var lv = L.level(i, BATH.env[L.SERIES[i].key]);
        assert.deepStrictEqual(tileOf(t, L.SERIES[i].name), [L.SERIES[i].name, L.fmtVal(i, BATH.env[L.SERIES[i].key]), 'lvl-' + lv[0], lv[1]]);
    });
    assert.deepStrictEqual(tileOf(t, 'Wi-Fi signal').slice(1), ['-58 dBm', 'lvl-good', 'Good']);
    assert.strictEqual(tileOf(t, 'Uptime')[1], '1 h 0 min');
    assert.ok(!t.some(function (x) { return x[0] === 'Firmware'; }), 'no firmware version on the page');
    var bad = L.bathTiles(spick({}, { env: { ok: false, diag: 'timeout' } }));
    assert.deepStrictEqual(bad.slice(0, 3).map(function (x) { return x[1]; }), ['N/A', 'N/A', 'N/A']);
    [spick({ status: 'offline' }), undefined].forEach(function (s) { L.bathTiles(s).forEach(function (x) { assert.strictEqual(x[1], 'N/A', x[0]); }); });
});

test('living room gas (MQ-2): present, absent, alarm, warm-up', function () {
    var c = function (x) { return L.cleanState({ living_room: Object.assign({ online: true, moisture: [] }, x) }).living_room; };
    var ok = L.gasTile(c({ gas_mv: 420, gas_alarm: false, gas_warmup: false }));
    assert.deepStrictEqual(ok, ['Gas (MQ-2)', '420 mV', 'lvl-good', 'OK']);
    assert.deepStrictEqual(L.gasTile(c({})), ['Gas (MQ-2)', 'N/A', 'na', 'not available'], 'older firmware');
    assert.deepStrictEqual(L.gasTile(c({ gas_mv: -1 })), ['Gas (MQ-2)', 'N/A', 'na', 'not available']);
    var al = L.gasTile(c({ gas_mv: 2100, gas_alarm: true, gas_warmup: false }));
    assert.strictEqual(al[3], 'ALARM'); assert.strictEqual(al[2], 'lvl-poor');
    var wu = L.gasTile(c({ gas_mv: 900, gas_alarm: false, gas_warmup: true }));
    assert.strictEqual(wu[3], 'Warming up');
    assert.strictEqual(L.gasTile({ online: false, gas_mv: 5 })[1], 'N/A', 'offline node');
    assert.strictEqual(c({ gas_mv: 'x', gas_alarm: 1 }).gas_alarm, null, 'bad types dropped');
});

test('bathroom history: the node\'s 24 h plus live reports, separate from the bedroom, kept while it is offline', function () {
    var T = 1798113300, skew = L.getSkew(), bed = L.sortedRows().length;
    L.setSkew(T + 100 - Date.now() / 1000);
    L.setBathHistory({ step: 300, end: T, temp_c: [22.4, null, 22.6], humidity: [50.4, null, 52], pressure_hpa: [960, null, 959.9] });
    assert.deepStrictEqual(L.bathRows().map(function (r) { return r.slice(1); }), [[22.4, 50.4, 960, null], [22.6, 52, 959.9, null]], 'a gap stays a gap');
    assert.strictEqual(L.bathRows()[0][0], T - 600 + 150);
    var rep = L.cleanBath({ ts: T + 60, env: { ok: true, temp_c: 23, humidity: 53, pressure_hpa: 960.1 } });
    L.addBathPoint(rep, true);
    assert.deepStrictEqual(L.bathRows().slice(-1)[0], [T + 60, 23, 53, 960.1, null], 'live report instead of the running average');
    assert.strictEqual(L.bathRows().length, 2);
    var noTime = L.cleanBath({ env: { ok: true, temp_c: 1, humidity: 2, pressure_hpa: 900 } });
    L.addBathPoint(noTime, true);
    L.addBathPoint(L.cleanBath({ ts: T + 90, env: { ok: false } }), false);
    L.addBathPoint(L.cleanBath({ ts: T + 90000, env: { ok: true, temp_c: 1, humidity: 2, pressure_hpa: 900 } }), false);
    assert.strictEqual(L.bathRows().length, 2, 'no time, no reading or a time in the future: not charted');
    quiet(function () {
        L.setBathHistory('x'); L.setBathHistory({ step: 300, end: 5 });
        assert.strictEqual(L.bathRows().length, 2, 'a bad message changes nothing');
        L.setBathHistory({ step: 300, end: T, temp_c: ['<b>', 999, 22.6], humidity: [500, -1, 52] });
        assert.deepStrictEqual(L.bathRows().map(function (r) { return r.slice(1); }), [[23, 53, 960.1, null]], 'implausible values dropped');
    });
    assert.strictEqual(L.sortedRows().length, bed, 'the bedroom charts are not touched');
    L.setSkew(skew);
});

test('bathroom air quality: index 0..500 against the cleanest air of the room\'s last 24 h', function () {
    var T = 1798113300, skew = L.getSkew();
    L.setSkew(T + 100 - Date.now() / 1000);
    function hist(n, v) { var h = { step: 300, end: T, temp_c: [], humidity: [], pressure_hpa: [], gas_kohm: [] }; for (var i = 0; i < n; i++) { h.temp_c.push(20); h.humidity.push(50); h.pressure_hpa.push(960); h.gas_kohm.push(v); } return h; }
    var gas = function (v) { return tileOf(L.bathTiles(spick({}, { env: Object.assign({}, BATH.env, { gas_kohm: v }) })), 'Air quality (VOC)').slice(1); };
    L.setBathHistory(hist(288, null));
    assert.ok(!L.bathTiles(spick({})).some(function (t) { return t[0] === 'Air quality (VOC)'; }), 'not shown without any value');
    assert.ok(!L.meshModel(meshInput({ bath: spick({}) })).dash[2].rows.some(function (r) { return r.list === 'bathroom/voc'; }));
    // the newest slot has a live report without gas (an earlier test), so one value less counts
    L.setBathHistory(hist(72, 100));
    assert.deepStrictEqual(gas(120.5).slice(0, 2), ['Learning', ''], '1 h left out + less than 5 h: no index yet');
    assert.ok(/^index from about \d\d:\d\d$/.test(gas(120.5)[2]), gas(120.5)[2]);
    assert.ok(Math.abs(L.gasStats('bathroom').ready - (T + 400)) <= 1, 'one more value needed');
    assert.deepStrictEqual(gas(undefined), ['N/A', 'na', 'not available']);
    var noList = L.meshModel(meshInput({ bath: spick({}) })).dash[2].rows.filter(function (r) { return r.k === 'Air quality (VOC)'; });
    assert.strictEqual(noList.length, 1); assert.strictEqual(noList[0].list, null, 'no list while learning');
    L.setBathHistory(hist(73, 100));
    assert.deepStrictEqual(gas(100), ['25 / 500', 'lvl-good', 'Good']);
    assert.ok(L.meshModel(meshInput({ bath: spick({}) })).dash[2].rows.some(function (r) { return r.list === 'bathroom/voc'; }));
    // the first hour of a new sensor counts neither for the reference nor as an index
    var run = hist(100, 100); for (var q = 0; q < 12; q++) run.gas_kohm[q] = 1000;
    L.setBathHistory(run);
    assert.strictEqual(L.gasStats('bathroom').ref, 100);
    assert.strictEqual(L.gasIndex('bathroom', 1000, T - 99 * 300), null);
    assert.strictEqual(L.gasIndex('bathroom', 100, T - 80 * 300), 25);
    // a full day is no new sensor; cleaner air = lower index, never outside 0..500
    L.setBathHistory(hist(288, 100));
    assert.strictEqual(L.gasIndex('bathroom', 100, T - 287 * 300), 25);
    assert.deepStrictEqual([10000, 200, 130, 100, 78, 77, 50, 47, 46, 33.3, 17, 16, 10, 0.1].map(function (v) { return gas(v)[0]; }).map(parseFloat),
        [0, 0, 0, 25, 49, 51, 93, 99, 101, 132, 198, 204, 250, 500]);
    assert.deepStrictEqual([100, 78, 77, 47, 46, 17, 16].map(function (v) { return gas(v)[2]; }), ['Good', 'Good', 'Moderate', 'Moderate', 'Poor', 'Poor', 'Very poor']);
    assert.deepStrictEqual([gas(100)[1], gas(60)[1], gas(20)[1]], ['lvl-good', 'lvl-fair', 'lvl-poor']);
    assert.strictEqual(L.bathTiles(spick({ status: 'offline' }))[3][1], 'N/A');
    var h = hist(3, 100); h.gas_kohm = [null, '<b>', 1e9];
    quiet(function () { L.setBathHistory(h); });
    assert.deepStrictEqual(L.bathRows().filter(function (r) { return r[4] !== null; }).length, 0, 'implausible gas values dropped, the others kept');
    assert.ok(L.bathRows().length >= 3);
    L.setSkew(skew);
});

test('bathroom: the page reads its topics and no old ones', function () {
    var fs = require('fs'), path = require('path');
    var js = fs.readFileSync(path.join(__dirname, '..', 'static', 'live.js'), 'utf8'), html = fs.readFileSync(path.join(__dirname, '..', 'templates', 'live.html'), 'utf8');
    assert.ok(js.indexOf("'/bathroom/state'") > 0 && js.indexOf("'/bathroom/status'") > 0);
    assert.ok(js.indexOf('/kitchen/') < 0 && html.toLowerCase().indexOf('kitchen') < 0);
});

test('dashboard: first tab, one column per node, offline = N/A, every link leads to a list', function () {
    assert.strictEqual(L.TABS[0], 'dashboard');
    var html = require('fs').readFileSync(path.join(__dirname, '..', 'templates', 'live.html'), 'utf8');
    L.TABS.forEach(function (k) { assert.ok(html.indexOf('id="tab-' + k + '"') > 0 && html.indexOf('id="panel-' + k + '"') > 0, k); });
    var ids = L.LISTS.map(function (x) { return x.id; });
    function cols(o) { return L.meshModel(meshInput(o)).dash; }
    var on = cols({ bath: spick({}), hubLive: true });
    assert.deepStrictEqual(on.map(function (c) { return c.name; }), ['Bedroom', 'Living room', 'Bathroom', 'Study room', 'Drone/Rover']);
    on.forEach(function (c) {
        assert.ok(L.TABS.indexOf(c.tab) > 0, c.tab);
        c.rows.forEach(function (x) { if (x.list) assert.ok(ids.indexOf(x.list) >= 0, x.list); });
    });
    assert.ok(on[2].online && on[2].rows.some(function (x) { return x.k === 'Uptime' && x.v === '1 h 0 min'; }));
    assert.ok(on[0].rows.some(function (x) { return x.k === 'Uptime'; }), 'hub uptime');
    var off = cols({ hubLive: false, lr: null, rover: null, roverDirect: false });
    off.forEach(function (c) { assert.strictEqual(c.online, false, c.name); c.rows.forEach(function (x) { assert.strictEqual(x.v, 'N/A', c.name + ' ' + x.k); assert.strictEqual(x.lvl, null); }); });
});

test('24 h lists: every sensor of every node gets exactly its own values', function () {
    var skew = 0, now = 1797900123, end = Math.floor(now / 300) * 300, N = 288;
    var at = function (i, k) { return i === 0 ? 20 + k % 5 : i === 1 ? 40 + k % 9 : i === 2 ? 950 + k % 7 : i === 3 ? 600 + k : i === 4 ? 100 + k : i === L.ROW_GAS ? 60 + k % 4 : (i * 7 + k) % 100; };
    var keys = ['temp_c', 'humidity', 'pressure_hpa', 'co2_ppm', 'lux', 'soil1', 'soil2', 'soil3', 'soil4', 'soil5', 'soil6', 'gas_kohm'];
    var realNow = Date.now; Date.now = function () { return now * 1000; };
    try {
        L.setSkew(skew);
        keys.forEach(function (key, i) { var h = { step: 300, end: end }; h[key] = []; for (var k = 0; k < N; k++) h[key].push(k === 100 ? null : at(i, k)); L.setHistory(h); });
        var sh = { step: 300, end: end, temp_c: [], humidity: [], pressure_hpa: [], gas_kohm: [] };
        for (var k = 0; k < N; k++) { sh.temp_c.push(k === 100 ? null : 15 + k % 4); sh.humidity.push(k === 100 ? null : 60 + k % 4); sh.pressure_hpa.push(k === 100 ? null : 980 + k % 4); sh.gas_kohm.push(k === 100 ? null : 150 + k % 4); }
        L.setBathHistory(sh);
        var m7 = new Array(N + 1).join('1').split(''), he = m7.slice(); m7[100] = he[100] = '-'; m7[50] = '0'; he[60] = '0';
        L.setRoverHistory({ step: 300, end: end, m7: m7.join(''), health: he.join('') }, true);
        assert.strictEqual(L.LISTS.length, 5 + 1 + 6 + 4 + 2);
        L.LISTS.forEach(function (d) {
            var l = L.listRows(d, now);
            assert.strictEqual(l.rows.length, 288, d.id);
            assert.strictEqual(l.rows[0].t, end, d.id + ': newest first');
            assert.strictEqual(l.rows[287].t, end - 287 * 300, d.id);
            l.rows.forEach(function (x, n) {
                var k = 287 - n, want = d.strip ? +(d.strip === 'm7' ? m7 : he)[k] : d.gas ? L.gasIndex(d.room, (d.room === 'bathroom' ? 150 : 60) + k % 4) : d.room === 'bathroom' ? [15, 60, 980][d.i] + k % 4 : at(d.i, k);
                assert.strictEqual(x.v, k === 100 ? null : want, d.id + ' slot ' + k);
            });
            assert.strictEqual(L.listRuns(l).length, 288, d.id + ': one gap row');
            assert.ok(/^(\d+(\.\d)? (°C|%|hPa|ppm|lx|\/ 500)|Responding|Healthy)$/.test(L.listValue(d, l.rows[0].v)[0]), d.id + ' ' + L.listValue(d, l.rows[0].v)[0]);
        });
        // each room's air quality is rated against its own usual value (bedroom 63, bathroom 153 kOhm = 25)
        assert.ok(L.gasSeen('bedroom') && L.gasSeen('bathroom'));
        assert.deepStrictEqual(L.vocTile(true, 63, 'bedroom').slice(1), ['25 / 500', 'lvl-good', 'Good']);
        assert.strictEqual(L.vocTile(true, 63, 'bathroom')[3], 'Poor');
        assert.strictEqual(L.vocTile(true, 40, 'bedroom')[3], 'Moderate');
        assert.strictEqual(L.vocTile(true, null, 'bedroom')[3], 'not available');
        // a day and an hour later: 23 h of it are left as nothing, the last value is still named
        var late = L.listRows(L.LISTS[0], now + 90000);
        assert.ok(late.rows.every(function (x) { return x.v === null; })); assert.strictEqual(late.last.t, end);
        assert.strictEqual(L.listRuns(late).length, 1);
    } finally { Date.now = realNow; L.setSkew(0); }
});

test('bathroom uptime: counts on between reports, card and topology agree', function () {
    function up(u) { return tileOf(L.bathTiles(spick({}, { uptime_s: u })), 'Uptime')[1]; }   // the report is 30 s old
    assert.strictEqual(up(6), '36 s'); assert.strictEqual(up(40), '1 min'); assert.strictEqual(up(90000), '1 d 1 h');
    assert.strictEqual(quiet(function () { return up(-5); }), 'N/A');
    assert.strictEqual(rowsOf(L.meshModel(meshInput({ bath: spick({}) })), 'bathroom').Uptime, '1 h 0 min');
    assert.strictEqual(rowsOf(L.meshModel(meshInput({ bath: null })), 'bathroom').Uptime, 'N/A');
});

test('meshModel: bathroom node and its direct MQTT link', function () {
    var on = L.meshModel(meshInput({ bath: spick({}) }));
    assert.strictEqual(on.nodes.bathroom.online, true); assert.strictEqual(on.nodes.bathroom.status, 'online');
    assert.deepStrictEqual(on.links['bathroom-broker'], { up: true, text: 'MQTT · Wi-Fi -58 dBm' });
    assert.strictEqual(rowsOf(on, 'bathroom').Humidity, L.fmtVal(1, 55.33));
    var off = L.meshModel(meshInput({}));
    assert.strictEqual(off.nodes.bathroom.online, false); assert.strictEqual(off.links['bathroom-broker'].up, false);
    assert.strictEqual(rowsOf(off, 'bathroom').Humidity, 'N/A');
    assert.strictEqual(L.meshModel(meshInput({ bath: spick({ status: 'offline' }), hubLive: true })).nodes.bathroom.online, false);
    assert.strictEqual(L.meshModel(meshInput({ bath: spick({}), hubLive: false })).nodes.bathroom.online, true, 'independent of the hub');
});

/* ---------- study room node: BeagleBone Black (<prefix>/study_room/state + status) ---------- */

var BBB = { node: 'study_room', fw: '0.1.0', uptime_s: 3600, ts: 1790000000, period_s: 60, sys: { slot: 'B', cpu_pct: 3.4, mem_pct: 12, data_pct: 95, net_mbit: 100 } };
function bbb(over, sys) {
    var n = L.cleanStudy(Object.assign({}, BBB, over, { sys: Object.assign({}, BBB.sys, sys) }));
    n.rx = 1790000000000;
    return L.pickBath({ node: n, status: 'online', nowS: 1790000030, nowMs: 1790000030000 });
}

test('study room node: fields validated, tiles, N/A while offline', function () {
    assert.deepStrictEqual(L.studyTiles(bbb()), [['System', '0.1.0', '', 'from slot B'], ['CPU load', '3 %', 'lvl-good', 'Normal'], ['Memory in use', '12 %', 'lvl-good', 'Normal'],
        ['Data partition', '95 %', 'lvl-fair', 'High'], ['Ethernet', '100 Mbit/s', '', ''], ['Uptime', '1 h 0 min', '', '']]);
    assert.strictEqual(L.studyTiles(bbb({}, { boot_s: 24 }))[5][3], 'started in 24 s');
    quiet(function () {
        var d = L.cleanStudy({ fw: 5, uptime_s: 'x', evil: '<script>', sys: { slot: '<b>', cpu_pct: 101, mem_pct: -1, data_pct: '7', net_mbit: 1e9 } });
        assert.ok(d.slot === null && d.cpu_pct === null && d.mem_pct === null && d.data_pct === null && d.net_mbit === null && !('evil' in d));
    });
    ['x', [1], null].forEach(function (x) { assert.strictEqual(L.cleanStudy(x), null); });
    [undefined, { online: false, age_s: null }].forEach(function (x) { L.studyTiles(x).forEach(function (t) { assert.strictEqual(t[1], 'N/A', t[0]); }); });
    L.studyTiles(L.pickBath({ node: null })).forEach(function (t) { assert.strictEqual(t[2], 'na'); });
    // the RX140 published on this topic before it moved to the bathroom: such a message shows no climate values
    assert.strictEqual(L.cleanStudy(BATH).cpu_pct, null);
});

test('study room node: what it noticed about the smart home', function () {
    var more = { net: { broker_ms: 84, out_min: 0, win_min: 1440 }, up: { hub: 100, living_room: 98.6, bathroom: 42 }, sec: { blocked: 7 }, upd: { ok: 3, back: 1 } };
    assert.deepStrictEqual(L.watchTiles(bbb(more)), [['Bedroom hub', '100 %', 'lvl-good', 'of the time online'], ['Living room node', '98.6 %', 'lvl-fair', 'of the time online'],
        ['Bathroom node', '42.0 %', 'lvl-poor', 'of the time online'], ['Internet connection', 'No outage', 'lvl-good', 'all the time'], ['Answer of the MQTT broker', '84 ms', 'lvl-good', 'median of the last hour'],
        ['Blocked access attempts', '7', '', 'by the firewall'], ['System updates', '3 installed', '', '1 taken back'], ['Watching since', '24 h', '', 'or longer']]);
    var t = L.watchTiles(bbb({ net: { broker_ms: 12000, out_min: 75, win_min: 90 }, up: { hub: null } }));
    assert.deepStrictEqual([t[0][1], t[3][1], t[4][1], t[7][1]], ['N/A', '1 h 15 min', '12 s', '1 h 30 min']);
    // an older system without these fields, offline, nothing, nonsense: N/A everywhere
    [bbb(), Object.assign({}, bbb(more), { online: false }), null, undefined, bbb({ net: 'x', up: [1], sec: { blocked: -1 }, upd: { ok: '<b>' } })].forEach(function (x) {
        L.watchTiles(x).forEach(function (y) { assert.strictEqual(y[1], 'N/A', y[0]); });
    });
});

test('meshModel: study room node, its direct MQTT link and its column; both layouts', function () {
    var on = L.meshModel(meshInput({ study: bbb() })), off = L.meshModel(meshInput({}));
    assert.ok(on.nodes.study.online && !on.nodes.bathroom.online && on.links['study-broker'].up && !on.links['bathroom-broker'].up);
    assert.strictEqual(rowsOf(on, 'study')['CPU load'], '3 %');
    assert.ok(on.dash[3].id === 'study' && on.dash[3].online && !on.dash[2].online);
    assert.ok(!off.nodes.study.online && !off.dash[3].online);
    ['wide', 'tall'].forEach(function (k) {
        var Lay = L.meshLayout(k), r = Lay.rooms.study, p = Lay.nodes.study;
        assert.ok(p[0] > r[0] + 20 && p[0] < r[0] + r[2] - 20 && p[1] > r[1] && p[1] < r[1] + r[3], k);
    });
});

test('layout: bathroom node sits in the Bathroom in both layouts', function () {
    ['wide', 'tall'].forEach(function (k) {
        var Lay = L.meshLayout(k), r = Lay.rooms.bathroom, p = Lay.nodes.bathroom;
        assert.ok(p[0] > r[0] + 20 && p[0] < r[0] + r[2] - 20 && p[1] > r[1] && p[1] < r[1] + r[3], k);
        assert.ok(L.MESH_LINKS.some(function (l) { return l.id === 'bathroom-broker' && l.a === 'bathroom' && l.b === 'broker'; }));
    });
});

test('cache: last state round-trips through localStorage and is re-validated', function () {
    var store = {};
    global.localStorage = { getItem: function (k) { return k in store ? store[k] : null; }, setItem: function (k, v) { store[k] = String(v); } };
    assert.strictEqual(L.loadLast(), null);
    L.saveLast(L.cleanState({ ts: 1.79e9, env: { temp_c: 21.5, humidity: 50 }, living_room: { online: true, lux: -1, gas_mv: -1, moisture: [-1, 40] } }));
    var c = L.loadLast();
    assert.strictEqual(c.s.env.temp_c, 21.5); assert.strictEqual(c.s.living_room.lux, null); assert.strictEqual(c.s.living_room.gas_mv, null);
    store['livelab.last.v1'] = '{"t":5,"s":{}}'; assert.strictEqual(L.loadLast(), null, 'bad time');
    store['livelab.last.v1'] = 'garbage'; assert.strictEqual(L.loadLast(), null);
    delete global.localStorage;
});

console.log('\n' + (n - failed) + '/' + n + ' passed');
process.exit(failed ? 1 : 0);

