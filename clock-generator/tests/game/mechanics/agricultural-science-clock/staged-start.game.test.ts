import fs from "node:fs";
import path from "node:path";
import {expect, test} from "vitest";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {config_paths} from "../../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../../src/config/loader";
import {generateClockAlternatives} from "../../../../src/crafting/alternatives/alternatives";
import {clockHash} from "../../../../src/crafting/clock/clock-identity";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {builtCopies} from "../../../../src/harness/factorio-harness-blueprint";
import {outputInserters, recipesMaking} from "../../../../src/harness/recording-output";
import {writeCommitted} from "../../../committed-data.cjs";
import {composeProbeSource} from "../../helpers/probe-source";
import {CLOCK_SHA256, expectRecordSelectsClock, gameOf} from "./clock";
import {fitting, keptCopies, movedPerWindowCycle} from "./staged-start";

const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};
/** As the build `agricultural science` of ../../builds/scaffold-recordings.game.test.ts: steady state over the trailing minute, and one minute more */
const WINDOW_TICKS = 3600, SETTLE_CAP_TICKS = 36_000;
const REPORT = "scaffold-steady-state.json";

/**
 * The build `agricultural science` of ../../builds/scaffold-recordings.game.test.ts by itself: the same scaffold, start, probe and length. It
 * keeps the hands of every inserter of the five copies, and what each copy's output inserter moved in each window cycle. It does not judge
 * the clock: the recording is kept also when the build does not get steady.
 */
test("agricultural science on its selected clock from the staged start", async context => {
    const game = gameOf(fs.existsSync);
    if (game.missing !== undefined) return context.skip(game.missing);
    expectRecordSelectsClock();
    const file = path.join(game.kept, "staged-start.json.zst"), scratch = path.join(path.resolve(game.kept), "staged-start");
    if (fs.existsSync(scratch)) throw new Error(`The build was run in ${game.kept} already: no run is repeated`);
    fs.mkdirSync(scratch, {recursive: true});

    const config = await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250), copies = config.setpoint.copies!;
    const generated = generateClockAlternatives(config, {logger: quiet}), {id, result} = generated.alternatives[generated.selected_index];
    expect(result.subtick, "the clock counts whole ticks").toBeUndefined();
    expect(clockHash(result)).toBe(CLOCK_SHA256);
    const period = result.simulation_duration.ticks, recipes = [...recipesMaking(config, config.setpoint.item)];
    const {recording, build, start} = await recordInFactorio({
        factorio: game.factorio, save: game.save, config, copies,
        blueprint: fs.readFileSync(path.join(path.dirname(config_paths.AGRICULTURAL_SCIENCE_250), "agricultural-250.scaffold"), "utf8").trim(),
        clock: {blueprint: encodeBlueprintFile({blueprint: result.blueprint}), schedule: result.schedule},
        lua: composeProbeSource(path.join(__dirname, "../../builds/scaffold-recordings-probe.lua"), {
            window: WINDOW_TICKS, expected: 250 * WINDOW_TICKS / 60, recipes, item: config.setpoint.item.name, cap: SETTLE_CAP_TICKS,
            output: REPORT, staged: true, ticks: SETTLE_CAP_TICKS,
        }),
        ticks: SETTLE_CAP_TICKS, warmup_ticks: 0, staged_start: {}, seed: [], unclocked: false, game_speed: 1000, watch: false, cache: false, timeout_seconds: 1800,
        out: path.join(scratch, "recording.json"), work_dir: path.join(scratch, "game"), log() {},
    });
    const {protocol} = JSON.parse(fs.readFileSync(path.join(scratch, "game", "script-output", REPORT), "utf8"));
    const about = {clock: {alternative: id, clock_sha256: CLOCK_SHA256, period}, sample_count: recording.sample_count, protocol, build, start};
    // kept by unit number first, as one copy, so that the run is not lost when its copies are not found
    writeCommitted(file, JSON.stringify(fitting({...about, copies: keptCopies(recording, [new Map(recording.inserters.map(it => [it.unit_number!, it.unit_number!]))])})));
    const found = builtCopies({
        config: recording.config,
        inserters: Object.fromEntries(recording.inserters.map(row => [row.id, row])),
        machines: Object.fromEntries(recording.machines.map(row => [row.id, row])),
    }, config, copies);
    const kept = keptCopies(recording, found.inserters);
    const outputs = new Set(outputInserters(recording, recipes).map(it => it.unit_number));
    const packs = found.inserters.map((copy, index) => Array.from(copy).filter(([, unit]) => outputs.has(unit))
        .map(([inserter]) => movedPerWindowCycle(kept[index].held[inserter], recording.sample_count, period))
        .reduce((sum, moved) => sum.map((items, cycle) => items + moved[cycle])));
    writeCommitted(file, JSON.stringify(fitting({...about, packs, copies: kept})));
    expect(protocol.error, "the probe failed in the game").toBeUndefined();
    expect(packs).toHaveLength(copies);
}, 2_000_000);
