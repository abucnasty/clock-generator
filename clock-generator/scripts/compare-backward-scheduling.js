// node scripts/compare-backward-scheduling.js [--json <file>] [<build>...]
// Lays the walk of Backward Scheduling (src/crafting/backward-scheduling/build-walk.ts) against the simulator. The walk is a second copy
// of the simulator's rules, so a repair of one of them can leave the other behind. Every clock that the strategy offers for a build runs through
// both. Compared are:
//   starts        the tick and the item of each hand of each inserter, once both runs repeat
//   output        the items that the output inserters move in a window cycle, or all inserters with planned hands where no output inserter has any.
//                 The walk does not say how much is in the hand of an inserter that swings with a part of one, so such an inserter counts by its hands
//   verdict       whether the walk accepts the clock, and whether the simulator finds it stable
// Both runs are of one copy. Where copies share a lane, the walk of all copies is laid against the simulator's run of all copies too, in every way in
// which the lanes can lie. Compared is the start of each hand of each inserter of each copy, with its item, and for a hand that goes into a machine
// or a chest the ticks until it is empty. The walk does not know how long a hand waits for room on a belt, so there the start alone counts. Where the
// simulator's run does not name the item (an inserter of several items that takes from no shared lane), the amount in a full hand stands for it.
// The items that leave each copy are counted as with one copy. The amount in a hand of any other inserter is not compared, with one copy neither: the
// walk does not say how much is in a hand that is not full. The verdict is one for each clock, and the simulator's is that of all copies.
// These kinds of difference begin with "copies". That run does not say whether its state comes back, so its second half is compared.
// A <build> is a job of the blast's record (config-COPPER_CABLE_FAST), a sample (COPPER_CABLE_FAST) or a config file; without one, every job of
// the record runs, which takes about a quarter of an hour. --json writes all that was found to a file. Run `npm run compile` first.
//
// Each run goes on until its state comes back, so what follows is known for good. The hands of the two are then compared over the
// least span that is a whole number of repeats of both. Where the simulator's state does not come back in RUN_CYCLES window cycles, the hands
// of the second half of that run are compared, and the clock counts as sampled. Where the walk's state does not come back, there is nothing to
// compare. The two begin with empty machines, and one can need a window cycle more than the other until it repeats. So one shift by
// whole window cycles is allowed for the whole build. Where each inserter agrees by a shift of its own only, that is a difference (shift).
//
// The walk counts whole ticks only. A clock whose window cycle has parts of a tick (p/q ticks) comes back to its first tick after q window
// cycles, on p whole ticks. The walk gets the ticks on which its windows are open over these p ticks, and the simulator gets the clock as it is. What
// is said here of a window cycle then means these p ticks.
//
// backward-scheduling-differences.json holds the known differences by cause, build and kind, with the number of clocks. The exit
// code is 1 when a difference is not in it, and when one of it is gone or has another number of clocks.
const fs = require("fs"), path = require("path"), Module = require("module");
const INVOKED_FROM = process.cwd();
const { ROOT, dist, quiet, loadSample } = require("./lib");

const LIST_FILE = path.join(__dirname, "backward-scheduling-differences.json");
const STATUSES = ["agreed", "fault", "unexplained"];
/** What each kind of difference says */
const KINDS = {
    starts: "hands start on other ticks",
    shift: "the inserters agree only when each is shifted by window cycles of its own",
    output: "another number of items leaves the build, or is moved where no output inserter has planned hands",
    verdict: "the walk accepts what the simulator does not find stable, or the reverse",
    not_compared: "the walk does not come back to a state, so there is nothing to compare",
    sampled: "the simulator does not come back to a state, so its hands are compared over a part of its run",
    copies_starts: "with all copies, hands start or are put down in a machine or a chest on other ticks",
    copies_output: "with all copies, another number of items leaves a copy",
    copies_shift: "with all copies, the inserters agree only when each is shifted by window cycles of its own",
    copies_not_compared: "the walk of all copies does not come back to a state, so there is nothing to compare",
};
/** The most window cycles that a walk gets to come back to a state, and the most that are compared */
const WALK_CYCLES = 400;
/** The same for the simulator */
const RUN_CYCLES = 240;
/** Window cycles that both runs go on after what is compared: a hand is known with its item and size only once it is full */
const TAIL_CYCLES = 1;
/** The window cycles of both runs of all copies. The second half is compared, less what is over a whole number of repeats of the walk. */
const COPIES_CYCLES = 240;
/** The most inserters times ticks that a run of one copy and one of all copies has where a window cycle has LONG_CYCLE_TICKS or more, since an answer of the simulator holds no more. */
const LONG_CYCLE_TICKS = 36_000, MOST_HELD = 32_000_000, MOST_HELD_ON_COPIES = 24_000_000;
const cyclesWithin = (most, most_held, inserters, window_cycle_ticks) => window_cycle_ticks < LONG_CYCLE_TICKS ? most : Math.min(most, 2 * Math.floor(most_held / (2 * inserters.length * window_cycle_ticks)));
/** The most ticks, and the most hands times ticks, that one run of all copies records. With more, the run is made again for the rest. */
const MOST_ROWS = 500_000, MOST_RECORDED = 8_000_000;

