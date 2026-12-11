"use strict";

const { isDeepStrictEqual: equal } = require("node:util");
const { PERIOD, CONTROL, COUNTS, phaseInBounds } = require("./protocol.cjs");
const { judgeThreshold } = require("./threshold.cjs");

const FLUID_EPS = 0.02;
const PHASE_EPS = 0.0001;
const MINUTE = 3600;
// Allow zero at wiring and for two more samples while power and the first circuit output settle.
const MAX_LEADING_COUNTER_ZEROS = 3;
const near = (a, b, epsilon = FLUID_EPS) => Math.abs(a - b) <= epsilon;
const count = value => Number.isSafeInteger(value) && value >= 0;
const stock = ({ melter, caster, segment }) => [melter.box.amount, caster.box.amount, segment.amount];
const sum = values => values.reduce((total, value) => total + value, 0);
const rounded = number => Number(number.toFixed(5));
const fluidShortage = new Set(["fluid_ingredient_shortage", "no_input_fluid", "low_input_fluid", "missing_required_fluid"]);
const outputBlocked = new Set(["full_output", "not_enough_space_in_output"]);

class VerdictError extends Error {
    constructor(status, reason, detail = {}) {
        super(reason);
        this.verdict = { status, reason, ...detail };
    }
}

function requireEvidence(condition, reason, detail) {
    if (!condition) throw new VerdictError("inconclusive", reason, detail);
}

function compare(condition, reason, detail) {
    if (!condition) throw new VerdictError("mismatch", reason, detail);
}

function checkLayout(layout, expected) {
    requireEvidence(layout?.segments?.length === 1, "segment-identity", { layout });
    const [segment] = layout.segments;
    const { caster, melter } = layout;
    requireEvidence(count(segment.id) && caster && melter, "segment-identity", { layout });
    const expectedMembers = expected.members.map(member => member.entity_number);
    const liveMembers = segment.members.map(member => member.entity_number);
    requireEvidence(new Set(liveMembers).size === liveMembers.length, "segment-identity", { layout });
    const caster_port = {
        status: "pass",
        observed: { position: caster.position, direction: caster.direction },
        expected: expected.port,
        members: liveMembers,
        expected_members: expectedMembers,
    };
    compare(equal(caster_port.observed, caster_port.expected) && equal(liveMembers, expectedMembers)
        && caster.live_ports === 1 && caster.segment === segment.id, "caster-port", { caster_port: { ...caster_port, status: "mismatch" }, layout });
    compare(equal({ position: melter.position, direction: melter.direction }, expected.melter_port)
        && melter.live_ports === 1 && melter.segment === segment.id, "melter-port", { layout });
    compare(equal(segment.members, expected.members) && segment.capacity === expected.capacity
        && melter.capacity === expected.melter_capacity && caster.capacity === expected.caster_capacity, "capacity", { layout });
    compare(layout.verified === true && equal(layout.clock?.scheduled, [1, 2]), "fixture", { layout });
    if (expected.links) {
        compare(equal(layout.links, expected.links) && melter.flow === "output" && caster.flow === "input",
            "fluid-connections", { layout });
    }
    return caster_port;
}

function calibrate(calibration) {
    const rounding = {};
    for (const [name, request] of Object.entries({ segment: 50.125, melter: 500.125, caster: 20.125 })) {
        const row = calibration?.[name];
        requireEvidence(row?.requested === request && near(row.before, 0) && near(row.after, request)
            && near(row.closing, 0) && near(row.removed, row.after - row.closing), "fluid-calibration", { name, row });
        rounding[name] = rounded(row.after - row.before - request);
    }
    for (const name of ["ore", "calcite", "plate"]) {
        const row = calibration?.[name];
        requireEvidence(row?.requested === 5 && row.added === 5 && row.before === 0 && row.after - row.before === row.added,
            "solid-calibration", { name, row });
    }
    return { rounding, reads: calibration };
}

