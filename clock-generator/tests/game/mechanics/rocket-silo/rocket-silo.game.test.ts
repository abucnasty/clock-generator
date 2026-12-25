import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {composeProbeSource} from "../../helpers/probe-source";
import {writeCommitted} from "../../../committed-data.cjs";
import {AUDIT, BETTER_CELLS, CELLS, LATE, LATE_CELLS, LAUNCH, QUALITIES} from "./cases";
import {parseRecording} from "./recording";

/**
 * Rocket silos through a launch, many to a game run, read every tick (probe.lua). `audit` stops after the first order and
 * checks the setup alone; the runs with `stop_on_fault` do the same at that point and go on when it holds. Each run's recording is written to ROCKET_SILO_CAPTURE_DIR/<run>/<run>.json.zst when it is
 * named; recordings/ holds those the offline checks (recordings.test.ts, late-and-better.test.ts) read. See README.md.
 */
for (const [run, cells] of [[AUDIT, CELLS], [LAUNCH, CELLS], [LATE, LATE_CELLS], [QUALITIES, BETTER_CELLS]] as const) test(`rocket silo: ${run.name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.ROCKET_SILO_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, run.name) : fs.mkdtempSync(path.join(os.tmpdir(), "rocket-silo-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty ROCKET_SILO_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the silos
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: `Rocket silo ${run.name}`, version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"), {...run, cells});
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: run.order + run.end + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 900, log() {}});
        const output = path.join(scratch, "game/script-output/rocket-silo.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        if (retained) writeCommitted(path.join(scratch, `${run.name}.json.zst`), fs.readFileSync(output));
        const recording = parseRecording(fs.readFileSync(output, "utf8"));
        expect(recording.info.checks, "the setup of every cell").toEqual([]);
        expect(recording.info.orders.every(order => order.launched)).toBe(true);
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 1_000_000);
