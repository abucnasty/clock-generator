import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {composeProbeSource} from "../../helpers/probe-source";
import {writeCommitted} from "../../../committed-data.cjs";
import {LOADERS, SETUP, type LoaderRun} from "./cases";
import {ORDER, ORDER_SETUP, orderCell, withoutTakes, type OrderRun} from "./order-cases";
import {orderSetupFaults} from "./order-recording";
import {SWITCHED_OFF} from "./switched-off-cases";
import {switchedOffFaults} from "./switched-off-recording";
import {parseRecording, rowsOf, setupFaults, type LoaderRecording} from "./recording";

interface ProbeRun extends OrderRun {faults(recording: LoaderRecording): string[]}

/** The cells of cases.ts as the probe takes them */
const pairRun = (run: LoaderRun): ProbeRun => {
    const cells = run.cells.map(orderCell);
    return {name: run.name, end: run.end, earlier: run.earlier, cells: run.no_takes ? cells.map(withoutTakes) : cells,
        faults: recording => run.cells.flatMap(cell => setupFaults(rowsOf(recording, cell.name), cell, run))};
};
const orderRun = (run: OrderRun): ProbeRun => ({...run, faults: recording => orderSetupFaults(recording, run)});
const switched_off: ProbeRun = {...SWITCHED_OFF, faults: recording => switchedOffFaults(recording, SWITCHED_OFF)};

/**
 * Inserters that fill and empty one container, many cells to a game run, read every tick (probe.lua). `loaders` has a
 * loader and a taker at each, `order` several inserters that wait at one, `switched-off` a loader that is switched off with
 * a part of its hand left. The setup runs of the first two stop after 59 ticks and hold no take: they show that every hand
 * is where its cell wants it. Each run's recording is written to WAITING_LOADERS_CAPTURE_DIR/<run>/<run>.json.zst when it
 * is named; recordings/ holds those the offline checks (recordings.test.ts) read. See README.md.
 */
for (const {faults, ...run} of [pairRun(SETUP), pairRun(LOADERS), orderRun(ORDER_SETUP), orderRun(ORDER), switched_off]) test(`waiting loaders: ${run.name}`, async context => {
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
        expect(faults(recording), "every hand is where its cell wants it").toEqual([]);
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 360_000);
