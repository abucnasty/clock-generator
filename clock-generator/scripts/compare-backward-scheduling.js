// node scripts/compare-backward-scheduling.js [--json <file>] [<build>...]
// Lays the walk of Backward Scheduling (src/crafting/backward-scheduling/build-walk.ts) against the simulator. The walk is a second copy
// of the simulator's rules, so a repair of one of them can leave the other behind. Every clock that the strategy offers for a build runs through
// both. Compared are:
//   starts        the tick and the item of each hand of each inserter, once both runs repeat
//   output        the items that the output inserters move in a window cycle. The walk does not say how much is in the hand of an inserter that
//                 swings with a part of one, so such an inserter counts by its hands
//   verdict       whether the walk accepts the clock, and whether the simulator finds it stable
// A <build> is a job of the blast's record (config-COPPER_CABLE_FAST), a sample (COPPER_CABLE_FAST) or a config file; without one, every job of
// the record runs, which takes about three minutes. --json writes all that was found to a file. Run `npm run compile` first.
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
};
/** The most window cycles that a walk gets to come back to a state, and the most that are compared */
const WALK_CYCLES = 400;
/** The same for the simulator */
const RUN_CYCLES = 240;
/** Window cycles that both runs go on after what is compared: a hand is known with its item and size only once it is full */
const TAIL_CYCLES = 1;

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

/** The walk through a build with the windows of a clock, from empty machines */
function walkWindows(model, clock_windows, window_cycle_ticks, hands, cycles) {
    const { walk } = dist("crafting/backward-scheduling/build-walk.js");
    const opened = new Map();
    for (const { id } of model.inserters) {
        if (clock_windows[id] === undefined) continue;
        const open = new Uint8Array(window_cycle_ticks);
        // the signal of a tick reaches the inserter on the next one
        for (const { start, end } of clock_windows[id]) for (let tick = start; tick <= end; tick++) open[(tick + 1) % window_cycle_ticks] = 1;
        opened.set(id, open);
    }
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

/** The hands that start within [from, from + ticks), with ticks counted from there and moved on by `shift`, in their order */
function handsWithin(hands, { from, ticks }, shift = 0) {
    return hands.filter(({ tick }) => tick >= from && tick < from + ticks).map(({ tick, item }) => ({ tick: (tick - from + shift) % ticks, item }))
        .sort((a, b) => a.tick - b.tick);
}

/**
 * The hands of the two runs, by inserter, over a span of ticks: the kind of difference, and each hand that only one of them has, with its
 * item and its tick in the span. `window_cycle_ticks` is the step of the shifts.
 */
function differencesOf(walked, simulated, span, window_cycle_ticks) {
    const textOf = ({ tick, item }) => `${tick} ${item}`;
    const without = (hands, others) => {
        const known = new Set(others.map(textOf));
        return hands.filter(hand => !known.has(textOf(hand)));
    };
    const ids = [...walked.keys()], shifts = Array.from({ length: span.ticks / window_cycle_ticks }, (_, cycle) => cycle * window_cycle_ticks);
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
        const compared = compareRuns({ config, model, clock_windows, window_cycle_ticks, hands, planned_on });
        if (is_proven !== (listed.verdict === "stable")) compared.kinds.push("verdict");
        return { clock: index + 1, window_cycle_ticks, is_accepted: is_proven, verdict: listed.verdict, clock_windows, ...compared };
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
            starts += clock.starts_compared;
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

module.exports = { compareRuns, comparedSpan, differencesOf, checkAgainstList, problemsOfList };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error); process.exit(2); });
