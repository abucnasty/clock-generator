import fs from "fs";
import path from "path";
import { expect, test } from "vitest";
import { controlCopy, CONTROLS, TICKS } from "./cases";
import { CROSSED, HELD_OUT, SECOND_RUN } from "./held-out-cases";
import { choicesOf, isWrong, landingsOf, strangeMoves, verdictOf } from "./judge";
import { predict, recordingOf, writeRecording } from "./recording";
import { expectSound, harness, recordCopies, wantedOf, withScratch } from "./run-game";
import { NOT_DECIDED, OTHER_CHOICES } from "./second-run";

/**
 * Records the copies of the second run (held-out-cases.ts) beside the controls in one game. SPLITTER_CAPTURE_DIR keeps the
 * run; SPLITTER_COPIES records some of the copies. comparison.json there has the setup as the game reads it back, and every
 * copy as judge.ts judges it; the test expects what second-run.ts names, which was written after the first time. The controls are logged to their own last tick, so that they equal their committed files.
 */
test("splitter: the game gives the rule's rows on the held-out copies", async context => {
    context.skip(!harness(), "Factorio harness is not configured");
    const copies = wantedOf(SECOND_RUN);
    await withScratch(async scratch => {
        const { info, rowsOf, controls } = await recordCopies([...copies, ...CONTROLS.map(copy => ({ ...controlCopy(copy), ticks: TICKS }))], scratch);
        const results = copies.map(copy => {
            const recording = recordingOf(copy, info, rowsOf(copy.name));
            writeRecording(path.join(scratch, "recordings"), recording);
            const lengths = new Map(recording.lines);
            const setup = { priority: recording.priority, strange_moves: strangeMoves(copy, recording),
                other_lengths: copy.layout.lines.filter(line => lengths.get(line.id) !== line.length).map(line => `${line.id}: ${lengths.get(line.id)}, not ${line.length}`) };
            if (CROSSED.includes(copy)) {
                const choices = choicesOf(copy, recording);
                return { name: copy.name, setup, crossed: { choices: choices.length, crossed: choices.filter(choice => choice.game).length, wrong: choices.filter(isWrong) },
                    landings: landingsOf(copy, recording) };
            }
            return { name: copy.name, setup, put_ons_as_predicted: JSON.stringify(recording.put_ons) === JSON.stringify(predict(copy).put_ons), judged: verdictOf(copy, recording) };
        });
        fs.writeFileSync(path.join(scratch, "comparison.json"), JSON.stringify({ factorio: info.factorio, controls, results }, null, 1));
        expectSound(info, controls);
        for (const { name, setup, crossed, judged } of results) {
            expect.soft(setup, name).toEqual({ priority: ["none", "none"], strange_moves: [], other_lengths: [] });
            if (crossed) expect.soft(crossed.wrong, name).toEqual(OTHER_CHOICES[name] ?? []);
            if (HELD_OUT.some(copy => copy.name === name)) expect.soft(judged!.verdict, name).toBe(NOT_DECIDED.includes(name) ? "not decided" : "agrees");
        }
    });
}, 1_000_000);
