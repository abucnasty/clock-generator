const { key } = require("./model.js");
const gcd = (a, b) => b ? gcd(b, a % b) : a, mod = (a, b) => ((a % b) + b) % b;
const merged = l => { l.sort((a, b) => a[0] - b[0]); const m = []; for (const x of l) { const p = m[m.length - 1]; if (p && x[0] <= p[1] + 1) p[1] = Math.max(p[1], x[1]); else m.push([...x]); } return m; };
const wrap = (a, len, T) => { a = mod(a, T); const e = a + len - 1; return len >= T ? [ [0, T - 1]] : e < T ? [ [a, e]] : [ [a, T - 1], [0, e - T]]; };
function terminalsOf(model, n) {
    const usedFrom = new Set(model.arms.flatMap(b => b.items.flatMap(i => [i.from, ...i.from_lanes])));
    const destroyed = model.facts.target.counts === "destroyed";
    return model.arms.filter(a => n.has(a.id) && (destroyed ? a.source.storage?.constant_supply === true
        : a.sink.kind !== "machine" && (a.sink.storage?.constant_supply || !a.items.some(i => usedFrom.has(i.to)))));
}
function duesOf(terminals, n, T, turns) {
    const due = new Map(), groups = [];
    for (const a of terminals) {
        const keys = turns === "source" ? [a.source.key] : [a.source.key, ...(a.sink.kind === "lane" ? a.items.map(i => i.to) : [])];
        const hit = groups.filter(g => keys.some(k => g.keys.has(k)));
        const g = { keys: new Set(keys), arms: [a] };
        for (const h of hit) { h.keys.forEach(k => g.keys.add(k)); g.arms.unshift(...h.arms); groups.splice(groups.indexOf(h), 1); }
        groups.push(g);
    }
    for (const g of groups) g.arms.forEach((a, j) => due.set(a.id, Math.floor(j * T / n.get(a.id) / g.arms.length)));
    return due;
}
function envelope(run, model, n, T, over) {
    const total = run.record.length, from = total - over, out = new Map(), jitter = new Map(), bad = [];
    for (const a of model.arms) {
        if (!n.has(a.id)) continue;
        const N = n.get(a.id), abs = [];
        run.record.forEach((c, i) => { for (const x of c.get(a.id) ?? []) abs.push({ t: i * T + (x.topped ? x.end : x.t), it: x.it, parts: (x.topped ?? []).map(p => p - x.end) }); });
        const seen = run.record.slice(from).reduce((s, c) => s + (c.get(a.id)?.length ?? 0), 0), before = abs.length - seen;
        if (seen !== N * over) bad.push(`${a.id}: ${seen} hands in ${over} window cycles, ${N * over} planned`);
        const p = [], lo = [];
        for (let j = 0; j < Math.min(seen, N * over); j++) {
            const i = j % N, c = Math.floor(j / N), r = abs[before + j].t - (from + c) * T;
            p[i] = Math.max(p[i] ?? -Infinity, r); lo[i] = Math.min(lo[i] ?? Infinity, r);
        }
        const parts = [];
        for (let i = 0; i < N && before + i < abs.length; i++) for (const d of abs[abs.length - N + i]?.parts ?? []) parts.push((p[i] ?? 0) + d);
        out.set(a.id, { hands: p, parts }); jitter.set(a.id, Math.max(0, ...p.map((x, i) => x - lo[i])));
    }
    return { out, jitter, bad };
}
function windowsOf(env, model, T, shift = 0, mlen = 1, reach = 1) {
    const windows = {};
    for (const a of model.arms) {
        const e = env.get(a.id); if (!e) continue;
        const it = a.items[0], len = a.source.kind === "lane" ? (it.cycle - 2) * reach : mlen, marks = new Uint8Array(T);
        const open = (t, l) => { for (let i = 0; i < l; i++) marks[mod(t - 1 + shift + i, T)] = 1; };
        const all = [...e.hands].sort((x, y) => x - y);
        all.forEach((t, i) => { const next = i + 1 < all.length ? all[i + 1] : all[0] + T; open(t, Math.max(1, Math.min(len, next - t - 2))); if (next - t === it.cycle) open(t, it.cycle); });
        e.parts.forEach(t => open(t, 1));
        const list = [];
        for (let t = 0; t < T; t++) if (marks[t]) { if (list.length && list[list.length - 1][1] === t - 1) list[list.length - 1][1] = t; else list.push([t, t]); }
        if (list.length) windows[a.id] = list;
    }
    for (const p of model.placements) if (p.placer.startsWith("drill") && model.nodes.get(p.to)?.kind !== "lane") windows[p.placer] = [[0, T - 1]];
    return windows;
}
const unsparing = (b, a) => b.ends.includes(a.id) && a.source.kind === "container" || a.sink.kind === "container" && !a.sink.storage?.constant_supply && new Set(b.model.arms.flatMap(x => x.items.filter(i => i.to === a.sink.key).map(i => i.key))).size > 1;
function spared(b, windows, k) {
    const T = b.T, out = {}, arms = new Map(b.model.arms.map(a => [a.id, a]));
    for (const id in windows) { const l = windows[id], a = arms.get(id), all = []; if (!a) { out[id] = [[0, k * T - 1]]; continue; }
        for (let c = 0; c < k; c++) for (const [x, y] of l) all.push([x + c * T, y + c * T]);
        let g = -1, at = 0; l.forEach((x, i) => { const n = i + 1 < l.length ? l[i + 1][0] : l[0][0] + T; if (n - x[1] > g) { g = n - x[1]; at = x[0]; } });
        const C = a.items[0].cycle; if (!b.fixed?.[id] && !unsparing(b, a) && g > 2 * C) all.push(...wrap((k - 1) * T + at + Math.max(C, g >> 1), a.items[0].pickup + 1, k * T));
        out[id] = merged(all); }
    return out;
}
function sparedAll(b, windows) {
    const T = b.T, out = {}, arms = new Map(b.model.arms.map(a => [a.id, a]));
    for (const id in windows) { const l = windows[id], a = arms.get(id); out[id] = l; if (!a || b.fixed?.[id] || unsparing(b, a)) continue;
        const it = a.items[0], main = a.source.kind === "machine" ? a.source.yield.results.find(r => key(r.item) === it.key) : null, B = main && a.source.output_block.per_result.find(x => key(x.item) === it.key)?.ingredients_blocked_at;
        if (!(a.items.length > 1 || main && a.source.production.inputs.length > 0 && B < it.hand + main.amount)) continue;
        const all = l.map(x => [...x]); l.forEach((x, i) => { const g = (i + 1 < l.length ? l[i + 1][0] : l[0][0] + T) - x[1]; if (g > 2 * it.cycle) all.push(...wrap(x[0] + Math.max(it.cycle, g >> 1), it.pickup + 1, T)); });
        out[id] = merged(all); }
    return out;
}
function lossesOf(model, ends, T, stop, places = 4, parts = 4) {
    const items = new Set(model.arms.flatMap(a => a.source.kind === "machine" ? [] : a.items.map(i => i.key)));
    const taken = model.arms.filter(a => ends.includes(a.id) && a.source.kind === "machine").map(a => a.id);
    const kinds = [...(taken.length ? [{ arms: new Set(taken) }] : []), ...[...items].map(item => ({ item }))], out = [];
    for (const kind of kinds) for (let part = parts; part >= 1; part--) for (let place = 0; place < places; place++) {
        const from = 3 * T + Math.floor(place * T / places); out.push({ ...kind, from, to: from + Math.ceil(stop * part / parts) });
    }
    return out;
}
function openKits(b) {
    const out = [], arms = b.model.arms.filter(a => b.n.has(a.id));
    for (const M of b.model.nodes.values()) { if (M.kind !== "machine" || !M.production.inputs.length) continue; const main = M.yield.results.find(r => r.main) ?? M.yield.results[0], B = M.output_block.per_result.find(x => key(x.item) === key(main.item))?.ingredients_blocked_at;
        const H = Math.max(0, ...arms.flatMap(a => a.items.filter(i => i.from === M.key && i.key === key(main.item)).map(i => i.hand))); if (B === undefined || !H || B >= H) continue;
        for (const i of M.production.inputs) { const feeders = arms.filter(a => a.items.some(x => x.to === M.key && x.key === key(i.item))); if (!feeders.length) continue;
            const g = feeders[0].items.find(x => x.to === M.key && x.key === key(i.item)).hand * main.expected_per_craft / i.per_craft; let K = 0, open = false;
            for (let k = 1; k <= 64; k++) { const w = +(k * g % H).toFixed(4); if (w < 1e-3 || H - w < 1e-3) { K = k; break; } if (w >= B) open = true; }
            if (open) out.push({ machine: M.key, item: key(i.item), feeders: feeders.map(a => a.id), K: K || 64 }); } }
    return out;
}
function kitMoments(b, kits, windows, L, most) {
    const rows = kits.map(x => { const l = x.feeders.flatMap(id => { const C = b.model.arms.find(a => a.id === id).items[0].cycle; return (windows[id] ?? []).flatMap(([s, e]) => { const at = []; for (let t = e; t >= s; t -= C) at.push((t + 2) % L); return at; }); });
        return [...new Set(l)].sort((p, q) => p - q).slice(0, 2 * x.K).map(at => ({ item: x.item, at })); });
    const out = new Map(); for (let i = 0; out.size < most && rows.some(r => i < r.length); i++) for (const r of rows) if (i < r.length && out.size < most) out.set(r[i].item + r[i].at, r[i]);
    return [...out.values()];
}
function joined(b, env) {
    const T = b.T, out = new Map(), takes = new Map(), arms = b.model.arms.filter(a => env.get(a.id)?.hands.length), lead = new Map();
    for (const a of arms) if (a.source.kind === "machine") takes.set(a.source.key, [...takes.get(a.source.key) ?? [], ...env.get(a.id).hands.map(t => mod(t, T))]);
    for (const a of arms) { const e = env.get(a.id), k = JSON.stringify([a.items[0].from, a.items[0].to, a.items.length, e.hands.length]); if (!lead.has(k)) lead.set(k, a.id); const hands = env.get(lead.get(k)).hands.map(t => mod(t, T)).sort((x, y) => x - y), M = a.sink;
        if (M.kind !== "machine" || a.items.length > 1 || e.parts.length || hands.length < 2) { out.set(a.id, e.parts.length ? e : { hands, parts: [] }); continue; }
        const it = a.items[0], C = it.cycle, L = M.input_limits.limits.find(l => key(l.item) === it.key)?.limit ?? 0, per = M.production.inputs.find(i => key(i.item) === it.key)?.per_craft ?? 0, c = M.production.ticks_per_craft, off = takes.get(M.key) ?? [], sibs = arms.filter(x => x.items[0].from === it.from && x.items[0].to === it.to).length;
        let from = 0, gap = -1; hands.forEach((t, i) => { const g = t - (i ? hands[i - 1] : hands[hands.length - 1] - T); if (g > gap) { gap = g; from = i; } });
        const l = hands.map((_, i) => hands[(from + i) % hands.length] + (from + i >= hands.length ? T : 0)), done = []; let head = l[0], r = 0;
        for (const t of l) { const at = done.length ? done[done.length - 1] + C : t, over = (r + 1) * sibs * it.hand - it.hand - (L - 1);
            if (done.length && at <= t && !off.some(x => mod(x - at, T) < t - at) && (over <= 0 || at - head >= c * Math.ceil(over / per) + 2)) { done.push(at); r++; } else { done.push(t); head = t; r = 1; } }
        out.set(a.id, { hands: done.map(t => mod(t, T)).sort((x, y) => x - y), parts: [] }); }
    return out;
}
module.exports = { joined, gcd, mod, merged, wrap, terminalsOf, duesOf, envelope, windowsOf, spared, sparedAll, lossesOf, openKits, kitMoments };
