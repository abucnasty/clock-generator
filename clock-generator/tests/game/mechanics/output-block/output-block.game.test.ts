import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {writeCommitted} from "../../../committed-data.cjs";
import {composeProbeSource} from "../../helpers/probe-source";
import {loadRecording as loadLimitRecording} from "../insertion-limit/recording";
import {CONTROL, CRAFT_TICKS, CRAFTS, TRIALS} from "./cases";
import {parseRecording} from "./recording";

/**
 * Machines with several item products, one of them left in the output (probe.lua). The recording is written to
 * OUTPUT_BLOCK_CAPTURE_DIR when it is named; recordings/ holds the one the offline checks (recordings.test.ts) read.
 */
test("output block of recipes with several item products", async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.OUTPUT_BLOCK_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained) : fs.mkdtempSync(path.join(os.tmpdir(), "output-block-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty OUTPUT_BLOCK_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    const max_ticks = 14_000;
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the machines
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: "Output block", version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"),
            {trials: TRIALS, crafts: CRAFTS, craft_ticks: CRAFT_TICKS, max_ticks, timeout: 90});
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: max_ticks + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 1800, log() {}});
        const output = path.join(scratch, "game/script-output/output-block.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        if (retained) writeCommitted(path.join(scratch, "several-products.json.zst"), fs.readFileSync(output));
        const recording = parseRecording(fs.readFileSync(output, "utf8"));
        expect(recording.finished, "every trial ran before the tick limit").toBe(true);
        expect(recording.trials[CONTROL], "the committed insertion limit case, repeated").toEqual(loadLimitRecording("hand-large").trials[CONTROL]);
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 2_000_000);
