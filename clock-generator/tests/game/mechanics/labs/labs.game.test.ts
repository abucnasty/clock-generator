import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {composeProbeSource} from "../../helpers/probe-source";
import {FINITE, HUNDRED_TWENTY, LAB_RUNS, SIXTY} from "./cases";
import {parseRecording} from "./recording";
import {writeCommitted} from "../../../committed-data.cjs";

/**
 * Biolabs and the inserters that fill them, many to a game, read in every tick (probe.lua). Each run's recording is written to
 * LABS_CAPTURE_DIR/<run>/<run>.json.zst when it is named; recordings/ holds the ones the offline checks (recordings.test.ts)
 * read. See README.md.
 */
for (const run of LAB_RUNS) test(`labs: ${run.name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.LABS_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, run.name) : fs.mkdtempSync(path.join(os.tmpdir(), "labs-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty LABS_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the labs
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: `Labs ${run.name}`, version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const {name: _name, pack = "automation-science-pack", technologies = [SIXTY, HUNDRED_TWENTY, FINITE], ...options} = run;
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"), 
            {...options, pack, technologies});
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: run.ticks + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 1800, log() {}});
        const output = path.join(scratch, "game/script-output/labs-probe.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        if (retained) writeCommitted(path.join(scratch, `${run.name}.json.zst`), fs.readFileSync(output));
        const recording = parseRecording(fs.readFileSync(output, "utf8"));
        expect(recording.problem).toBeUndefined();
        expect(recording.ticks).toBe(run.ticks);
        for (const cell of run.cells) {
            expect(recording.cells[cell.name].t.length, cell.name).toBeGreaterThanOrEqual(cell.until ?? run.ticks);
            if (cell.mode !== "run") expect(recording.trials[cell.name].length, cell.name).toBe(run.stocks.length);
        }
        for (const row of run.rows ?? []) expect(recording.rows![row.name].t.length, row.name).toBeGreaterThanOrEqual(row.until ?? run.ticks);
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 2_000_000);
