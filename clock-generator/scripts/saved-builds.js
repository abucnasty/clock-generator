// node scripts/saved-builds.js record <file> [--jobs <n>] [--only <text>] [--no-clocks]
// node scripts/saved-builds.js compare <before> <after>
// What the page has of every sample once it is pasted, saved and opened again, and every clock of it, before and after a change of
// the saved build. `record` writes to one file:
//   builds   every .blueprint and .scaffold under resources/config-samples: all that the read of its saved build gives, rows in their
//            order included, and the clocks of its configuration
//   edits    the same for a few pastes after an edit that states something: each kind of statement once, by the edits that the page makes,
//            and the values that other values follow from, stated and then cleared in the build that was opened again
//   samples  the clocks of every sample configuration
// Each clock has its verdict, wakeups a minute, rate, combinators (deciders of the inserters) and period. What gives no build, no
// configuration or no clock has the reason in place of it. A paste gets the answers of its <sample>-build.answers. One without such a file has
// all research, the setpoint of one copy of the sample beside it, and the first candidate for each question.
//
// `compare` names each value that differs, by its path, and ends with exit code 1 where one does.
//
// For another commit, build it in its own worktree and set CLOCK_GENERATOR_ROOT to its clock-generator/, with this script from here:
// only names of the browser entry are used. Run `npm run compile` first in the checkout that is recorded.
const fs = require("fs"), os = require("os"), path = require("path");
const { fork } = require("child_process");
const INVOKED_FROM = process.cwd();
const { ROOT, dist, quiet, loadSample, sampleKeys } = require("./lib");

const FOLDER = path.join(ROOT, "resources", "config-samples");
const json = file => JSON.parse(fs.readFileSync(file, "utf8"));
const reasonOf = error => String(error?.message ?? error).slice(0, 400);

/** What the import needs besides the paste */
function inputsOf(file) {
    const answers = file.replace(/\.blueprint$/, ".answers");
    if (answers !== file && fs.existsSync(answers)) return json(answers);
    const { profile, template, bonuses } = json(path.join(ROOT, "src", "import", "fixtures", "parts", "all-research.json"));
    const beside = fs.readdirSync(path.dirname(file)).filter(name => name.endsWith(".json") && path.basename(file).startsWith(name.slice(0, -".json".length)));
    const sample = beside.sort((a, b) => b.length - a.length)[0];
    const { item = null, items_per_second = 1, copies = 1 } = sample === undefined ? {} : json(path.join(path.dirname(file), sample)).setpoint;
    return { research: { profile, template, bonuses }, answers: {}, setpoint: { item, items_per_second: typeof items_per_second === "number" ? items_per_second / copies : items_per_second, copies: 1 } };
}

function clocksOf(config) {
    const { generateClockAlternatives } = dist("crafting/alternatives/alternatives.js");
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    return { selected: alternatives[selected_index]?.id ?? null, clocks: alternatives.map(({ id, verdict, assessment, deciders, result }) => ({
        id, verdict, wakeups: assessment.wake_ups_per_minute, rate: assessment.items_per_second, combinators: deciders, period: result.simulation_duration.exact_ticks ?? result.simulation_duration.ticks,
    })) };
}

// ---- a few builds with what a user states, which no paste has ----

const STICKS = { name: "iron-stick", quality: "normal" }, PLATE = { name: "iron-plate", quality: "normal" };
const CABLE = "intermediates/copper-cable/copper-cable-fast-build.blueprint", BRICK = "smelting/stone-brick/stone-brick-120-drill-direct-insert-build.blueprint";
const LOGISTIC = "science/logistic/logistic-240-build.blueprint", WAGON = "smelting/steel-plate/steel-plate-26-wagon-chest-build.blueprint";
const SILO = "smelting/lithium-plate/lithium-plate-80-silo-chest-build.blueprint", CIRCUIT = "intermediates/electronic-circuit/electronic-circuit-2-belt-chest-build.blueprint";
const entity = (list, patch) => ({ edits, first }) => edits.setEntityAdditions([first(list)], patch);
const values = (list, patch) => ({ edits, first }) => edits.setValues([first(list)], patch);
const lane = patch => ({ edits, first }) => edits.setBeltAdditions(first("belts"), { lane_1: patch });
/** What the page itself writes beside the entities */
const beside = change => () => build => ({ kind: "edited", build: { ...build, ...change(build) }, placed: [], belt_notices: [] });
const ROCKET = "gleba/rocket-fuel/rocket-fuel-60-build.blueprint", ACCUMULATOR = "intermediates/accumulator/accumulator-320-build.blueprint";
/** The stack size of both lanes of each belt of the output lines, or what the research gives again */
const outputStacks = stack_size => ({ edits, read }) => {
    const pieces = new Set(read.build.layout.output_lines.flatMap(line => line.pieces));
    const belts = read.build.layout.lines.filter(({ first, belt }) => belt !== null && pieces.has(first));
    return edits.editInOneStep(belts.map(({ first }) => edits.setBeltAdditions(first, { lane_1: { stack_size }, lane_2: { stack_size } })));
};
/** The crafting speed of every machine as a part of the one it has, or the calculated one again */
const speeds = part => ({ edits, read }) => edits.editInOneStep(read.build.entities.filter(({ row }) => row?.list === "machines").map(({ entity_number, row }) =>
    edits.setEntityAdditions([entity_number], { crafting_speed: part === undefined ? undefined : read.build.machines.find(({ id }) => id === row.id).crafting_speed * part })));
