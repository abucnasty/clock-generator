const { copiesOf, laneCheck, lossCheck } = require("./lanecheck.js"), P = require("./place.js"), { walk } = require("./walk.js");
const repeated = (base, last, k, T) => { const out = {}; for (const id in base) { const l = []; for (let i = 0; i < k; i++) for (const [s, e] of (i === k - 1 ? last : base)[id]) { const p = l.at(-1); if (p && s + i * T <= p[1] + 1) p[1] = Math.max(p[1], e + i * T); else l.push([s + i * T, e + i * T]); } out[id] = l; } return out; };
function* paced(config, b, copies, notes) {
    const list = P.lanesOf(copies, b, config), ends = new Set(b.ends), T = b.T, slot = Math.round(T / Math.max(...b.ends.map(e => b.n.get(e)))), step = Math.max(1, Math.round(slot / 36));
    const work = T * b.model.arms.length, cycles = Math.max(10, Math.min(70, Math.round(2e5 / work)));
    for (const [name, len] of [["an arm cycle", i => i.cycle], ["an arm cycle less 2", i => i.cycle - 2]]) {
        let hands; try { hands = P.formulaHands(b, config); } catch (e) { notes.push("lanes: no formula: " + e.message.split("\n")[0]); return; } if (!hands) return;
        notes.push(...P.pace(b, hands, list)); P.space(b, hands, len);
        for (const [how, k, spare, seldom] of [["no spare start", 1, 0], ["a spare output start in two of 8 slots", Math.ceil(8 / Math.max(...b.ends.map(e => b.n.get(e)))), 0.5, true], ["a spare output start in every slot", 1, 0.5]]) { if (k * T > 9000) continue;
            for (const olen of [1, 6]) {
                const inputs = a => !ends.has(a.id), one = (s, sp) => P.windowsOf(b, hands, s, olen, len, inputs, sp, seldom), make = k === 1 ? s => one(s, spare) : s => repeated(one(s, 0), one(s, spare), k, T);
                const { runs } = P.phases({ ...b, L: k * T }, make, slot, k === 1 ? step : step * 2, Math.max(8, Math.ceil(cycles / k)));
                for (const run of runs.filter(x => x.size > 1 || slot <= step * 2).slice(0, 2)) yield { windows: make(run.mid), L: k * T, k: k > 1 ? k : 0, len: olen, source: "lane", size: run.size * step, how: `paced by the lane, belt windows of ${name}, inputs in the middle of ${run.size} phases that hold, ${how}`, ok: 0, back: 0, idle: 0 };
            } }
    }
}
function longer(b, windows, L, more) {
    const out = {}; for (const id in windows) { const a = b.model.arms.find(a => a.id === id), l = windows[id]; if (!a || a.source.kind !== "lane" || !l.length || l[0][1] - l[0][0] >= L - 1) { out[id] = l; continue; }
        const on = new Uint8Array(L), wraps = l.length > 1 && l[0][0] === 0 && l.at(-1)[1] === L - 1, list = wraps ? [...l.slice(1, -1), [l.at(-1)[0], L + l[0][1]]] : l;
        list.forEach(([s, e], i) => { const next = i + 1 < list.length ? list[i + 1][0] : list[0][0] + L; for (let t = s; t <= Math.max(e, Math.min(e + more, next - 3)); t++) on[t % L] = 1; });
        const w = []; for (let t = 0; t < L; t++) if (on[t]) { if (w.length && w.at(-1)[1] === t - 1) w.at(-1)[1] = t; else w.push([t, t]); } out[id] = w; }
    return out;
}
function onCopies(b, copies) {
    const ticks = Math.max(8000, Math.min(20000, 4e6 / copies.model.arms.length)), T = b.T;
    const test = x => { const r = laneCheck(copies, b.n, b.ends, { window_cycle_ticks: x.L, windows: x.windows }, { T, cycles: Math.max(8, Math.ceil(ticks / x.L)) }); return { ...x, lane: r, how: `${x.how}; lanes: ${r.holds ? "every copy holds" : `copy ${r.short[0]?.[0]} makes ${r.short[0]?.[1]}`}, ${r.idle.toFixed(0)} idle looks, longest wait ${r.wait}` }; };
    const starts = x => x.source !== "lane" || Array.from({ length: 12 }, (_, i) => Math.floor(i * x.L / 12)).every(s => P.holdsAlone(b, x.windows, x.L, Math.max(8, Math.ceil(ticks / x.L)), s).holds);
    const back = x => x.returns ??= starts(x) && lossCheck(copies, b, { window_cycle_ticks: x.L, windows: x.windows }, { places: 2, parts: 1, most: 1, cycles: Math.max(12, Math.min(200, Math.ceil(ticks / x.L))) }).length === 0;
    return { test, back };
}
function choose(config, b, found, { spared, notes }) {
    const copies = copiesOf(config, b.model); if (!copies) { notes.push("lanes: none laid out"); return found; }
    const on = onCopies(b, copies), back = on.back, seen = new Set(), pool = [], test = x => { const id = JSON.stringify([x.L, x.windows]); if (seen.has(id)) return; seen.add(id); pool.push(on.test(x)); return pool.at(-1); };
    const holding = () => pool.filter(x => x.lane.holds).sort((x, y) => Math.round(x.lane.idle) - Math.round(y.lane.idle) || (y.size ?? 0) - (x.size ?? 0));
    for (const x of found.slice(0, 8)) test(x);
    if (!holding().some(x => x.lane.idle < 0.5 && back(x))) for (const x of paced(config, b, copies, notes)) test(x);
    if (!holding().some(back)) { const hand = Math.max(...P.lanesOf(copies, b).flatMap(l => l.takers.map(t => Math.ceil(b.model.arms.find(a => a.id === t.arm).items.find(i => i.key === t.item).hand / l.stack) * l.slot)));
        for (const x of pool.filter(x => !x.lane.holds).slice(0, 8)) for (let y = x, round = 0; round < 2 && y && !y.lane.holds; round++) { const more = hand * (Math.max(1, Math.min(copies.count - 1, Math.ceil((y.lane.wait - 5) / hand))) + round); y = test({ ...x, windows: longer(b, x.windows, x.L, more), how: `${x.how.split("; lanes:")[0]}, belt windows open ${more} ticks longer` }); } }
    const list = holding(), first = []; for (const x of list) { if (first.length >= 5) break; if (first.some(y => y.how === x.how)) continue; if (back(x)) first.push(x); }
    notes.push(`lanes: ${pool.length} tried, ${list.length} hold, ${first.length} of ${list.filter(x => x.returns !== undefined).length} come back`);
    return [...first, ...list.filter(x => !first.includes(x)), ...pool.filter(x => !x.lane.holds).sort((x, y) => (y.lane.short[0]?.[1] ?? 0) - (x.lane.short[0]?.[1] ?? 0))].slice(0, 6);
}
module.exports = { choose, paced, longer, onCopies: (config, b) => { const copies = copiesOf(config, b.model); if (!copies) return () => true; const on = onCopies(b, copies); return x => { const y = on.test(x); return y.lane.holds && on.back(y); }; } };
