const { key } = require("./model.js"), takt = require("./takt.js"), { walk } = require("./walk.js"), { gates } = require("./lanecheck.js"), { waits } = require("./tile.js");
const mod = (a, b) => ((a % b) + b) % b, itemOf = s => key(s[0] === "{" ? JSON.parse(s) : s);
function lanesOf(copies, b, config) {
    const { reach, lanes } = copies.ways[0](), out = new Map(), T = b.T, flow = new Map();
    for (const [id, all] of reach) for (const r of all) { const i = id.indexOf("/"), l = out.get(r.lane) ?? { name: r.lane.name, lane: r.lane, slot: 64 / r.lane.speed, stack: r.lane.stack, supply: r.lane.supply, takers: [] };
        l.takers.push({ share: 1 / all.length, arm: copies.base(id.slice(0, i)), copy: r.copy, item: id.slice(i + 1), at: (r.edge - r.length / 2) / r.lane.speed }); out.set(r.lane, l); }
    return [...out.values()];
}
function formulaHands(b, config, opt) {
    const m = takt.modelOf(config, b.hands), c = takt.place(m, Math.round(b.T / m.cycle.toDecimal()), opt ?? {}), out = new Map();
    for (const id of b.n.keys()) { const h = c.hands_of.get(id), l = h ? h.map(x => ({ t: Math.floor(x.t), item: itemOf(x.item) })) : (c.starts_of.get(id) ?? []).map(t => ({ t: Math.floor(t), item: null })); if (!l.length) return null; out.set(id, l.sort((x, y) => x.t - y.t)); }
    return out;
}
function pace(b, hands, lanes) {
    const T = b.T, arms = new Map(b.model.arms.map(a => [a.id, a])), notes = [];
    for (const l of lanes) {
        const own = [...new Set(l.takers.map(t => t.arm))], items = l.takers[0].item; let use = 0; for (const t of l.takers) use += (hands.get(t.arm) ?? []).filter(h => h.item === t.item).length * Math.ceil(arms.get(t.arm).items.find(i => i.key === t.item).hand / l.stack) * l.stack * t.share; l.use = use / T / l.supply;
        if (l.use < 0.95 || own.length !== 1 || l.takers[0].share < 1) { l.wait = null; continue; }
        const list = hands.get(own[0]).filter(h => h.item === items), k = Math.ceil(arms.get(own[0]).items.find(i => i.key === items).hand / l.stack), one = l.takers.filter(t => t.arm === own[0]), copies = one.length, delta = copies > 1 ? one[1].at - one[0].at : 0;
        const at = list.map(h => h.t), even = at.map((_, i) => i * T / at.length), W = x => Math.max(...waits(x.map(Math.round), k, T, copies, delta, l.slot).flat());
        l.wait = W(at); const we = W(even); if (we < l.wait || we === 0) { const mean = at.reduce((s, t, i) => s + t - even[i], 0) / at.length; list.forEach((h, i) => h.t = Math.round(mean + even[i])); l.wait = we; }
        notes.push(`${l.name} ${(100 * l.use).toFixed(0)}% full, hands every ${(T / at.length).toFixed(0)} ticks, copies ${delta} ticks apart: longest wait on a lane that never stands ${l.wait}`);
    }
    return notes;
}
function space(b, hands, len) {
    for (const a of b.model.arms) { const l = hands.get(a.id); if (!l || a.source.kind !== "lane") continue; const it = a.items[0], gap = Math.min(Math.floor(b.T / l.length), len(it) - it.pickup + it.cycle); l.sort((x, y) => x.t - y.t);
        for (let round = 0; round < 3; round++) for (let i = 0; i < l.length; i++) { const p = i ? l[i - 1].t : l[l.length - 1].t - b.T; if (l.length > 1 && l[i].t < p + gap) l[i].t = p + gap; } }
}
function windowsOf(b, hands, shift, out_len, len, shifted, spare = 0, seldom = false) {
    const T = b.T, w = {}; for (const a of b.model.arms) { const h = hands.get(a.id); if (!h) continue; const on = new Uint8Array(T), s = shifted(a) ? shift : 0, ts = [...new Set(h.map(x => mod(x.t + s, T)))].sort((x, y) => x - y);
        ts.forEach((t, i) => { const next = i + 1 < ts.length ? ts[i + 1] : ts[0] + T, n = a.source.kind === "lane" ? len(a.items[0]) : out_len; for (let k = 0; k < Math.max(1, Math.min(n, next - t - 1)); k++) on[mod(t + k, T)] = 1; if (spare && (!seldom || i % 8 < 2) && b.ends.includes(a.id) && next - t > 2 * a.items[0].cycle) for (let k = 0; k < out_len; k++) on[mod(t + Math.max(a.items[0].cycle, Math.round((next - t) * spare)) + k, T)] = 1; });
        const l = []; for (let t = 0; t < T; t++) if (on[t]) { if (l.length && l.at(-1)[1] === t - 1) l.at(-1)[1] = t; else l.push([t, t]); } w[a.id] = l; }
    for (const p of b.model.placements) if (p.placer.startsWith("drill") && b.model.nodes.get(p.to)?.kind !== "lane") w[p.placer] = [[0, T - 1]]; return w;
}
function holdsAlone(b, windows, L, cycles, start = 0) {
    const k = L / b.T, r = walk(b.model, { T: L, n: new Map([...b.n].map(([i, v]) => [i, v * k])), due: new Map(), slack: 0 }, { cold: true, windows: gates(windows, L, start), cycles }), over = r.repeat || Math.max(1, r.record.length >> 1), last = r.record.slice(-over);
    const got = b.ends.reduce((s, id) => s + last.reduce((x, c) => x + (c.get(id)?.length ?? 0), 0), 0), want = b.ends.reduce((s, id) => s + b.n.get(id) * k * over, 0);
    return { holds: got >= want - (r.repeat ? 0 : 1), idle: r.misses.slice(-over).reduce((x, y) => x + y, 0) / over * 3600 / L };
}
function phases(b, make, slot, step, cycles) {
    const ok = []; for (let s = 0; s < slot; s += step) { const r = holdsAlone(b, make(s), b.L ?? b.T, cycles); ok.push(r.holds ? (r.idle < 0.5 ? 2 : 1) : 0); }
    const runs = []; for (const level of [2, 1]) { const N = ok.length; if (ok.every(x => x >= level)) { runs.push({ level, from: 0, size: N, mid: Math.floor(N / 2) * step }); continue; }
        for (let i = 0; i < N; i++) if (ok[i] >= level && ok[mod(i - 1, N)] < level) { let n = 1; while (ok[mod(i + n, N)] >= level) n++; runs.push({ level, from: i * step, size: n, mid: mod(i + (n >> 1), N) * step }); } }
    return { ok, runs: runs.sort((x, y) => y.level - x.level || y.size - x.size) };
}
module.exports = { lanesOf, formulaHands, pace, space, windowsOf, holdsAlone, phases };