const stacksOfResearch = size => beside(({ research }) => ({ research: { ...research, profile: "Mine", template: null, bonuses: { ...research.bonuses, belt_stack_size_bonus: size - 1 } } }));
/** By what is stated: the paste, the edit made of the edits, the first entity with a row in a list, and the last read, and the edits after it, each on the build opened again */
const EDITS = {
    "crafting speed": [CABLE, entity("machines", { crafting_speed: 1.5 })],
    "productivity of a machine": [CABLE, entity("machines", { productivity: 40 })],
    "no productivity of a machine": [LOGISTIC, entity("machines", { productivity: 0 })],
    "energy consumption": [CABLE, entity("machines", { energy_consumption_bonus: 50 })],
    "fuel": [CABLE, entity("machines", { fuel: { name: "coal", quality: "normal" } })],
    "recipe": [CABLE, values("machines", { recipe: "iron-stick", recipe_quality: "rare" })],
    "modules": [CABLE, ({ edits, first }) => edits.setModules([first("machines")], [null, { name: "speed-module-3", quality: "legendary" }])],
    "prototype and quality": [CABLE, values("machines", { name: "assembling-machine-2", quality: "epic" })],
    "speed of a drill": [BRICK, entity("drills", { speed_bonus: 2 })],
    "productivity of a drill": [BRICK, entity("drills", { productivity: 100 })],
    "ore": [BRICK, entity("drills", { ore: { name: "iron-ore", quality: "normal" } })],
    "when a drill is enabled": [BRICK, entity("drills", { enable_control: { mode: "ALWAYS" } })],
    "when an inserter is enabled": [LOGISTIC, entity("inserters", { enable_control: { mode: "ALWAYS" } })],
    "hand size": [LOGISTIC, values("inserters", { override_stack_size: 4 })],
    "filters": [LOGISTIC, values("inserters", { use_filters: true, filter_mode: "whitelist", filters: [{ index: 1, name: "inserter", quality: "normal", comparator: "=" }] })],
    "front end supply": ["intermediates/electronic-circuit/electronic-circuit-2-front-straight-end-build.blueprint", entity("inserters", { front_end_supply: "drained" })],
    "slot limit": [CIRCUIT, values("chests", { bar: 2 })],
    "contents of a wagon": [WAGON, entity("chests", { contents: [{ slot: 1, item: PLATE, count: 5 }] })],
    "slots of a wagon": [WAGON, values("chests", { inventory: { bar: 10, filters: [{ index: 2, name: "iron-plate", quality: "normal", comparator: "=" }] } })],
    "contents of a silo": [SILO, entity("silo", { contents: [{ item: PLATE, count: 5 }] })],
    "cargo of a silo": [SILO, entity("silo", { remove_cargo: false })],
    "speed of a silo": [SILO, entity("silo", { crafting_speed: 5, productivity: 20 })],
    "item of a lane": [LOGISTIC, lane({ item: STICKS })],
    "empty lane": [LOGISTIC, lane({ item: null })],
    "supply of a lane": [LOGISTIC, lane({ supply_rate: 20 })],
    "end of a lane": [LOGISTIC, lane({ lane_end: "dead_end" })],
    "stack size of a lane": [LOGISTIC, lane({ stack_size: 1 })],
    "secondary setpoint": [LOGISTIC, lane({ export_rate: 2 })],
    "sharing of a lane": [CABLE, ({ edits, read }) => edits.editInOneStep([beside(({ setpoint }) => ({ setpoint: { ...setpoint, copies: 2, items_per_second: 8 } }))(), ...read.build.layout.lines.map(({ first }) => edits.setBeltAdditions(first, { lane_1: { sharing: "per_copy" }, lane_2: { sharing: "shared" } }))])],
    "flow of a belt": [LOGISTIC, ({ edits, first }) => edits.setBeltAdditions(first("belts"), { flow_direction: 8 })],
    "setpoint": [CABLE, beside(({ setpoint: { item } }) => ({ setpoint: { item, items_per_second: { numerator: 7, denominator: 3 }, copies: 2, copy_offset: { x: 0, y: 9 }, counts: "made" } }))],
    "research": [CABLE, beside(({ research }) => ({ research: { ...research, profile: "Mine", template: null, bonuses: { ...research.bonuses, inserter_stack_size_bonus: 1, bulk_inserter_capacity_bonus: 5 } } }))],
    "advanced settings": [CABLE, ({ edits }) => edits.setAdvanced({ terminal_swing_count: 3, search_for_fewer_wake_ups: true, judged_start: "cold" })],
    "section": [WAGON, ({ read }) => beside(() => ({ section: { entities: read.build.units.filter(({ key }) => read.build.parts[0].units.includes(key)).flatMap(({ machines, inserters }) => [...machines, ...inserters]) } }))()],
    ...Object.fromEntries(Object.entries({ "rocket-fuel-60": ROCKET, "accumulator-320": ACCUMULATOR }).flatMap(([sample, file]) => [
        [`output stacks of 3 of ${sample}`, [file, outputStacks(3)]],
        [`output stacks of 3 of ${sample}, cleared`, [file, outputStacks(3), outputStacks(undefined)]],
    ])),
    "research of stacks of 3": [ROCKET, stacksOfResearch(3)],
    "output stacks of 4 with research of 3": [ROCKET, stacksOfResearch(3), outputStacks(4)],
    "output stacks of 4 with research of 3, cleared": [ROCKET, stacksOfResearch(3), outputStacks(4), outputStacks(undefined)],
    ...Object.fromEntries(Object.entries({ "rocket-fuel-60": ROCKET, "logistic-240": LOGISTIC, "accumulator-320": ACCUMULATOR }).flatMap(([sample, file]) => [
        [`a tenth of the speed of ${sample}`, [file, speeds(0.1)]],
        [`a tenth of the speed of ${sample}, cleared`, [file, speeds(0.1), speeds(undefined)]],
    ])),
    "a copy beside all statements": [CABLE, ({ edits, first, all }) => edits.editInOneStep([
        edits.setEntityAdditions([first("machines")], { crafting_speed: 1.5, productivity: 10 }), edits.setBeltAdditions(first("belts"), { lane_1: { stack_size: 2, supply_rate: 8 } }),
        edits.copyEntities(all, { by: { x: 40, y: 0 }, quarter_turns: 1 }),
    ])],
};

