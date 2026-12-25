import fs from "fs";
import path from "path";
import { describe, expect, test } from "vitest";
import { CURVE_INNER_LINE_LENGTH } from "../../../../src/entities/belt/join/join-rules";
import { differences, loadRecording, predict, replay } from "./recording";
import { MeasuredCut, Rule, RULE } from "./reference";
import { setupOf, SOUND_SETUP } from "./run-game";
import { plannedPutOns, SIDE_LOAD_CUTS, SIDE_LOAD_FIRST_DIFFERENCES, SIDE_LOAD_KEPT, SIDE_LOAD_RUN } from "./side-load-cases";

/** The recordings with side loads, drops and an output that still moves, read without Factorio, against the rule of reference.ts. See README.md. */
const DIR = path.join(__dirname, "side-load-recordings");
const copies = SIDE_LOAD_KEPT.map(copy => ({ name: copy.name, copy, recording: loadRecording(copy.name, DIR) }));
type Kept = typeof copies[number];
const lanesOf = ({ copy, recording }: Kept, cuts: MeasuredCut[] = [], rule: Partial<Rule> = {}) =>
    differences(recording, replay(copy, recording, { ...RULE, ...rule }, [], cuts)).map(({ lane, t }) => ({ lane, t }));

test("every copy is kept", () => {
    expect(fs.readdirSync(DIR).sort()).toEqual(copies.map(({ name }) => `${name}.json.zst`).sort());
});

describe.each(copies)("$name", kept => {
    const { name, copy, recording } = kept;
    const expected = SIDE_LOAD_FIRST_DIFFERENCES[name] ?? [];
    test("recorded with its priorities, every stack put on at its tick and spot", () => {
        expect(recording.factorio).toMatch(/^2\.1\./);
        expect(setupOf(copy, recording)).toEqual({ ...SOUND_SETUP, priority: copy.priority });
        expect(recording.put_ons).toEqual(plannedPutOns(copy));
    });
    test("the rule with the measured cuts gives every stack's line, position and number in every tick, but for the differences named", () => {
        expect(lanesOf(kept, SIDE_LOAD_CUTS[name])).toEqual(expected);
    });
});

/** From when on and up to where stacks count, so that a rule for the tick or the place can be set against these numbers */
describe.each(copies.filter(({ name }) => SIDE_LOAD_CUTS[name] && !SIDE_LOAD_FIRST_DIFFERENCES[name]))("the last cut of $name", kept => {
    const cuts = SIDE_LOAD_CUTS[kept.name], last = cuts.at(-1)!;
    const withLast = (cut: Partial<MeasuredCut>) => lanesOf(kept, [...cuts.slice(0, -1), { ...last, ...cut }]);
    test("its latest tick gives the rows too, and a tick before the first or after the latest does not", () => {
        expect(withLast({ from: last.to })).toEqual([]);
        expect(withLast({ from: last.from - 1 })).not.toEqual([]);
        expect(withLast({ from: last.to + 1 })).not.toEqual([]);
    });
});

test("the game's rows refute: an output that still moves sends the front stack to the other output like a full one", () => {
    expect(lanesOf(copies.find(({ name }) => name === "moving-free-drawn-1")!, [], { refusing_output: "any" })).not.toEqual([]);
});

test("the first cut came at most 78 ticks after the first side load in one copy, and at least 567 in another", () => {
    // The three copies with an inserter's drop are left out. They would change neither value: from the first drop their cuts came
    // after 111 to 131, 353 to 377 and 545 to 584 ticks (`drop-drawn-3-belts`, `drop-3-belts`, `drop-drawn-4-belts`)
    const waits = SIDE_LOAD_RUN.filter(copy => SIDE_LOAD_CUTS[copy.name] && !copy.drops).map(copy => {
        const { lines, put_ons, rows } = predict(copy);
        const senders = new Set(copy.layout.side_loads!.map(({ sender }) => sender));
        const feeds = new Map(copy.layout.lines.map(line => [line.id, line.feeds]));
        const comesFromSide = (line: string): boolean => senders.has(line) || (feeds.get(line) !== undefined && comesFromSide(feeds.get(line)!));
        const first = rows.findIndex(stacks => stacks.some(([line, , id]) => comesFromSide(put_ons[id - 1][1]) && !comesFromSide(lines[line][0])));
        const [{ from, to }] = SIDE_LOAD_CUTS[copy.name];
        return { name: copy.name, at_least: from - first, at_most: to - first };
    });
    expect(waits.length).toBe(17);
    expect(waits.reduce((a, b) => b.at_most < a.at_most ? b : a)).toEqual({ name: "side-load-drawn-then-nearer", at_least: 0, at_most: 78 });
    expect(waits.reduce((a, b) => b.at_least > a.at_least ? b : a)).toEqual({ name: "side-load-once-3-belts", at_least: 567, at_most: 605 });
});

test("a side load cuts the lane behind the first belt after its tile, or behind the second when the first is a turn and the lane is its inner lane", () => {
    const seen: Record<string, string[]> = { first: [], second: [] };
    for (const copy of SIDE_LOAD_RUN.filter(({ name, drops }) => SIDE_LOAD_CUTS[name] && !drops)) {
        const { lines, side_loads } = copy.layout;
        for (const { line: input, at } of SIDE_LOAD_CUTS[copy.name]) {
            // the lane from the splitter's input line back, each line with the place of its downstream edge in that line's positions
            const lane: { id: string; length: number; edge: number }[] = [];
            for (let line = lines.find(({ id }) => id === input), edge = 0; line; line = lines.find(({ feeds }) => feeds === lane.at(-1)!.id)) {
                lane.push({ id: line.id, length: line.length, edge });
                edge += line.length;
            }
            const cut = lane.findIndex(({ edge }) => edge === at);
            // the nearest side-loaded tile upstream of the cut
            const tile = lane.findIndex(({ id }, index) => index >= cut && side_loads!.some(({ receiver }) => receiver === id));
            expect([cut > 0, tile > cut], copy.name).toEqual([true, true]);
            const inner_lane = lane[tile - 1].length === CURVE_INNER_LINE_LENGTH;
            expect(tile - cut, copy.name).toBe(inner_lane ? 2 : 1);
            seen[inner_lane ? "second" : "first"].push(`${copy.name} ${at}`);
        }
    }
    expect(seen.second.sort()).toEqual(["side-load-drawn-inner-turn 691", "side-load-inner-turn 435"]);
    expect(seen.first).toHaveLength(17);
    expect(seen.first).toEqual(expect.arrayContaining(["side-load-outer-turn 691", "side-load-drawn-outer-turn 691"]));
});
