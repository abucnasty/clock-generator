import fs from "fs";
import path from "path";
import { expect, test } from "vitest";
import { TICKS } from "../belt-join/cases";
import { controlCopy } from "./cases";
import { differences, predict, recordingOf, replay, writeRecording } from "./recording";
import { expectSound, harness, recordCopies, setupOf, SOUND_SETUP, wantedOf, withScratch } from "./run-game";
import { SHUT_PRIORITY, SHUT_PRIORITY_CONTROLS, SHUT_PRIORITY_HELD_OUT } from "./shut-priority-cases";
import { SHAPE_COPIES, SHAPE_COPIES_HELD_OUT, SIDE_BELT_FIRST_DIFFERENCE } from "./shut-priority-shape-cases";

/**
 * Records the copies of shut-priority-cases.ts and shut-priority-shape-cases.ts beside their two controls in one game. SPLITTER_CAPTURE_DIR keeps the run;
 * SPLITTER_COPIES records some of the copies. comparison.json there has every lane's first difference from the rule.
 */
test("splitter: the game gives the rule's rows with the output with the priority shut", async context => {
    context.skip(!harness(), "Factorio harness is not configured");
    const copies = wantedOf([...SHUT_PRIORITY, ...SHUT_PRIORITY_HELD_OUT, ...SHAPE_COPIES, ...SHAPE_COPIES_HELD_OUT]);
    await withScratch(async scratch => {
        const { info, rowsOf, controls } = await recordCopies([...copies, ...SHUT_PRIORITY_CONTROLS.map(copy => ({ ...controlCopy(copy), ticks: TICKS }))],
            scratch, SHUT_PRIORITY_CONTROLS);
        const results = copies.map(copy => {
            const recording = recordingOf(copy, info, rowsOf(copy.name));
            writeRecording(path.join(scratch, "recordings"), recording);
            return { name: copy.name, setup: setupOf(copy, recording), put_ons_as_predicted: JSON.stringify(recording.put_ons) === JSON.stringify(predict(copy).put_ons),
                differences: differences(recording, replay(copy, recording)) };
        });
        fs.writeFileSync(path.join(scratch, "comparison.json"), JSON.stringify({ factorio: info.factorio, controls, results }, null, 1));
        expectSound(info, controls);
        for (const { name, setup, put_ons_as_predicted, differences: found } of results) {
            expect.soft(setup.priority, name).toEqual(copies.find(copy => copy.name === name)!.priority);
            expect.soft(setup.strange_moves, name).toEqual(SOUND_SETUP.strange_moves);
            expect.soft(setup.other_lengths, name).toEqual(SOUND_SETUP.other_lengths);
            expect.soft(put_ons_as_predicted, name).toBe(true);
            expect.soft(found.map(({ lane, t }) => ({ lane, t })), name).toEqual([SIDE_BELT_FIRST_DIFFERENCE[name] ?? []].flat());
        }
    });
}, 1_000_000);