/** What the page reads of the saved text of a build */
function readAgain(engine, saved, data) {
    const read = engine.readLayoutBuild(JSON.parse(JSON.stringify(saved)), data);
    if (read.kind !== "read") throw new Error(read.reason ?? read.problem);
    return read;
}

/** The read of a build that was saved and opened again after each of its edits */
function editedAgain(name) {
    const [file, ...edits_of] = EDITS[name];
    const { engine, data, saved } = pasted(path.join(FOLDER, file));
    const edits = dist("light/index.js");
    let build = saved, read = readAgain(engine, saved, data);
    for (const editOf of edits_of) {
        const { entities } = read.build;
        const first = list => entities.find(({ row, name: prototype }) => list === "silo" ? prototype === "rocket-silo" : row?.list === list).entity_number;
        const outcome = editOf({ edits, first, read, all: entities.map(({ entity_number }) => entity_number) })(build, engine.editDataOf(data));
        if (outcome.kind === "refused") throw new Error(outcome.reason);
        build = outcome.build;
        read = readAgain(engine, build, data);
    }
    return read;
}

/** The paste as the page saves it */
function pasted(file) {
    const engine = dist("browser/index.js");
    const data = json(path.join(ROOT, "resources", "data-filtered.json"));
    const text = fs.readFileSync(file, "utf8").trim(), given = inputsOf(file);
    const inputs = { ...given, answers: { ...given.answers } };
    let build;
    for (let open = true, round = 0; open; round++) {
        build = engine.importBlueprint(text, inputs, data);
        if (build.kind !== "build") throw new Error(build.problem);
        if (round === 30) throw new Error("the questions do not end");
        const questions = build.questions.filter(({ key }) => !(key in inputs.answers));
        open = questions.length > 0;
        for (const { key, kind, candidates } of questions) inputs.answers[key] = kind === "lane-export" ? "10" : candidates[0] ?? null;
    }
    const { items_per_second, counts, copy_offset } = given.setpoint;
    const saved = engine.layoutBuildOfPaste(text, inputs, build, data, { items_per_second, ...(counts && { counts }), ...(copy_offset && { copy_offset }) });
    if (saved.kind === "problem") throw new Error(saved.problem);
    return { engine, data, saved };
}

function openedAgain(file) {
    const { engine, data, saved } = pasted(file);
    return readAgain(engine, saved, data);
}

