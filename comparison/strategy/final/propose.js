const { modelOf, flowsOf, dist } = require("./model.js"), { walk, count } = require("./walk.js"), takt = require("./takt.js"), { balance } = require("./balance.js"), lanes = require("./rule.js"), H = require("../harness/score.js");
const { joined, gcd, mod, merged, wrap, terminalsOf, duesOf, envelope, windowsOf, spared, sparedAll, lossesOf, openKits, kitMoments } = require("./clock.js");
const { withRoomForRandomAmounts } = dist("crafting/plan/unclocked-run.js"), { OpenRange } = dist("data-types/open-range.js");
const DROP = new Set((process.env.DROP ?? "").split(","));
const opens = x => new Set(Object.entries(x.windows).filter(([id]) => !id.startsWith("drill")).map(([, l]) => JSON.stringify(l))).values().toArray().reduce((s, l) => s + JSON.parse(l).length, 0) / x.L;
const SPARE_CYCLES = 8, WINDOW = 6, LONG = 2400, OFFER = 6, LONGEST = 9000, ENOUGH = 4, MARGIN_TICKS = 5e6;
function planOf(config, notes) {
    const model = modelOf(config), flows = flowsOf(config), put_right = balance(model, flows.hands); if (put_right.length) notes.push("stores put in balance: " + put_right.join("; "));
    const g = gcd(flows.n * flows.cycles, flows.d), T = flows.n * flows.cycles / g, times = flows.cycles * flows.d / g;
    const n = new Map([...flows.hands].filter(([id]) => id.startsWith("inserter")).map(([id, x]) => [id, Math.round([...x.values()].reduce((a, b) => a + b, 0) * times)]).filter(([, v]) => v > 0));
    const fixed = {}; for (const [i, it] of (config.inserters ?? []).entries()) { const id = `inserter:${it.id ?? i + 1}`, c = it.overrides?.enable_control; if (!c || c.mode === "AUTO" || !n.has(id)) continue;
        if (c.mode === "CLOCKED") { const own = c.window_cycle_ticks; if (!own || T % own) throw new Error(`${id} is CLOCKED on ${own ?? "no stated"} ticks, which does not divide ${T}`); fixed[id] = merged(Array.from({ length: T / own }, (_, k) => c.ranges.map(x => [x.start + k * own, x.end + k * own])).flat()); }
        else if (c.mode !== "ALWAYS") throw new Error(`${id} is ${c.mode}`);
        n.delete(id); }
    const terminals = terminalsOf(model, n), ends = terminals.map(a => a.id);
    let engine = 1; for (const k of [1, 2, 3, 4, 5, 6, 8]) { try { H.planFor(config, { numerator: T * k, denominator: 1 }); engine = k; break; } catch {   } }
    return { model, T, n, hands: flows.hands, fixed, ends, due: duesOf(terminals, n, T, "lane"), engine };
}
function settle(b, p, slack, size) {
    let late = 0, miss = 0, best = null;
    for (let round = 0; round < size.rounds; round++) {
        const r = walk(b.model, { T: b.T, n: b.n, due: b.due, slack }, { cold: true, latch: p, cycles: size.cycles });
        const over = r.repeat || Math.max(1, r.record.length >> 2), from = r.record.length - over, next = new Map(); late = miss = 0;
        for (const [id, slots] of p) { const d = slots.map(() => 0), hit = slots.map(() => 0);
            for (let c = from; c < r.record.length; c++) for (const x of r.record[c].get(id) ?? []) if (x.k !== undefined) { d[x.k] = Math.max(d[x.k], x.late); hit[x.k]++; }
            miss += hit.reduce((s, h) => s + Math.max(0, over - h), 0); late += d.reduce((x, y) => x + y, 0); next.set(id, slots.map((t, k) => mod(t + d[k], b.T))); }
        const cost = miss / over * b.T + late; if (!best || cost < best.cost) best = { cost, p };
        if (late === 0) break;
        p = next;
    }
    return { p: best.p, rest: best.cost === 0 };
}
function slotsOf(b, run) {
    const over = run.repeat || Math.max(1, run.record.length >> 2), last = run.record.slice(-over), N = new Map(b.n), p = new Map(); let whole = true, best = null, most = -1;
    for (const [id, v] of b.n) { const c = last.map(r => r.get(id)?.length ?? 0); if (Math.abs(c.reduce((x, y) => x + y, 0) - v * over) > over / 2) { whole = false; N.set(id, Math.max(...c) + 1); } }
    for (const r of [...last].reverse()) { let m = 0; for (const [id, v] of N) m += Math.min(v, r.get(id)?.length ?? 0); if (m > most) { most = m; best = r; } }
    for (const [id, v] of N) { let l = [...new Set((best.get(id) ?? []).map(x => mod(x.topped ? x.end : x.t, b.T)))].slice(0, v).sort((x, y) => x - y);
        while (l.length && l.length < v) { let w = 0, at = 0; l.forEach((t, i) => { const g = (i + 1 < l.length ? l[i + 1] : l[0] + b.T) - t; if (g > w) { w = g; at = i; } }); l = [...l, mod(l[at] + (w >> 1), b.T)].sort((x, y) => x - y); }
        if (l.length) p.set(id, l); }
    return { p, whole };
}
function* placesOf(b, config, size, notes) {
    let formula = null; try { formula = takt.modelOf(config, b.hands); } catch (e) { notes.push("no formula: " + e.message.split("\n")[0]); }
    const slots = l => new Map([...l].map(([id, x]) => [id, { hands: x, parts: [] }])), rest = s => s.rest ? "" : " (not at rest)";
    if (formula) for (const drain of [1, 0]) {
        let c; try { c = takt.place(formula, Math.round(b.T / formula.cycle.toDecimal()), drain ? { drain: 1 } : {}); } catch (e) { notes.push("formula: " + e.message.split("\n")[0]); continue; }
        const p = new Map(); for (const id of b.n.keys()) { const l = c.starts_of.get(id); if (l?.length) p.set(id, [...new Set(l.map(t => mod(Math.floor(t) + 1, b.T)))].sort((x, y) => x - y)); }
        if (p.size < b.n.size) continue;
        if (!drain) yield { how: "formula as it is", env: slots(p), source: "raw" };
        for (const slack of [1, 2]) { const s = settle(b, p, slack, size); yield { how: `formula${drain ? " with a start to spare" : ""}, settled at slack ${slack}${rest(s)}`, env: slots(s.p), source: "formula" }; }
    }
    for (const cold of [true, false]) {
        const run = walk(b.model, { T: b.T, n: b.n, due: b.due, slack: 2 }, { cold, cycles: size.demand }), from = `demand from a ${cold ? "cold" : "full"} start`, first = slotsOf(b, run), s = settle(b, first.p, 2, size);
        yield { how: `${from}, settled at slack 2${rest(s)}`, env: slots(s.p), source: "demand" };
        if (!DROP.has("latest")) yield { how: `${from}, the latest take`, env: envelope(run, b.model, b.n, b.T, run.repeat || Math.max(1, run.record.length >> 2)).out, source: "latest" };
    }
}
function propose(config) {
    count.walks = count.ticks = 0; const notes = [], diagnostics = { sim_calls: 0, notes };
    let b; try { b = planOf(config, notes); } catch (e) { const why = "no plan: " + e.message.split("\n")[0]; return { clocks: [], abstain: why, diagnostics: { ...diagnostics, hand_over: why } }; }
    const { model, T, n, ends, engine } = b, movers = model.arms.filter(a => n.has(a.id)), kits = DROP.has("kits") ? [] : openKits(b); if (kits.length) notes.push("kits that can stand open: " + kits.map(x => `${x.machine} ${x.item} of ${x.K}`).join("; "));
    const scale = Math.min(1, 2500 / (T * Math.sqrt(model.arms.length))), part = (most, least) => Math.max(least, Math.round(most * scale));
    const size = { rounds: part(24, 4), cycles: part(40, 8), demand: part(30, 6), check: part(30, 8), starts: part(12, 3), kit: part(16, 4) };
    const shared = (config.setpoint?.copies ?? 1) > 1 && model.arms.some(a => a.source.kind === "lane");
    const fill = Math.max(0, ...movers.flatMap(a => a.items.map(i => { const l = model.nodes.get(i.to).input_limits?.limits.find(x => (typeof x.item === "string" ? x.item : `${x.item.name}|${x.item.quality ?? "normal"}`) === i.key)?.limit; return l ? (l + i.hand) / i.hand * T / n.get(a.id) : 0; })));
    const stop = Math.min(1800, Math.ceil(fill)) + T, output = new Set(ends);
    const run = (windows, L, opt) => {
        const m = new Map(), start = opt.start ?? 0; for (const id in windows) { if (id.startsWith("drill")) continue; const w = new Uint8Array(L); for (const [s, e] of windows[id]) for (let t = s; t <= e; t++) w[mod(t + 1 - start, L)] = 1; m.set(id, w); }
        const k = L / T, N = new Map([...n].map(([id, v]) => [id, v * k])), r = walk(model, { T: L, n: N, due: new Map(), slack: 0 }, { cold: true, windows: m, cycles: opt.cycles, trial: opt.trial }), over = r.repeat || Math.max(1, r.record.length >> 2), last = r.record.slice(-over);
        return { holds: ends.every(id => last.reduce((s, c) => s + (c.get(id)?.length ?? 0), 0) >= N.get(id) * over), idle: r.misses.slice(-over).reduce((x, y) => x + y, 0) / over * 3600 / L };
    };
    const found = [], seen = new Set();
    const comes = (windows, L, cycles, trial) => run(windows, L, { cycles: Math.ceil(trial.to / L) + cycles, trial }).holds;
    const closed = x => { if (x.closed !== undefined) return x.closed; const { windows, L, cycles } = x, asked = new Set(), from = 3 * L, until = at => from + stop + mod(at - from - stop, L), once = (k, f) => asked.has(k) || (asked.add(k), f());
        return x.closed = kitMoments(b, kits, windows, L, size.kit).every(({ item, at }) => once(at, () => run(windows, L, { start: at, cycles }).holds && comes(windows, L, cycles, { arms: output, from, to: until(at) })) && once(item + at, () => comes(windows, L, cycles, { item, from, to: until(at) }))); };
    const good = x => x.holds && x.back && closed(x);
    const judge = (place, len, k, every) => {
        const base = { ...windowsOf(place.env, model, T, 0, len, 1), ...b.fixed }, L = Math.max(1, k) * T, windows = every ? sparedAll(b, base) : k ? spared(b, base, k) : base, id = JSON.stringify([L, windows]); if (seen.has(id)) return null; seen.add(id);
        const cycles = Math.max(6, Math.round(size.check / Math.max(1, k)) + 4); let ok = 0, idle = 0;
        for (let i = 0; i < size.starts; i++) { const r = run(windows, L, { start: Math.floor(i * L / size.starts), cycles }); if (!r.holds) break; ok++; idle = Math.max(idle, r.idle); }
        const holds = ok === size.starts;
        const back = holds && lossesOf(model, ends, T, stop, 2, 1).every(trial => comes(windows, L, cycles, trial));
        const x = { every, windows, L, holds, ok, cycles, back, idle: ok ? idle : Infinity, len, k, how: place.how + (every ? ", a spare start after every hand that can be lost" : ""), source: place.source, env: place.env, order: found.length }; found.push(x); return x;
    };
    const free = x => x.holds && x.back && x.idle < 0.5 && closed(x);
    for (const place of placesOf(b, config, size, notes)) {
        if (found.filter(free).length >= ENOUGH) break;
        const two = [WINDOW, 1].map(len => judge(place, len, 0)).filter(Boolean);
        if (!DROP.has("spare") && !two.some(free)) for (const len of [WINDOW, 1]) for (const k of SPARE_CYCLES * T <= LONGEST ? [SPARE_CYCLES, 1] : [1]) judge(place, len, k);
        if (!DROP.has("spare") && T > LONG && !two.some(x => x.holds && x.back)) for (const len of [WINDOW, 1]) judge(place, len, 0, true);
    }
    const rank = (x, y) => (y.holds && y.back) - (x.holds && x.back) || y.holds - x.holds || (x.holds && x.back ? Math.round(x.idle) - Math.round(y.idle) : y.ok - x.ok) || x.order - y.order, passed = [];
    for (const x of [...found].sort(rank)) { if (passed.length >= OFFER || !x.holds || !x.back) break; if (closed(x)) { x.passed = true; passed.push(x); } }
    const all = [...passed, ...found.filter(x => !passed.includes(x)).sort(rank)]; let out = [];
    const safe = x => { if (x.safe !== undefined) return x.safe; const groups = new Map(); for (const id in x.windows) if (!id.startsWith("drill") && !b.fixed[id]) { const k = JSON.stringify(x.windows[id]); groups.set(k, [...groups.get(k) ?? [], id]); }
        for (const ids of groups.values()) for (const d of [1, -1]) { const moved = { ...x.windows }; for (const id of ids) moved[id] = merged(moved[id].flatMap(([s, e]) => wrap(s + d, e - s + 1, x.L))); if (!run(moved, x.L, { cycles: Math.max(6, size.check >> (x.k > 1 ? 2 : 0)) }).holds) return x.safe = false; }
        return x.safe = true; };
    const take = x => { if (x && !out.includes(x) && out.length < OFFER) out.push(x); }; let limit = count.ticks + MARGIN_TICKS;
    if (shared) {
        out = lanes.choose(config, b, passed, { notes }); const sure = x => !x.lane || x.lane.holds && x.returns; if (!out.some(sure)) diagnostics.hand_over = "no clock holds on every copy in the arithmetic"; limit = count.ticks + MARGIN_TICKS;
        const held = out.filter(x => sure(x) && count.ticks < limit && safe(x)); out = [...held, ...out.filter(x => !held.includes(x))];
    } else take(passed.find(x => count.ticks < limit && safe(x)));
    take(all[0]); take(all.find(x => x.len !== all[0].len));
    for (const source of ["formula", "demand", "latest", "raw"]) take(all.find(x => x.source === source && x.passed && !out.includes(x))); all.forEach(take);
    if (!passed.length) diagnostics.hand_over = "no clock holds in the arithmetic";
    if (out[0] && out[0].passed && !DROP.has("signals")) { let held = null; const price = Math.round(out[0].idle), level = out.filter(x => x.passed && Math.round(x.idle) === price && (!x.lane || x.lane.holds && x.returns) && count.ticks < limit && safe(x));
        const y = !DROP.has("joined") && level.length && level[0].env ? level.map(x => x.env && judge({ env: joined(b, x.env), how: x.how + ", hands joined", source: x.source }, x.len, x.k, x.every)).filter(y => y && good(y) && Math.round(y.idle) <= price && safe(y) && (!shared || (held ??= lanes.onCopies(config, b))(y))) : [];
        y.forEach(x => x.passed = true); const best = [...level, ...y].sort((p, q) => opens(p) - opens(q)); out = [...best, ...out.filter(x => !level.includes(x))].slice(0, OFFER); }
    let clocks = out.map(x => { const k = x.L === T || (x.L / T) % engine ? engine : 1, windows = Object.fromEntries(Object.entries(x.windows).map(([id, l]) => [id, id.startsWith("drill") ? [[0, k * x.L - 1]] : merged(Array.from({ length: k }, (_, i) => l.map(([s, e]) => [s + i * x.L, e + i * x.L])).flat())]));
        return { window_cycle_ticks: k * x.L, windows, always_on: model.arms.filter(a => !windows[a.id]).map(a => a.id), why: `${x.how}; windows of ${x.len}${x.k ? `, one spare start an inserter every ${x.k} cycles` : ""}; arithmetic: ${x.ok} starts, ${x.passed ? "back from every stop" : x.back ? "back from the long stops" : "not back"}, ${Math.round(x.idle)} idle looks${x.safe === undefined ? "" : x.safe ? ", margin" : ", no margin"}` }; });
    if (model.facts.target.counts === "destroyed") clocks = roomFor(config, clocks, notes);
    Object.assign(diagnostics, { T, engine, kits: kits.length, tried: found.length, walks: count.walks, ticks: count.ticks, proven: passed.length });
    return { clocks, diagnostics };
}
function roomFor(config, clocks, notes) {
    const wide = clocks.slice(0, 3).map(c => { try { const plan = H.planFor(config, c.window_cycle_ticks).plan, map = new Map(Object.entries(c.windows).map(([id, l]) => [id, l.map(([s, e]) => OpenRange.from(s, e))])), room = withRoomForRandomAmounts(plan, map);
        const windows = Object.fromEntries([...room.windows].map(([id, l]) => [id, l.map(x => [x.start_inclusive, x.end_inclusive])])); return JSON.stringify(windows) === JSON.stringify(c.windows) ? null : { ...c, windows, why: c.why + "; with room for chance results" }; } catch (e) { notes.push("room for chance results: " + e.message.split("\n")[0]); return null; } }).filter(Boolean);
    return [...wide, ...clocks].slice(0, OFFER);
}
module.exports = { propose, planOf, placesOf, settle };
