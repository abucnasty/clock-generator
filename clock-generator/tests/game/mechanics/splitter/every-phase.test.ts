import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { describe, expect, test } from "vitest";
import { compressed } from "../belt-join/recording";
import { EXTRA_STEPS, NO_PRIORITY } from "./cases";
import { OPENED_AT, phaseOf, THIN, THIRD_RUN } from "./every-phase-cases";
import { CROSSED, SECOND_RUN } from "./held-out-cases";
import { choicesOf, isWrong, strangeMoves } from "./judge";
import { followed, ORDERS, predictCrossed, refusalsByPhase, refusedInserts, restartChoices, standing } from "./order";
import { differences, loadRecording, predict, replay } from "./recording";
import { OTHER_RULES, RULE } from "./reference";
import { SOUND_SETUP, setupOf } from "./run-game";
import { FOLLOWED, THIRD_RUN_KEPT } from "./third-run";

/**
 * The third run's copies without Factorio: what their predicted rows must show, so that the copies test what is planned,
 * and the recordings of that run.
 * With SPLITTER_EVERY_PHASE_PREDICTIONS_DIR it stores the rule, both orders, the judge and the predicted rows before a game run.
 */
const thin = THIN.map(copy => ({ name: copy.name, copy, rows: predict(copy) }));

test("the copies are the ones that were planned, and none has a step written into its prediction", () => {
    expect([THIN.length, OPENED_AT.length]).toEqual([12, 4]);
    expect(new Set([...THIRD_RUN, ...SECOND_RUN, ...NO_PRIORITY].map(copy => copy.name)).size).toBe(THIRD_RUN.length + SECOND_RUN.length + NO_PRIORITY.length);
    expect(THIRD_RUN.filter(copy => EXTRA_STEPS[copy.name])).toEqual([]);
});

test.each(thin)("$name: no stack stands before the splitter, no insert is refused, and the remembered output is refused 20 times and more in each asked phase", ({ copy, rows }) => {
    expect(standing(copy, rows)).toEqual([]);
    expect(refusedInserts(copy, rows)).toEqual([]);
    const refused = refusalsByPhase(copy, rows);
    const phases = [...new Set(copy.streams.map(s => phaseOf(s.spot!)))];
    expect(Object.keys(refused).map(Number).sort()).toEqual([...phases].sort());
    for (const phase of phases) expect(refused[phase], `phase ${phase}`).toBeGreaterThanOrEqual(20);
});

test.each(thin)("$name: the predicted choices are the rule's, and another rule gives other rows", ({ copy, rows }) => {
    expect([...choicesOf(copy, rows).filter(isWrong), ...strangeMoves(copy, rows)]).toEqual([]);
    expect(Object.values(OTHER_RULES).filter(part => differences(rows, predict(copy, { ...RULE, ...part })).length)).not.toEqual([]);
});

describe("the two orders at an output that starts again", () => {
    test.each(CROSSED.map(copy => [copy.name, copy] as const))("%s: output-first is the rule's choice in the second run's recording", (_, copy) => {
        const recording = loadRecording(copy.name);
        const ruled = new Map(choicesOf(copy, recording).map(choice => [`${choice.t}:${choice.stack}`, choice.rule]));
        for (const choice of restartChoices(copy, recording)) expect(choice.orders["output-first"]).toEqual(ruled.get(`${choice.t}:${choice.stack}`));
    });
    test("the second run has one choice of the guessed order and five of the other", () => {
        const all = CROSSED.flatMap(copy => restartChoices(copy, loadRecording(copy.name)).map(followed));
        expect(all.sort()).toEqual(["input-first", ...Array.from({ length: 5 }, () => "output-first")]);
    });
    test.each(OPENED_AT.map(copy => [copy.name, copy] as const))("%s: each order's predicted rows follow that order", (_, copy) => {
        for (const order of ORDERS) for (const choice of restartChoices(copy, predictCrossed(copy, order))) expect(["both", order]).toContain(followed(choice));
    });
});

describe("the third run", () => {
    const kept = THIRD_RUN_KEPT.map(copy => ({ name: copy.name, copy, recording: loadRecording(copy.name) }));
    test.each(kept)("$name: recorded without priority, on the layout's lines", ({ copy, recording }) => {
        expect(setupOf(copy, recording)).toEqual(SOUND_SETUP);
    });
    test.each(kept.filter(({ copy }) => THIN.includes(copy)))("$name: the rule gives every stack's line, position and number in every tick, and the put-ons and refusals are the predicted ones", ({ copy, recording }) => {
        expect(differences(recording, replay(copy, recording))).toEqual([]);
        const predicted = predict(copy);
        expect(recording.put_ons).toEqual(predicted.put_ons);
        expect(refusalsByPhase(copy, recording)).toEqual(refusalsByPhase(copy, predicted));
        expect(standing(copy, recording)).toEqual([]);
    });
    test.each(kept.filter(({ copy }) => OPENED_AT.includes(copy)))("$name: only choices at an output that starts again are not the rule's, and they follow the other order", ({ name, copy, recording }) => {
        const restarts = restartChoices(copy, recording);
        expect(restarts.map(choice => [choice.t, followed(choice)])).toEqual(FOLLOWED[name]);
        expect(choicesOf(copy, recording).filter(isWrong).map(({ t }) => t)).toEqual(restarts.filter(choice => followed(choice) === "input-first").map(({ t }) => t));
    });
});

const out = process.env.SPLITTER_EVERY_PHASE_PREDICTIONS_DIR;
test.runIf(out)("the rule, the orders, the judge and the rows are stored", () => {
    fs.mkdirSync(out!, { recursive: true });
    if (fs.readdirSync(out!).length) throw new Error("Choose a new empty SPLITTER_EVERY_PHASE_PREDICTIONS_DIR");
    const write = (name: string, data: Buffer) => {
        fs.writeFileSync(path.join(out!, name), data);
        return `${createHash("sha256").update(data).digest("hex")}  ${name}\n`;
    };
    const orders = OPENED_AT.flatMap(copy => ORDERS.map(order => ({ copy, order, rows: predictCrossed(copy, order) })));
    const summary = {
        rule: RULE,
        thin: Object.fromEntries(thin.map(({ copy, rows }) => [copy.name, {
            standing: standing(copy, rows).length, refused_inserts: refusedInserts(copy, rows).length, put_ons: rows.put_ons.length, refusals_by_phase: refusalsByPhase(copy, rows),
            decided_by: Object.entries(OTHER_RULES).filter(([, part]) => differences(rows, predict(copy, { ...RULE, ...part })).length).map(([name]) => name),
        }])),
        opened_at: Object.fromEntries(orders.map(({ copy, order, rows }) => [`${copy.name}.${order}`, restartChoices(copy, rows)])),
    };
    const files = fs.readdirSync(__dirname).filter(file => file.endsWith(".ts"));
    const sums = [
        write("summary.json", Buffer.from(JSON.stringify(summary, null, 1))),
        ...files.map(file => write(file, fs.readFileSync(path.join(__dirname, file)))),
        ...thin.map(({ name, rows }) => write(`${name}.json.zst`, compressed(JSON.stringify(rows)))),
        ...orders.map(({ copy, order, rows }) => write(`${copy.name}.${order}.json.zst`, compressed(JSON.stringify(rows)))),
    ];
    fs.writeFileSync(path.join(out!, "SHA256SUMS"), sums.join(""));
    fs.writeFileSync(path.join(out!, "stored-at.txt"), `${new Date().toISOString()}\n`);
}, 200_000);
