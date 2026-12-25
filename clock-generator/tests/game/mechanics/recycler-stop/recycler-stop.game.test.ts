import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {writeCommitted} from "../../../committed-data.cjs";
import {composeProbeSource} from "../../helpers/probe-source";
import {CELLS, COLUMNS, TICKS} from "./cases";
import {parseRecording} from "./recording";

/**
 * Recyclers with a full or nearly full output (probe.lua). The recording is written to RECYCLER_STOP_CAPTURE_DIR when it is
 * named; recordings/ holds the one the offline checks (recordings.test.ts) read.
 */
test("recyclers stop when their next results might not fit", async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.RECYCLER_STOP_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained) : fs.mkdtempSync(path.join(os.tmpdir(), "recycler-stop-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty RECYCLER_STOP_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the recyclers
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: "Recycler stop", version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"), {cells: CELLS, columns: COLUMNS, ticks: TICKS});
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: TICKS + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 1800, log() {}});
        const output = path.join(scratch, "game/script-output/recycler-stop.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        if (retained) writeCommitted(path.join(scratch, "recycler-stop.json.zst"), fs.readFileSync(output));
        const recording = parseRecording(fs.readFileSync(output, "utf8"));
        expect(recording.info.cells.map(it => it.name)).toEqual(CELLS.map(it => it.name));
        for (const {name} of CELLS) expect(recording.logs[name].length, name).toBeGreaterThan(0);
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 2_000_000);
