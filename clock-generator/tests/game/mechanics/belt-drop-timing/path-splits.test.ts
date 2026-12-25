import {describe, expect, test} from "vitest";
import {DropRun, PATH_RUNS} from "./cases";
import {changesOf, laneText, loadPaths, pairsAt} from "./path-splits";

/** Where the game splits a turbo lane that several hands and side belts touch, from the kept recording of paths-turbo alone. README.md says what the words are */
const run: DropRun = PATH_RUNS.find(it => it.name === "paths-turbo")!, recording = loadPaths(run.name);
const belts = (count: number) => Array.from({length: count}, () => "b").join(" ");
const LANES = [1, 2] as const;
/** The touches of the second moment come after this tick */
const LATER = 640;
/** The longest wait from a touch to its split */
const LONGEST_WAIT = 593;

/** Each line at the end of the log, with all its touches */
const AT_THE_END: Record<string, [lane1: string, lane2: string]> = {
    "electromagnetic-out": [
        "b b Rout Lin i4 t4 os i7 | t7 os i7 | t7 os i7 | t7 os i2 | t2 o b b b b b loader",
        "b bs Rin | Lout i4 t4 o i7 t7 o i7 t7 o i7 t7 o i2 t2 o b b b b b loader",
    ],
    "electromagnetic-across": [
        "os i7 | t7 os i7 | t7 os i7 | t7 os b Lin",
        "os i7 | t7 os i7 | t7 os i7 | t7 os b | Lout",
    ],
    "automation-across": [
        "o i7 t7 o i7 t7 o i7 t7 o Rout",
        "os i7 | t7 os i7 | t7 os i7 | t7 os Rin",
    ],
    "military-out": [
        "o i7s | t7 o i7s | t7 o i7s | t7 o i7s | t7 o i7s | t7 o b loader",
        "o i7s | t7 o i7s | t7 o i7s | t7 o i7s | t7 o i7s | t7 o b loader",
    ],
    "utility-out": [
        "o bs i6 | t6 o bs i6 | t6 o bs i6 | t6 o bs i6 | t6 o bs i6 | t6 o bs i6 | t6 o bs i10 | t10 o b loader",
        "o b i6 t6 o b i6 t6 o b i6 t6 o b i6 t6 o b i6 t6 o b i6 t6 o b i10 t10 o b loader",
    ],
    "flying-robot-out": [
        "o bd i3 | t3 o bd i3 | t3 od Lin Rout i10 | t10 o i4 t4 o bs Rout | Lin b b b b b loader",
        "o bd i3 | t3 o bd i3 | t3 od Lout Rin i10 | t10 o i4 t4 o bs Rin | Lout b b b b b loader",
    ],
    "flying-robot-feed": [
        "bd i3 | t3 od b i3 | t3 od b Lin",
        "bd i3 | t3 od b i3 | t3 od b Lout",
    ],
    "lithium-feed": [
        "i9 t9 o i1 t1 o b b Rout b b b b b b b",
        "i9D | t9 oD i1 t1 | o bs b Rin | b b b b b b b",
    ],
    "logistic-left-feed": [
        "bd b b | b b b bd b b | b b b bd Lin Rout i10s | t10 o Rout",
        "bd b b | b b b bd b b | b b b bd Lout Rin i10s | t10 o Rin",
    ],
    "logistic-right-feed": [
        "b b b b b b bd b b | b b b bd b b | b Lin",
        "bd b b | b b b bd b b | b b b bd b b | b Lout",
    ],
    "logistic-out": [
        "b bs b | b b Lin Rout i10 t10 o i4 t4 o i10 t10 o i6 t6 o i1s | t1 o b b b loader",
        "b b b b b Lout Rin i10 t10 o i4 t4 os i10 | t10 os i6 | t6 os i1 | t1 o b b b loader",
    ],
    "automation-out": [
        "i4s | t4 o b b Lin Rout i7 t7 o i7 t7 o i7 t7 o i8 t8 o i3 t3 o splitter",
        "i4 t4 o b bd Lout Rin i7 | t7 os i7 | t7 os i7 | t7 os i8 | t8 o i3 t3 o splitter",
    ],
    "lithium-out": [
        "i3s | t3 o b loader",
        "i3s | t3 o b loader",
    ],
    "automation-left-input": [
        "bd b Rout | b b Rout i6 t6 o Rout Lin splitter",
        "bd b Rin b | b Rin i6 t6 o Rin Lout splitter",
    ],
    "iron-plate-feed": [
        "i8 t8 od b b | b Rout b b b b b b loader",
        "i8D | t8 o b b b Rin b b b b b b loader",
    ],
    "two-drops-1-apart": [
        "b b bd bd b | b b b b b loader",
        "b b bd bd b | b b b b b loader",
    ],
    "two-drops-2-apart": [
        "b b bd b bd | b b b b b b loader",
        "b b bd b bd | b b b b b b loader",
    ],
    "two-drops-3-apart": [
        "b b bd b b | bd b b | b b b b loader",
        "b b bd b b | bd b b | b b b b loader",
    ],
    "two-drops-5-apart": [
        "b b bd b b | b b bd b b | b b b b loader",
        "b b bd b b | b b bd b b | b b b b loader",
    ],
    "two-drops-6-apart": [
        "b b bd b b | b b b bd b b | b b b b loader",
        "b b bd b b | b b b bd b b | b b b b loader",
    ],
    "three-touches": [
        "b bd bd bs | b b b b b b b b b loader",
        "b b bd b bd | b bd b b | b b b b loader",
    ],
    "side-loads-on-underground-ends": [
        "b i2s | t2 o b b b b b loader",
        "b i2 t2 os b | b b b b loader",
    ],
    "side-loads-on-close-underground-ends": [
        "b i0s t0 o | b b b b b loader",
        "b i0 t0 os b | b b b b loader",
    ],
    "long-stretches": [
        `b bd b b | ${belts(53)} loader`,
        `${belts(36)} bd b b | ${belts(18)} loader`,
    ],
    "short-before-splitter": [
        "b b b bs b | splitter",
        "b b bd b b | splitter",
    ],
    "short-before-loader": [
        "b b b bs b loader",
        "b b bd b b loader",
    ],
    "short-before-sink": [
        "b b b bs b",
        "b b bd b b",
    ],
};

