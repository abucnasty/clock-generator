import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { describe, expect, test } from "vitest";
import { compressed } from "../belt-join/recording";
import { controlCopy, CONTROLS, EXTRA_STEPS, NO_PRIORITY } from "./cases";
import { CROSSED, HELD_OUT, SECOND_RUN, STEP_AGAIN } from "./held-out-cases";
import { choicesOf, isWrong, strangeMoves, verdictOf } from "./judge";
import { differences, loadRecording, predict } from "./recording";
import { OTHER_RULES, RULE } from "./reference";
import { facing } from "./shapes";

/**
 * The second run's copies and their judge, without Factorio: the judge on the recordings of the first run. With
 * SPLITTER_HELD_OUT_PREDICTIONS_DIR it stores the rule, the judge and the predicted rows before a game run.
 */
test("the copies are the ones that were planned, and none has a step written into its prediction", () => {
    expect([HELD_OUT.length, CROSSED.length, STEP_AGAIN.length]).toEqual([28, 6, 4]);
    expect(new Set([...SECOND_RUN, ...NO_PRIORITY].map(copy => copy.name)).size).toBe(SECOND_RUN.length + NO_PRIORITY.length);
    expect(SECOND_RUN.filter(copy => EXTRA_STEPS[copy.name])).toEqual([]);
    for (const copy of [...HELD_OUT, ...CROSSED]) for (const s of copy.streams) expect(s.first).toBeGreaterThanOrEqual(300);
});

test("the shape facing east is the belt join family's splitter", () => {
    const { layout, entities } = controlCopy(CONTROLS[0]);
    const own = facing("east", [8], 16);
    const sorted = <T>(list: T[]) => list.map(item => JSON.stringify(item, Object.keys(item as object).sort())).sort();
    expect(sorted(own.layout.lines)).toEqual(sorted(layout.lines));
    expect(own.layout.splitters![0]).toMatchObject({ inputs: layout.splitters![0].inputs, outputs: layout.splitters![0].outputs });
    expect(sorted(own.entities)).toEqual(sorted(entities));
});

test.each(SECOND_RUN.map(copy => [copy.name, copy] as const))("%s fits its cell of the probe, 26 tiles wide and 18 high, without touching the next", (_, copy) => {
    const size = (at: "x" | "y") => Math.max(...copy.entities.map(e => Math.ceil(e[at] + 0.5))) - Math.min(...copy.entities.map(e => Math.floor(e[at] - 0.5)));
    expect(Math.min(...copy.entities.flatMap(e => [e.x, e.y]))).toBeGreaterThan(0);
    expect(size("x")).toBeLessThanOrEqual(24);
    expect(size("y")).toBeLessThanOrEqual(17);
});

describe("the judge on the first run's recordings", () => {
    const first = NO_PRIORITY.map(copy => ({ name: copy.name, copy, recording: loadRecording(copy.name) }));
    test.each(first)("$name: every choice is the rule's; the step before the splitter is no choice", ({ name, copy, recording }) => {
        const judged = verdictOf(copy, recording);
        expect(judged).toMatchObject({ verdict: EXTRA_STEPS[name] ? "not decided" : "agrees", wrong: [] });
        expect(judged.crossed).toBeGreaterThan(0);
        expect(judged.recorded_steps).toEqual(EXTRA_STEPS[name] && [EXTRA_STEPS[name]]);
        expect(judged.with_recorded_steps).toEqual(EXTRA_STEPS[name] && []);
        expect(strangeMoves(copy, recording)).toEqual([]);
    });
    test.each(Object.entries(OTHER_RULES))("it finds a wrong choice of another rule: %s", (_, part) => {
        expect(first.flatMap(({ copy, recording }) => choicesOf(copy, recording, { ...RULE, ...part }).filter(isWrong)).length).toBeGreaterThan(0);
    });
    test("a recording whose stacks went by another rule fails", () => {
        const { copy, recording } = first.find(({ name }) => name === "shut-left-fed-left")!;
        const other = predict(copy, { ...RULE, output_memory: "switch" });
        expect(verdictOf(copy, { ...recording, ...other }).verdict).toBe("fails");
    });
});

test.each(HELD_OUT.filter(({ layout }) => layout.splitters!.length === 2).map(copy => [copy.name, copy] as const))("%s: at both splitters the predicted choices are the rule's", (_, copy) => {
    const predicted = predict(copy);
    const choices = choicesOf(copy, predicted);
    expect(new Set(choices.map(choice => choice.splitter)).size).toBe(2);
    expect(choices.filter(isWrong)).toEqual([]);
    expect(strangeMoves(copy, predicted)).toEqual([]);
});

const out = process.env.SPLITTER_HELD_OUT_PREDICTIONS_DIR;
test.runIf(out)("the rule, the judge and the rows are stored, and each held-out copy tells the rule from another", () => {
    fs.mkdirSync(out!, { recursive: true });
    if (fs.readdirSync(out!).length) throw new Error("Choose a new empty SPLITTER_HELD_OUT_PREDICTIONS_DIR");
    const write = (name: string, data: Buffer) => {
        fs.writeFileSync(path.join(out!, name), data);
        return `${createHash("sha256").update(data).digest("hex")}  ${name}\n`;
    };
    const predicted = [...HELD_OUT, ...STEP_AGAIN].map(copy => ({ copy, rows: predict(copy) }));
    const decided_by = Object.fromEntries(predicted.map(({ copy, rows }) => [copy.name,
        Object.entries(OTHER_RULES).filter(([, part]) => differences(rows, predict(copy, { ...RULE, ...part })).length).map(([name]) => name)]));
    const sums = [write("rule.json", Buffer.from(JSON.stringify({ rule: RULE, decided_by }, null, 1)))];
    for (const file of ["reference.ts", "row-reference.ts", "cases.ts", "shapes.ts", "held-out-cases.ts", "recording.ts", "judge.ts", "run-game.ts", "held-out.game.test.ts"]) {
        sums.push(write(file, fs.readFileSync(path.join(__dirname, file))));
    }
    for (const { copy, rows } of predicted) sums.push(write(`${copy.name}.json.zst`, compressed(JSON.stringify(rows))));
    fs.writeFileSync(path.join(out!, "SHA256SUMS"), sums.join(""));
    fs.writeFileSync(path.join(out!, "stored-at.txt"), `${new Date().toISOString()}\n`);
    for (const { copy, rows } of predicted) expect([...choicesOf(copy, rows).filter(isWrong), ...strangeMoves(copy, rows)], copy.name).toEqual([]);
    for (const { name } of HELD_OUT) expect(decided_by[name], name).not.toEqual([]);
}, 200_000);
