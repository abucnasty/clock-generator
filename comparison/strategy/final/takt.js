const path = require("path");
const H = require(path.join(__dirname, "../harness/score.js")); const { dist } = H;
const { toPlannerFacts } = dist("crafting/facts/to-planner-facts.js");
const { OutputCyclePlan } = dist("crafting/sequence/cycle/output-cycle.js");
const { createEntityRegistryFromConfig } = dist("crafting/sequence/config-registry.js");
const { TargetProductionRate } = dist("crafting/generate/target-production-rate.js");
const { withInternalTerminalSwingCount } = dist("crafting/generate/output-swing-pass.js");
const { fraction } = dist("data-types/fraction.js");
const EPS = 1e-6, T_MAX = 2400;
const name = it => typeof it === "string" ? it : JSON.stringify(it);
const gcd = (a, b) => b ? gcd(b, a % b) : a;
function modelOf(config, balanced) {
    const keyOf = it => typeof it === "string" ? it : `${it.name}|${it.quality ?? "normal"}`;
    const scaleOf = (id, transfers, item) => { const want = balanced?.get(id)?.get(keyOf(item)); if (want === undefined) return 1;
        const sum = transfers.filter(x => keyOf(x.item_name) === keyOf(item)).reduce((s, x) => s + x.transfer_count.get_numerator / x.transfer_count.get_denominator, 0); return Math.abs(want - sum) < 1e-9 ? 1 : want / sum; };
    const facts = toPlannerFacts(config);
    const one = withInternalTerminalSwingCount(config, 1), target = TargetProductionRate.fromConfig(one.setpoint);
    const plan = OutputCyclePlan.create(target, createEntityRegistryFromConfig(one), one, fraction(1), one.overrides);
    const cycle = plan.total_duration_ticks;
    const hands = new Map();
    plan.entity_transfer_map.forEach((v, k) => hands.set(k.id, v.item_transfers.map(t => ({ item: name(t.item_name), n: t.transfer_count.get_numerator / t.transfer_count.get_denominator * scaleOf(k.id, v.item_transfers, t.item_name) }))));
    const nodes = new Map();
    for (const x of facts.nodes) {
        if (x.kind === "machine") {
            const main = x.yield.results.find(r => r.main) ?? x.yield.results[0], block = x.output_block.per_result.find(b => name(b.item) === name(main.item)) ?? x.output_block.per_result[0] ?? { ingredients_blocked_at: Infinity, stack: Infinity };
            nodes.set(x.key, { key: x.key, kind: "machine", c: x.production.ticks_per_craft, a: main.expected_per_craft, item: name(main.item), base: main.amount,
                B: x.production.inputs.length === 0 ? Infinity : block.ingredients_blocked_at, stack: block.stack,
                inputs: new Map(x.production.inputs.map(i => [name(i.item), { per: i.per_craft, L: x.input_limits.limits.find(l => l.kind === "ingredient" && name(l.item) === name(i.item))?.limit ?? Infinity }])) });
        } else if (x.kind === "container" && !x.storage.constant_supply) nodes.set(x.key, { key: x.key, kind: "chest", c: 0, a: 1, base: 1, B: Infinity, stack: Infinity, inputs: new Map() });
    }
    const arms = new Map();
    for (const e of facts.edges) {
        if (e.via !== "inserter") continue;
        const arm = arms.get(e.entity) ?? { id: e.entity, from: nodes.has(e.from) ? e.from : null, source: e.from, to: nodes.has(e.to) ? e.to : null, sink: e.to, items: [], h: e.hand.by_item, R: e.rotation_ticks,
            g: e.from.startsWith("belt") ? Math.max(1, e.planned.pickup) - 1 : 0, C: e.planned.cycle, fuel: true };
        arm.items.push(name(e.item)); arm.fuel &&= e.lands_in === "fuel"; arms.set(e.entity, arm);
    }
    const groups = new Map(), own = [];
    for (const arm of arms.values()) {
        const flow = hands.get(arm.id);
        if (flow === undefined || arm.fuel || (arm.from === null && arm.to === null)) { own.push(arm.id); continue; }
        const key = JSON.stringify([arm.from ?? arm.source, arm.to ?? arm.sink, [...arm.items].sort(), arm.h, arm.C]);
        const g = groups.get(key) ?? { ...arm, key, ids: [], flow: new Map() };
        g.ids.push(arm.id); for (const f of flow) g.flow.set(f.item, (g.flow.get(f.item) ?? 0) + f.n); groups.set(key, g);
    }
    const targets = new Set([name(facts.target.item)]);
    for (const g of groups.values()) g.target = g.to === null && g.items.some(i => targets.has(i));
    const drills = facts.edges.filter(e => e.via === "placement" && e.entity.startsWith("drill")).map(e => ({ id: e.entity, to: e.to, on_belt: !nodes.has(e.to) }));
    return { nodes, drills, groups: [...groups.values()], own, cycle, copies: facts.target.copies };
}
const handsIn = (g, k) => [...g.flow.values()].reduce((s, n) => s + Math.ceil(n * k - EPS), 0);
function periods(model) {
    const { cycle, groups } = model, ticks = cycle.toDecimal(), out = [];
    const floor = 2 * Math.max(...groups.map(g => g.C));
    for (let k = Math.max(1, Math.ceil(floor / ticks - EPS)), first = k; k * ticks <= T_MAX || k === first; k++) {
        let spare = 0;
        for (const g of groups) for (const n of g.flow.values()) spare += Math.ceil(n * k - EPS) - n * k;
        out.push({ k, spare: spare * 3600 / (k * ticks) });
    }
    return out.sort((a, b) => (Math.round(a.spare * 10) - Math.round(b.spare * 10)) || a.k - b.k);
}
function place(model, k, opt = {}) {
    const { nodes, groups, cycle } = model,  num = cycle.get_numerator * k, den = cycle.get_denominator, d = gcd(num, den), T = num / den;
    const notes = [], mod = x => ((x % T) + T) % T;
    const into = key => groups.filter(g => g.to === key), outOf = key => groups.filter(g => g.from === key);
    for (const g of groups) { g.n = handsIn(g, k); g.picks = null; g.drain = null; }
    const comp = new Map([...nodes.keys()].map(x => [x, x])), root = x => comp.get(x) === x ? x : root(comp.get(x));
    for (const g of groups) if (g.from && g.to) comp.set(root(g.from), root(g.to));
    for (const M of nodes.values()) {
        const outs = outOf(M.key); M.q = 1; if (M.kind !== "machine" || outs.length === 0) continue;
        const feeds = into(M.key), h = Math.max(...outs.map(g => g.h)), n_out = outs.reduce((s, g) => s + g.n, 0);
        const N = Math.min(100, ...feeds.flatMap(g => [...g.flow.keys()].map(i => M.inputs.get(i)).filter(Boolean).map(i => Math.floor((i.L - 1 + g.h) / i.per))));
        const S = M.B === Infinity ? M.stack : Math.min(M.stack, M.B - 1 + Math.floor(M.a * (N + 1)));
        for (; M.q < 4; M.q++) {
            const piece = h / M.q, crafts = piece / M.a;
            if (S < piece) continue;
            if (piece + M.a <= M.B) break;
            const t_block = M.c * Math.ceil((M.B - (M.a - 1)) / M.a);
            const late = feeds.some(g => { const R = Math.ceil(g.n / (n_out * M.q) / g.ids.length - EPS); return 2 + (R - 1) * g.C + g.g > t_block + g.R; });
            if (!late) break;
        }
        M.S = S; if (M.q > 1) notes.push(`${M.key}: hands of ${h} in ${M.q} takes (S ${S}, B ${M.B})`);
    }
    const risen = (M, g) => {
        if (M.kind !== "machine") return null;
        const feeds = into(M.key), counts = feeds.flatMap(f => [...f.flow.values()].map(r => Math.ceil(r * k - EPS))), n = g.n * M.q;
        const G = counts.reduce((x, y) => gcd(x, y), n), P = T / G, m = n / G, crafts = i => Math.ceil(i * g.h / M.q / M.a - EPS);
        const lead = 2 + Math.max(0, ...feeds.map(f => (Math.ceil(f.flow.size / f.ids.length) - 1) * f.C + f.g + f.R + 2));
        const room = P - 1 - lead, busy = M.c * crafts(m); if (busy > room && !opt.press) return null;
        notes.push(`${M.key}: takes as made`);
        const at = i => i % m === 0 ? i / m * P : Math.floor(i / m) * P + Math.max(i % m * P / m, lead + 1 + M.c * crafts(i % m) * Math.min(1, room / busy));
        return Array.from({ length: n }, (_, i) => at(i));
    };
    const ends = groups.filter(g => g.to === null && g.from !== null), by_comp = new Map();
    for (const g of ends.filter(g => g.target)) { const r = root(g.from); by_comp.set(r, [...(by_comp.get(r) ?? []), g]); }
    for (const g of ends) {
        const peers = by_comp.get(root(g.from)) ?? [], at = Math.max(0, peers.indexOf(g)), q = nodes.get(g.from).q;
        const phase = opt.together ? 0 : at * T / (g.n * q * Math.max(1, peers.length));
        const M = nodes.get(g.from), rel = outOf(M.key).length === 1 && !opt.even ? risen(M, g) : null;
        g.picks = Array.from({ length: g.n }, (_, m) => Array.from({ length: q }, (_, i) => mod(Math.floor(phase + (rel ? rel[m * q + i] : (m + i / q) * T / g.n)))));
    }
    const done = new Set();
    while (done.size < nodes.size) {
        let M = [...nodes.values()].find(x => !done.has(x.key) && outOf(x.key).every(g => g.picks !== null));
        if (M === undefined) {
            M = [...nodes.values()].filter(x => !done.has(x.key)).sort((a, b) => outOf(a.key).filter(g => !g.picks).length - outOf(b.key).filter(g => !g.picks).length)[0];
            for (const g of outOf(M.key).filter(g => !g.picks)) g.picks = Array.from({ length: g.n }, (_, m) => [mod(Math.floor((m + 0.5) * T / g.n))]);
            notes.push(`loop cut at ${M.key}`);
        }
        done.add(M.key);
        const takes = outOf(M.key).flatMap(g => g.picks.flatMap(p => p.map(tick => ({ tick, amount: g.h / p.length })))).sort((a, b) => a.tick - b.tick);
        if (takes.length === 0) takes.push({ tick: 0, amount: 1 });
        const total = takes.reduce((s, t) => s + t.amount, 0); let sum = 0;
        for (const t of takes) { t.share = sum / total; sum += t.amount; }
        const closeOf = (s, g) => Math.min(takes[(s + 1) % takes.length].tick + (s + 1 >= takes.length ? T : 0) - takes[s].tick, M.kind === "machine" ? M.c * Math.max(1, Math.floor((M.B - M.a) / M.a)) : Infinity) - 1 - g.g;
        const feeds = into(M.key).filter(g => !g.picks);
        for (const g of feeds) {
            g.wanted = [];
            for (const [item, rate] of g.flow) {
                const n = Math.ceil(rate * k - EPS), need = M.inputs.get(item), mine = Array.from({ length: n }, (_, m) => { let i = 0; while (i + 1 < takes.length && takes[i + 1].share <= m / n + EPS) i++; return { s: i, item, need }; });
                const count = new Map(); for (const w of mine) { w.r = count.get(w.s) ?? 0; count.set(w.s, w.r + 1); }
                for (const w of mine) { w.R = count.get(w.s); w.last = w.r === w.R - 1; }
                g.wanted.push(...mine);
            }
        }
        let spare = null; const outs = outOf(M.key);
        if (opt.drain && M.kind === "machine" && outs.length > 0 && feeds.length > 0) {
            const piece = Math.max(...outs.map(g => g.h)) / M.q, len = T / takes.length, g0 = outs[0];
            const quick = 2 + g0.R + 1 + 4 + Math.ceil(piece / M.a) * M.c <= len - 2, stuck = piece - 1 + M.a >= M.B;
            if (stuck && !quick) {
                const kinds = takes.map((_, s) => new Set(feeds.flatMap(g => g.wanted.filter(w => w.s === s).map(w => w.item))).size), first = kinds.indexOf(Math.max(...kinds));
                spare = new Map();
                for (let s = 0; s < takes.length; s++) {
                    if (kinds[s] === 0 || (opt.drain !== "all" && s !== first)) continue;
                    const before = Math.max(0, ...feeds.map(g => Math.ceil(g.wanted.filter(w => w.s === s && !w.last).length / g.ids.length) * g.C)), at = Math.max(g0.C, before + 2);
                    if (at > closeOf(s, g0)) continue;
                    spare.set(s, at);
                    const owner = outs.find(g => g.picks.some(p => p.includes(takes[s].tick))) ?? g0; owner.drain = (owner.drain ?? []).concat(owner.ids.map(() => mod(takes[s].tick + at)));
                    notes.push(`${M.key}: a spare start a T at ${takes[s].tick}+${at}`);
                }
            }
        }
        for (const g of feeds) {
            const arms = g.ids.length;
            for (const w of g.wanted) {
                const pace = w.need ? g.h / w.need.per * M.c : T / g.n;
                const over = w.need ? w.r * g.h - (w.need.L - 1) : 0, low = over > 0 ? M.c * Math.ceil(over / w.need.per) + 2 : 0;
                w.rel = Math.max(low, w.r * Math.min(pace, Math.max(0, closeOf(w.s, g) - 2) / w.R));
                if (spare?.has(w.s)) w.rel = w.last ? Math.max(low, spare.get(w.s)) : Math.max(low, w.r * g.C / arms);
            }
            const phi = opt.phi ?? 0;
            for (let s = 0; s < takes.length; s++) {
                const mine = g.wanted.filter(w => w.s === s).sort((a, b) => a.rel - b.rel); if (mine.length === 0) continue;
                const free = g.ids.map(() => 0); mine.forEach((w, i) => { const arm = i % arms; w.rel = Math.max(w.rel, free[arm]); free[arm] = w.rel + g.C; });
                const span = Math.max(...mine.map(w => w.rel)), start = takes[s].tick + 2 + Math.max(0, phi * (closeOf(s, g) - 2 - span));
                for (const w of mine) w.at = start + w.rel;
            }
            g.wanted.sort((a, b) => a.at - b.at);
            const free = g.ids.map(() => -Infinity), q_up = g.from ? nodes.get(g.from).q : 1;
            g.picks = g.wanted.map((w, m) => {
                const arm = m % arms, p = Math.floor(Math.max(w.at, free[arm])); free[arm] = p + g.C;
                w.pick = p; w.open = takes[w.s].tick + 2; w.close = takes[w.s].tick + closeOf(w.s, g);
                return Array.from({ length: q_up }, (_, i) => mod(p - Math.round((q_up - 1 - i) * T / g.n / q_up)));
            });
        }
    }
    const windows = {}, hands_of = new Map(), starts_of = new Map(), unit = d / den;
    for (const g of groups) {
        const each = g.ids.map(() => []);
        g.picks.forEach((p, m) => each[m % g.ids.length].push(...p));
        if (g.wanted) g.wanted.forEach((w, m) => { const id = g.ids[m % g.ids.length]; hands_of.set(id, [...hands_of.get(id) ?? [], { t: w.pick, item: w.item, open: w.open, close: w.close }]); });
        if (g.drain) g.drain.forEach((t, i) => each[i % g.ids.length].push(t));
        if (opt.spare && g.to !== null && (opt.spare === "all" || g.from !== null)) {
            const all = each.flat().sort((a, b) => a - b); let best = -1, gap = 0; all.forEach((t, i) => { const d = (i + 1 < all.length ? all[i + 1] : all[0] + T) - t; if (d > gap) { gap = d; best = t; } });
            if (gap >= 2 * g.C) each.reduce((a, b) => b.length < a.length ? b : a).push(mod(Math.floor(best + gap / 2)));
        }
        g.ids.forEach((id, i) => { starts_of.set(id, [...each[i]]);
            const starts = [...new Set(each[i])].sort((a, b) => a - b), list = [];
            starts.forEach((p, j) => {
                const next = j + 1 < starts.length ? starts[j + 1] : starts[0] + T, len = g.g === 0 && !(opt.wide === "all" || (opt.wide && g.to !== null)) ? 1 : Math.max(1, Math.min(opt.wide === "all" ? g.C - 2 : g.g + 3, g.C - 2, next - p - 2)), s = p;
                if (s + len <= T + EPS) list.push([s, s + len - unit]); else { list.push([s, T - unit]); list.unshift([0, s + len - T - unit]); }
            });
            const out = []; for (const w of list.sort((a, b) => a[0] - b[0])) { const l = out[out.length - 1]; if (l && w[0] <= l[1] + unit + EPS) l[1] = Math.max(l[1], w[1]); else out.push([...w]); }
            windows[id] = out;
        });
    }
    for (const d of model.drills) if (!d.on_belt) windows[d.id] = [[0, T - unit]];
    const always_off = Object.keys(windows).filter(id => windows[id].length === 0); for (const id of always_off) delete windows[id];
    return { starts_of, hands_of, window_cycle_ticks: den / d === 1 ? num / d : `${num / d}/${den / d}`, windows, always_on: model.own, ...(always_off.length && { always_off }), why: `T ${T.toFixed(2)}; ${notes.join("; ")}` };
}
let VARIANTS = [[1, { drain: 1 }], [2, { drain: 1 }], [0, { drain: "all" }], [0, { wide: "all" }], [0, { wide: "all", drain: 1, spare: 1 }], [0, { wide: "all", drain: "all", spare: "all" }]];
function propose(config) {
    const diagnostics = { sim_calls: 0 };
    let model; try { model = modelOf(config); } catch (e) { return { clocks: [], abstain: "no exact hands: " + e.message.split("\n")[0], diagnostics }; }
    const list = periods(model); diagnostics.periods = list.slice(0, 3);
    const clocks = [];
    for (const [i, opt] of VARIANTS) if (list[i] ?? list[0]) { const c = place(model, (list[i] ?? list[0]).k, opt); if (!clocks.some(x => JSON.stringify(x.windows) === JSON.stringify(c.windows))) clocks.push(c); }
    return { clocks, diagnostics };
}
module.exports = { variants: v => { VARIANTS = v; }, propose, modelOf, periods, place };
