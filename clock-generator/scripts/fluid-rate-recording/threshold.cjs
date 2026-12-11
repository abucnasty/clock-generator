"use strict";

const { cells } = require("./threshold-plan.cjs");
const { phaseInBounds } = require("./protocol.cjs");

const near = (a, b) => Math.abs(a - b) <= 0.02;
const count = value => Number.isSafeInteger(value) && value >= 0;
const outcomeLimits = rows => {
    const amounts = result => rows.filter(row => row.outcome === result).map(row => row.seeds[0].after.amount);
    const highest = values => values.length ? Math.max(...values) : null;
    const lowest = values => values.length ? Math.min(...values) : null;
    return {
        highest_fed: highest(amounts("fed")), lowest_feed_blocked: lowest(amounts("feed-blocked")),
        highest_start: highest(amounts("started")), lowest_start_blocked: lowest(amounts("start-blocked")),
        no_start_limit_through_capacity: lowest(amounts("start-blocked")) === null && highest(amounts("started")) === 2250,
    };
};

function pipeAtTarget(data, cell) {
    // These are the native reads before a script write, after the preceding game update.
    const pipe = (data.pipe_write?.before ?? data.pipe).amount;
    const amount = (data.box_write?.before ?? data.machine.box).amount;
    return pipe === data.pipe.capacity && amount === cell.amount;
}

