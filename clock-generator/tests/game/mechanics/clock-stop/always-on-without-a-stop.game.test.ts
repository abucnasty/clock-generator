import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {expect, test} from "vitest";
import {encodeBlueprintFile} from "../../../../src/blueprints/serde";
import {config_paths} from "../../../../src/config/config-paths";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {writeCommitted} from "../../../committed-data.cjs";
import {TRIAL_TICKS} from "../../builds/agricultural-science-250-clock-stop";
import {BELT_CAP_TICKS, CLOCK_ALTERNATIVE, CLOCK_SHA256, changesOf, fitting, lastTickWithoutStop, preparedBuild} from "./always-on";

/** Whole window cycles of the run */
const CYCLES = 23;

/**
 * The same build, clock and start as in agricultural-science-always-on.game.test.ts, but its clock is never stopped: which taker of an egg
 * biochamber is served first when both wait? The test records and does not judge: the recording is kept in CLOCK_STOP_CAPTURE_DIR also when
 * the game ends early.
 */
test("agricultural science with the inserters between the egg biochambers always on, its clock never stopped", async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE, retained = process.env.CLOCK_STOP_CAPTURE_DIR;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const last_tick = lastTickWithoutStop(CYCLES), {config, result, clock, lua} = await preparedBuild([], last_tick);
    expect([clock.alternative, clock.clock_sha256]).toEqual([CLOCK_ALTERNATIVE, CLOCK_SHA256]);

    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "clock-stop-")), log: string[] = [];
    try {
        let start: unknown, problem: string | undefined;
        try {
            const recorded = await recordInFactorio({
                factorio: factorio!, save: save!, config, lua, copies: config.setpoint.copies!,
                clock: {blueprint: encodeBlueprintFile({blueprint: result.blueprint}), schedule: result.schedule},
                blueprint: fs.readFileSync(path.join(path.dirname(config_paths.AGRICULTURAL_SCIENCE_250), "agricultural-250.scaffold"), "utf8").trim(),
                // the probe is the recording: the recorder adds two samples at its end
                staged_start: {trial_build_ticks: TRIAL_TICKS, saturation_cap_ticks: BELT_CAP_TICKS}, warmup_ticks: 0, settle_ticks: last_tick + 100, ticks: 2,
                seed: [], unclocked: false, game_speed: 1000, watch: false, cache: false, timeout_seconds: 2_400,
                out: path.join(scratch, "recording.json"), work_dir: path.join(scratch, "game"), log: message => {log.push(message);},
            });
            start = {build: recorded.build, start: recorded.start};
        } catch (error) {
            problem = String(error);
        }
        const output = path.join(scratch, "game", "script-output", "clock-stop.jsonl");
        const recording = {clock, stops: [], last_tick, start, ...(problem !== undefined && {problem, log: log.slice(-40)}), recorded: changesOf(fs.existsSync(output) ? fs.readFileSync(output, "utf8") : "")};
        if (retained) writeCommitted(path.join(retained, "always-on-without-a-stop.json.zst"), JSON.stringify(fitting(recording)));
        else expect(problem).toBeUndefined();
    } finally {
        fs.rmSync(scratch, {recursive: true, force: true});
    }
}, 2_700_000);
