import fs from "node:fs";
import path from "node:path";
import {expect} from "vitest";
import {encodeBlueprintFile} from "../../../src/blueprints/serde";
import {config_paths} from "../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../src/config/loader";
import {generateClockAlternatives} from "../../../src/crafting/alternatives/alternatives";
import {clockHash} from "../../../src/crafting/clock/clock-identity";
import {windowMap} from "../../../src/crafting/installation";
import {recordInFactorio} from "../../../src/harness/factorio-harness";
import {writeCommitted} from "../../committed-data.cjs";
import {composeProbeSource} from "../helpers/probe-source";
import {assertProductivityChainHardware} from "./productivity-module-80-chest-chain-clock-fixtures";
import {LONG_RUNS, MODULE_MACHINE, PERIOD, cyclesOf, enableDelay, missesOf, parseLongRun, setupProblems, type LongRun, type WindowTicks} from "./productivity-module-80-chest-chain-long-run";

const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};
/** Ticks of the trial build that tells which inserter is which. The harness stops the run when it cannot tell */
const TRIAL_TICKS = 150;
/** The most ticks the coal belt may take to fill (141 in an earlier run); the harness stops the run there */
const BELT_CAP_TICKS = 250;
/** Ticks from the last row to the pause of the game (the probe's `ended` + 6) */
const END_TICKS = 6;
/** What the runs in one folder may take together, every tick a build stood included */
const TICK_CAP = 54_000;

/** The ticks each earlier run in the folder took. A run that left no count is taken at the most it could have */
function ticksUsed(root: string): number {
    return LONG_RUN_CASES.map(({name}) => path.join(root, name.replaceAll(" ", "-"), "ticks.json")).filter(file => fs.existsSync(file))
        .reduce((sum, file) => sum + (JSON.parse(fs.readFileSync(file, "utf8")) as {total: number}).total, 0);
}

export const LONG_RUN_CASES = [
    // one window cycle: power, supply, wiring and the start, before the long run
    {name: "setup check", ...LONG_RUNS.control, cycles: 1},
    {name: "control clock", ...LONG_RUNS.control},
    {name: "checked steps clock", ...LONG_RUNS.checked_steps},
];

export interface RecordedLongRun {
    clock: {alternative: string; clock_sha256: string; windows: Record<string, unknown>};
    /** How the game was built and started */
    start: unknown;
    run: LongRun;
    /** Fails when the build, its power, supply or wiring was not what the run is recorded for */
    expectSetup(): void;
}

/**
 * Generates the clock, checks its hash and plays it in the game, in a folder of the case's name under `root`. Undefined when no game
 * was played: `root` names no folder, or CHEST_CHAIN_LONG_RUN_PREPARE_ONLY is 1.
 */
