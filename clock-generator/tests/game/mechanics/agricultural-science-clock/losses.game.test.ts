import fs from "node:fs";
import path from "node:path";
import {test} from "vitest";
import {writeCommitted} from "../../../committed-data.cjs";
import {MISSING_RECORDING_CASES} from "../../builds/missing-recordings-clock-fixtures";
import {recordMissingRecording} from "../../builds/missing-recordings-clock-recorder";
import {lossesOf, reportFile} from "../chest-chain-clock/losses";
import {expectRecordSelectsClock, gameOf} from "./clock";

/**
 * The case `agricultural-science-250` of ../../builds/missing-recordings-clock.game.test.ts by itself: five copies from the backpressure
 * start, then the bioflux cut, the output blocked and the nutrients cut. The game's report, the verdict and the controls entry are kept in
 * one file. The run is not compared with the controls file, and whether the clock held is the verdict's. A run with a result is kept also
 * when a check after it fails the case.
 */
test("agricultural science on its selected clock, with its losses", async context => {
    const game = gameOf(fs.existsSync);
    if (game.missing !== undefined) return context.skip(game.missing);
    expectRecordSelectsClock();
    const item = MISSING_RECORDING_CASES.find(it => it.name === "agricultural-science-250")!;
    const directory = path.join(path.resolve(game.kept), item.name);
    if (fs.existsSync(reportFile(directory))) throw new Error(`The case was run in ${game.kept} already: no run is repeated`);
    try {
        await recordMissingRecording(item, {factorio: game.factorio, save: game.save, kept: game.kept, compare: false});
    } finally {
        const losses = lossesOf(directory);
        if (losses) writeCommitted(path.join(game.kept, "losses.json.zst"), JSON.stringify(losses));
    }
}, 3_600_000);
