const { modelOf, flowsOf, key } = require("./model.js");
const EPS = 1e-7;
const count = { walks: 0, ticks: 0 };
function walk(model, plan, opt = {}) {
    const { T, slack = 1 } = plan, clock = opt.windows ?? null, latch = opt.latch ?? null, trial = opt.trial ?? null, start = opt.start ?? 0, early = opt.early === true, cold = opt.cold === true, warm = opt.warm ?? 0;
    const machines = new Map(), stores = new Map(), reach = opt.reach ?? null, lanes = opt.lanes ?? [];
    for (const n of model.nodes.values()) {
        if (n.kind === "machine") {
            const limits = new Map(n.input_limits.limits.map(l => [key(l.item), l]));
            const fuel = n.energy.fuel ? key(n.energy.fuel.item) : null;
            const slots = [];
            for (const [k, l] of limits) {
                const per = n.production.inputs.find(i => key(i.item) === k)?.per_craft ?? 0;
                const isFuel = l.kind === "fuel";
                slots.push({ k, limit: l.limit, per: per + (k === fuel ? n.energy.fuel.per_craft : 0), fuel: isFuel, q: cold ? 0 : l.limit, open: 0, refill: null });
            }
            const placed = new Map(model.placements.filter(p => p.placer === n.entity).map(p => [p.item, p]));
            const outs = n.yield.results.filter(r => r.product_kind !== "fluid").map(r => ({ k: key(r.item), amount: r.amount + 0, base: r.probability * (r.amount + r.extra_count_fraction), exp: r.expected_per_craft, main: r.main, extra: n.production.productivity > 0 && r.probability === 1 && !(r.extra_count_fraction > 0) ? Math.round((r.expected_per_craft - r.amount) / (n.production.productivity / 100)) : r.amount, whole: r.probability === 1 && !(r.extra_count_fraction > 0),
                block: n.output_block.per_result.find(b => key(b.item) === key(r.item)), q: 0, frac: 0, stand: 0, to: placed.get(key(r.item)) ?? null }));
            const c = n.production.ticks_per_craft;
            for (const it of [...(n.loop?.self_ingredients ?? []), ...(n.loop?.looping_ingredients ?? [])]) { const s = slots.find(x => x.k === key(it)); if (s) { const b = outs.find(o => o.k === s.k)?.block; s.q = Math.max(s.q, Math.min(200, Math.max(b?.stack ?? 50, s.limit) + 64)); } }
            machines.set(n.key, { key: n.key, slots, by: new Map(slots.map(s => [s.k, s])), outs, outBy: new Map(outs.map(o => [o.k, o])), c, E: n.production.energy_required, v: n.production.speed, pi: n.production.productivity / 100, sec: 0, left: null, bar: 0, pend: 0, main: outs.find(o => o.main) ?? null });
        } else if (n.kind === "container" || n.kind === "lane") {
            stores.set(n.key, { key: n.key, node: n, q: new Map() });
        }
    }
    const drills = [];
    for (const p of model.placements) {
        const src = model.nodes.get(p.placer);
        if (src?.kind !== "drill") continue;
        drills.push({ to: p.to, item: p.item, stop: p.stop, rate: src.production.crafts_per_tick * src.yield.results[0].expected_per_craft });
    }
    for (const m of machines.values()) if (!cold || m.slots.length === 0) for (const o of m.outs) o.q = o.to ? 0 : (o.main ? Math.min(o.block.ingredients_blocked_at, o.block.stack) : 0);
    const filled = new Set(), taken = new Set();
    for (const a of model.arms) for (const it of a.items) { filled.add(it.to + "/" + it.key); (it.from_lanes.length ? it.from_lanes : [it.from]).forEach(l => taken.add(l + "/" + it.key)); }
    for (const p of model.placements) filled.add(p.to + "/" + p.item);
    for (const d of drills) if (stores.has(d.to)) taken.add(d.to + "/" + d.item);
    const buffer = (store, k) => filled.has(store + "/" + k) && taken.has(store + "/" + k) && !model.nodes.get(store).storage?.constant_supply;
    for (const s of stores.values()) for (const f of filled) if (f.startsWith(s.key + "/")) { const k = f.slice(s.key.length + 1); if (buffer(s.key, k)) { const cap = s.node.storage?.capacity_by_item?.find(c => key(c.item) === k)?.capacity; s.q.set(k, clock && cold ? { q: 0, target: cap ?? Infinity, stand: 99 } : { q: 64, target: 64, stand: 99 }); } }
    const arms = model.arms.map((a, index) => {
        const items = a.items.map(it => {
            const src = machines.get(it.from), dst = machines.get(it.to);
            return { ...it, reaches: reach?.get(a.id + "/" + it.key) ?? null, lane: null, out: src?.outBy.get(it.key) ?? null, srcM: src ?? null, slot: dst?.by.get(it.key) ?? null, dstM: dst ?? null,
                srcB: src ? null : stores.get(it.from)?.q.get(it.key) ?? null, dstB: dst ? null : stores.get(it.to)?.q.get(it.key) ?? null };
        }).filter(it => !it.dstM || it.slot);
        const n = plan.n.get(a.id) ?? 0;
        return { id: a.id, index, items, rot: a.rot, belt: a.source.kind === "lane", home: 0, drops: [], held: 0, heldItem: null, count: 0, n, due: plan.due.get(a.id), wait: a.wait, takes: [], refused: 0, starve: 0, win: warm ? null : clock?.get(a.id) ?? null, free: !warm && clock !== null && !clock.has(a.id), want: 0 };
    }).filter(a => a.items.length > 0);
    for (const a of arms) if (cold && !a.n) for (const it of a.items) if (it.slot && !arms.some(b => b.n > 0 && b.items.some(x => x.slot === it.slot))) it.slot.q = Math.max(it.slot.q, Math.ceil(it.slot.limit / it.hand) * it.hand);
    for (const a of arms) { const s = arms.filter(b => b !== a && a.n > 0 && b.n > 0 && b.items[0].from === a.items[0].from && b.items[0].to === a.items[0].to && a.items[0].slot); if (s.length) a.sibs = s; }
    for (const a of arms) { const s = arms.filter(b => b !== a && a.n > 0 && b.n > 0 && a.items[0].out && b.items[0].from === a.items[0].from && b.items[0].to !== a.items[0].to); if (s.length) a.rivals = s;
        const closer = s.find(b => b.items[0].dstM?.outBy.has(b.items[0].key)); if (closer && !a.items[0].dstM?.outBy.has(a.items[0].key)) { a.loopHand = closer.items[0].hand; a.feeder = arms.flatMap(b => b.items).find(x => x.dstM === a.items[0].srcM && x.key === a.items[0].key); } }
    const latchOn = () => { for (const a of arms) { const p = latch.get(a.id); if (p) { a.slots = new Map(p.map((t, k) => [(((t - start) % T) + T) % T, k])); a.ask = null; } } };
    if (latch && !warm) latchOn();
    const blocked = m => m.outs.some(o => !o.to && o.block && o.q >= o.block.ingredients_blocked_at - EPS && (o.block.rule === "overload" ? o.main : true));
    const canCraft = m => m.slots.every(s => s.q >= s.per - EPS);
    let now = 0, cyc = 0; const craftLog = opt.log ? [] : null;
    const mainOf = m => m.main;
    const room = (m, k) => m.main === null || m.main.to || m.main.q + k <= m.main.block.stack;
    const pay = (m, bonus) => { for (const o of m.outs) { let w = bonus ? o.extra : o.amount; if (!o.whole) { o.frac += o.base; w = Math.floor(o.frac + EPS); o.frac -= w; } if (o === m.main && !o.to) { m.pend += w; settle(m); } else put(m, o, w); } };
    const settle = m => { const o = m.main; if (m.pend > 0) { const x = Math.min(o.block.stack - o.q, m.pend); if (x > 0) { o.q += x; m.pend -= x; } } };
    const put = (m, o, w) => {
        if (w <= 0) return;
        if (o.to) {
            const slot = machines.get(o.to.to)?.by.get(o.k); if (slot) { slot.q += w; return; }
            const b = stores.get(o.to.to)?.q.get(o.k); if (b) { b.q += w; return; }
        }
        o.q = Math.min(o.q + w, 4 * (o.block?.stack ?? 1000));
    };
    const barReady = m => m.pi > 0 && m.bar * m.E + 1e-6 - m.E >= 0;
    const release = m => { while (barReady(m) && room(m, m.main?.amount ?? 0)) { m.bar -= 1; if (m.bar < 0 && m.bar > -1e-9) m.bar = 0; pay(m, true); } settle(m); };
    const holds = m => m.pend > 0 || (barReady(m) && !room(m, m.main?.amount ?? 0));
    const starts = m => canCraft(m) && room(m, m.main?.amount ?? 0) && !m.outs.some(o => o.to && o.to.stop != null && (machines.get(o.to.to)?.by.get(o.k)?.q ?? 0) >= o.to.stop);
    const stepMachine = m => {
        release(m);
        let step = m.v / 60, guard = 0;
        while (step > 0 && guard++ < 2000) {
            if (holds(m)) break;
            if (m.sec <= 0) {
                if (!starts(m)) break;
                for (const s of m.slots) s.q -= s.per;
                m.sec = 0;
            }
            const rest = m.E - m.sec;
            if (rest > step) { m.sec += step; m.bar += step / m.E * m.pi; break; }
            m.bar += rest / m.E * m.pi; m.sec = 0;
            release(m); pay(m); step -= rest;
        }
        m.left = m.sec > 0 ? m.sec : null;
    };
    const blocksWithin = (m, ticks) => { const o = m.main; if (!o || o.to || !o.block || m.sec <= 0 && !canCraft(m)) return false;
        const p = ticks * m.v / 60 / m.E, made = Math.floor(m.sec / m.E + p + 1e-9) + Math.floor(m.bar + p * m.pi + 1e-6); return o.q + made * o.amount >= o.block.ingredients_blocked_at; };
    const accepts = (it, begun) => it.slot ? (it.slot.q < it.slot.limit - EPS && (it.slot.fuel || (begun || !it.dstM.shut) && !blocked(it.dstM))) : it.dstB ? it.dstB.q < it.dstB.target : true;
    const reachable = it => { for (const r of it.reaches) { it.lane = r; it.at = r.lane.at(r.edge, r.length); if (it.at >= 0) return r.lane.q[it.at]; } return 0; };
    const available = it => it.reaches ? reachable(it) : trial !== null && trial.item === it.key && !it.out && !it.srcB && now >= trial.from && now < trial.to ? 0 : it.out ? it.out.q : it.srcB ? it.srcB.q : Infinity;
    const stuck = it => early && it.srcM && it.srcM.main?.block && blocked(it.srcM) ? true : it.srcM && blocked(it.srcM) && it.srcM.left === null && (!canCraft(it.srcM) || holds(it.srcM) || !room(it.srcM, it.srcM.main.amount));
    const land = arm => { while (arm.drops.length && arm.drops[0].at <= now) { const d = arm.drops.shift(); if (d.it.slot) d.it.slot.q += d.amount; else if (d.it.dstB) d.it.dstB.q += d.amount; } };
    const swing = (arm, it, amount) => {
        if (it.out) it.out.q -= amount; else if (it.lane) it.lane.lane.take(it.at, amount); else if (it.srcB) it.srcB.q -= amount;
        arm.held += amount; arm.heldItem = it;
        if (arm.held < it.hand - EPS && arm.wait) return false;
        const late = arm.belt && !arm.wait ? it.pickup - 1 : 0;
        arm.drops.push({ at: now + late + 1 + arm.rot, it, amount: arm.held });
        arm.held = 0; arm.heldItem = null; arm.home = now + late + it.cycle - it.pickup + 1; arm.count++;
        if (trial?.arms?.has(arm.id) && now >= trial.from && now < trial.to) arm.home = trial.to + it.cycle - it.pickup - arm.rot;
        return true;
    };
    const nCycles = opt.cycles ?? 60, record = [];
    const lookAt = opt.look ?? null;
    const stateKey = () => {
        const out = [];
        for (const m of machines.values()) { for (const s of m.slots) out.push(Math.round(s.q * 100)); for (const o of m.outs) out.push(o.q, Math.round(o.frac * 1000)); out.push(m.left === null ? -1 : Math.round(m.left * 1e5), Math.round(m.bar * 1e4), m.pend); }
        for (const s of stores.values()) for (const b of s.q.values()) out.push(b.q);
        for (const l of lanes) out.push(l.key());
        for (const a of arms) out.push(a.held, Math.max(a.home - now, 0), a.slots ? (a.ask ? a.ask.k + 1 : 0) : a.due !== undefined ? a.count - a.want : 0, a.drops.map(d => d.at - now).join("/"));
        return out.join(",");
    };
    const seen = new Map(); let repeat = 0;
    cyc = 0;
    for (; cyc < nCycles; cyc++) {
        if (warm && cyc === warm) { seen.clear(); if (latch) latchOn(); if (clock) for (const a of arms) { a.win = clock.get(a.id) ?? null; a.free = !a.win; a.due = undefined; } }
        const k = stateKey();
        if (!trial || now >= trial.to) { if (seen.has(k)) { repeat = cyc - seen.get(k); break; } seen.set(k, cyc); }
        const takes = new Map(arms.map(a => [a.id, []])); record.push(takes);
        let misses = 0;
        for (let t = 0; t < T; t++, now++) {
            for (const l of lanes) { if (trial?.item) l.closed = trial.item === l.item && now >= trial.from && now < trial.to; l.to(now); }
            for (const d of drills) { const s = machines.get(d.to)?.by.get(d.item); if (s && s.q < d.stop) s.q = Math.min(d.stop, s.q + d.rate); const b = stores.get(d.to)?.q.get(d.item); if (b && b.q < b.target) b.q = Math.min(b.target, b.q + d.rate); }
            for (const m of machines.values()) {
                const b = blocked(m); m.shut = b;
                for (const s of m.slots) s.open = s.q < s.limit - EPS && (s.fuel || !b) ? s.open + 1 : 0;
            }
            const acting = [];
            for (const a of arms) {
                land(a);
                if (a.slots && a.slots.has(t)) { if (a.ask) (a.missed ??= []).push([cyc, a.ask.k]); a.ask = { k: a.slots.get(t), since: now }; }
                if (now < a.home) continue;
                if (a.win && (!a.win[t] || now === 0)) { a.lastWin = false; continue; }
                acting.push(a);
            }
            if (acting.length > 1) acting.sort((x, y) => wantAge(y) - wantAge(x) || x.index - y.index);
            for (const a of acting) {
                const paced = a.due !== undefined, real = a.win || a.free, topping = a.held > 0;
                if (!real && !a.slots && !topping && paced && now < a.due + a.count * T / a.n) continue;
                let it = a.heldItem;
                if (!it) it = a.items.find(x => accepts(x) && available(x) >= 1) ?? a.items.find(accepts) ?? null;
                else if (a.belt && !accepts(it, true) || !a.belt && !a.items.some(accepts)) it = null;
                if (!it) { a.refused++; if (!a.asleep) misses++; a.asleep = true; continue; }
                if (a.slots && !topping && !a.ask) continue;
                const need = it.hand - a.held, got = available(it), grab = a.belt && a.wait ? Math.ceil(it.hand / it.pickup) : it.hand;
                let take = Math.min(need, grab, Math.floor(got + EPS));
                if (!real && !topping) {
                    if (it.slot && (it.slot.open < 1 + slack || !it.slot.fuel && blocksWithin(it.dstM, it.pickup - 1 + slack))) continue;
                    if (it.lane && got >= 1) {   } else if (got >= need - EPS) { if (it.out && (it.out.stand ?? 0) < slack && !stuck(it)) continue; }
                    else if (!(it.out && got >= 1 && stuck(it))) continue;
                }
                if (!real && topping && !a.belt && got < need - EPS && !(it.out && got >= 1 && stuck(it))) continue;
                if (!real && !topping && a.sibs && a.sibs.some(b => (a.count + 1) / a.n > (b.count + 1) / b.n + 1 / b.n + 1e-9)) continue;
                if (!real && !topping && !a.slots && a.rivals && a.rivals.some(b => now >= b.home && b.items.some(accepts) && (b.count + 1) / b.n + 1 / a.n < (a.count + 1) / a.n - 1e-9)) continue;
                if (!real && !topping && !a.slots && a.loopHand && it.out.q - it.hand + (it.srcM.by.get(it.key)?.q ?? 0) * it.out.exp < a.loopHand && !(a.feeder && a.feeder.out && a.feeder.out !== it.out && a.feeder.out.q >= a.feeder.hand)) continue;
                if (take <= 0) { if (real) { a.starve++; if (!a.asleep) misses++; a.asleep = true; } continue; }
                a.asleep = false;
                if (a.held === 0) a.first = { tick: now, t };
                const full = swing(a, it, take);
                if (a.slots && a.held === 0 && !full || a.slots && a.ask) { a.serving = a.ask; a.ask = null; }
                if (full) { const rec = { t: a.first.tick - cyc * T, end: t, it: it.key, topped: !a.belt && a.first.tick !== now ? a.parts : undefined }; takes.get(a.id).push(rec); a.parts = undefined; if (a.serving) { rec.k = a.serving.k; rec.late = Math.max((rec.topped ? now : a.first.tick) - a.serving.since, it.lane ? now - a.serving.since - it.pickup + 1 : 0); a.serving = null; } }
                else if (!a.belt) { (a.parts ??= []).push(now - cyc * T); if (real) { a.starve++; misses++; a.asleep = true; } }
            }
            for (const m of machines.values()) stepMachine(m);
            for (const a of arms) for (const it of a.items) if (it.out) it.out.hand = Math.max(it.out.hand ?? 0, it.hand);
            for (const m of machines.values()) for (const o of m.outs) o.stand = o.hand && o.q >= o.hand ? (o.stand ?? 0) + 1 : 0;
        }
        for (const a of arms) if (a.due !== undefined) a.want += a.n;
        record.misses = record.misses ?? []; record.misses.push(misses);
    }
    function wantAge(a) { let best = -1; for (const it of a.items) { const o = it.slot ? it.slot.open : a.due !== undefined ? 1e6 : 0; if (o > best) best = o; } return best; }
    count.walks++; count.ticks += cyc * T * (opt.lanes ? model.copies ?? 1 : 1);
    return { stores, record, cycles: cyc, repeat, arms, machines, misses: record.misses };
}
module.exports = { walk, count };