function scoreCell(cell, rows, start, metal, requireEvidence) {
    const check = (condition, reason, detail) => requireEvidence(condition, reason, { cell: cell.id, ...detail });
    const fed = cell.feed === "arms";
    const molten = `molten-${metal}`;
    const box = read => Number.isFinite(read?.amount) && read.amount >= 0
        && (read.amount === 0 ? read.fluid === "" || read.fluid === molten : read.fluid === molten);
    const capacity = 2250;
    const { layout } = rows[0]?.data ?? {};
    check(rows.length === cell.ticks + 1, "threshold-samples", { expected: cell.ticks + 1, observed: rows.length });
    check(layout?.quality === "normal" && layout.direction === 0 && layout.recipe === `${metal}-ore-melting`
        && layout.capacity === capacity && layout.productivity === 0.5 && layout.powered === true && layout.live_ports === (cell.pipe ? 1 : 0)
        && layout.connected_pipe === Boolean(cell.pipe) && (!fed || layout.feeders_verified === true)
        && (cell.fast ? layout.beacons === 1 && layout.speed === 30
            : layout.beacons === 0 && layout.speed === 4), "threshold-layout", { layout });
    const seeds = [];
    const deliveries = [];
    const starts = [];
    const payouts = [];
    let firstHeld = null;
    let firstWaiting = null;
    let expectedFinishSeed;
    let restock = null;
    let qualifiedTicks = 0;
    let unqualifiedDelivery = false;
    let unqualifiedStart = false;
    const states = new Set();
    const openCrafts = fed ? 0 : 1;
    for (const [i, { tick, data }] of rows.entries()) {
        const m = data?.machine;
        check(tick === start + i && (i === 0 || !data?.layout), "threshold-tick", { tick, offset: i });
        check(box(m?.box) && m.box.amount <= capacity + 0.02 && [m.ore, m.calcite, m.finished].every(count)
            && m.plates === 0 && m.powered === true && m.disabled === Boolean(cell.pipe && i < 2)
            && typeof m.status === "string" && typeof m.in_craft === "boolean"
            && [m.progress, m.bonus].every(value => phaseInBounds(value, i)),
        "threshold-machine", { tick, machine: m });
        if (i === 0) {
            check(m.ore === openCrafts * 50 && m.calcite === openCrafts && m.finished === 0 && !m.in_craft
                && m.progress === 0 && m.bonus === 0, "threshold-opening", { machine: m });
        }
        states.add(m.status);
        if (fed) {
            check(data.arms?.length === 2 && data.arms.every((arm, j) => count(arm.count) && arm.count <= [5, 1][j]
                && arm.item === (arm.count ? [`${metal}-ore`, "calcite"][j] : "")
                && typeof arm.state === "string" && typeof arm.phase === "string" && arm.powered === true)
                && data.supply?.length === 2 && data.supply.every(n => count(n) && n > 0), "threshold-feeders", { tick });
        }
        const write = (read, request, current) => {
            if (request === undefined) return read === undefined;
            return read?.requested === request && box(read.before) && box(read.after)
                && near(read.after.amount, request) && read.after.amount === current.amount;
        };
        const motion = cell.release?.find(step => step.at === i);
        const boxWrite = data.box_write;
        const solidWrite = data.solid_write;
        const shouldRestock = cell.seed_craft === 2 && !restock && m.finished === 0 && m.in_craft && m.progress >= 0.5;
        check(shouldRestock ? solidWrite?.before?.ore === 0 && solidWrite.before.calcite === 0
            && solidWrite.after?.ore === 50 && solidWrite.after.calcite === 1 && m.ore === 50 && m.calcite === 1
            : solidWrite === undefined, "threshold-restock", { tick, solidWrite });
        if (solidWrite) restock = { tick, ...solidWrite };
        let wantedBox;
        if (cell.seed_craft) {
            if (expectedFinishSeed === undefined && m.finished === cell.seed_craft - 1 && m.in_craft && m.progress >= 0.5 && m.progress < 1) {
                expectedFinishSeed = tick;
                wantedBox = cell.amount;
            }
            if (i === cell.drain_at) wantedBox = 0;
        } else {
            wantedBox = motion?.amount ?? (i === 0 ? cell.amount : undefined);
        }
        check(write(boxWrite, wantedBox, m.box), "threshold-seed", { tick, requested: wantedBox, write: boxWrite });
        if (boxWrite && (i === 0 || motion || expectedFinishSeed === tick)) {
            seeds.push({ tick, ...boxWrite, progress: m.progress, bonus: m.bonus });
        }
        if (cell.pipe) {
            const p = data.pipe;
            check(box(p) && count(p.id) && p.capacity === 100 && p.amount <= p.capacity + 0.02
                && (i === 0 || p.id === rows[0].data.pipe.id), "threshold-pipe", { tick, pipe: p });
            const wantedPipe = i === 0 ? p.capacity : undefined;
            check(write(data.pipe_write, wantedPipe, p), "threshold-seed", { tick, requested: wantedPipe, pipe_write: data.pipe_write });
        } else {
            check(!data.pipe && !data.pipe_write, "threshold-isolation", { tick });
        }
        if (i === 0) continue;
        const previous = rows[i - 1].data;
        const old = previous.machine;
        const amount = (boxWrite?.before ?? m.box).amount;
        const phase = { tick, before: old.box.amount, after: amount, status: m.status };
        const qualified = !old.disabled && (!cell.pipe || (pipeAtTarget(previous, cell) && pipeAtTarget(data, cell)));
        if (qualified) {
            qualifiedTicks++;
            if (fed && data.arms[0].state === "waiting_for_space_in_destination" && firstWaiting === null) firstWaiting = tick;
        }
        const [ore, calcite] = fed ? previous.arms.map((arm, j) => Math.max(0, arm.count - data.arms[j].count)) : [0, 0];
        if (qualified && (ore || calcite)) deliveries.push({ ...phase, ore, calcite, arm_states: data.arms.map(arm => arm.state) });
        if (ore && !qualified) unqualifiedDelivery = true;
        const restocked = Number(Boolean(solidWrite));
        const started = old.calcite + calcite + restocked - m.calcite;
        check((started === 0 || started === 1) && old.ore + ore + 50 * restocked - m.ore === 50 * started,
            "threshold-ingredients", { tick, ore, calcite, started });
        if (started && qualified) starts.push(phase);
        if (started && !qualified) unqualifiedStart = true;
        const paid = m.finished - old.finished;
        check(count(paid) && paid <= 2 && (cell.pipe || near(amount - old.box.amount, paid * 500)),
            "threshold-payout-ledger", { tick, paid, phase });
        if (cell.seed_craft ? expectedFinishSeed < tick : starts.length > 0) {
            if (paid) {
                const kind = paid === 2 ? "combined" : m.bonus < old.bonus ? "bonus" : "ordinary";
                payouts.push({ ...phase, kind, units: paid * 500, progress: [old.progress, m.progress], bonus: [old.bonus, m.bonus] });
            }
            // a full bar reads 1 for one tick before a normal payout; it is held when the next tick pays nothing
            if (firstHeld === null && !paid && (old.progress >= 1 || old.bonus >= 1)) firstHeld = tick;
        }
    }
    const machine = rows.at(-1).data.machine;
    const first_delivery = deliveries.find(delivery => delivery.ore > 0) ?? null;
    const first_start = starts[0] ?? null;
    const result = {
        status: "pass", speed: layout.speed, seeds, states: [...states], first_delivery, first_start,
        first_waiting_for_space_tick: firstWaiting, deliveries, starts, closing: machine, payouts, first_held_tick: firstHeld,
    };
    if (cell.pipe) {
        result.qualified_ticks = qualifiedTicks;
        check(qualifiedTicks > 0, "threshold-pipe-no-qualified-ticks", { result });
        check(fed ? first_delivery || !unqualifiedDelivery : first_start || !unqualifiedStart,
            "threshold-pipe-unqualified-event", { result });
    }
    if (cell.seed_craft) {
        const drainTick = cell.drain_at === undefined ? Infinity : start + cell.drain_at;
        const units = payouts.filter(entry => entry.tick <= drainTick).reduce((total, entry) => total + entry.units, 0);
        const target = cell.seed_craft === 2 ? 1000 : 500;
        check(seeds.length === 1 && starts.length === cell.seed_craft, "threshold-seed", { seeds, starts });
        check(units <= target && (units === target || firstHeld !== null), "threshold-finish", { units, firstHeld, result });
        if (cell.drain_at !== undefined) {
            const released = payouts.filter(entry => entry.tick > drainTick);
            const held_payouts = released.flatMap(entry => entry.kind === "combined" ? ["ordinary", "bonus"] : [entry.kind]);
            const drain = rows[cell.drain_at].data;
            result.drain = { tick: drainTick, ...drain.box_write, progress: drain.machine.progress, bonus: drain.machine.bonus };
            result.restock = restock;
            result.held_payouts = held_payouts;
            check(units + released.reduce((total, entry) => total + entry.units, 0) === target
                && new Set(held_payouts).size === held_payouts.length, "threshold-drain-unresolved", { result });
        }
        return {
            ...result, outcome: units === target ? "paid" : units ? "partially-paid" : "held",
            nominal_finish_tick: starts.at(-1).tick + 480,
        };
    }
    if (fed) {
        check(first_delivery || firstWaiting !== null, "threshold-feeding", { result });
        return { ...result, outcome: first_delivery ? "fed" : "feed-blocked" };
    }
    return { ...result, outcome: first_start ? "started" : "start-blocked" };
}

