import fs from "fs";
import path from "path";
import { expect, test } from "vitest";
import { TICKS } from "../belt-join/cases";
import { controlCopy } from "./cases";
import { differences, recordingOf, replay, writeRecording } from "./recording";
import { RULE } from "./reference";
import { expectSound, harness, PLACES_LUA, recordCopies, setupOf, SOUND_SETUP, withScratch } from "./run-game";
import { SHUT_PRIORITY_CONTROLS } from "./shut-priority-cases";
import { plannedPutOns, SIDE_LOAD_CUTS, SIDE_LOAD_FIRST_DIFFERENCES, SIDE_LOAD_RUN, SIDE_LOAD_RUN_HELD_OUT } from "./side-load-cases";

/**
 * Records all copies of side-load-cases.ts beside two controls in one game. Always all of them, in their order: the tick from
 * which stacks behind a side load no longer count is another one at another place. SPLITTER_CAPTURE_DIR keeps the run;
 * comparison.json there has every lane's first difference from the rule with the measured cuts.
 */
test("splitter: side loads and drops before it, and an output with the priority that moves", async context => {
    context.skip(!harness(), "Factorio harness is not configured");
    await withScratch(async scratch => {
        const { info, rowsOf, controls } = await recordCopies([...SIDE_LOAD_RUN, ...SHUT_PRIORITY_CONTROLS.map(copy => ({ ...controlCopy(copy), ticks: TICKS }))],
            scratch, SHUT_PRIORITY_CONTROLS, PLACES_LUA);
        const results = SIDE_LOAD_RUN.map(copy => {
            const recording = recordingOf(copy, info, rowsOf(copy.name));
            writeRecording(path.join(scratch, "recordings"), recording);
            return { name: copy.name, held_out: SIDE_LOAD_RUN_HELD_OUT.has(copy.name), setup: setupOf(copy, recording), put_ons: recording.put_ons,
                differences: differences(recording, replay(copy, recording, RULE, [], SIDE_LOAD_CUTS[copy.name])) };
        });
        fs.writeFileSync(path.join(scratch, "comparison.json"), JSON.stringify({ factorio: info.factorio, controls, results }, null, 1));
        expectSound(info, controls);
        for (const [i, { name, setup, put_ons, differences: found }] of results.entries()) {
            expect.soft(setup, name).toEqual({ ...SOUND_SETUP, priority: SIDE_LOAD_RUN[i].priority });
            expect.soft(put_ons, name).toEqual(plannedPutOns(SIDE_LOAD_RUN[i]));
            expect.soft(found.map(({ lane, t }) => ({ lane, t })), name).toEqual(SIDE_LOAD_FIRST_DIFFERENCES[name] ?? []);
        }
    });
}, 1_000_000);
