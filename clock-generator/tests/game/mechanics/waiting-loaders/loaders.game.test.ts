import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {composeProbeSource} from "../../helpers/probe-source";
import {writeCommitted} from "../../../committed-data.cjs";
import {LOADERS, SETUP} from "./cases";
import {parseRecording, rowsOf, setupFaults} from "./recording";

/**
 * A loader and a taker at one container, many cells to a game run, read every tick (probe.lua). `setup` stops after 59
 * ticks and holds no take: it shows that every hand is where its cell wants it. Each run's recording is written to
 * WAITING_LOADERS_CAPTURE_DIR/<run>/<run>.json.zst when it is named; recordings/ holds those the offline checks
 * (recordings.test.ts) read. See README.md.
 */
for (const run of [SETUP, LOADERS]) test(`waiting loaders: ${run.name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.WAITING_LOADERS_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, run.name) : fs.mkdtempSync(path.join(os.tmpdir(), "waiting-loaders-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty WAITING_LOADERS_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the cells
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: `Waiting loaders ${run.name}`, version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"), {...run});
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: run.end + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 300, log() {}});
        const output = path.join(scratch, "game/script-output/waiting-loaders.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        if (retained) writeCommitted(path.join(scratch, `${run.name}.json.zst`), fs.readFileSync(output));
        const recording = parseRecording(fs.readFileSync(output, "utf8"));
        expect(recording.info.checks, "the setup of every cell").toEqual([]);
        expect(run.cells.flatMap(cell => setupFaults(rowsOf(recording, cell.name), cell, run)), "every hand is where its cell wants it").toEqual([]);
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 360_000);
