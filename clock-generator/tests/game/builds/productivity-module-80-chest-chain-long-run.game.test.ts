import {test} from "vitest";
import {LONG_RUN_CASES, recordLongRun} from "./productivity-module-80-chest-chain-long-run-recorder";

/**
 * A long run of the control clock (23,040 ticks) and one of the clock whose steps were each checked (29,520 ticks), from the staged start: the four foundries that need only fluid are full, all else is
 * empty. The other recorded clock (`LONG_RUNS.selected`) cannot be recorded again: the generator refuses it for the hands it loses there
 * and does not list it. The runs take the game every time (no recording cache), so they run only when CHEST_CHAIN_LONG_RUN_DIR names the folder for them. The test judges the setup and writes what the
 * clock made; it does not say what the clock should make (productivity-module-80-chest-chain-long-run.test.ts reads the recording).
 */
test.each(LONG_RUN_CASES)("Productivity module chain long run: $name", async item => {
    (await recordLongRun(item, process.env.CHEST_CHAIN_LONG_RUN_DIR))?.expectSetup();
}, 1_900_000);
