import fs from "node:fs";
import path from "node:path";
import {expect, test} from "vitest";
import {encodeBlueprintFile} from "../../../src/blueprints/serde";
import {config_paths} from "../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../src/config/loader";
import {generateClockAlternatives} from "../../../src/crafting/alternatives";
import {clockHash} from "../../../src/crafting/clock-identity";
import {windowMap} from "../../../src/crafting/installation";
import {recordInFactorio} from "../../../src/harness/factorio-harness";
import {writeCommitted} from "../../committed-data.cjs";
import {composeProbeSource} from "../helpers/probe-source";
import {assertProductivityChainHardware} from "./productivity-module-80-chest-chain-clock-fixtures";
import {LONG_RUNS, MODULE_MACHINE, PERIOD, cyclesOf, enableDelay, missesOf, parseLongRun, setupProblems, type WindowTicks} from "./productivity-module-80-chest-chain-long-run";

const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};
/** Ticks of the trial build that tells which inserter is which. The harness stops the run when it cannot tell */
const TRIAL_TICKS = 150;

const cases = [
    // one window cycle of the selected clock: power, supply, wiring and the start, before a long run
    {name: "setup check", ...LONG_RUNS.selected, cycles: 1},
    {name: "selected clock", ...LONG_RUNS.selected},
    {name: "control clock", ...LONG_RUNS.control},
];

/**
 * Two long runs (29,520 and 23,400 ticks) of one clock each, from the empty staged start. They take the game every time (no recording
 * cache), so they run only when CHEST_CHAIN_LONG_RUN_DIR names the folder for them. The test judges the setup and writes what the
 * clock made; it does not say what the clock should make (productivity-module-80-chest-chain-long-run.test.ts reads the recording).
 */
test.each(cases)("Productivity module chain long run: $name", async ({name, alternative, clock_sha256, cycles}) => {
    const root = process.env.CHEST_CHAIN_LONG_RUN_DIR;
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    const config = await loadConfigFromFile(config_paths.PRODUCTIVITY_MODULE_80_CHEST_CHAIN);
    const generated = generateClockAlternatives(config, {logger: quiet});
    const picked = generated.alternatives.find(it => it.id === alternative)!;
    const exported = picked.result.subtick ?? picked.result;
    expect(clockHash(exported)).toBe(clock_sha256);
    if (alternative === LONG_RUNS.selected.alternative) expect(generated.alternatives[generated.selected_index].id).toBe(alternative);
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
    if (!root) return;
    const directory = path.resolve(root, name.replaceAll(" ", "-"));
    fs.mkdirSync(directory, {recursive: true});
    fs.writeFileSync(path.join(directory, "clock.json"), JSON.stringify({alternative, clock_sha256: clockHash(exported),
        windows: Object.fromEntries(windowMap(picked.result.clock_windows))}) + "\n");
    fs.writeFileSync(path.join(directory, "probe.lua"), lua);
    if (process.env.CHEST_CHAIN_LONG_RUN_PREPARE_ONLY === "1") return;
    if (!factorio || !save || !fs.existsSync(save)) throw new Error("Factorio harness is not configured");

    const log: string[] = [];
    const recorded = await recordInFactorio({
        factorio, save, config, lua,
        clock: {blueprint: encodeBlueprintFile({blueprint: exported.blueprint}), schedule: exported.schedule},
        blueprint: fs.readFileSync(path.join(path.dirname(config_paths.PRODUCTIVITY_MODULE_80_CHEST_CHAIN), "productivity-module-80-chest-chain.scaffold"), "utf8").trim(),
        // the probe is the recording: the recorder adds two samples at its end, which name the machines and inserters
        staged_start: {trial_build_ticks: TRIAL_TICKS}, warmup_ticks: 0, settle_ticks: last_tick + 100, ticks: 2,
        seed: [], unclocked: false, game_speed: 1000, watch: false, cache: false, timeout_seconds: 1800,
        out: path.join(directory, "recording.json"), work_dir: path.join(directory, "game"), log: message => {log.push(message);},
    }).finally(() => fs.writeFileSync(path.join(directory, "harness.log"), log.join("\n") + "\n"));
    fs.writeFileSync(path.join(directory, "start.json"), JSON.stringify({build: recorded.build, start: recorded.start}) + "\n");
    const raw = path.join(directory, "game", "script-output", "chest-chain-long-run.jsonl");
    const text = fs.readFileSync(raw, "utf8");
    writeCommitted(path.join(directory, "run.jsonl.zst"), text);

    const run = parseLongRun(text), per_cycle = cyclesOf(run);
    fs.writeFileSync(path.join(directory, "result.json"), JSON.stringify({clock_at_start: run.header.clock_at_start, first_clock: run.rows[0]?.[1],
        enable_delay: enableDelay(run, windows), problems: setupProblems(run, ticks), misses: missesOf(per_cycle), cycles: per_cycle}, null, 1) + "\n");
    assertProductivityChainHardware(recorded.recording, config);
    expect(setupProblems(run, ticks), directory).toEqual([]);
    expect(enableDelay(run, windows), "the circuit lets every inserter work in its windows and in no other tick").toBeDefined();
}, 1_900_000);