// ---- the two runs of one clock ----

/** The hands of each inserter in the walk over so many window cycles: tick from the start of the run, item and size of a full hand */
function handsInWalk({ record, repeat }, model, window_cycle_ticks, cycles) {
    const whole = record.slice(0, cycles);
    while (repeat > 0 && whole.length < cycles) whole.push(whole[whole.length - repeat]);
    return new Map(model.inserters.map(({ id, items }) => [id, whole.flatMap((hands, cycle) => (hands.get(id) ?? []).map(hand => (
        { tick: cycle * window_cycle_ticks + hand.start, item: hand.item, amount: items.find(it => it.key === hand.item).hand })))]));
}

/**
 * What the walk gets of a clock: its windows on whole ticks and the window cycle that they cover, which is `turns` window cycles of the clock.
 * With parts of a tick, a window is open on a tick where (tick x q) mod p lies in it, in parts of 1/q tick, as in `clock_ask` of the simulator's control.rs.
 */
function onWholeTicks({ clock_windows, window_cycle_ticks, exact_ticks }) {
    if (!exact_ticks) return { whole_windows: clock_windows, whole_ticks: window_cycle_ticks, turns: 1 };
    const { numerator: whole_ticks, denominator: turns } = exact_ticks;
    const whole_windows = Object.fromEntries(Object.entries(clock_windows).map(([id, ranges]) => [id, Array.from({ length: turns }, (_, turn) => ranges.flatMap(({ start, end }) => {
        const first = Math.ceil((Math.round(start * turns) + turn * whole_ticks) / turns), last = Math.floor((Math.round(end * turns) + turn * whole_ticks) / turns);
        return first <= last ? [{ start: first, end: last }] : [];
    })).flat()]));
    return { whole_windows, whole_ticks, turns };
}

