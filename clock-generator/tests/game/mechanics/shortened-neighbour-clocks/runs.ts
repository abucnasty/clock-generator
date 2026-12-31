import fs from "node:fs";
import path from "node:path";
import {expect, vi} from "vitest";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {config_paths} from "../../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../../src/config/loader";
import {rateDecimal} from "../../../../src/config/setpoint-rate";
import {generateClockAlternatives} from "../../../../src/crafting/alternatives/alternatives";
import {clockHash} from "../../../../src/crafting/clock/clock-identity";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {builtCopies} from "../../../../src/harness/factorio-harness-blueprint";
import {outputInserters, outputPerWindowCycle, recipesMaking} from "../../../../src/harness/recording-output";
import {writeCommitted} from "../../../committed-data.cjs";
import {readRecordJob, recordedSelectionsOf} from "../../builds/clock-controls";
import {captureOreVoider, oreVoiderCases} from "../../builds/iron-ore-voider-400-clock-fixtures";
import {MISSING_RECORDING_CASES} from "../../builds/missing-recordings-clock-fixtures";
import {recordMissingRecording} from "../../builds/missing-recordings-clock-recorder";
import {capturePickupClockScenario, type PickupClockScenario} from "../../builds/pickup-clock-capture";
import {composeProbeSource} from "../../helpers/probe-source";
import {lossesOf} from "../chest-chain-clock/losses";
import type {ScaffoldOutput} from "./scaffold-limits";
import {selectedBeforeLastStep} from "../../../crafting/backward-scheduling-test-helpers";

/** The clocks the runs are for (clockHash), by the record's job that selects each */
export const CLOCKS = {
    "config-PROCESSING_UNIT_80_CIRCUIT_EXPORT": "cc959dba394e105782a8ad75e7455595ba49f6c27a6f60c7e43e1ba28557c813",
    "variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP": "cc959dba394e105782a8ad75e7455595ba49f6c27a6f60c7e43e1ba28557c813",
    "config-MILITARY_SCIENCE_240": "97f24116c43e5d6069ee49ead0b5f0895e8721298eb0b0fb128e74512784b4f9",
    "config-LOGISTIC_SCIENCE_240_DIRECT_INSERT": "b52a541bd524781c346a6ff8a1fd43b2482033aaf13bfea6651333a9da3c81ca",
    "variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP": "d8aa22b0c53ca85dd639cdab577654834ec8edaf9bc4adb00e2afd19f954a7f3",
    "config-IRON_ORE_VOIDER_400_OVERBEACONED": "fa0d547cf3cc262b184a66fcedd525ed214597cbdc4638d317b6dbd8327c4b2f",
    "config-LITHIUM_PLATE_80_SILO_CHEST": "d0c09aaa470c7a484cc53cb539004598079a5fbff0a21e403469f93dfa48b4e9",
} as const;
type Job = keyof typeof CLOCKS;

const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};

/** Whether the record has the clock of a job as its selection, or as one that Backward Scheduling came before */
export const isRecordedSelection = (job: Job) => recordedSelectionsOf(readRecordJob(job)!).some(it => it.clock_sha256 === CLOCKS[job]);

/** Every JSON file the recorder left in the case's folder but the recording itself, by its name, and the game's own report. Undefined where the game gave none */
export function keptOf(directory: string, report: string) {
    const file = path.join(directory, "game", "script-output", report);
    if (!fs.existsSync(file)) return undefined;
    const read = (name: string) => JSON.parse(fs.readFileSync(name, "utf8"));
    const names = fs.readdirSync(directory).filter(it => it.endsWith(".json") && it !== "recording.json" && it !== "report.json");
    return {report: read(file), ...Object.fromEntries(names.map(it => [it.slice(0, -".json".length), read(path.join(directory, it))]))};
}

/**
 * Plays one run and keeps `<name>.json.zst`. Nothing is compared with the controls files, whose entries are of the clocks before, and whether
 * the clock holds is not asserted here: a run with a result is kept also when a check after the game fails.
 */