export async function recordLongRun({name, alternative, clock_sha256, cycles}: typeof LONG_RUN_CASES[number], root: string | undefined): Promise<RecordedLongRun | undefined> {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    const config = await loadConfigFromFile(config_paths.PRODUCTIVITY_MODULE_80_CHEST_CHAIN);
    const generated = generateClockAlternatives(config, {logger: quiet});
    const picked = generated.alternatives.find(it => it.id === alternative)!;
    const exported = picked.result.subtick ?? picked.result;
    expect(clockHash(exported)).toBe(clock_sha256);
    const windows: WindowTicks = new Map(Array.from(windowMap(picked.result.clock_windows), ([id, ranges]) =>
        [Number(id.split(":")[1]), new Set(ranges.flatMap(({start_inclusive, end_inclusive}) =>
            Array.from({length: end_inclusive - start_inclusive + 1}, (_, i) => start_inclusive + i)))]));

    const anchor = config.machines.find(machine => machine.id === MODULE_MACHINE)!.position!;
    const placed = (list: readonly {id?: number; position?: {x: number; y: number}}[]) =>
        list.map(({id, position}) => ({id: id!, dx: position!.x - anchor.x, dy: position!.y - anchor.y}));
    const ticks = cycles * PERIOD, last_tick = ticks + 1;
    const lua = composeProbeSource(path.join(__dirname, "productivity-module-80-chest-chain-long-run-probe.lua"), {
        item: config.setpoint.item.name, period: PERIOD, last_tick, stack_size: 4, watched: MODULE_MACHINE,
        inserters: placed(config.inserters), machines: placed(config.machines), chests: placed(config.chests ?? []),
    });
    if (!root) return undefined;
    const directory = path.resolve(root, name.replaceAll(" ", "-"));
    fs.mkdirSync(directory, {recursive: true});
    const clock = {alternative, clock_sha256: clockHash(exported), windows: Object.fromEntries(windowMap(picked.result.clock_windows))};
    fs.writeFileSync(path.join(directory, "clock.json"), JSON.stringify(clock) + "\n");
    fs.writeFileSync(path.join(directory, "probe.lua"), lua);
    if (process.env.CHEST_CHAIN_LONG_RUN_PREPARE_ONLY === "1") return undefined;
    if (!factorio || !save || !fs.existsSync(save)) throw new Error("Factorio harness is not configured");

    // counted at the most it can take before it starts, so a run that fails is counted too, and at what it took once it is over
    const most = TRIAL_TICKS + BELT_CAP_TICKS + last_tick + END_TICKS, used = ticksUsed(root), ledger = path.join(directory, "ticks.json");
    if (fs.existsSync(ledger)) throw new Error(`${name} was run in ${root} already: no run is repeated`);
    if (used + most >= TICK_CAP) throw new Error(`${used} ticks used and up to ${most} for ${name} would reach the cap of ${TICK_CAP}`);
    fs.writeFileSync(ledger, JSON.stringify({total: most, basis: "the most it can take"}) + "\n");
    const log: string[] = [];
    const recorded = await recordInFactorio({
        factorio, save, config, lua,
        clock: {blueprint: encodeBlueprintFile({blueprint: exported.blueprint}), schedule: exported.schedule},
        blueprint: fs.readFileSync(path.join(path.dirname(config_paths.PRODUCTIVITY_MODULE_80_CHEST_CHAIN), "productivity-module-80-chest-chain.scaffold"), "utf8").trim(),
        // the probe is the recording: the recorder adds two samples at its end, which name the machines and inserters
        staged_start: {trial_build_ticks: TRIAL_TICKS, saturation_cap_ticks: BELT_CAP_TICKS}, warmup_ticks: 0, settle_ticks: last_tick + 100, ticks: 2,
        seed: [], unclocked: false, game_speed: 1000, watch: false, cache: false, timeout_seconds: 1800,
        out: path.join(directory, "recording.json"), work_dir: path.join(directory, "game"), log: message => {log.push(message);},
    }).finally(() => fs.writeFileSync(path.join(directory, "harness.log"), log.join("\n") + "\n"));
    const start = {build: recorded.build, start: recorded.start};
    fs.writeFileSync(path.join(directory, "start.json"), JSON.stringify(start) + "\n");
    const raw = path.join(directory, "game", "script-output", "chest-chain-long-run.jsonl");
    const text = fs.readFileSync(raw, "utf8");
    writeCommitted(path.join(directory, "run.jsonl.zst"), text);

    const run = parseLongRun(text), per_cycle = cyclesOf(run);
    const {started_tick, saturated_tick} = recorded.build.saturation as {started_tick: number; saturated_tick: number};
    // every tick is read off the game: the trial build was placed TRIAL_TICKS before the first stage, and the save ran on until then
    fs.writeFileSync(ledger, JSON.stringify({total: TRIAL_TICKS + run.header.started - started_tick + run.paused!, basis: "read in the game",
        trial: TRIAL_TICKS, trial_build_placed_at: started_tick - TRIAL_TICKS, belt: saturated_tick - started_tick, run: run.paused, used_before: used}) + "\n");
    fs.writeFileSync(path.join(directory, "result.json"), JSON.stringify({clock_at_start: run.header.clock_at_start, first_clock: run.rows[0]?.[1],
        enable_delay: enableDelay(run, windows), problems: setupProblems(run, ticks), ...missesOf(per_cycle), cycles: per_cycle}, null, 1) + "\n");
    return {clock, start, run, expectSetup() {
        assertProductivityChainHardware(recorded.recording, config);
        expect(setupProblems(run, ticks), directory).toEqual([]);
        expect(enableDelay(run, windows), "the circuit lets every inserter work in its windows and in no other tick").toBeDefined();
    }};
}
