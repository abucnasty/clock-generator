import path from "node:path";
import {expect, test} from "vitest";
import {writeCommitted} from "../../../committed-data.cjs";
import {LONG_RUN_CASES, recordLongRun} from "../../builds/productivity-module-80-chest-chain-long-run-recorder";
import {columnsOf} from "./columns";

/**
 * The case `checked steps clock` of ../../builds/productivity-module-80-chest-chain-long-run.game.test.ts by itself, its run kept in one
 * file. The file is written before the setup is judged, so a run with a wrong setup can be read too.
 */
test("the checked steps clock of the productivity module chain over 410 window cycles", async () => {
    const kept = process.env.CHEST_CHAIN_CAPTURE_DIR;
    expect(kept, "CHEST_CHAIN_CAPTURE_DIR names the folder the recording is kept in").toBeTruthy();
    const recorded = await recordLongRun(LONG_RUN_CASES.find(it => it.name === "checked steps clock")!, kept);
    if (!recorded) throw new Error("No game was played");
    const {clock, start, run} = recorded;
    writeCommitted(path.join(kept!, "long-run.json.zst"), JSON.stringify({clock, start, run: columnsOf(run)}));
    recorded.expectSetup();
}, 1_900_000);
