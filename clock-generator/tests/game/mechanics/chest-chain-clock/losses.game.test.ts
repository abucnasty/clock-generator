import fs from "node:fs";
import path from "node:path";
import {expect, test} from "vitest";
import {writeCommitted} from "../../../committed-data.cjs";
import {readRecordJob} from "../../builds/clock-controls";
import {MISSING_RECORDING_CASES} from "../../builds/missing-recordings-clock-fixtures";
import {recordMissingRecording} from "../../builds/missing-recordings-clock-recorder";
import {LONG_RUNS} from "../../builds/productivity-module-80-chest-chain-long-run";
import {lossesOf, reportFile} from "./losses";

/**
 * The productivity module chain's case of ../../builds/missing-recordings-clock.game.test.ts by itself, with the same clock as the long
 * run beside it, the game's report, the verdict and the controls entry kept in one file. It records: the run is not compared with the
 * controls file, and whether the clock held is the verdict's. A run with a result is kept also when a check after it fails the case.
 */
test("the checked steps clock of the productivity module chain with its losses", async () => {
    const kept = process.env.CHEST_CHAIN_CAPTURE_DIR;
    expect(kept, "CHEST_CHAIN_CAPTURE_DIR names the folder the recording is kept in").toBeTruthy();
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    if (!factorio || !save || !fs.existsSync(save)) throw new Error("Factorio harness is not configured");
    const item = MISSING_RECORDING_CASES.find(it => it.name === "productivity-module-80-chest-chain")!;
    const record = readRecordJob(item.job)!;
    expect(record.alternatives.find(it => it.id === record.selected)!.clock_sha256, "the record selects the clock of the long run").toBe(LONG_RUNS.checked_steps.clock_sha256);
    const directory = path.join(path.resolve(kept!), item.name);
    if (fs.existsSync(reportFile(directory))) throw new Error(`The case was run in ${kept} already: no run is repeated`);
    try {
        await recordMissingRecording(item, {factorio, save, kept: kept!, compare: false});
    } finally {
        const losses = lossesOf(directory);
        if (losses) writeCommitted(path.join(kept!, "losses.json.zst"), JSON.stringify(losses));
    }
}, 3_600_000);