function checkSamples(samples, ticks, start, run, layout) {
    requireEvidence(samples?.length > 0, "empty");
    requireEvidence(samples[0].tick === start && samples.length <= ticks + 1, "trace-bounds");
    const fluid = `molten-${run.metal}`;
    const [maximumMelter, maximumCaster, maximumSegment] =
        [layout.melter.capacity, layout.caster.capacity, layout.segments[0].capacity];
    for (const [index, sample] of samples.entries()) {
        const { melter, caster, segment, arms, tick, counter } = sample;
        requireEvidence(tick === start + index && sample.phase === index % run.period, "missed-sample", { tick, index });
        requireEvidence(segment?.id === layout.segments[0].id, "segment-identity", { tick });
        for (const [box, capacity] of [[melter?.box, maximumMelter], [caster?.box, maximumCaster], [segment, maximumSegment]]) {
            requireEvidence(Number.isFinite(box?.amount) && box.amount >= 0 && box.amount <= capacity + FLUID_EPS, "invalid-stock", { tick, box });
            compare(box.fluid === fluid || (box.amount === 0 && box.fluid === ""), "wrong-fluid", { tick, box });
        }
        for (const machine of [melter, caster]) {
            requireEvidence([machine.ore, machine.calcite, machine.plates, machine.finished].every(count)
                && [machine.progress, machine.bonus].every(value => phaseInBounds(value, index))
                && typeof machine.in_craft === "boolean" && typeof machine.disabled === "boolean" && typeof machine.status === "string", "machine-sample", { tick });
            compare(machine.powered === true, "machine-power", { tick, machine });
        }
        const items = [`${run.metal}-ore`, "calcite", `${run.metal}-plate`];
        requireEvidence(arms?.length === 3 && arms.every((arm, i) => count(arm.count) && arm.count <= [5, 1, 5][i]
            && arm.item === (arm.count ? items[i] : "") && Number.isFinite(arm.x) && Number.isFinite(arm.y)
            && typeof arm.phase === "string" && typeof arm.state === "string" && typeof arm.gate === "boolean"),
        "arm-sample", { tick });
        requireEvidence(typeof sample.sink_available === "boolean" && sample.supply?.length === 2 && sample.supply.every(count),
            "chest-sample", { tick });
        const previousCounter = samples[index - 1]?.counter ?? 0;
        const starting = counter === 0 && previousCounter === 0 && index < MAX_LEADING_COUNTER_ZEROS;
        const advancing = counter > 0 && (index === 0 || counter === previousCounter % run.period + 1);
        requireEvidence(count(counter) && counter <= run.period && (starting || advancing), "clock-counter", { tick, counter });
        compare(arms.every(arm => arm.powered), "arm-power", { tick });
        requireEvidence(count(sample.sink), "sink-read", { tick });
    }
    requireEvidence(samples.length === ticks + 1, "truncated", { expected_ticks: ticks, observed_ticks: samples.length - 1 });
}

function whole(exact, reason, tick) {
    const value = Math.round(exact);
    requireEvidence(count(value) && value <= 1 && near(exact, value, PHASE_EPS), reason, { tick, exact });
    return value;
}

function counters(previous, current, completed, bonus, tick) {
    requireEvidence(current.finished - previous.finished === completed + bonus, "counter-decomposition", {
        tick, observed: current.finished - previous.finished, completed, bonus,
    });
}

