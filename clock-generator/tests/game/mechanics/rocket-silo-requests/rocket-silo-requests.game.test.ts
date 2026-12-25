import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {composeProbeSource} from "../../helpers/probe-source";
import {writeCommitted} from "../../../committed-data.cjs";
import {DELIVERED, REQUESTED, auditOf} from "./cases";
import {parseRecording} from "./recording";

/**
 * Rocket silos and the platforms that ask for their cargo, many to a game run, read every tick (probe.lua). An audit stops
 * before the first loader is free and checks a run's setup alone. Each run's recording is written to
 * ROCKET_SILO_REQUESTS_CAPTURE_DIR/<run>/<run>.json.zst when it is named; recordings/ holds the two that the offline checks
 * (recordings.test.ts) read. See README.md.
 */
for (const run of [auditOf(REQUESTED), REQUESTED, auditOf(DELIVERED), DELIVERED]) test(`rocket silo requests: ${run.name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.ROCKET_SILO_REQUESTS_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, run.name) : fs.mkdtempSync(path.join(os.tmpdir(), "rocket-silo-requests-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty ROCKET_SILO_REQUESTS_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the silos
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: `Rocket silo requests ${run.name}`, version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"), {...run});
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: run.start + run.end + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 900, log() {}});
        const output = path.join(scratch, "game/script-output/rocket-silo-requests.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        if (retained) writeCommitted(path.join(scratch, `${run.name}.json.zst`), fs.readFileSync(output));
        const recording = parseRecording(fs.readFileSync(output, "utf8"));
        expect(recording.info.checks, "the setup of every cell").toEqual([]);
        expect(recording.info.orders.every(order => order.launched)).toBe(true);
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 1_000_000);