/** A run of the simulator on the windows of a clock, from empty machines, over `cycles` times the ticks after which the clock is on a whole tick again */
function simulate(config, { clock_windows, window_cycle_ticks, exact_ticks }, cycles, detect_repeat) {
    const { clockBuildRun } = dist("crafting/trial/trial-core.js");
    const { windowMap } = dist("crafting/installation/index.js");
    return clockBuildRun({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, windowMap(clock_windows), window_cycle_ticks, quiet,
        { ...(exact_ticks && { exact_window_cycle: exact_ticks }), cold_start: true, warmup_window_cycles: 0, simulate_window_cycles: cycles * (exact_ticks?.denominator ?? 1), machine_stock: true, factorio_states: false, detect_repeat });
}

/** The hands of an inserter from the amount that it holds on each tick, where a hand starts on the tick on which it is not empty any more, and the ticks until it is empty again */
function handsOfHeld(held, itemOn) {
    const hands = [];
    held.forEach((amount, tick) => {
        if (amount <= 0) return;
        if (tick === 0 || held[tick - 1] <= 0) hands.push({ tick, item: itemOn(tick), amount, ticks_held: 1 });
        else {
            const hand = hands[hands.length - 1];
            hand.amount = Math.max(hand.amount, amount);
            hand.ticks_held++;
        }
    });
    return hands;
}

/** The hands of each inserter in a run of the simulator */
function handsInSimulator({ machine_stock }) {
    const { itemKey } = dist("crafting/backward-scheduling/build-model.js");
    return new Map(machine_stock.inserters.map(({ inserter_id, held, held_item }) => [inserter_id, handsOfHeld(held, tick => itemKey(held_item[tick])).map(({ tick, item, amount }) => ({ tick, item, amount }))]));
}

/** The ticks of a window cycle on which each inserter may start. One of a later copy has the windows of the inserter that it stands for. */
function openTicksOf(inserters, clock_windows, window_cycle_ticks) {
    const opened = new Map();
    for (const { id, original_id = id } of inserters) {
        if (clock_windows[original_id] === undefined) continue;
        const open = new Uint8Array(window_cycle_ticks);
        // the signal of a tick reaches the inserter on the next one
        for (const { start, end } of clock_windows[original_id]) for (let tick = start; tick <= end; tick++) open[(tick + 1) % window_cycle_ticks] = 1;
        opened.set(id, open);
    }
    return opened;
}

/** The places of the inserters in the wiring order of a clock, one of a later copy with that of the inserter that it stands for */
function wiredPlacesOf(config, model, clock_windows) {
    const { createEntityRegistryFromConfig } = dist("crafting/sequence/config-registry.js");
    const { wiredPlacesOf: placesOf } = dist("crafting/backward-scheduling/clock-checks.js");
    const places = placesOf(createEntityRegistryFromConfig(config), Object.fromEntries(Object.entries(clock_windows).map(([id, ranges]) => [id, ranges.map(({ start, end }) => [start, end])])));
    return new Map(model.inserters.map(({ id, original_id = id }) => [id, places.get(original_id)]));
}

/** The walk through a build with the windows of a clock, from empty machines */
function walkWindows(config, model, clock_windows, window_cycle_ticks, hands, cycles) {
    const { walk } = dist("crafting/backward-scheduling/build-walk.js");
    const opened = openTicksOf(model.inserters, clock_windows, window_cycle_ticks);
    return walk(model, { cycle_ticks: window_cycle_ticks, hands, dues: new Map(), slack: 0 }, { cold: true, cycles, windows: opened, wired_places: wiredPlacesOf(config, model, clock_windows) }, { walks: 0, ticks: 0 });
}

// ---- one clock ----

const leastCommonMultiple = (a, b) => {
    const divisor = (x, y) => y === 0 ? x : divisor(y, x % y);
    return a / divisor(a, b) * b;
};

/**
 * The window cycles that are compared: from which on, and how many. Each run is given with the window cycles until its state came
 * back and those that it then repeats; the simulator is null where its state did not.
 */
function comparedSpan(walk, simulator, run_cycles = RUN_CYCLES) {
    if (simulator !== null) return { from: Math.max(walk.cycles, simulator.cycles), cycles: leastCommonMultiple(walk.repeat, simulator.repeat) };
    const from = Math.max(walk.cycles, run_cycles / 2);
    return { from, cycles: Math.floor((run_cycles - TAIL_CYCLES - from) / walk.repeat) * walk.repeat };
}

/** The hands that start within [from, from + ticks), with ticks counted from there and moved on by `shift`, in their order. `ticks_held` is there where it is compared. */
function handsWithin(hands, { from, ticks }, shift = 0) {
    return hands.filter(({ tick }) => tick >= from && tick < from + ticks).map(({ tick, item, ticks_held }) => ({ tick: (tick - from + shift) % ticks, item, ticks_held }))
        .sort((a, b) => a.tick - b.tick);
}

/**
 * The hands of the two runs, by inserter, over a span of ticks: the kind of difference, and each hand that only one of them has, with its
 * item and its tick in the span. `window_cycle_ticks` is the step of the shifts, of which `most_shifts` are tried.
 */
function differencesOf(walked, simulated, span, window_cycle_ticks, most_shifts = span.ticks / window_cycle_ticks) {
    const textOf = ({ tick, item, ticks_held = "" }) => `${tick} ${item} ${ticks_held}`;
    const without = (hands, others) => {
        const known = new Set(others.map(textOf));
        return hands.filter(hand => !known.has(textOf(hand)));
    };
    const ids = [...walked.keys()], shifts = Array.from({ length: most_shifts }, (_, cycle) => cycle * window_cycle_ticks);
    const expected = new Map(ids.map(id => [id, handsWithin(simulated.get(id) ?? [], span)])), texts = new Map(ids.map(id => [id, expected.get(id).map(textOf).join()]));
    const agrees = (id, shift) => handsWithin(walked.get(id), span, shift).map(textOf).join() === texts.get(id);
    let shift = 0, different = ids;
    for (const it of shifts) {
        const left = ids.filter(id => !agrees(id, it));
        if (left.length < different.length) [shift, different] = [it, left];
        if (left.length === 0) return { shift, kinds: [], inserters: [] };
    }
    return { shift, kinds: [different.every(id => shifts.some(own => agrees(id, own))) ? "shift" : "starts"], inserters: different.map(id => {
        const walk = handsWithin(walked.get(id), span, shift), simulator = expected.get(id);
        return { id, hands_in_walk: walk.length, hands_in_simulator: simulator.length, only_in_walk: without(walk, simulator), only_in_simulator: without(simulator, walk) };
    }) };
}

/** The items that some output inserters move in a window cycle of the span, which has `cycles` of them. One that swings with a part of a hand counts by its hands. */
function itemsMoved(hands, inserters, { from, ticks }, cycles) {
    return inserters.reduce((sum, { id, items, wait_for_full_hand }) => (hands.get(id) ?? []).filter(({ tick }) => tick >= from && tick < from + ticks)
        .reduce((so_far, { item, amount }) => so_far + (wait_for_full_hand || item === null ? amount : items.find(it => it.key === item).hand), sum), 0) / cycles;
}

/**
 * Lays the walk of a clock against the simulator's run of it. `hands` has the inserters that the clock plans hands for, and
 * `planned_on` the config that its planning run was made on. Gives the kinds of difference, and what was compared.
 */
function compareRuns({ config, model, clock_windows, window_cycle_ticks: own_ticks, exact_ticks, hands, planned_on = config }) {
    const { judgedOf } = dist("crafting/backward-scheduling/clock-parts.js");
    const clock = { clock_windows, window_cycle_ticks: own_ticks, exact_ticks }, { whole_windows, whole_ticks: window_cycle_ticks, turns } = onWholeTicks(clock);
    const run_cycles = cyclesWithin(RUN_CYCLES, MOST_HELD, model.inserters, window_cycle_ticks);
    const walk = walkWindows(config, model, whole_windows, window_cycle_ticks, hands, WALK_CYCLES);
    const judged = judgedOf(model, hands), ends = model.inserters.filter(({ id }) => judged.includes(id));
    const nothing = { kinds: ["not_compared"], walk_repeats: walk.repeat, simulator_repeats: 0, cycles_compared: 0, starts_compared: 0, inserters: [] };
    if (walk.repeat === 0) return nothing;

    const run = simulate(planned_on, clock, run_cycles, true), found = run.state_repeat;
    const simulator = found === undefined ? null
        : { cycles: Math.ceil((found.from_bin + found.cycle_bins) * found.window_cycles_per_bin / turns), repeat: leastCommonMultiple(found.cycle_bins * found.window_cycles_per_bin, turns) / turns };
    const { from, cycles } = comparedSpan(walk, simulator, run_cycles);
    if (cycles <= 0 || cycles > WALK_CYCLES) return { ...nothing, simulator_repeats: simulator?.repeat ?? 0 };

    const all = from + cycles + TAIL_CYCLES, span = { from: from * window_cycle_ticks, ticks: cycles * window_cycle_ticks };
    const walked = handsInWalk(walk, model, window_cycle_ticks, all);
    // a run ends where its state comes back
    const simulated = handsInSimulator(simulator === null ? run : simulate(planned_on, clock, all, false));
    const { shift, kinds, inserters } = differencesOf(walked, simulated, span, window_cycle_ticks);
    const inSpan = ({ tick }) => tick >= span.from && tick < span.from + span.ticks;
    const items_in_walk = itemsMoved(walked, ends, span, cycles), items_in_simulator = itemsMoved(simulated, ends, span, cycles);
    return {
        kinds: [...kinds, ...(Math.abs(items_in_walk - items_in_simulator) > 1e-6 ? ["output"] : []), ...(simulator === null ? ["sampled"] : [])],
        walk_repeats: walk.repeat, simulator_repeats: simulator?.repeat ?? 0, cycles_compared: cycles, shift_cycles: shift / window_cycle_ticks,
        starts_compared: [...walked.values()].flat().filter(inSpan).length, items_in_walk, items_in_simulator, inserters,
    };
}

// ---- one clock on all copies ----

/**
 * The simulator's run of all copies with the lanes laid out one way, over `before` window cycles and `cycles` more. Of these it gives the amount in the
 * hand of each inserter of the copies' model on each tick, from the last tick before them on. `from` is the window cycle on which they begin, since the run
 * also has a warm-up. The hands that the takers at the shared lanes put down are those of the whole run.
 */
function simulateCopies({ under, layout }, inserters, clock_windows, window_cycle_ticks, cycles, before = COPIES_CYCLES / 2, exact_ticks = undefined) {
    const { copiesSpanSeamInput } = dist("crafting/shared-lanes/shared-lane-model.js");
    const { copiesRequestOf, copiesTakesRun, currentRunBackend } = dist("crafting/plan/run-backend.js");
    const { copyNumberOf } = dist("crafting/sequence/build-copies.js");
    const { windowMap } = dist("crafting/installation/index.js");
    const windows = windowMap(clock_windows), held = new Map(inserters.map(({ id }) => [id, new Float32Array(cycles * window_cycle_ticks)]));
    const cycles_at_once = Math.min(cycles, Math.ceil(MOST_ROWS / window_cycle_ticks)), at_once = Math.ceil(MOST_RECORDED / (cycles_at_once * window_cycle_ticks));
    const { DEFAULT_WARMUP_WINDOW_CYCLES } = dist("crafting/plan/unclocked-run-build.js");
    // The warm-up is made part of a whole number of `turns`. With parts of a tick the run ends a window cycle sooner, and the rows until the clock is
    // on a whole tick again are left out, since the end of such a run is rounded to a tick.
    const turns = exact_ticks?.denominator ?? 1, own_cycle = exact_ticks ?? window_cycle_ticks, sooner = turns > 1 ? Math.ceil(window_cycle_ticks / turns) + 1 : 0;
    const inputOf = run_cycles => {
        const input = copiesSpanSeamInput(under, windows, own_cycle, layout, run_cycles, quiet);
        // Else a clock with parts of a tick starts again after the warm-up, on a tick that is none of its own, and after a fill where the planned window
        // cycle has whole ticks.
        return exact_ticks ? { ...input, options: { ...input.options, counter_runs_through: true, fill_start: false } } : input;
    };
    const cyclesUntil = cycles => cycles * turns - DEFAULT_WARMUP_WINDOW_CYCLES % turns - (sooner ? 1 : 0);
    let from;
    for (let done = 0; done < cycles; done += cycles_at_once) for (let first = 0; first < inserters.length; first += at_once) {
        const some = inserters.slice(first, first + at_once), rows = Math.min(cycles_at_once, cycles - done) * window_cycle_ticks;
        const columns = some.map(({ original_id, copy }) => ({ hand: `inserter:${copyNumberOf(copy, Number(original_id.slice("inserter:".length)))}` }));
        // the first row is the state at the end of the run
        const input = inputOf(cyclesUntil(before + done)), trace = { start: { phase: "after_run", settle: 0 }, rows: rows + sooner, columns };
        const answer = JSON.parse(currentRunBackend().core.run(copiesRequestOf({ ...input, layout: { ...input.layout, trace } }, { copies: true }).text));
        if (answer.ok !== true) throw new Error(`the simulator refused the run of all copies: ${answer.refused}`);
        const { end_of_run, rows: amounts } = answer.copies.trace;
        from ??= sooner ? Math.ceil(end_of_run / window_cycle_ticks) : end_of_run / window_cycle_ticks;
        const left_out = (from + done) * window_cycle_ticks - end_of_run;
        if (!Number.isInteger(from) || left_out < 0 || left_out > sooner) throw new Error(`the run of ${before + done} window cycles ends on tick ${end_of_run}`);
        some.forEach(({ id }, column) => held.get(id).set(Float32Array.from(amounts.slice(left_out, left_out + rows), ([of_row]) => of_row[column]), done * window_cycle_ticks));
    }
    return { from, held, taker_hands: copiesTakesRun(inputOf((before + cycles) * turns)).taker_hands };
}

/** The hands of each inserter in that run, with ticks from the start of the run, where `first_tick` is the first one on which the amounts are known. The item is that of the inserter or of its record as a taker, or null where there is neither. */
function copiesInSimulator({ held, taker_hands }, inserters, first_tick) {
    const { itemKey } = dist("crafting/backward-scheduling/build-model.js");
    return new Map(inserters.map(({ id, original_id, copy, items, sink }) => {
        const put_down = (taker_hands.get(`${copy}|${original_id}`) ?? []).filter(({ item }) => item !== null);
        let next = 0;
        return [id, handsOfHeld(held.get(id), () => null).map(({ tick, amount, ticks_held }) => {
            // a taker's hand is the first one that it puts down after the start. The simulator counts its ticks from 1.
            while (next < put_down.length && put_down[next].tick <= first_tick + tick + 1) next++;
            return { tick: first_tick + tick, item: items.length === 1 ? items[0].key : put_down.length === 0 ? null : put_down[next] && itemKey(put_down[next].item), amount,
                ...(sink.kind !== "lane" && { ticks_held }) };
        })];
    }));
}

/** Lays the walk of all copies against the simulator's run of all copies, null where the copies share no lane. Takes what `compareRuns` takes, and the simulator's run. */
function compareCopies({ config, model, clock_windows, window_cycle_ticks: own_ticks, exact_ticks, hands, planned_on = config }, simulated = simulateCopies) {
    const { copiesModelOf } = dist("crafting/backward-scheduling/copies-model.js");
    const { judgedOf } = dist("crafting/backward-scheduling/clock-parts.js");
    const { walk } = dist("crafting/backward-scheduling/build-walk.js");
    const { sharedLaneRunsOf } = dist("crafting/shared-lanes/shared-lane-layout.js");
    const all = copiesModelOf(config, model);
    if (all === null) return null;
    const { whole_windows, whole_ticks: window_cycle_ticks } = onWholeTicks({ clock_windows, window_cycle_ticks: own_ticks, exact_ticks });
    const { inserters } = all.model, run_cycles = cyclesWithin(COPIES_CYCLES, MOST_HELD_ON_COPIES, all.model.inserters, window_cycle_ticks), windows = openTicksOf(inserters, whole_windows, window_cycle_ticks);
    const own_hands = new Map(inserters.filter(it => hands.has(it.original_id)).map(it => [it.id, hands.get(it.original_id)]));
    const judged = judgedOf(model, hands), ends = inserters.filter(({ original_id }) => judged.includes(original_id));
    // the ways of the walk are the layouts of all readings in their order
    const layouts = sharedLaneRunsOf(planned_on).readings.flatMap(({ under, layouts }) => layouts.map(layout => ({ under, layout })));
    const kinds = new Set(), ways = all.ways.map((newLanes, way) => {
        const { record, repeat } = walk(all.model, { cycle_ticks: window_cycle_ticks, hands: own_hands, dues: new Map(), slack: 0 },
            { cold: true, cycles: run_cycles, windows, wired_places: wiredPlacesOf(config, all.model, whole_windows), shared_lanes: newLanes() }, { walks: 0, ticks: 0 });
        const cycles = repeat && Math.floor((run_cycles / 2 - TAIL_CYCLES) / repeat) * repeat;
        if (cycles === 0) {
            kinds.add("copies_not_compared");
            return { walk_repeats: repeat, cycles_compared: 0, starts_compared: 0, inserters: [], copies: [] };
        }
        // what comes after the span too, where its last hands fill
        const run = simulated(layouts[way], inserters, clock_windows, window_cycle_ticks, cycles + TAIL_CYCLES, run_cycles / 2, exact_ticks);
        const span = { from: run.from * window_cycle_ticks, ticks: cycles * window_cycle_ticks }, in_simulator = copiesInSimulator(run, inserters, span.from - 1);
        const whole = record.slice();
        while (whole.length < run.from + cycles + TAIL_CYCLES) whole.push(whole[whole.length - repeat]);
        const in_walk = new Map(inserters.map(({ id, items, sink, rotation_ticks }) => [id, whole.flatMap((cycle, index) => (cycle.get(id) ?? []).map(({ start, end, item }) => (
            { tick: index * window_cycle_ticks + start, item, amount: items.find(it => it.key === item).hand,
                ...(sink.kind !== "lane" && { ticks_held: end + 1 + rotation_ticks - start }) })))]));
        const copies = Array.from({ length: all.copies }, (_, copy) => {
            const [items_in_walk, items_in_simulator] = [in_walk, in_simulator].map(run_hands => itemsMoved(run_hands, ends.filter(it => it.copy === copy), span, cycles));
            return { copy, items_in_walk, items_in_simulator };
        }).filter(it => Math.abs(it.items_in_walk - it.items_in_simulator) > 1e-6);
        if (copies.length > 0) kinds.add("copies_output");
        // without the item, the amount in a full hand is compared
        const unnamed = inserters.map(({ id }) => id).filter(id => in_simulator.get(id).some(({ item }) => item === null));
        for (const id of unnamed) for (const hands of [in_walk, in_simulator]) hands.set(id, hands.get(id).map(({ amount, ...hand }) => ({ ...hand, item: `${amount} items` })));
        const different = differencesOf(in_walk, in_simulator, span, window_cycle_ticks, repeat);
        for (const kind of different.kinds) kinds.add(`copies_${kind}`);
        return { walk_repeats: repeat, cycles_compared: cycles, shift_cycles: different.shift / window_cycle_ticks, inserters: different.inserters, copies, unnamed,
            starts_compared: [...in_walk.values()].flat().filter(({ tick }) => tick >= span.from && tick < span.from + span.ticks).length };
    });
    return { kinds: [...kinds], ways };
}

// ---- the clocks of one build ----

/** Every clock that Backward Scheduling offers for a build with what the two runs say of it, or the reason why there is none */
function compareBuild(given) {
    const { withoutOutsideSupply } = dist("config/outside-supply.js");
    const { withRunMemo } = dist("crafting/plan/run-memo.js");
    const { withBuildFeeders } = dist("crafting/shared-lanes/copies-verdict.js");
    const { withBuildRegions, buildRegionsOf } = dist("crafting/graph/build-regions.js");
    const { withOutputWaitEvidence } = dist("crafting/generate/output-swing-pass.js");
    const config = withoutOutsideSupply(given);
    // as a generation runs its strategies
    return withRunMemo(() => withBuildFeeders(given, () => withBuildRegions(buildRegionsOf(config), () => withOutputWaitEvidence(config, () => compareClocks(config)))));
}

function compareClocks(config) {
    const { backwardSchedulingClocks } = dist("crafting/candidates/backward-scheduling.js");
    const { runAlternative } = dist("crafting/alternatives/alternatives-plan.js");
    const { modelOf } = dist("crafting/backward-scheduling/build-model.js");
    const { subtickClockForWindowCycle } = dist("common/subtick-window-cycle.js");
    let made;
    try {
        made = backwardSchedulingClocks(config, { logger: quiet });
    } catch (error) {
        if (error.reason === undefined) throw error;
        return { refusal: error.reason.code, clocks: [] };
    }
    const model = modelOf(config);
    // an inserter with a clock of its own has windows, but no hands in the strategy's plan
    const own = new Set(config.inserters.flatMap((it, index) => (it.overrides?.enable_control?.mode ?? "AUTO") === "AUTO" ? [] : [`inserter:${it.id ?? index + 1}`]));
    return { clocks: made.map(({ window_cycle_ticks, is_proven, planned_on, run }, index) => {
        const definition = { id: `backward-scheduling-${index + 1}`, label: "", description: "", strategy: "backward_scheduling", ...(planned_on && { planned_on }), run };
        const listed = runAlternative(definition, config, quiet, undefined, undefined, undefined, undefined, false).run?.alternatives[0];
        if (listed === undefined) throw new Error(`clock ${index + 1} is not listed`);
        // a planning run does not always name the exact window cycle
        const { clock_windows, simulation_duration } = listed.result, counter = subtickClockForWindowCycle(window_cycle_ticks, simulation_duration.exact_ticks);
        const exact_ticks = counter ? { numerator: counter.window_cycle_ticks, denominator: counter.scale } : undefined, { whole_windows } = onWholeTicks({ clock_windows, window_cycle_ticks, exact_ticks });
        const hands = new Map(Object.entries(whole_windows).filter(([id, { length }]) => length > 0 && !own.has(id)).map(([id, { length }]) => [id, length]));
        const clock = { config, model, clock_windows, window_cycle_ticks, exact_ticks, hands, planned_on };
        const compared = compareRuns(clock), on_copies = compareCopies(clock);
        if (on_copies !== null) compared.kinds.push(...on_copies.kinds);
        if (is_proven !== (listed.verdict === "stable")) compared.kinds.push("verdict");
        return { clock: index + 1, window_cycle_ticks, is_accepted: is_proven, verdict: listed.verdict, clock_windows, ...compared, ...(on_copies !== null && { on_copies: on_copies.ways }) };
    }) };
}

// ---- the builds ----

/**
 * The jobs of the blast's record by their key. The list is in scripts/blast/blast.blastrun.ts, which the blast copies beside the
 * fixtures and runs with Vitest. Node takes the types out of a file itself, but it does not load one with imports without an ending as
 * CommonJS, so the file is translated here; what it imports from src/ comes from dist/.
 */
function recordJobs() {
    const ts = require("typescript");
    const src = path.join(ROOT, "src") + path.sep, blast = path.join(ROOT, "scripts", "blast");
    const compile = (module, file, text) => module._compile(ts.transpileModule(text, { compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023, esModuleInterop: true } }).outputText, file);
    const resolve = Module._resolveFilename, load = Module._load;
    Module._extensions[".ts"] = (module, file) => compile(module, file, fs.readFileSync(file, "utf8"));
    Module._resolveFilename = function (request, ...rest) {
        const file = resolve.call(this, request === "./blast.digest" ? path.join(blast, "blast.digest.ts") : request, ...rest);
        return file.startsWith(src) && file.endsWith(".ts") ? path.join(ROOT, "dist", `${file.slice(src.length, -3)}.js`) : file;
    };
    // its one test is not wanted here
    Module._load = function (request, ...rest) {
        return request === "vitest" ? { test: { skipIf: () => () => undefined } } : load.call(this, request, ...rest);
    };
    // every job, whatever a blast in the same shell is told to leave out
    const environment = { ...process.env };
    for (const name of Object.keys(environment)) if (name.startsWith("BLAST_")) delete process.env[name];
    process.env.BLAST_GROUPS = "config,pickup,overhood,front,blocked,containers,variants,fluid";
    try {
        const file = path.join(ROOT, "tests", "game", "builds", ".scratch", "blast.blastrun.ts"), module = new Module(file);
        module.filename = file;
        module.paths = Module._nodeModulePaths(ROOT);
        compile(module, file, fs.readFileSync(path.join(blast, "blast.blastrun.ts"), "utf8"));
        return module.exports.loadJobs().then(jobs => new Map(jobs.map(job => [module.exports.keyOf(job), job.config])));
    } finally {
        delete process.env.BLAST_GROUPS;
        Object.assign(process.env, environment);
    }
}