function eventsOf(samples) {
    const events = [];
    for (let i = 1; i < samples.length; i++) {
        const old = samples[i - 1], row = samples[i];
        const { melter, caster, tick } = row;
        const delivered_ore = Math.max(0, old.arms[0].count - row.arms[0].count);
        const delivered_calcite = Math.max(0, old.arms[1].count - row.arms[1].count);
        const ore = delivered_ore + old.melter.ore - melter.ore;
        const calcite = delivered_calcite + old.melter.calcite - melter.calcite;
        requireEvidence(ore === 50 * calcite && count(calcite) && calcite <= 1, "ingredient-decomposition", { tick, ore, calcite });
        const melter_starts = calcite;
        const melter_completions = whole(melter_starts + Number(old.melter.in_craft) - Number(melter.in_craft), "melter-completions", tick);
        const melter_bonus = whole(
            (melter_completions + melter.progress - old.melter.progress) / 2 + old.melter.bonus - melter.bonus, "melter-bonus", tick);
        counters(old.melter, melter, melter_completions, melter_bonus, tick);
        const made = 500 * (melter_completions + melter_bonus);

        const plateHandChange = row.arms[2].count - old.arms[2].count;
        const delivered_plates = row.sink - old.sink;
        const plates = caster.plates - old.caster.plates + plateHandChange + delivered_plates;
        requireEvidence(count(plates) && plates % 2 === 0 && count(delivered_plates), "plate-ledger", { tick, plates, delivered_plates });
        const bonusAdvance = (caster.progress - old.caster.progress) / 2 + old.caster.bonus - caster.bonus;
        const caster_completions = whole((plates / 2 - bonusAdvance) / 1.5, "caster-completions", tick);
        const caster_bonus = whole(plates / 2 - caster_completions, "caster-bonus", tick);
        const caster_starts = whole(caster_completions + Number(caster.in_craft) - Number(old.caster.in_craft), "caster-starts", tick);
        counters(old.caster, caster, caster_completions, caster_bonus, tick);
        const used = 20 * caster_starts;
        const [melterDelta, casterDelta, segmentDelta] = stock(row).map((value, index) => value - stock(old)[index]);
        const draw = made - melterDelta - casterDelta - segmentDelta;
        events.push({
            tick, made, used, draw, ore, calcite, delivered_ore, delivered_calcite, delivered_plates, plates,
            melter_starts, melter_completions, melter_bonus, caster_starts, caster_completions, caster_bonus,
            melter_port: made - melterDelta, caster_port: used + casterDelta,
            shortage: fluidShortage.has(caster.status), blocked: outputBlocked.has(melter.status),
        });
    }
    return events;
}

function samePhase(a, b) {
    return a.phase === b.phase && a.counter === b.counter
        && stock(a).every((amount, i) => near(amount, stock(b)[i]))
        && ["melter", "caster"].every(key => {
            const x = a[key], y = b[key];
            return x.ore === y.ore && x.calcite === y.calcite && x.plates === y.plates && x.status === y.status
                && x.in_craft === y.in_craft && x.disabled === y.disabled && near(x.progress, y.progress, PHASE_EPS) && near(x.bonus, y.bonus, PHASE_EPS);
        })
        && a.arms.every((arm, index) => equal(arm, b.arms[index]));
}

function firstRepeat(samples, period) {
    for (let cycle = 2; cycle * period < samples.length; cycle++) {
        const end = cycle * period;
        // The wiring sample starts both the probe and the counter. Only compare ticks after wiring.
        if (samples.slice(end - period + 1, end + 1).every((row, phase) => samePhase(row, samples[end - 2 * period + 1 + phase]))) {
            return cycle;
        }
    }
    return null;
}

function melterBox(samples, events) {
    const starts = events.flatMap((event, index) => event.melter_starts ? [samples[index].melter.box.amount] : []);
    const blocked = samples.flatMap(row => row.melter.status === "full_output" ? [row.melter.box.amount] : []);
    return {
        highest_start: starts.length ? Math.max(...starts) : null,
        lowest_full_output: blocked.length ? Math.min(...blocked) : null,
        highest_full_output: blocked.length ? Math.max(...blocked) : null,
    };
}

function summarize(events, before, after) {
    const counts = Object.fromEntries(Object.keys(COUNTS).map(key => [key, rounded(sum(events.map(event => event[key])))]));
    return {
        from: before.tick, to: after.tick, counts,
        deliveries: { ore: sum(events.map(e => e.delivered_ore)), calcite: sum(events.map(e => e.delivered_calcite)), plates: counts.delivered_plates },
        fluids: {
            keys: ["melter_box", "caster_box", "passive_segment"],
            opening: stock(before), closing: stock(after),
            net_ports: { melter: rounded(sum(events.map(e => e.melter_port))), caster: rounded(sum(events.map(e => e.caster_port))) },
            max_tick_residual: rounded(events.reduce((max, e) => Math.max(max, Math.abs(e.draw - e.used)), 0)),
        },
        shortage_ticks: events.filter(event => event.shortage).length,
        blockage_ticks: events.filter(event => event.blocked).length,
    };
}

function steadyWindow(events, period) {
    const drops = [0];
    for (const event of events) drops.push(drops.at(-1) + event.delivered_plates);
    for (let end = MINUTE + period; end <= events.length && end <= 36000; end++) {
        const delivered = drops[end] - drops[end - MINUTE];
        const previous = drops[end - period] - drops[end - period - MINUTE];
        if (delivered >= 225 && delivered >= previous) return { offset: end, delivered, previous };
    }
    return null;
}

