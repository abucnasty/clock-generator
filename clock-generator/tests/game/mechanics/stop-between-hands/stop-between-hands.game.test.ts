import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import type {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {clockFromWindows} from "../../../../src/crafting/plan/unclocked-run";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {writeCommitted} from "../../../committed-data.cjs";
import {composeProbeSource} from "../../helpers/probe-source";
import {CYCLES, GEARS, PREDICTION, STOPS, WINDOWS, WINDOW_CYCLE} from "./cases";
import {gearsByCycle, type StopRecording} from "./recording";

const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};
const infinityChest = (x: number, filters: object[]) => ({name: "infinity-chest", position: {x, y: 0.5}, infinity_settings: {remove_unfiltered_items: true, filters}});
const stackInserter = (x: number) => ({name: "stack-inserter", position: {x, y: 0.5}, direction: 12, quality: "legendary"});

/**
 * One gear machine on a clock whose plates stop three times (probe.lua, cases.ts). The recording is written to
 * STOP_BETWEEN_HANDS_CAPTURE_DIR when it is named; recordings/ holds the one the offline checks (recordings.test.ts) read.
 */
test("a supply that stops between two hands of one output hand", async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.STOP_BETWEEN_HANDS_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained) : fs.mkdtempSync(path.join(os.tmpdir(), "stop-between-hands-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty STOP_BETWEEN_HANDS_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        const entities = [
            infinityChest(0.5, [{name: "iron-plate", count: 200, mode: "exactly", index: 1}]), stackInserter(1.5),
            {name: "assembling-machine-3", position: {x: 3.5, y: 0.5}, recipe: "iron-gear-wheel", quality: "epic"},
            stackInserter(5.5), infinityChest(6.5, []),
        ].map((entity, k) => ({entity_number: k + 1, ...entity}));
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: "Gears of two hands of plates", version: 562949955649536, entities}} as unknown as FactorioBlueprintFile);
        const clock = clockFromWindows({...GEARS, overrides: {terminal_swing_count: 1}}, WINDOWS, WINDOW_CYCLE, quiet);
        await recordInFactorio({factorio: factorio!, save: save!, config: GEARS, blueprint,
            clock: {blueprint: encodeBlueprintFile({blueprint: clock.blueprint}), schedule: clock.schedule},
            lua: composeProbeSource(path.join(__dirname, "probe.lua"), {stops: STOPS, cycles: CYCLES}),
            out: path.join(scratch, "recording.json"), work_dir: path.join(scratch, "game"), ticks: WINDOW_CYCLE, warmup_ticks: 0,
            settle_ticks: WINDOW_CYCLE * (CYCLES + 2), staged_start: {}, seed: [], unclocked: false, cache: false,
            game_speed: 1000, watch: false, timeout_seconds: 600, log() {}});
        const output = path.join(scratch, "game/script-output/stop-between-hands.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        if (retained) writeCommitted(path.join(scratch, "gears.json.zst"), fs.readFileSync(output));
        const recording = JSON.parse(fs.readFileSync(output, "utf8")) as StopRecording;
        expect(recording).toMatchObject({finished: true});
        expect(gearsByCycle(recording, CYCLES)).toEqual(PREDICTION);
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 700_000);
