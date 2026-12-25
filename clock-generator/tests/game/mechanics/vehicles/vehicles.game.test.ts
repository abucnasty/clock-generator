import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {composeProbeSource} from "../../helpers/probe-source";
import {writeCommitted} from "../../../committed-data.cjs";
import {START, VEHICLE_RUNS} from "./cases";
import {parseRecording} from "./recording";

/**
 * Cars, tanks, wagons and loaders, several small builds to a game run, logged every tick (probe.lua). Each run's recording is
 * written to VEHICLES_CAPTURE_DIR/<run>/<run>.json.zst when it is named; recordings/ holds the ones the offline checks
 * (recordings.test.ts) read. See README.md.
 */
for (const run of VEHICLE_RUNS) test(`vehicles: ${run.name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.VEHICLES_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, run.name) : fs.mkdtempSync(path.join(os.tmpdir(), "vehicles-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty VEHICLES_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the cells
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: `Vehicles ${run.name}`, version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"), {ticks: run.ticks, start: START, cells: run.cells});
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: run.ticks + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 300, log() {}});
        const output = path.join(scratch, "game/script-output/vehicles-probe.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        if (retained) writeCommitted(path.join(scratch, `${run.name}.json.zst`), fs.readFileSync(output));
        const recording = parseRecording(fs.readFileSync(output, "utf8"));
        for (const cell of run.cells) expect(recording.cells[cell.name], cell.name).toHaveLength(run.ticks + 1);
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 360_000);