function healthy(run, events) {
    const { samples, period, expected } = run;
    const first_repeat = firstRepeat(samples, period);
    const beforeRepeat = first_repeat === null ? run.ticks : (first_repeat - 1) * period;
    const startup = summarize(events.slice(0, beforeRepeat), samples[0], samples[beforeRepeat]);
    const pre_repeat = { ...startup, plates_lost: Math.max(0, beforeRepeat * COUNTS.delivered_plates / PERIOD - startup.counts.delivered_plates) };
    const melter_box = melterBox(samples, events);
    requireEvidence(first_repeat !== null, "no-repeat", { observed_cycles: Math.floor(run.ticks / period), pre_repeat, melter_box });
    compare(first_repeat <= 13, "repeat-after-13", { first_repeat, pre_repeat, melter_box });
    requireEvidence(first_repeat < Math.floor(run.ticks / period), "too-few-judged-periods", { first_repeat, pre_repeat, melter_box });
    const periods = [];
    for (let cycle = first_repeat; cycle * period <= events.length; cycle++) {
        const start = (cycle - 1) * period;
        const end = cycle * period;
        const window = events.slice(start, end);
        const record = {
            cycle, length: end - start, ...summarize(window, samples[start], samples[end]),
            plate_timing: {
                observed_starts: window.filter(e => e.caster_starts).map(e => e.tick - samples[start].tick),
                observed_output: window.filter(e => e.plates).map(e => ({ tick: e.tick - samples[start].tick, plates: e.plates })),
                predicted_starts: expected.starts, predicted_output: expected.output,
            },
        };
        const good = Object.entries(COUNTS).every(([key, prediction]) =>
            key === "draw" ? near(record.counts[key], prediction * record.length / PERIOD) && record.counts[key] >= prediction - FLUID_EPS :
                record.counts[key] === prediction * record.length / PERIOD);
        compare(good && record.fluids.max_tick_residual <= FLUID_EPS, "period-counts", { cycle, first_repeat, pre_repeat, failed_period: record, periods, melter_box });
        compare(record.fluids.opening.every((amount, i) => near(amount, record.fluids.closing[i])),
            "period-stock", { cycle, first_repeat, pre_repeat, failed_period: record, periods, melter_box });
        periods.push(record);
    }
    const steady = steadyWindow(events, period);
    requireEvidence(steady, "steady-minute", { first_repeat, periods, pre_repeat, melter_box });
    const baseline = periods.find(periodRecord => periodRecord.from >= run.wired_tick + steady.offset);
    requireEvidence(baseline, "baseline-window", { first_repeat, steady, periods, pre_repeat, melter_box });
    const outputStock = sample => sample.caster.plates + sample.arms[2].count;
    const baselineLowest = Math.min(...samples.slice(baseline.from - run.wired_tick, baseline.to - run.wired_tick + 1).map(outputStock));
    const finalStock = outputStock(samples.at(-1));
    compare(finalStock >= baselineLowest, "output-stock", { first_repeat, periods, pre_repeat, baselineLowest, finalStock, melter_box });
    return {
        status: "pass", first_repeat, periods, steady: { ...steady, tick: run.wired_tick + steady.offset },
        baseline: { from: baseline.from, to: baseline.to, delivered: baseline.counts.delivered_plates, lowest_stock: baselineLowest, final_stock: finalStock },
        pre_repeat, melter_box,
    };
}

function blockedArms(samples) {
    const blocked = samples.filter(row => row.melter.status === "full_output");
    return ["ore", "calcite", "plate"].map((name, index) => {
        const reads = blocked.map(row => row.arms[index]);
        return {
            name,
            states: [...new Set(reads.map(arm => arm.state))],
            phases: [...new Set(reads.map(arm => arm.phase))],
            held_counts: [...new Set(reads.map(arm => arm.count))],
        };
    });
}

