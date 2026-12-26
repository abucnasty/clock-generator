import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {writeCommitted} from "../../../committed-data.cjs";
import {composeProbeSource} from "../../helpers/probe-source";
import {COPIES, HANDS, probeOptions} from "./cases";
import {parseRecording} from "./recording";

/**
 * Inserters that sleep at a container or a belt with an empty or part full hand, each beside a rival, many cells to a game run,
 * read every tick (probe.lua). Each run's recording is written to WAITING_HANDS_CAPTURE_DIR/<run>/<run>.json.zst when it is named.
 */
for (const run of [HANDS, COPIES]) test(`waiting hands: ${run.name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.WAITING_HANDS_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, run.name) : fs.mkdtempSync(path.join(os.tmpdir(), "waiting-hands-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty WAITING_HANDS_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the cells
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: `Waiting hands ${run.name}`, version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const read = (folder: string) => fs.readFileSync(path.join(__dirname, folder, "probe.lua"), "utf8");
        const shared = read("../waiting-inserters").match(/local function round[^]*?(?=\nlocal function read\()/)![0], probe = path.join(scratch, "probe.lua");
        fs.writeFileSync(probe, read(".").replace(/^-- SHARED.*$/m, () => shared));
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua: composeProbeSource(probe, {...probeOptions(run)}), out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: run.end + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 300, log() {}});
        const output = path.join(scratch, "game/script-output/waiting-hands.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        if (retained) writeCommitted(path.join(scratch, `${run.name}.json.zst`), fs.readFileSync(output));
        expect(parseRecording(fs.readFileSync(output, "utf8")).info.checks, "the setup of every cell").toEqual([]);
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 360_000);
