import fs from "fs";
import os from "os";
import path from "path";
import {expect, TestContext} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {composeProbeSource} from "../../helpers/probe-source";
import {FINITE, HUNDRED_TWENTY, LabRun, SIXTY} from "./cases";
import {writeCommitted} from "../../../committed-data.cjs";

/** Plays a run and gives the text of its log. LABS_CAPTURE_DIR/<run>/<run>.json.zst keeps it when that is named */
export async function playLabRun(run: LabRun, context: TestContext): Promise<string> {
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
        return fs.readFileSync(output, "utf8");
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}