function control(run, kind) {
    const capture = run[kind];
    requireEvidence(capture?.cut === kind && capture.samples?.length > 0, `${kind}-trace`);
    checkLayout(capture.layout, run.expected);
    const { before, opening, samples, layout } = capture;
    checkSamples(samples, CONTROL, samples[0].tick, run, layout);
    requireEvidence(Number.isFinite(before) && near(opening, samples[0].segment.amount), `${kind}-setup`);
    const events = eventsOf(samples);
    const supplyCut = kind === "supply";
    requireEvidence(samples.every(sample => supplyCut ? sample.supply.every(n => n === 0) && sample.sink_available
        : !sample.melter.disabled && sample.caster.disabled && sample.supply.every(n => n > 0)), `${kind}-cut`);
    const boundary = samples.findIndex(sample => supplyCut
        ? sum(stock(sample)) < 20
        : sample.melter.status === "full_output");
    const stats = summarize(events, samples[0], samples.at(-1));
    const report = { cut: kind, before, opening, ...stats, melter_box: melterBox(samples, events) };
    if (!supplyCut) report.blocked_arms = blockedArms(samples);
    requireEvidence(stats.fluids.max_tick_residual <= FLUID_EPS, `${kind}-ledger`, { control: report });
    if (!supplyCut) requireEvidence(boundary !== 0, "draw-opened-blocked", { control: report });
    requireEvidence(boundary >= 0 && boundary < CONTROL - 60, `${kind}-boundary`, { control: report });
    const after = events.slice(boundary);
    const pre_boundary = summarize(events.slice(0, boundary), samples[0], samples[boundary]);
    const predicted = supplyCut ? run.expected.starts : run.expected.melter_starts;
    const expectedStarts = predicted.filter(offset => offset > boundary).length;
    requireEvidence(expectedStarts > 0, `${kind}-cut-window`, { control: { ...report, pre_boundary } });
    const actualStarts = sum(after.map(e => supplyCut ? e.caster_starts : e.melter_starts));
    const evidence = {
        tick: samples[boundary].tick, stock: stock(samples[boundary]), expected_starts: expectedStarts, observed_starts: actualStarts,
        ticks_at_limit: after.filter((event, i) => {
            const at = samples[boundary + i + 1];
            return supplyCut ? event.shortage && at.caster.box.amount < 20 && at.sink_available
                : at.melter.status === "full_output";
        }).length,
    };
    if (!supplyCut) {
        evidence.ticks_with_local_ingredients = samples.slice(boundary + 1).filter(at =>
            at.melter.status === "full_output" && at.melter.ore >= 50 && at.melter.calcite >= 1).length;
        requireEvidence(pre_boundary.counts.melter_starts > 0 && pre_boundary.counts.made > 0,
            "draw-no-pre-block-craft", { control: { ...report, pre_boundary, boundary: evidence } });
    }
    const post_boundary = summarize(after, samples[boundary], samples.at(-1));
    const phases = { ...report, pre_boundary, boundary: evidence, post_boundary };
    compare(evidence.ticks_at_limit > 0 && actualStarts < expectedStarts, `${kind}-direction`, { control: phases });
    return { status: "pass", ...phases };
}

function caseVerdict(score) {
    try {
        return score();
    } catch (error) {
        if (!(error instanceof VerdictError)) throw error;
        return error.verdict;
    }
}

function judge(run) {
    const result = { metal: run.metal, period: run.period, copy: 1, wired_tick: run.wired_tick };
    try {
        requireEvidence(["iron", "copper"].includes(run.metal) && run.period === PERIOD && count(run.wired_tick) && count(run.ticks), "header");
        result.caster_port = checkLayout(run.layout, run.expected);
        result.calibration = calibrate(run.calibration);
        result.healthy = caseVerdict(() => {
            checkSamples(run.samples, run.ticks, run.wired_tick, run, run.layout);
            requireEvidence(run.samples.every(sample => !sample.melter.disabled && !sample.caster.disabled),
                "healthy-machine-disabled");
            return healthy(run, eventsOf(run.samples));
        });
        result.supply = caseVerdict(() => control(run, "supply"));
        result.draw = caseVerdict(() => control(run, "draw"));
        if (run.threshold) {
            result.threshold = caseVerdict(() => judgeThreshold(run.threshold, run.draw?.samples[0]?.tick, run.metal, requireEvidence, caseVerdict));
        }
        const firstUnresolved = [result.healthy, result.supply, result.draw, result.threshold].find(copy => copy && copy.status !== "pass");
        return { ...result, ...(firstUnresolved ?? { status: "pass" }) };
    } catch (error) {
        if (!(error instanceof VerdictError)) throw error;
        return { ...result, ...error.verdict };
    }
}

module.exports = { judge };
