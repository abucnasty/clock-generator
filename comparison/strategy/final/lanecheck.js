const { key, dist } = require("./model.js"), { Lane } = require("./lane.js"), { walk } = require("./walk.js");
const { sharedLaneRunsOf } = dist("crafting/shared-lanes/shared-lane-verdict.js"), { lineEndsOf } = dist("crafting/shared-lanes/shared-lane-model.js"), { fraction } = dist("data-types/fraction.js");
const mod = (a, b) => ((a % b) + b) % b;
function copiesOf(config, model, copies_opt = {}) {
    let runs; try { runs = sharedLaneRunsOf(config); } catch { return null; }
    if (!runs.lanes.some(l => l.shared)) return null;
    const layout0 = runs.readings[0].layouts[0], count = 1 + layout0.copies.later.length, held = c => c === 0 || layout0.copies.later[c - 1] === "whole" ? null : layout0.copies.later[c - 1];
    const nodes = new Map(), arms = [], placements = [], base = id => id.split("#")[0], has = (c, id) => { const h = held(c); return !h || h.has(id); };
    const lane_keys = new Set([...model.nodes.values()].filter(n => n.kind === "lane").map(n => n.key));
    for (const [k, n] of model.nodes) if (lane_keys.has(k)) nodes.set(k, n);
    for (let c = 0; c < count; c++) {
        const name = k => c === 0 || lane_keys.has(k) ? k : k + "#" + c;
        for (const [k, n] of model.nodes) if (!lane_keys.has(k) && has(c, k)) nodes.set(name(k), { ...n, key: name(k), ...(n.entity && { entity: name(n.entity) }) });
        for (const a of model.arms) if (has(c, a.id)) arms.push({ ...a, id: name(a.id), copy: c, base: a.id, items: a.items.map(i => ({ ...i, from: name(i.from), to: name(i.to), from_lanes: i.from_lanes.map(name) })) });
        for (const p of model.placements) if (has(c, p.placer)) placements.push({ ...p, placer: name(p.placer), to: name(p.to) });
    }
    const all = { copies: count, facts: model.facts, nodes, arms, placements };
    const ways = runs.readings.flatMap(({ under, layouts }) => layouts.map(layout => () => {
        const reach = new Map(), lanes = [];
        for (const row of layout.rows) { if (row.copies * row.takers.length < 2) continue;
            const belt = under.belts.find(b => b.id === row.belt_id), l = belt.lanes[row.lane - 1], n = model.nodes.get(`belt:${row.belt_id}/lane:${row.lane}`)?.lane; if (!n) continue;
            const speed = n.tiles_per_tick * 256, cap = speed / 64 * l.stack_size, f = l.supply_rate === undefined ? null : fraction(l.supply_rate), infinite = l.lane_end?.kind === "infinite";
            const lane = new Lane({ speed, stack: l.stack_size, supply: f ? f.toDecimal() / 60 : cap, drain: infinite ? cap : 0, tiles: row.length_tiles, cuts: infinite || copies_opt.cuts === false ? null : lineEndsOf(row, l.underground_entrances) });
            lane.item = key(l.ingredient); lane.name = `belt:${row.belt_id}/lane:${row.lane}`; lanes.push(lane);
            for (const t of row.takers) { const id = t.copy ? t.inserter_id + "#" + t.copy : t.inserter_id; const at = { lane, side: row.lane, edge: Math.round(t.edge_tiles * 256), length: Math.round(t.length_tiles * 256), copy: t.copy }, k = id + "/" + lane.item, near = model.arms.find(a => a.id === t.inserter_id)?.conf.source.near_lane; reach.set(k, [...reach.get(k) ?? [], at].sort((x, y) => (y.side === near) - (x.side === near))); }
        }
        return { reach, lanes };
    }));
    const lane_arms = model.arms.filter(a => a.source.kind === "lane"), share = (c, n) => { const h = held(c); if (!h) return 1; const all = lane_arms.reduce((s, a) => s + (n.get(a.id) ?? 0), 0); return all ? lane_arms.reduce((s, a) => s + (h.has(a.id) ? n.get(a.id) ?? 0 : 0), 0) / all : 1; };
    return { model: all, count, base, ways, share };
}
const gates = (windows, L, start = 0) => { const m = new Map(); for (const id in windows) { if (id.startsWith("drill")) continue; const w = new Uint8Array(L); for (const [s, e] of windows[id]) for (let t = s; t <= e; t++) w[mod(t + 1 - start, L)] = 1; m.set(id, w); } return m; };
function laneCheck(copies, n, ends, clock, opt = {}) {
    const L = clock.window_cycle_ticks, k = L / opt.T, own = gates(clock.windows, L, opt.start), windows = new Map(), N = new Map();
    for (const a of copies.model.arms) { if (own.has(a.base)) windows.set(a.id, own.get(a.base)); if (n.has(a.base)) N.set(a.id, n.get(a.base) * k); }
    const out = { holds: true, short: [], idle: 0, repeat: Infinity, wait: 0 };
    for (const way of copies.ways) {
        const { reach, lanes } = way(), r = walk(copies.model, { T: L, n: N, due: new Map(), slack: 0 }, { cold: true, windows, cycles: opt.cycles ?? 60, trial: opt.trial, reach, lanes });
        const over = r.repeat || Math.max(1, r.record.length >> 1), last = r.record.slice(-over); out.repeat = Math.min(out.repeat, r.repeat); out.cycles = r.cycles; out.last = last; out.lanes = lanes;
        for (const a of copies.model.arms) { if (!N.has(a.id)) continue;
            for (const c of last) for (const x of c.get(a.id) ?? []) if (a.source.kind === "lane") out.wait = Math.max(out.wait, x.end - x.t);
}
        for (let c = 0; c < copies.count; c++) { let got = 0, want = 0; for (const a of copies.model.arms) if (a.copy === c && ends.includes(a.base) && N.has(a.id)) { got += last.reduce((s, x) => s + (x.get(a.id)?.length ?? 0), 0); want += N.get(a.id) * over; }
            if (got < want * copies.share(c, n) - (r.repeat ? 1e-6 : 1)) { out.holds = false; out.short.push([c + 1, +(got / want).toFixed(3)]); } else if (got > want + (r.repeat ? 0 : 1)) out.over = [c + 1, +(got / want).toFixed(3)]; }
        out.idle = Math.max(out.idle, r.misses.slice(-over).reduce((x, y) => x + y, 0) / over * 3600 / L / copies.count);
        if (!out.holds) break;
    }
    return out;
}
module.exports = { copiesOf, laneCheck, gates };
const { lossesOf } = require("./clock.js");
function stopOf(b, copies) {
    const own = Math.max(0, ...b.model.arms.filter(a => b.n.get(a.id)).flatMap(a => a.items.map(i => { const l = b.model.nodes.get(i.to).input_limits?.limits.find(x => key(x.item) === i.key)?.limit; return l ? (l + i.hand) / i.hand * b.T / b.n.get(a.id) : 0; })));
    const { reach, lanes } = copies.ways[0](), need = new Map(); for (const a of copies.model.arms) for (const i of a.items) { const l = reach.get(a.id + "/" + i.key) ?? []; for (const r of l) need.set(r.lane, (need.get(r.lane) ?? 0) + (b.n.get(a.base) ?? 0) / a.items.length * i.hand / b.T / l.length); }
    return Math.min(1800, Math.ceil(own + Math.max(0, ...lanes.map(l => l.full * l.stack / (need.get(l) || Infinity)))));
}
function lossCheck(copies, b, clock, opt = {}) {
    const L = clock.window_cycle_ticks, out = []; for (const trial of lossesOf(b.model, b.ends, L, opt.stop ?? stopOf(b, copies) + b.T, opt.places ?? 4, opt.parts ?? 4)) {
        const t = trial.arms ? { ...trial, arms: new Set(copies.model.arms.filter(a => trial.arms.has(a.base)).map(a => a.id)) } : trial;
        const r = laneCheck(copies, b.n, b.ends, clock, { T: b.T, cycles: Math.ceil(trial.to / L) + (opt.cycles ?? 200), trial: t }); if (!r.holds) { out.push([trial.item?.split("|")[0] ?? "output", trial.from, trial.to, JSON.stringify(r.short)]); if (out.length >= (opt.most ?? 1)) break; }
    }
    return out;
}
Object.assign(module.exports, { stopOf, lossCheck });
