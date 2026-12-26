import fs from "fs";
import {describe, expect, test} from "vitest";
import {MISSING_RECORDING_CASES} from "./missing-recordings-clock-fixtures";
import {recordMissingRecording} from "./missing-recordings-clock-recorder";

/**
 * The selected clock of a record job on the sample's scaffold, recorded from the staged start under the game tests' protocol
 * (helpers/lua/steady.lua): steady state, a baseline of whole clock cycles, then each loss of the case until the output falls below the
 * baseline's lowest minute, released, and recovered. A build of copies is judged on each copy by itself: its whole clock cycles from
 * steady state to the first loss, and the whole clock cycles of at least a minute that end where each loss is recovered. The test records
 * and judges; it keeps the run, the verdict and the controls entry in MISSING_RECORDINGS_CAPTURE_DIR, and asserts that the run ended and
 * that the recording is of the clock the record selects. Whether the clock held is the verdict's; the controls file keeps the ones that did.
 */
describe("the selected clock of a record job from the staged start, with its losses", { concurrent: false }, () => {
    for (const item of MISSING_RECORDING_CASES) {
        test(`${item.name}: ${item.job}`, async context => {
            const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
            context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
            const kept = process.env.MISSING_RECORDINGS_CAPTURE_DIR;
            expect(kept, "MISSING_RECORDINGS_CAPTURE_DIR names the folder the run is kept in").toBeTruthy();
            await recordMissingRecording(item, {factorio: factorio!, save: save!, kept: kept!});
        }, 3_600_000);
    }
});