async function play(name: string, job: Job, run: (kept: string, factorio: string, save: string) => Promise<unknown>, keep: (directory: string) => unknown, clockOf: (kept: any) => string) {
    const kept = process.env.SHORTENED_CLOCKS_CAPTURE_DIR, factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    expect(kept, "SHORTENED_CLOCKS_CAPTURE_DIR names the folder the recording is kept in").toBeTruthy();
    if (!factorio || !save || !fs.existsSync(save)) throw new Error("Factorio harness is not configured");
    expect(isRecordedSelection(job), `${job} makes the clock the run is for`).toBe(true);
    const folder = path.resolve(kept!), directory = path.join(folder, name);
    if (fs.existsSync(directory)) throw new Error(`The case was run in ${folder} already: no run is repeated`);
    let result: any;
    try {
        await run(folder, factorio, save);
    } finally {
        result = keep(directory);
        if (result) writeCommitted(path.join(folder, `${name}.json.zst`), JSON.stringify(result));
    }
    expect(clockOf(result), "the clock the game ran").toBe(CLOCKS[job]);
}

/** A case of ../../builds/missing-recordings-clock.game.test.ts */
export function playMissingRecording(name: string) {
    const item = MISSING_RECORDING_CASES.find(it => it.name === name)!;
    return play(name, item.job as Job, (kept, factorio, save) => recordMissingRecording(item, {factorio, save, kept, compare: false}), lossesOf, result => result.verdict.clock);
}

/** A case that capturePickupClockScenario records */
export function playScenario(job: Job, scenario: PickupClockScenario) {
    return play(scenario.name, job, async kept => {
        vi.stubEnv("BELT_SPEED_CAPTURE_DIR", kept);
        vi.stubEnv("BELT_CLOCK_CALIBRATE", "1");
        try {
            await capturePickupClockScenario(scenario);
        } finally {
            vi.unstubAllEnvs();
        }
    }, directory => keptOf(directory, "clock-speed.json"), result => result["generated-clock"].clockSha256);
}

/** The case of ../../builds/iron-ore-voider-400-clock.game.test.ts whose clock moved */
export function playOreVoider() {
    const variant = oreVoiderCases().find(it => it.name === "ore-voider-overbeaconed")!;
    return play(variant.name, "config-IRON_ORE_VOIDER_400_OVERBEACONED", async kept => {
        vi.stubEnv("ORE_VOIDER_CAPTURE_DIR", kept);
        vi.stubEnv("ORE_VOIDER_CALIBRATE", "1");
        try {
            await captureOreVoider(variant);
        } finally {
            vi.unstubAllEnvs();
        }
    }, directory => keptOf(directory, "ore-voider.json"), result => result.clock.sha256);
}

const WINDOW_TICKS = 3600, SETTLE_CAP_TICKS = 36_000, STEADY_REPORT = "scaffold-steady-state.json";
/** The name of the run of the scaffold, and of its folder */
const SCAFFOLD_RUN = "military-science-240-scaffold";
const POSITIONS = "do local entities = ... local out = {} for _, e in pairs(entities) do if e.valid and e.type == \"inserter\" then "
    + "out[#out + 1] = { unit_number = e.unit_number, y = e.position.y } end end helpers.write_file(\"inserter-positions.json\", helpers.table_to_json(out)) end\n";

/** What hands with these counts put down in the samples from `start` up to `end` */
export const movedIn = (hands: readonly (readonly number[])[], {start, end}: {start: number; end: number}) => hands.reduce((sum, held) => {
    for (let i = Math.max(start, 1); i < end; i++) sum += Math.max(held[i - 1] - held[i], 0);
    return sum;
}, 0);

/**
 * The build `military science with grenades (five mirrored pairs)` of ../../builds/scaffold-recordings.game.test.ts by itself: the same scaffold,
 * warm-up, probe and length. It keeps what each copy and each row of output inserters moved in each window cycle, which scaffold-limits.ts judges.
 */
