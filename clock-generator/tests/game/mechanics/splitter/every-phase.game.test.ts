import fs from "fs";
import path from "path";
import { expect, test } from "vitest";
import { TICKS } from "../belt-join/cases";
import { controlCopy, CONTROLS } from "./cases";
import { THIN, THIRD_RUN } from "./every-phase-cases";
import { choicesOf, isWrong, landingsOf, verdictOf } from "./judge";
import { followed, refusalsByPhase, refusedInserts, restartChoices, standing } from "./order";
import { predict, recordingOf, writeRecording } from "./recording";
import { expectSound, harness, recordCopies, setupOf, SOUND_SETUP, wantedOf, withScratch } from "./run-game";
import { FOLLOWED } from "./third-run";

/**
 * Records the copies of the third run (every-phase-cases.ts) beside the controls in one game. SPLITTER_CAPTURE_DIR keeps the
 * run; SPLITTER_COPIES records some of the copies. comparison.json there has every copy as judge.ts judges it, the refusals
 * by phase, and for the crossed feeds what each order (order.ts) gives where an output starts again; which one the game
 * follows there (third-run.ts) was written after the first time.
 */
test("splitter: the game gives the rule's rows for heads in other phases", async context => {
    context.skip(!harness(), "Factorio harness is not configured");
    const copies = wantedOf(THIRD_RUN);
    await withScratch(async scratch => {
        const { info, rowsOf, controls } = await recordCopies([...copies, ...CONTROLS.map(copy => ({ ...controlCopy(copy), ticks: TICKS }))], scratch);
        const results = copies.map(copy => {
            const recording = recordingOf(copy, info, rowsOf(copy.name));
            writeRecording(path.join(scratch, "recordings"), recording);
            const common = { name: copy.name, setup: setupOf(copy, recording), refusals_by_phase: refusalsByPhase(copy, recording) };
            if (THIN.includes(copy)) return { ...common, standing: standing(copy, recording), refused_inserts: refusedInserts(copy, recording),
                put_ons_as_predicted: JSON.stringify(recording.put_ons) === JSON.stringify(predict(copy).put_ons), judged: verdictOf(copy, recording), restarts: undefined };
            const choices = choicesOf(copy, recording);
            return { ...common, judged: undefined, crossed: { choices: choices.length, crossed: choices.filter(choice => choice.game).length, wrong: choices.filter(isWrong) },
                restarts: restartChoices(copy, recording).map(choice => ({ follows: followed(choice), ...choice })), landings: landingsOf(copy, recording) };
        });
        fs.writeFileSync(path.join(scratch, "comparison.json"), JSON.stringify({ factorio: info.factorio, controls, results }, null, 1));
        expectSound(info, controls);
        for (const { name, setup, judged, restarts } of results) {
            expect.soft(setup, name).toEqual(SOUND_SETUP);
            if (judged) expect.soft(judged.verdict, name).toBe("agrees");
            if (restarts) expect.soft(restarts.map(({ t, follows }) => [t, follows]), name).toEqual(FOLLOWED[name]);
        }
    });
}, 1_000_000);
