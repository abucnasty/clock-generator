import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {writeCommitted} from "../../../committed-data.cjs";
import {composeProbeSource} from "../../helpers/probe-source";
import {EMPTY_AT, RUNS, SOURCE_ON, WAKE_AT} from "./cases";
import {parseRecording} from "./recording";

/**
 * Rocket silos that make parts from what inserters bring (probe.lua), one game a run. Each recording is written to
 * SILO_INGREDIENTS_CAPTURE_DIR/<run> when it is named; recordings/ holds those the offline checks (recordings.test.ts) read.
 */
for (const {name, cases, ticks} of RUNS) test(`rocket silos and the inserters at their ingredient slots: ${name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.SILO_INGREDIENTS_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, name) : fs.mkdtempSync(path.join(os.tmpdir(), "silo-ingredients-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty SILO_INGREDIENTS_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the silos
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: "Rocket silo ingredients", version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"), {cases, ticks, source_on: SOURCE_ON, empty_at: EMPTY_AT, wake_at: WAKE_AT});
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: ticks + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 1800, log() {}});
        const output = path.join(scratch, "game/script-output/rocket-silo-ingredients.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        if (retained) writeCommitted(path.join(scratch, `${name}.json.zst`), fs.readFileSync(output));
        const recording = parseRecording(fs.readFileSync(output, "utf8"));
        expect(Object.values(recording.info.errors), "the setup, and what the script put in").toEqual([]);
        expect(recording.finished).toBe(true);
        expect(recording.info.cases.map(it => it.name)).toEqual(cases.map(it => it.name));
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 2_000_000);