/** The builds that are named, else those of the record: name and config */
async function buildsOf(names) {
    if (names.length > 0 && names.every(name => name.endsWith(".json"))) {
        return names.map(name => [path.basename(name, ".json"), () => loadSample(path.resolve(INVOKED_FROM, name))]);
    }
    const jobs = await recordJobs();
    if (names.length === 0) {
        const missing = fs.readdirSync(path.join(ROOT, "record")).filter(file => file.endsWith(".json") && !jobs.has(path.basename(file, ".json")));
        if (missing.length > 0) throw new Error(`No job for ${missing.join(", ")} of the record`);
        return [...jobs];
    }
    return names.map(name => {
        const key = jobs.has(name) ? name : `config-${name}`;
        if (!jobs.has(key)) throw new Error(`No job ${name} in the record`);
        return [key, jobs.get(key)];
    });
}

// ---- the list of known differences ----

/** The problems of a list that is not written as it should be */
function problemsOfList({ causes, differences }) {
    return [
        ...Object.entries(causes).flatMap(([id, { status, text }]) => [
            ...(STATUSES.includes(status) ? [] : [`cause ${id} has the status ${status}, which is none of ${STATUSES.join(", ")}`]),
            ...(text ? [] : [`cause ${id} has no text`]),
            ...(differences.some(it => it.cause === id) ? [] : [`cause ${id} is not used`])]),
        ...differences.flatMap(({ cause, kind }) => [
            ...(causes[cause] === undefined ? [`${cause} is no cause of the list`] : []),
            ...(KINDS[kind] === undefined ? [`${kind} is no kind of difference`] : [])]),
    ];
}