/** The lines with a later touch, in the tick before it comes */
const AFTER_THE_FIRST: Record<string, [lane1: string, lane2: string]> = {
    "two-drops-1-apart": [
        "b b bd b b | b b b b b loader",
        "b b b bd b b | b b b b loader",
    ],
    "two-drops-2-apart": [
        "b b bd b b | b b b b b b loader",
        "b b b b bd b b | b b b b loader",
    ],
    "two-drops-3-apart": [
        "b b bd b b | b b b b b b b loader",
        "b b b b b bd b b | b b b b loader",
    ],
    "two-drops-5-apart": [
        "b b bd b b | b b b b b b b b b loader",
        "b b b b b b b bd b b | b b b b loader",
    ],
    "two-drops-6-apart": [
        "b b bd b b | b b b b b b b b b b loader",
        "b b b b b b b b bd b b | b b b b loader",
    ],
    "three-touches": [
        "b bd bd b | b b b b b b b b b loader",
        "b b bd b b | b bd b b | b b b b loader",
    ],
};

const touchesOf = (kept: typeof recording.paths[number], lane: 1 | 2) => kept.touches.filter(it => it.lane === lane).map(it => it.first).sort((a, b) => a - b);

describe("where the game splits lanes with several touches", () => {
    test("the recording has the lines of cases.ts, at belt stack 4", () => {
        const paths = run.scenarios.filter(it => it.path);
        expect(recording.belt_stack).toBe(4);
        expect(recording.paths.map(it => [it.name, it.pieces, it.ends, it.touches.map(({first: _, ...touch}) => touch)]))
            .toEqual(paths.map(it => [it.name, it.path!.pieces, it.path!.ends, it.path!.touches.map(({at: _at, every: _every, ...touch}) => touch)]));
    });
    test.each(recording.paths.map(it => [it.name, it] as const))("%s", (name, kept) => {
        expect(LANES.map(lane => laneText(kept, lane, kept.end))).toEqual(AT_THE_END[name]);
        const later = LANES.map(lane => touchesOf(kept, lane).find(tick => tick > LATER));
        if (later.some(tick => tick !== undefined)) expect(LANES.map((lane, index) => laneText(kept, lane, later[index]! - 1))).toEqual(AFTER_THE_FIRST[name]);
    });
    test("every lane is one line up to the loader or the splitter until it is touched, and a lane without a touch stays one", () => {
        for (const kept of recording.paths) for (const lane of LANES) {
            const [first = kept.end] = touchesOf(kept, lane);
            expect(pairsAt(kept, lane, 0), kept.name).toMatch(/^1+$/);
            expect(changesOf(kept, lane).filter(tick => tick <= first), kept.name).toEqual([]);
        }
    });
    test("all splits of a lane come, and an old one goes, in one tick, at most 593 after the touch", () => {
        for (const kept of recording.paths) for (const lane of LANES) {
            const touches = touchesOf(kept, lane), changes = changesOf(kept, lane), moments = [touches.filter(it => it <= LATER), touches.filter(it => it > LATER)].filter(it => it.length);
            expect(changes.length, kept.name).toBeLessThanOrEqual(moments.length);
            for (const tick of changes) expect(tick - touches.filter(it => it <= tick).at(-1)!, kept.name).toBeLessThanOrEqual(LONGEST_WAIT);
        }
    });
    test("a lane waits as long after its second touch as after its first", () => {
        const waits = recording.paths.filter(it => it.name.startsWith("two-drops")).flatMap(kept => LANES.map(lane => {
            const touches = touchesOf(kept, lane);
            return changesOf(kept, lane).map(tick => tick - touches.filter(it => it <= tick).at(-1)!);
        }));
        const twice = waits.filter(it => it.length === 2);
        expect(twice).toHaveLength(8);
        for (const [first, second] of twice) expect(second).toBe(first);
    });
});
