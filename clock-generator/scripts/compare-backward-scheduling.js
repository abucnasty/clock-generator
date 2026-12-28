// node scripts/compare-backward-scheduling.js [--json <file>] [<build>...]
// Lays the walk of Backward Scheduling (src/crafting/backward-scheduling/build-walk.ts) against the simulator. The walk is a second copy
// of the simulator's rules, so a repair of one of them can leave the other behind. Every clock that the strategy offers for a build runs through
// both. Compared are:
//   starts        the tick and the item of each hand of each inserter, once both runs repeat
//   output        the items that the output inserters move in a window cycle. The walk does not say how much is in the hand of an inserter that
//                 swings with a part of one, so such an inserter counts by its hands
//   verdict       whether the walk accepts the clock, and whether the simulator finds it stable
// Both runs are of one copy. Where copies share a lane, the walk of all copies is laid against the simulator's run of all copies too, in every way in
// which the lanes can lie. Compared are the hands of each inserter of each copy that takes from a shared lane, with the tick of the first item, the
// item and the ticks until the hand is empty, and the items that leave each copy. These kinds of difference begin with "copies". That run does not
// say whether its state comes back, so its second half is compared.
// A <build> is a job of the blast's record (config-COPPER_CABLE_FAST), a sample (COPPER_CABLE_FAST) or a config file; without one, every job of
// the record runs, which takes about eight minutes. --json writes all that was found to a file. Run `npm run compile` first.
//
// Each run goes on until its state comes back, so what follows is known for good. The hands of the two are then compared over the
// least span that is a whole number of repeats of both. Where the simulator's state does not come back in RUN_CYCLES window cycles, the hands
// of the second half of that run are compared, and the clock counts as sampled. Where the walk's state does not come back, there is nothing to
// compare. The two begin with empty machines, and one can need a window cycle more than the other until it repeats. So one shift by
// whole window cycles is allowed for the whole build. Where each inserter agrees by a shift of its own only, that is a difference (shift).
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
    output: "another number of items leaves the build",
    verdict: "the walk accepts what the simulator does not find stable, or the reverse",
    no_output: "no output inserter has planned hands, so the walk accepts without a look at the output",
    not_compared: "the walk does not come back to a state, so there is nothing to compare",
    sampled: "the simulator does not come back to a state, so its hands are compared over a part of its run",
    copies_starts: "with all copies, hands from a shared lane start or are put down on other ticks",
    copies_shift: "with all copies, the inserters at the shared lanes agree only when each is shifted by window cycles of its own",
    copies_output: "with all copies, another number of items leaves a copy",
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

// ---- the two runs of one clock ----

/** The hands of each inserter in the walk over so many window cycles: tick from the start of the run, item and size of a full hand */
function handsInWalk({ record, repeat }, model, window_cycle_ticks, cycles) {
    const whole = record.slice(0, cycles);
    while (repeat > 0 && whole.length < cycles) whole.push(whole[whole.length - repeat]);
    return new Map(model.inserters.map(({ id, items }) => [id, whole.flatMap((hands, cycle) => (hands.get(id) ?? []).map(hand => (
        { tick: cycle * window_cycle_ticks + hand.start, item: hand.item, amount: items.find(it => it.key === hand.item).hand })))]));
}

