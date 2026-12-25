import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { describe, expect, test } from "vitest";
import { COPIES, JoinCopy } from "../belt-join/cases";
import { compressed, KeptCopy, loadKept } from "../belt-join/recording";
import { controlCopy, NO_PRIORITY } from "./cases";
import { differences, predict, replay } from "./recording";
import { OTHER_RULES, RULE } from "./reference";

/**
 * The reference without Factorio: with priorities it gives the committed recordings of the belt join family's splitters,
 * so its movement is the game's. With SPLITTER_PREDICTIONS_DIR it stores the rule and its rows before a game run.
 */
const pairs = ({ lines, rows }: Pick<KeptCopy, "lines"> & { rows: number[][][] }) =>
    rows.map(stacks => stacks.map(([line, position]) => `${lines[line][0]}@${position}`).sort());

describe("with priorities the reference is the belt join family's splitter", () => {
    const kept = COPIES.filter((copy: JoinCopy) => copy.shape === "splitter" && copy.kept);
    test.each(kept.map(copy => [copy.name, copy] as const))("%s: every stack's line and position in every tick", (name, copy) => {
        const recording = loadKept(name);
        expect(pairs(replay(controlCopy(copy), recording))).toEqual(pairs(recording));
    });
    test.each(kept.map(copy => [copy.name, copy] as const))("%s: the predicted put-ons are the recorded ones", (name, copy) => {
        expect(predict(controlCopy(copy)).put_ons).toEqual(loadKept(name).put_ons);
    });
});

const out = process.env.SPLITTER_PREDICTIONS_DIR;
test.runIf(out)("the rule and every copy's rows are stored, and each other rule gives other rows on some copy", () => {
    const predicted = new Map(NO_PRIORITY.map(copy => [copy.name, predict(copy)]));
    const decides = Object.fromEntries(Object.entries(OTHER_RULES).map(([name, part]) => [name,
        NO_PRIORITY.filter(copy => differences(predicted.get(copy.name)!, predict(copy, { ...RULE, ...part })).length > 0).map(copy => copy.name)]));
    // stored before a game run: the rule, and the rows of every copy for each first input
    fs.mkdirSync(out!, { recursive: true });
    if (fs.readdirSync(out!).length) throw new Error("Choose a new empty SPLITTER_PREDICTIONS_DIR");
    const write = (name: string, data: Buffer) => {
        fs.writeFileSync(path.join(out!, name), data);
        return `${createHash("sha256").update(data).digest("hex")}  ${name}\n`;
    };
    const sums = [write("rule.json", Buffer.from(JSON.stringify({ rule: RULE, decides }, null, 1)))];
    for (const file of ["reference.ts", "cases.ts", "recording.ts"]) sums.push(write(file, fs.readFileSync(path.join(__dirname, file))));
    for (const copy of NO_PRIORITY) for (const first_input of ["left", "right"] as const) {
        sums.push(write(`${copy.name}.first-input-${first_input}.json.zst`, compressed(JSON.stringify(predict(copy, { ...RULE, first_input })))));
    }
    fs.writeFileSync(path.join(out!, "SHA256SUMS"), sums.join(""));
    fs.writeFileSync(path.join(out!, "stored-at.txt"), `${new Date().toISOString()}\n`);
    for (const [name, copies] of Object.entries(decides)) expect(copies, name).not.toEqual([]);
});