function judgeThreshold({ start, rows }, drawStart, metal, requireEvidence, caseVerdict) {
    requireEvidence(count(start) && start === drawStart && Array.isArray(rows), "threshold-window");
    const byCell = new Map(cells.map(cell => [cell.id, []]));
    for (const row of rows) {
        const bucket = byCell.get(row?.cell);
        requireEvidence(bucket, "threshold-cell", { cell: row?.cell });
        bucket.push(row);
    }
    const results = Object.fromEntries(cells.map(cell => [
        cell.id, caseVerdict(() => scoreCell(cell, byCell.get(cell.id), start, metal, requireEvidence)),
    ]));
    const observations = predicate => cells.filter(predicate).map(({ id }) => results[id]).filter(row => row.status === "pass");
    const limits = fast => {
        const rows = observations(cell => Boolean(cell.fast) === fast && !cell.pipe && !cell.seed_craft && !cell.release);
        const speeds = [...new Set(rows.map(row => row.speed))];
        requireEvidence(speeds.length <= 1, "threshold-speed", { speeds, cells: results });
        return { speed: speeds[0] ?? null, ...outcomeLimits(rows) };
    };
    const firstError = Object.values(results).find(row => row.status !== "pass");
    return {
        ...(firstError ?? { status: "pass" }), cell_count: cells.length, cells: results,
        limits: { speed_4: limits(false), fast: limits(true) },
        pipe_limits: { full: outcomeLimits(observations(cell => cell.pipe === "full")) },
    };
}

module.exports = { judgeThreshold };
