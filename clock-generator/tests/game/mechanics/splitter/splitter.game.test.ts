import fs from "fs";
import path from "path";
import { expect, test } from "vitest";
import { controlCopy, CONTROLS, EXTRA_STEPS, NO_PRIORITY } from "./cases";
import { differences, loadRecording, recordingOf, replay, writeRecording } from "./recording";
import { RULE } from "./reference";
import { expectSound, harness, recordCopies, wantedOf, withScratch } from "./run-game";

/**
 * Records the copies without priority beside the controls in one game, with the probe of the belt join family.
 * SPLITTER_CAPTURE_DIR keeps the run; SPLITTER_COPIES (names, comma-separated) records some of the copies, always with
 * every control. comparison.json there has, for each copy and each first input, every lane's first difference from the rule
 * alone; the test allows for the two differences that cases.ts names (EXTRA_STEPS).
 */
test("splitter: the game gives the controls again and the rule's rows without priority", async context => {
    context.skip(!harness(), "Factorio harness is not configured");
    const copies = wantedOf(NO_PRIORITY);
    await withScratch(async scratch => {
        const { info, rowsOf, controls } = await recordCopies([...copies, ...CONTROLS.map(controlCopy)], scratch);
        const comparison = Object.fromEntries(copies.map(copy => {
            const recording = recordingOf(copy, info, rowsOf(copy.name));
            writeRecording(path.join(scratch, "recordings"), recording);
            const against = (first_input: "left" | "right") => differences(recording, replay(copy, recording, { ...RULE, first_input }));
            return [copy.name, { priority: recording.priority, first_input_left: against("left"), first_input_right: against("right") }];
        }));
        fs.writeFileSync(path.join(scratch, "comparison.json"), JSON.stringify({ factorio: info.factorio, controls, comparison }, null, 1));
        expectSound(info, controls);
        for (const copy of copies) {
            const recording = loadRecording(copy.name, path.join(scratch, "recordings"));
            expect.soft(recording.priority, copy.name).toEqual(["none", "none"]);
            expect.soft(differences(recording, replay(copy, recording, RULE, EXTRA_STEPS[copy.name])), copy.name).toEqual([]);
        }
    });
}, 1_000_000);