/** Lays what was found, the number of clocks by build and kind, against the list. Only the builds that ran are looked at. */
function checkAgainstList(found, { causes, differences }, builds) {
    const listed = new Map(), by_status = Object.fromEntries([...STATUSES, "not listed"].map(status => [status, 0])), problems = [];
    for (const { cause, kind, clocks } of differences) {
        for (const [build, count] of Object.entries(clocks)) {
            if (!builds.has(build)) continue;
            const key = `${build} ${kind}`;
            listed.set(key, [...listed.get(key) ?? [], { status: causes[cause].status, count }]);
        }
    }
    for (const key of new Set([...found.keys(), ...listed.keys()])) {
        const count = found.get(key) ?? 0, entries = listed.get(key) ?? [], expected = entries.reduce((sum, it) => sum + it.count, 0);
        if (count === expected) for (const it of entries) by_status[it.status] += it.count;
        else {
            by_status["not listed"] += count;
            problems.push(expected === 0 ? `${key}: ${count} clocks, not in the list` : `${key}: ${count} clocks, the list has ${expected}`);
        }
    }
    return { by_status, problems };
}

const shortened = hands => {
    const texts = hands.slice(0, 4).map(({ tick, item }) => `${tick} (${item.replace("|normal", "")})`);
    return hands.length > 4 ? `${texts.join(", ")} and ${hands.length - 4} more` : texts.join(", ") || "none";
};

