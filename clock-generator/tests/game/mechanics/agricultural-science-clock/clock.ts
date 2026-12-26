import {expect} from "vitest";
import {readRecordJob} from "../../builds/clock-controls";

/** The clock both runs are recorded for (clockHash), and the record's job that selects it */
export const CLOCK_SHA256 = "481b41f1c82f6204b404675c7e197fe130f1c69e65f4b186fab3582bc8875e19";
const JOB = "config-AGRICULTURAL_SCIENCE_250";

/** The game and the folder a recording is kept in, or why there is none */
export function gameOf(fileExists: (file: string) => boolean) {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE, kept = process.env.AGRICULTURAL_CLOCK_CAPTURE_DIR;
    if (!factorio || !save || !fileExists(save)) return {missing: "Factorio harness is not configured"};
    if (!kept) return {missing: "AGRICULTURAL_CLOCK_CAPTURE_DIR does not name the folder the recording is kept in"};
    return {factorio, save, kept};
}

export function expectRecordSelectsClock() {
    const record = readRecordJob(JOB)!;
    expect(record.alternatives.find(it => it.id === record.selected)!.clock_sha256, `the clock ${JOB} selects is the one the run is for`).toBe(CLOCK_SHA256);
}