/** A run of the simulator on the windows of a clock, from empty machines */
function simulate(config, clock_windows, window_cycle_ticks, cycles, detect_repeat) {
    const { clockBuildRun } = dist("crafting/trial/trial-core.js");
    const { windowMap } = dist("crafting/installation/index.js");
    return clockBuildRun({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, windowMap(clock_windows), window_cycle_ticks, quiet,
        { cold_start: true, warmup_window_cycles: 0, simulate_window_cycles: cycles, machine_stock: true, factorio_states: false, detect_repeat });
}

/** The hands of each inserter in a run of the simulator, where a hand starts on the tick on which it is not empty any more */
function handsInSimulator({ machine_stock }) {
    const { itemKey } = dist("crafting/backward-scheduling/build-model.js");
    return new Map(machine_stock.inserters.map(({ inserter_id, held, held_item }) => {
        const hands = [];
        held.forEach((amount, tick) => {
            if (amount <= 0) return;
            if (tick === 0 || held[tick - 1] <= 0) hands.push({ tick, item: itemKey(held_item[tick]), amount });
            else hands[hands.length - 1].amount = Math.max(hands[hands.length - 1].amount, amount);
        });
        return [inserter_id, hands];
    }));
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

/** The walk through a build with the windows of a clock, from empty machines */
function walkWindows(model, clock_windows, window_cycle_ticks, hands, cycles) {
    const { walk } = dist("crafting/backward-scheduling/build-walk.js");
    const opened = openTicksOf(model.inserters, clock_windows, window_cycle_ticks);
    return walk(model, { cycle_ticks: window_cycle_ticks, hands, dues: new Map(), slack: 0 }, { cold: true, cycles, windows: opened }, { walks: 0, ticks: 0 });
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
function comparedSpan(walk, simulator) {
    if (simulator !== null) return { from: Math.max(walk.cycles, simulator.cycles), cycles: leastCommonMultiple(walk.repeat, simulator.repeat) };
    const from = Math.max(walk.cycles, RUN_CYCLES / 2);
    return { from, cycles: Math.floor((RUN_CYCLES - TAIL_CYCLES - from) / walk.repeat) * walk.repeat };
}

/** The hands that start within [from, from + ticks), with ticks counted from there and moved on by `shift`, in their order. `ticks_held` is there where it is compared. */
function handsWithin(hands, { from, ticks }, shift = 0) {
    return hands.filter(({ tick }) => tick >= from && tick < from + ticks).map(hand => ({ ...hand, tick: (hand.tick - from + shift) % ticks }))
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

/**
 * Lays the walk of a clock against the simulator's run of it. `hands` has the inserters that the clock plans hands for, and
 * `planned_on` the config that its planning run was made on. Gives the kinds of difference, and what was compared.
 */
function compareRuns({ config, model, clock_windows, window_cycle_ticks, hands, planned_on = config }) {
    const { terminalsOf } = dist("crafting/backward-scheduling/clock-parts.js");
    const walk = walkWindows(model, clock_windows, window_cycle_ticks, hands, WALK_CYCLES);
    const terminals = terminalsOf(model, hands), no_output = terminals.length === 0 ? ["no_output"] : [];
    const nothing = { kinds: ["not_compared", ...no_output], walk_repeats: walk.repeat, simulator_repeats: 0, cycles_compared: 0, starts_compared: 0, inserters: [] };
    if (walk.repeat === 0) return nothing;

    const run = simulate(planned_on, clock_windows, window_cycle_ticks, RUN_CYCLES, true), found = run.state_repeat;
    const simulator = found === undefined ? null
        : { cycles: (found.from_bin + found.cycle_bins) * found.window_cycles_per_bin, repeat: found.cycle_bins * found.window_cycles_per_bin };
    const { from, cycles } = comparedSpan(walk, simulator);
    if (cycles <= 0 || cycles > WALK_CYCLES) return { ...nothing, simulator_repeats: simulator?.repeat ?? 0 };

    const all = from + cycles + TAIL_CYCLES, span = { from: from * window_cycle_ticks, ticks: cycles * window_cycle_ticks };
    const walked = handsInWalk(walk, model, window_cycle_ticks, all);
    // a run ends where its state comes back
    const simulated = handsInSimulator(simulator === null ? run : simulate(planned_on, clock_windows, window_cycle_ticks, all, false));
    const { shift, kinds, inserters } = differencesOf(walked, simulated, span, window_cycle_ticks);
    const inSpan = ({ tick }) => tick >= span.from && tick < span.from + span.ticks;
    const itemsOf = made => terminals.reduce((sum, { id, items, wait_for_full_hand }) => (made.get(id) ?? []).filter(inSpan)
        .reduce((so_far, { item, amount }) => so_far + (wait_for_full_hand ? amount : items.find(it => it.key === item).hand), sum), 0) / cycles;
    const items_in_walk = itemsOf(walked), items_in_simulator = itemsOf(simulated);
    return {
        kinds: [...kinds, ...(Math.abs(items_in_walk - items_in_simulator) > 1e-6 ? ["output"] : []), ...no_output, ...(simulator === null ? ["sampled"] : [])],
        walk_repeats: walk.repeat, simulator_repeats: simulator?.repeat ?? 0, cycles_compared: cycles, shift_cycles: shift / window_cycle_ticks,
        starts_compared: [...walked.values()].flat().filter(inSpan).length, items_in_walk, items_in_simulator, inserters,
    };
}

// ---- one clock on all copies ----

/** What the walk of all copies did in one way in which the lanes lie: the hands of each inserter at a shared lane, and by copy the items that left it on each tick */
function copiesInWalk(record, { copies, model }, takers, terminals, window_cycle_ticks) {
    const at_lanes = new Map(), left = Array.from({ length: copies }, () => []);
    for (const { id, original_id, copy, rotation_ticks, items } of model.inserters) {
        const hands = record.flatMap((cycle, index) => (cycle.get(id) ?? []).map(({ start, end, item }) => (
            { tick: index * window_cycle_ticks + start, item, ticks_held: end + 1 + rotation_ticks - start })));
        if (takers.has(id)) at_lanes.set(id, hands);
        if (terminals.has(original_id)) left[copy] = left[copy].concat(hands.map(({ tick, item, ticks_held }) => ({ tick: tick + ticks_held, amount: items.find(it => it.key === item).hand })));
    }
    return { at_lanes, left };
}

/** The same of the simulator's run of all copies, which names each pickup and put-down by the tick after the one on which the hand changes */
function copiesInSimulator({ taker_hands, stops, made }, { copies, model }, terminals) {
    const { itemKey } = dist("crafting/backward-scheduling/build-model.js");
    const at_lanes = new Map(model.inserters.flatMap(({ id, original_id, copy, items }) => {
        const put_down = taker_hands.get(`${copy}|${original_id}`), taken = stops.find(it => it.copy === copy && it.inserter_id === original_id)?.pickups;
        if (put_down === undefined || taken === undefined) return [];
        const pickups = items.flatMap(({ item }) => taken.get(item) ?? []).sort((a, b) => a - b), hands = [];
        let next = 0;
        for (const { tick, item } of put_down) {
            // the first pickup since the last hand was put down
            const first = pickups[next];
            while (pickups[next] < tick) next++;
            if (item !== null) hands.push({ tick: first - 1, item: itemKey(item), ticks_held: tick - first });
        }
        return [[id, hands]];
    }));
    const left = Array.from({ length: copies }, () => []);
    for (const { copy, kind, id, counts } of made) if (kind === "output_inserter" && terminals.has(`inserter:${id}`)) left[copy] = left[copy].concat(counts);
    return { at_lanes, left };
}

/** Lays the walk of all copies against the simulator's run of all copies, null where the copies share no lane. Takes what `compareRuns` takes. */
function compareCopies({ config, model, clock_windows, window_cycle_ticks, hands, planned_on = config }) {
    const { copiesModelOf } = dist("crafting/backward-scheduling/copies-model.js");
    const { terminalsOf } = dist("crafting/backward-scheduling/clock-parts.js");
    const { walk } = dist("crafting/backward-scheduling/build-walk.js");
    const { sharedLaneRunsOf } = dist("crafting/shared-lanes/shared-lane-layout.js");
    const { runOnSharedLanes } = dist("crafting/shared-lanes/shared-lane-model.js");
    const { outputEndsOf } = dist("crafting/shared-lanes/shared-lane-verdict-runs.js");
    const { windowMap } = dist("crafting/installation/index.js");
    const all = copiesModelOf(config, model);
    if (all === null) return null;
    const terminals = new Set(terminalsOf(model, hands).map(({ id }) => id));
    const windows = openTicksOf(all.model.inserters, clock_windows, window_cycle_ticks);
    const own_hands = new Map(all.model.inserters.filter(it => hands.has(it.original_id)).map(it => [it.id, hands.get(it.original_id)]));
    // the ways of the walk are the layouts of all readings in their order
    const layouts = sharedLaneRunsOf(planned_on).readings.flatMap(({ under, layouts }) => layouts.map(layout => ({ under, layout })));
    const kinds = new Set(), ways = all.ways.map((newLanes, way) => {
        const lanes = newLanes(), takers = new Set(lanes.takers.map(({ inserter }) => inserter.id));
        const { record, repeat } = walk(all.model, { cycle_ticks: window_cycle_ticks, hands: own_hands, dues: new Map(), slack: 0 },
            { cold: true, cycles: COPIES_CYCLES, windows, shared_lanes: lanes }, { walks: 0, ticks: 0 });
        const from = COPIES_CYCLES / 2, cycles = repeat && Math.floor((COPIES_CYCLES - TAIL_CYCLES - from) / repeat) * repeat;
        if (cycles === 0) {
            kinds.add("copies_not_compared");
            return { walk_repeats: repeat, cycles_compared: 0, starts_compared: 0, inserters: [], copies: [] };
        }
        const whole = record.slice();
        while (whole.length < COPIES_CYCLES) whole.push(whole[whole.length - repeat]);
        const { under, layout } = layouts[way], ends = outputEndsOf(under);
        const walked = copiesInWalk(whole, all, takers, terminals, window_cycle_ticks);
        const simulated = copiesInSimulator(runOnSharedLanes(under, windowMap(clock_windows), window_cycle_ticks, layout, COPIES_CYCLES, quiet, ends), all, terminals);
        const span = { from: from * window_cycle_ticks, ticks: cycles * window_cycle_ticks };
        const different = differencesOf(walked.at_lanes, simulated.at_lanes, span, window_cycle_ticks, repeat);
        for (const kind of different.kinds) kinds.add(`copies_${kind}`);
        const itemsOf = counts => counts.filter(({ tick }) => tick >= span.from && tick < span.from + span.ticks).reduce((sum, { amount }) => sum + amount, 0) / cycles;
        // a hand can be put down just before or after the end of the span
        const a_hand = Math.max(0, ...model.inserters.filter(({ id }) => terminals.has(id)).flatMap(({ items }) => items.map(({ hand }) => hand))) / cycles;
        const copies = walked.left.map((counts, copy) => ({ copy, items_in_walk: itemsOf(counts), items_in_simulator: itemsOf(simulated.left[copy]) }))
            .filter(it => Math.abs(it.items_in_walk - it.items_in_simulator) > a_hand + 1e-6);
        if (copies.length > 0) kinds.add("copies_output");
        return { walk_repeats: repeat, cycles_compared: cycles, shift_cycles: different.shift / window_cycle_ticks, inserters: different.inserters, copies,
            starts_compared: [...walked.at_lanes.values()].flat().filter(({ tick }) => tick >= span.from && tick < span.from + span.ticks).length };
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
        const { clock_windows } = listed.result, hands = new Map(Object.entries(clock_windows).filter(([id, { length }]) => length > 0 && !own.has(id)).map(([id, { length }]) => [id, length]));
        const clock = { config, model, clock_windows, window_cycle_ticks, hands, planned_on };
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
    for (const { inserters: at_lanes, copies } of clock.on_copies ?? []) {
        for (const { copy, items_in_walk: walked, items_in_simulator: simulated } of copies) {
            console.log(`    copy ${copy + 1} of all: ${+walked.toFixed(3)} items a window cycle in the walk, ${+simulated.toFixed(3)} in the simulator`);
        }
        if (at_lanes.length > 0) console.log(`    with all copies, ${at_lanes.length} inserters at the shared lanes differ, such as ${at_lanes[0].id}: only in the walk `
            + `${shortened(at_lanes[0].only_in_walk)}; only in the simulator ${shortened(at_lanes[0].only_in_simulator)}`);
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

module.exports = { compareRuns, compareCopies, comparedSpan, differencesOf, checkAgainstList };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error); process.exit(2); });