function printClock(build, clock) {
    const { kinds, inserters, items_in_walk, items_in_simulator } = clock;
    console.log(`${build} clock ${clock.clock}: ${kinds.join(", ")} (window cycle ${clock.window_cycle_ticks}, the walk repeats after ${clock.walk_repeats || "-"} and the simulator after `
        + `${clock.simulator_repeats || "-"}, ${clock.starts_compared} starts in ${clock.cycles_compared} window cycles compared, ${clock.is_accepted ? "accepted" : "not accepted"}, ${clock.verdict})`);
    if (kinds.includes("output")) console.log(`    items a window cycle: ${+items_in_walk.toFixed(3)} in the walk, ${+items_in_simulator.toFixed(3)} in the simulator`);
    for (const { id, hands_in_walk, hands_in_simulator, only_in_walk, only_in_simulator } of inserters) {
        console.log(`    ${id}: ${hands_in_walk} hands in the walk, ${hands_in_simulator} in the simulator; only in the walk ${shortened(only_in_walk)}; only in the simulator ${shortened(only_in_simulator)}`);
    }
    for (const { inserters: of_copies, copies } of clock.on_copies ?? []) {
        for (const { copy, items_in_walk: walked, items_in_simulator: simulated } of copies) {
            console.log(`    copy ${copy + 1} of all: ${+walked.toFixed(3)} items a window cycle in the walk, ${+simulated.toFixed(3)} in the simulator`);
        }
        if (of_copies.length > 0) console.log(`    with all copies, ${of_copies.length} inserters differ, such as ${of_copies[0].id}: only in the walk `
            + `${shortened(of_copies[0].only_in_walk)}; only in the simulator ${shortened(of_copies[0].only_in_simulator)}`);
    }
}