export function playMilitaryScaffold() {
    return play(SCAFFOLD_RUN, "config-MILITARY_SCIENCE_240", async (kept, factorio, save) => {
        const directory = path.join(kept, SCAFFOLD_RUN), file = config_paths.MILITARY_SCIENCE_240;
        fs.mkdirSync(directory, {recursive: true});
        const config = await loadConfigFromFile(file), copies = config.setpoint.copies!;
        const generated = generateClockAlternatives(config, {logger: quiet}), {result, verdict, assessment} = selectedBeforeLastStep(generated);
        const rate = rateDecimal(config.setpoint.items_per_second);
        expect(verdict).toBe("stable");
        expect(assessment.items_per_second).toBeCloseTo(rate, 6);
        expect(result.subtick, "the clock counts whole ticks").toBeUndefined();
        expect(clockHash(result)).toBe(CLOCKS["config-MILITARY_SCIENCE_240"]);
        const period = result.simulation_duration.ticks, recipes = [...recipesMaking(config, config.setpoint.item)];
        const probe = composeProbeSource(path.join(__dirname, "../../builds/scaffold-recordings-probe.lua"), {
            window: WINDOW_TICKS, expected: rate * WINDOW_TICKS / 60, recipes, item: config.setpoint.item.name,
            cap: SETTLE_CAP_TICKS, output: STEADY_REPORT, staged: false, ticks: SETTLE_CAP_TICKS,
        });
        const {recording} = await recordInFactorio({
            factorio, save, config, copies, blueprint: fs.readFileSync(path.join(path.dirname(file), "military-240.scaffold"), "utf8").trim(),
            clock: {blueprint: encodeBlueprintFile({blueprint: result.blueprint}), schedule: result.schedule}, lua: POSITIONS + probe,
            ticks: WINDOW_TICKS, warmup_ticks: 3600, settle_ticks: SETTLE_CAP_TICKS + 1, seed: [], unclocked: false, game_speed: 1000, watch: false, timeout_seconds: 900,
            out: path.join(directory, "recording.json"), work_dir: path.join(directory, "game"), log() {},
        });
        const cycles = outputPerWindowCycle(recording, recipesMaking(config, config.setpoint.item)).map(({start, end, items}) => ({start, end, items}));
        const outputs = outputInserters(recording, recipesMaking(config, config.setpoint.item));
        const movedBy = (members: typeof outputs) => ({output_inserters: members.length, moved: cycles.map(cycle => movedIn(members.map(it => it.samples.held_count), cycle))});
        const positions: {unit_number: number; y: number}[] = JSON.parse(fs.readFileSync(path.join(directory, "game", "script-output", "inserter-positions.json"), "utf8"));
        const row_of = new Map(positions.map(it => [it.unit_number, it.y]));
        const rows = Array.from(new Set(outputs.map(it => row_of.get(it.unit_number!)!))).sort((a, b) => a - b)
            .map(y => ({y, ...movedBy(outputs.filter(it => row_of.get(it.unit_number!) === y))}));
        const target = {copy: rate / copies * period / 60, build: rate * period / 60, copies,
            final_machines: config.machines.filter(machine => recipes.includes(machine.recipe.name)).length * copies};
        const about: ScaffoldOutput = {clock_sha256: clockHash(result), period, sample_count: recording.sample_count, target, cycles, rows};
        const write = (value: ScaffoldOutput) => fs.writeFileSync(path.join(directory, "output.json"), JSON.stringify(value));
        // kept without the copies first, so that the run is not lost when they are not found
        write(about);
        const found = builtCopies({config: recording.config, inserters: Object.fromEntries(recording.inserters.map(row => [row.id, row])),
            machines: Object.fromEntries(recording.machines.map(row => [row.id, row]))}, config, copies);
        write({...about, copies: found.inserters.map(copy => {
            const units = new Set(copy.values());
            return movedBy(outputs.filter(it => units.has(it.unit_number!)));
        })});
    }, directory => keptOf(directory, STEADY_REPORT), result => result.output.clock_sha256);
}
