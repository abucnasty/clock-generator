import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {composeProbeSource} from "../../helpers/probe-source";
import {handsOf} from "./analysis";
import {ALL_RUNS, CONTROLS_OF, loggedTicks, NAMED_RUNS, PATH_RUNS} from "./cases";
import {keptLane} from "./lane";
import {keepPaths, loadPaths} from "./path-splits";
import {loadRecording, parseRecording, RECORDINGS_DIR} from "./recording";
import {runFigures, trimRecording} from "./summary";
import {writeCommitted} from "../../../committed-data.cjs";

/**
 * Inserters dropping full hands onto turbo lines, logged every tick (probe.lua). Each run's recording is written to
 * DROP_TIMING_CAPTURE_DIR/<run>/<run>.json.zst when that is named; recordings/ holds the ones the offline checks
 * (recordings.test.ts) read, and a fresh run must give the figures of the one kept there. DROP_TIMING_RUNS names the runs to make
 * (comma separated; default ALL_RUNS); the runs of NAMED_RUNS and PATH_RUNS are made only when it names them. See README.md.
 */
const wanted = process.env.DROP_TIMING_RUNS?.split(",");
/** The first row in which two lists differ, or null: a recording is too long to print whole */
function firstDifference(fresh: readonly unknown[], kept: readonly unknown[]): {row: number; fresh?: string; kept?: string} | null {
    for (let row = 0; row < Math.max(fresh.length, kept.length); row++) {
        const [a, b] = [JSON.stringify(fresh[row]), JSON.stringify(kept[row])];
        if (a !== b) return {row, fresh: a, kept: b};
    }
    return null;
}
for (const run of wanted ? [...ALL_RUNS, ...NAMED_RUNS, ...PATH_RUNS].filter(run => wanted.includes(run.name)) : ALL_RUNS) test(`belt drop timing: ${run.name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.DROP_TIMING_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, run.name) : fs.mkdtempSync(path.join(os.tmpdir(), "belt-drop-timing-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty DROP_TIMING_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler away from the lines
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: `Belt drop timing ${run.name}`, version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"),
            {scenarios: run.scenarios, ticks: run.ticks, go: run.go, ...(run.force && {force: run.force})});
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: Math.max(...run.scenarios.map(it => (it.go ?? run.go) + (it.ticks ?? run.ticks))) + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true,
            game_speed: 1000, watch: false, timeout_seconds: 900, log() {}});
        const output = path.join(scratch, "game/script-output/belt-drop-timing.json");
        expect(fs.existsSync(output), "the probe wrote its log").toBe(true);
        const recording = parseRecording(fs.readFileSync(output, "utf8"));
        expect(recording.info.research_unchanged).toBe(true);
        for (const scenario of run.scenarios) if (!scenario.brief) expect(recording.runs[scenario.name].length, scenario.name).toBe(loggedTicks(run, scenario));
        if (retained) writeCommitted(path.join(scratch, `${run.name}.json.zst`), fs.readFileSync(output));
        // scenarios of older runs built again in this one: the hands, and where the older run keeps it the lane, are those of its recording
        for (const [older, name] of CONTROLS_OF[run.name] ?? []) {
            const kept = loadRecording(older.name).scenarios[name];
            expect(firstDifference(handsOf(recording, name), kept.hands), `the hands of ${name} of ${older.name}`).toBeNull();
            if (kept.lane) expect(firstDifference(keptLane(recording, name).stacks, kept.lane.stacks), `the lane of ${name} of ${older.name}`).toBeNull();
        }
        // the control: the game still gives, for every scenario, the ticks, sizes, lanes and landings of the recording kept in recordings/
        const recorded = fs.existsSync(path.join(RECORDINGS_DIR, `${run.name}.json.zst`));
        if (recorded && PATH_RUNS.includes(run)) {
            const fresh = keepPaths(recording, run), kept = loadPaths(run.name);
            expect(firstDifference(fresh.paths, kept.paths), "lines of the retained recording").toBeNull();
        } else if (recorded) {
            const fresh = trimRecording(recording, run), kept = loadRecording(run.name);
            expect(runFigures(fresh), "figures of the retained recording").toEqual(runFigures(kept));
            // these also keep the lane and the state of its lines: all of it is the same
            if (run.lane) expect(fresh.scenarios, "lanes of the retained recording").toEqual(kept.scenarios);
        }
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 1_000_000);