async function main(args) {
    const at = args.indexOf("--json"), json = at < 0 ? undefined : path.resolve(INVOKED_FROM, args.splice(at, 2)[1]);
    const list = JSON.parse(fs.readFileSync(LIST_FILE, "utf8")), builds = await buildsOf(args);
    const found = new Map(), results = {}, refusals = {}, problems = problemsOfList(list);
    let clocks = 0, equal = 0, starts = 0;
    for (const [build, configOf] of builds) {
        const result = compareBuild(await configOf());
        results[build] = result;
        if (result.refusal !== undefined) refusals[result.refusal] = (refusals[result.refusal] ?? 0) + 1;
        for (const clock of result.clocks) {
            clocks++;
            starts += clock.starts_compared + (clock.on_copies ?? []).reduce((sum, way) => sum + way.starts_compared, 0);
            if (clock.kinds.length === 0) equal++;
            else printClock(build, clock);
            for (const kind of clock.kinds) found.set(`${build} ${kind}`, (found.get(`${build} ${kind}`) ?? 0) + 1);
        }
    }
    const { by_status, problems: unlisted } = checkAgainstList(found, list, new Set(builds.map(([build]) => build)));
    problems.push(...unlisted);
    if (json !== undefined) fs.writeFileSync(json, JSON.stringify(results));

    console.log(`\n${builds.length} builds, ${clocks} clocks, ${starts} starts compared, ${equal} clocks without a difference`);
    console.log(`builds without a clock: ${Object.entries(refusals).map(([code, count]) => `${count} ${code}`).join(", ") || "none"}`);
    console.log(`differences: ${Object.entries(by_status).map(([status, count]) => `${count} ${status}`).join(", ")}`);
    for (const [kind, text] of Object.entries(KINDS)) {
        const count = [...found].reduce((sum, [key, it]) => sum + (key.endsWith(` ${kind}`) ? it : 0), 0);
        if (count > 0) console.log(`  ${kind}: ${count} (${text})`);
    }
    for (const problem of problems) console.log(`PROBLEM ${problem}`);
    if (problems.length > 0) process.exitCode = 1;
}

module.exports = { compareRuns, compareCopies, simulateCopies, comparedSpan, differencesOf, checkAgainstList };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error); process.exit(2); });