async function recordOf({ kind, name, clocks: with_clocks }) {
    let config, row = {};
    try {
        if (kind === "samples") config = await loadSample(name);
        else {
            const read = kind === "edits" ? editedAgain(name) : openedAgain(path.join(FOLDER, name));
            row = { read };
            if (read.status !== "ready") return { ...row, no_clocks: "the build gives no configuration" };
            const { parseConfig } = dist("config/loader.js");
            const { withConfigFormat } = dist("config/format.js");
            config = await parseConfig(JSON.stringify(withConfigFormat(read.config)));
        }
        return with_clocks ? { ...row, ...clocksOf(config) } : row;
    } catch (error) {
        return { ...row, no_clocks: reasonOf(error) };
    }
}

async function record(out, { jobs, only, clocks }) {
    const files = fs.readdirSync(FOLDER, { recursive: true }).filter(file => /\.(scaffold|blueprint)$/.test(file)).sort();
    const open = [...sampleKeys().map(name => ({ kind: "samples", name })), ...files.map(name => ({ kind: "builds", name })), ...Object.keys(EDITS).map(name => ({ kind: "edits", name }))]
        .filter(({ name }) => name.includes(only)).map(job => ({ ...job, clocks }));
    const result = { builds: {}, edits: {}, samples: {} }, seconds = [];
    const order = open.map(({ kind, name }) => [kind, name]);
    await Promise.all(Array.from({ length: Math.min(jobs, open.length) }, () => new Promise((done, failed) => {
        const worker = fork(__filename, ["worker"], { serialization: "json", env: process.env });
        let job, since;
        const next = () => {
            job = open.shift();
            since = Date.now();
            if (job === undefined) { worker.disconnect(); done(); } else worker.send(job);
        };
        worker.on("message", row => {
            result[job.kind][job.name] = row;
            seconds.push({ name: job.name, seconds: Math.round((Date.now() - since) / 100) / 10 });
            next();
        });
        worker.on("exit", code => { if (job !== undefined) failed(new Error(`${job.name}: the process ended with ${code}`)); });
        next();
    })));
    for (const [kind, name] of order) { const row = result[kind][name]; delete result[kind][name]; result[kind][name] = row; }
    fs.writeFileSync(out, JSON.stringify(result));
    const rows = Object.entries({ ...result.builds, ...result.edits, ...result.samples });
    console.log(`${Object.keys(result.builds).length} builds, ${Object.keys(result.edits).length} edits, ${Object.keys(result.samples).length} samples, ${rows.reduce((sum, [, { clocks: made = [] }]) => sum + made.length, 0)} clocks`);
    for (const [name, { no_clocks }] of rows) if (no_clocks !== undefined) console.log(`no clocks: ${name}: ${no_clocks}`);
    console.log(`longest: ${seconds.sort((a, b) => b.seconds - a.seconds).slice(0, 5).map(({ name, seconds: long }) => `${name} ${long} s`).join(", ")}`);
}

/** Each place where two values differ, by its path */
function differences(before, after, at = []) {
    if (Object.is(before, after)) return [];
    const isOpen = value => typeof value === "object" && value !== null;
    if (!isOpen(before) || !isOpen(after) || Array.isArray(before) !== Array.isArray(after)) return [{ path: at.join("."), before, after }];
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(key => differences(before[key], after[key], [...at, key]));
}

function compare(before, after) {
    let count = 0;
    for (const kind of ["builds", "edits", "samples"]) for (const name of new Set([...Object.keys(before[kind]), ...Object.keys(after[kind])])) {
        const found = differences(before[kind][name], after[kind][name]);
        // the order of the rows of a list is in their places, and that of the lists says nothing
        for (const { path: at, before: was, after: is } of found) console.log(`${name}: ${at}: ${JSON.stringify(was)?.slice(0, 200)} -> ${JSON.stringify(is)?.slice(0, 200)}`);
        count += found.length;
    }
    console.log(count === 0 ? "No difference." : `${count} differences.`);
    process.exitCode = count === 0 ? 0 : 1;
}

const [, , command, ...given] = process.argv;
const at = file => path.resolve(INVOKED_FROM, file);
if (command === "worker") process.on("message", async job => process.send(await recordOf(job)));
else if (command === "record" && given[0] !== undefined) {
    const option = (name, otherwise) => given.includes(name) ? given[given.indexOf(name) + 1] : otherwise;
    record(at(given[0]), { jobs: Number(option("--jobs", Math.min(6, os.availableParallelism()))), only: option("--only", ""), clocks: !given.includes("--no-clocks") })
        .catch(error => { console.error(error); process.exitCode = 1; });
} else if (command === "compare" && given.length === 2) compare(json(at(given[0])), json(at(given[1])));
else {
    console.error("Usage: see the first lines of this script.");
    process.exitCode = 2;
}
