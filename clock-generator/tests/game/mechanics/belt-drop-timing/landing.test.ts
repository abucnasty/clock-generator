import {describe, expect, test} from "vitest";
import {Approach, DropCase, DropRun, FIRST_TRIES, keptScenarios, NAMED_RUNS, STEP} from "./cases";
import {landingOnOneLine, laneByTick, lineState, readyTicks, ReadyTick, spotOf} from "./lane";
import {KeptLane, loadRecording, TrimmedRecording, TrimmedScenario} from "./recording";

/**
 * What the game did in the runs that keep the lane, read offline (lane.ts): the rule by which a stack lands on a lane that the game holds as one
 * line, and what differs where it holds the drop line apart from its neighbours. All of it is the turbo belt at belt stack size 1. The
 * simulator is not asked here: it uses the rule for one line. See README.md.
 */
const run = (name: string): DropRun => NAMED_RUNS.find(it => it.name === name)!;
const cache = new Map<string, TrimmedRecording>();
const recording = (name: string): TrimmedRecording => {
    if (!cache.has(name)) cache.set(name, loadRecording(name));
    return cache.get(name)!;
};
/** Ticks from the pickup to the first try, by kind and quality */
const waitOf = (scenario: DropCase): number => {
    // the legendary bulk inserter is in no run on ARMS: its first try is that of `kinds-1`, `-3` and `-4`
    const wait = scenario.inserter === "bulk-inserter" && scenario.quality === "legendary" ? 4 : (FIRST_TRIES as Record<string, Record<string, number>>)[scenario.inserter][scenario.quality!];
    if (wait === undefined) throw new Error(`${scenario.name}: no first try known`);
    return wait;
};

interface Cell {run: DropRun; scenario: DropCase; approach: Approach; spot: number; kept: TrimmedScenario; lane: KeptLane; ready: ReadyTick[]; from: number}
const read = new Map<string, Cell[]>();
/** The scenarios of a run whose log has the lane tick by tick */
function cells(run_name: string): Cell[] {
    if (!read.has(run_name)) read.set(run_name, keptScenarios(run(run_name)).filter(it => !it.brief).map((scenario): Cell => {
        const from = scenario.go ?? run(run_name).go, kept = recording(run_name).scenarios[scenario.name];
        return {run: run(run_name), scenario, approach: scenario.approach, spot: spotOf(scenario.approach), kept, lane: kept.lane!, from,
            ready: readyTicks(recording(run_name), scenario.name, waitOf(scenario), from + (scenario.ticks ?? run(run_name).ticks))};
    }));
    return read.get(run_name)!;
}
const cell = (run_name: string, name: string): Cell => cells(run_name).find(it => it.scenario.name === name)!;
const STATED = ["age-turbo", "ends-turbo", "bends-turbo", "lanes-turbo"];
const isEnd = (approach: Approach) => /^(entrance|exit)/.test(approach);
const isFlowingBend = (approach: Approach) => approach.startsWith("bend") && !approach.includes("-end-");
const lineCells = (names: string[]) => names.flatMap(cells);
/** The landings of a hand from the drop spot, and its ticks from the first stack */
const landings = (it: Cell, hand: number) => it.ready.filter(tick => tick.hand === hand && tick.landed !== null);
const offsets = (it: Cell, hand: number) => landings(it, hand).map(tick => tick.tick - landings(it, hand)[0].tick);

/** Ready ticks set against the rule for one line */
function compare(ticks: {it: Cell; tick: ReadyTick}[]) {
    const result = {ticks: ticks.length, drops: 0, early: 0, late: 0, elsewhere: [] as string[]};
    for (const {it, tick} of ticks) {
        const rule = landingOnOneLine(tick.places, it.spot);
        if (tick.landed !== null) result.drops++;
        if (rule === tick.landed) continue;
        if (tick.landed === null) result.late++;
        else if (rule === null) result.early++;
        else result.elsewhere.push(`${it.scenario.name} hand ${tick.hand} tick ${tick.tick}: ${tick.landed}, by the rule ${rule}`);
    }
    return result;
}
const inState = (list: Cell[], state: "one" | "two" | "part") =>
    list.flatMap(it => it.ready.filter(({tick}) => lineState(it.lane, it.approach, tick) === state).map(tick => ({it, tick})));

describe("the kept lanes and the kept hands are one recording", () => {
    test.each(NAMED_RUNS.map(it => it.name))("%s: every stack a hand put down is on the kept lane, in its tick and at its place, and nothing else of the hand's items", name => {
        for (const it of cells(name)) {
            const drops = it.kept.hands.flatMap(hand => hand.drops), fresh = it.ready.filter(tick => tick.landed !== null);
            expect(fresh.map(tick => tick.tick), it.scenario.name).toEqual(drops.map(([tick]) => tick));
            // a drop's position is the distance to the end of the piece it landed on, a place the distance from the start of the drop line
            for (const [at, [, slot, , position]] of drops.entries()) if (!isEnd(it.approach) && slot === (it.scenario.drop_slot ?? ({back: 0, front: 7} as Record<string, number>)[it.approach] ?? 3)) {
                expect(fresh[at].landed, it.scenario.name).toBe(it.lane.length - position);
            }
        }
    });
});

describe("the landing rule on a lane that the game holds as one line", () => {
    test("at underground ends, bends, side-loaded tiles, on straight lines and backed-up lanes it gives every drop tick and every landing", () => {
        const result = compare(inState(lineCells(STATED), "one"));
        expect(result).toMatchObject({early: 0, late: 0, elsewhere: []});
        expect({ticks: result.ticks, drops: result.drops}).toEqual({ticks: 152_587, drops: 52_680});
    });

    test("streams it was not made from: every drop tick, and every landing but 30 from behind, near the start of the next belt", () => {
        const all = cells("landing-turbo").flatMap(it => it.ready.map(tick => ({it, tick})));
        const result = compare(all);
        expect({cases: cells("landing-turbo").length, ticks: result.ticks, drops: result.drops, early: result.early, late: result.late})
            .toEqual({cases: 227, ticks: 28_069, drops: 12_261, early: 0, late: 0});
        expect(result.elsewhere).toHaveLength(30);
        for (const {it, tick} of all) if (tick.landed !== null && landingOnOneLine(tick.places, it.spot) !== tick.landed) {
            // the stack lands as if the one just over the start of the next belt were not there (the state of the lines is not in this run's log)
            expect(it.approach).toBe("back");
            const own = tick.places.filter(place => place <= it.lane.length);
            expect(tick.landed, it.scenario.name).toBe(landingOnOneLine(own, it.spot));
        }
    });

    test("a stack exactly on the drop spot holds the hand up; a hand never dropped while one stood there", () => {
        let ticks = 0;
        for (const it of lineCells(NAMED_RUNS.map(each => each.name).filter(name => name !== "joins-turbo"))) for (const tick of it.ready) if (tick.places.includes(it.spot)) {
            ticks++;
            expect(tick.landed, `${it.scenario.name} tick ${tick.tick}`).toBeNull();
        }
        expect(ticks).toBe(55_712);
    });

    test.each(["left", "right", "back"] as const)("%s: a lone stack 1/256 behind the spot is no hindrance, on it the hand waits a tick, 1/256 past it the new stack lands behind it", side => {
        const first = (off: number) => cell("landing-turbo", `${side}-east-legendary-stack-lone${off}`).ready.slice(0, 2).map(tick => tick.landed === null ? null : tick.landed - spotOf(side));
        expect(first(-1)).toEqual([32, null]);
        expect(first(0)).toEqual([null, -32]);
        expect(first(1)).toEqual([-63, null]);
    });
});

/** Every hand of the lane-empty cells of an approach during which the drop line kept one state */
function emptyHands(names: string[], approaches: RegExp, state: "one" | "two") {
    const seen: Record<string, number> = {};
    for (const it of lineCells(names)) {
        const {traffic, side_traffic, queue, gate, backlog} = it.scenario;
        if (!approaches.test(it.approach) || traffic || side_traffic || queue || gate || backlog) continue;
        it.kept.hands.forEach((hand, index) => {
            const drops = landings(it, index);
            if (!drops.length) return;
            const end = drops.length === hand.held ? drops.at(-1)!.tick : it.from + it.run.ticks;
            for (let tick = drops[0].tick; tick <= end; tick++) if (lineState(it.lane, it.approach, tick) !== state) return;
            // a hand the end of the log cut off
            if (drops.length < 4 && it.kept.hands.length > 1) return;
            const key = `${offsets(it, index).slice(0, 4).join()} at ${drops.slice(0, 4).map(tick => tick.landed! - it.spot).join()}`;
            seen[key] = (seen[key] ?? 0) + 1;
        });
    }
    return seen;
}

describe("an underground end and its tunnel, held as one line or as two", () => {
    // the first four stacks of a hand on an empty lane: ticks from the first, places from the drop spot, and in how many hands
    const HANDS: Record<string, {one: Record<string, number>; two: Record<string, number>}> = {
        "entrance-(left|right|from-upstream)": {one: {"0,1,2,4 at 32,0,-32,-32": 99}, two: {"0,1,3,5 at 0,0,0,0": 73}},
        "entrance-from-downstream": {one: {"0,1,2,4 at 32,0,-32,-32": 24}, two: {"0,1,2,4 at 32,32,-32,-32": 26}},
        "exit-(left|right|from-upstream)": {one: {"0,1,2,4 at 32,0,-32,-32": 162}, two: {"0,1,3,5 at 32,0,0,0": 32}},
        // the end of the line: it takes three stacks or two
        "exit-from-downstream": {one: {"0,1,2 at 32,0,-32": 6}, two: {"0,1 at 32,0": 4}},
    };
    test.each(Object.keys(HANDS))("%s", approaches => {
        for (const state of ["one", "two"] as const) expect(emptyHands(["age-turbo", "ends-turbo"], new RegExp(`^${approaches}$`), state), state).toEqual(HANDS[approaches][state]);
    });

    test("an exit that ends the line, held as one with its tunnel, takes one stack behind a queue", () => {
        for (const queue of [2, 3, 4]) {
            const it = cell("age-turbo", `exit-from-downstream-east-legendary-stack-queue${queue}-late`);
            expect(it.kept.hands.map(hand => hand.drops.length), `queue ${queue}`).toEqual([1]);
            expect(lineState(it.lane, it.approach, it.from), `queue ${queue}`).toBe("one");
        }
    });

    test("where the lines are two the rule for one does not hold: the game waits in ticks in which that rule drops, never the other way", () => {
        const result = compare(inState(lineCells(["age-turbo", "ends-turbo"]).filter(it => isEnd(it.approach)), "two"));
        expect({early: result.early, late: result.late}).toEqual({early: 0, late: 2_115});
    });

    test("lines at an end where a hand dropped for 5,000 ticks: twelve entrances from beside and from upstream ended apart from their tunnel, twelve exits as one with it", () => {
        const seen: Record<string, number> = {};
        for (const scenario of run("ends-turbo").scenarios.filter(it => it.brief)) {
            const {repeated, lane} = recording("ends-turbo").scenarios[scenario.name];
            // the longest row of like hands is the last one, but for the hand the end of the log cut off
            const {emptied, times} = repeated!.at(-2)!;
            expect(times, scenario.name).toBeGreaterThan(120);
            const key = [scenario.approach.replace(/-(left|right)$/, "-beside"), lineState(lane!, scenario.approach, scenario.ticks!), emptied.slice(0, 4).map(tick => tick - emptied[0]).join()].join(" ");
            seen[key] = (seen[key] ?? 0) + 1;
        }
        expect(seen).toEqual({
            "entrance-beside two 0,1,3,5": 8, "entrance-from-upstream two 0,1,3,5": 4, "entrance-from-downstream two 0,1,2,4": 4,
            "exit-beside one 0,1,2,4": 8, "exit-from-upstream one 0,1,2,4": 4,
        });
    });

    test("on a straight line from behind, a stack just over the start of the next belt counts only while the game holds both belts as one line", () => {
        const seen: Record<string, number> = {};
        for (const it of cells("age-turbo").filter(each => /-border\d-/.test(each.scenario.name))) {
            const [first] = it.ready;
            expect(first.places).toEqual([257]);
            const key = `${lineState(it.lane, it.approach, first.tick)}: ${first.landed}`;
            seen[key] = (seen[key] ?? 0) + 1;
        }
        expect(seen).toEqual({"one: 193": 19, "two: 211": 11});
    });
});

describe("a bend", () => {
    test("the drop spot is the middle of the lane: 53 of the inner lane's 106 and 148 of the outer lane's 295 (1/256 tile)", () => {
        const seen = new Set<string>();
        for (const it of lineCells(["bends-turbo", "lanes-turbo"]).filter(each => each.approach.startsWith("bend"))) {
            const outer = /-(end-front|over|behind)$/.test(it.approach);
            expect([it.lane.length, it.spot], it.scenario.name).toEqual(outer ? [295, 148] : [106, 53]);
            const [first] = it.ready;
            if (first.places.length === 0) { seen.add(it.approach.replace(/^bend-(left|right)-/, "")); expect(first.landed, it.scenario.name).toBe(it.spot + STEP); }
        }
        expect([...seen].sort()).toEqual(["behind", "beside", "end-beside", "end-facing", "end-front", "facing", "over"]);
    });

    test("one line with its neighbours or a line of its own: the first four stacks on an empty inner lane", () => {
        expect(emptyHands(["bends-turbo"], /^bend-(left|right)-(beside|facing)$/, "one")).toEqual({"0,1,2,4 at 32,0,-32,-32": 18});
        expect(emptyHands(["bends-turbo"], /^bend-(left|right)-(beside|facing)$/, "two")).toEqual({"0,1,3,5 at 32,32,32,32": 13});
        const result = compare(inState(cells("bends-turbo").filter(it => isFlowingBend(it.approach)), "two"));
        expect({early: result.early, late: result.late}).toEqual({early: 0, late: 803});
    });

    test("every bend that flows on, built 600 ticks before, was one line with both neighbours from the first try to the end", () => {
        const late = lineCells(["bends-turbo", "lanes-turbo"]).filter(it => isFlowingBend(it.approach) && it.scenario.name.endsWith("-late"));
        expect(late.length).toBe(166);
        for (const it of late) for (let tick = it.ready[0].tick; tick <= it.from + it.run.ticks; tick++) expect(lineState(it.lane, it.approach, tick), it.scenario.name).toBe("one");
    });
});

describe("a straight tile that a belt loads from the side, and the tiles before and after it", () => {
    const beside = cells("bends-turbo").filter(it => it.scenario.side !== undefined && (it.approach === "left" || it.approach === "right"));

    test("the drop spot is that of any straight tile, and an empty lane takes a hand at 0,1,2,4", () => {
        const empty = beside.filter(it => /-empty-by-empty-/.test(it.scenario.name));
        expect(empty.length).toBe(12);
        for (const it of empty) {
            expect(it.ready[0].landed, it.scenario.name).toBe(128 + STEP);
            it.kept.hands.forEach((_, hand) => expect([0, 1, 2, 4].slice(0, offsets(it, hand).length), it.scenario.name).toEqual(offsets(it, hand).slice(0, 4)));
        }
    });

    test("the rule gives every tick and landing there, whatever the state of the lines", () => {
        const result = compare(beside.flatMap(it => it.ready.map(tick => ({it, tick}))));
        expect(result).toMatchObject({early: 0, late: 0, elsewhere: []});
        for (const state of ["one", "two", "part"] as const) expect(inState(beside, state).length, state).toBeGreaterThan(1_000);
    });
});

describe("the other inserter kinds on an occupied lane", () => {
    test("ten arms, each electric kind and each quality twice, met the same streams: the same ticks from their first try and the same places", () => {
        const arms = Object.entries(FIRST_TRIES).flatMap(([kind, qualities]) => Object.keys(qualities).map(quality => `${kind}-${quality}`));
        expect(arms).toHaveLength(10);
        const streams = cells("lanes-turbo").filter(it => /^(left|right|back)-stack-inserter-legendary-/.test(it.scenario.name));
        expect(streams).toHaveLength(26);
        for (const reference of streams) for (const arm of arms) {
            const mine = cell("lanes-turbo", reference.scenario.name.replace("stack-inserter-legendary", arm));
            const drops = (it: Cell) => landings(it, 0).slice(0, 4).map(tick => [tick.tick - it.ready[0].tick, tick.landed]);
            expect(drops(mine), mine.scenario.name).toEqual(drops(reference));
            expect(drops(mine), mine.scenario.name).toHaveLength(4);
        }
    });
});

describe("a lane that stands full up to the drop spot and moves on only when a stack is taken downstream", () => {
    const standing = cells("lanes-turbo").filter(it => it.scenario.backlog !== undefined);
    /** The first take, and where the queue's last stack stands from the drop spot in a tick */
    const firstTake = (it: Cell) => it.lane.taken![0][0];
    const last = (it: Cell, tick: number) => Math.min(...laneByTick(recording("lanes-turbo"), it.scenario.name).get(tick)!.map(stack => stack.place)) - it.spot;
    const named = (approach: string, backlog: number, state: string) => cell("lanes-turbo", `standing-${approach}-stack-inserter-legendary-${backlog}-${state}`);
    const nextDrop = (it: Cell) => { const drop = it.ready.find(tick => tick.landed !== null && tick.tick > firstTake(it)); return drop && drop.tick - firstTake(it); };

    test("nothing is taken: the hand fills the lane up to the spot and then waits for good", () => {
        for (const [backlog, stacks] of [[16, 3], [19, 0], [20, 0]]) expect(named("left", backlog, "none").kept.hands.map(hand => hand.drops.length), `${backlog}`).toEqual([stacks]);
    });

    test("the lane starts in the tick after a stack is taken, however long the queue", () => {
        for (const backlog of [19, 20, 21, 22, 32]) for (const phase of [0, 1]) {
            const it = named("left", backlog, `one${phase}`), lane = laneByTick(recording("lanes-turbo"), it.scenario.name), take = firstTake(it);
            const places = (tick: number) => lane.get(tick)!.filter(stack => !stack.iron).map(stack => stack.place);
            expect(places(take), it.scenario.name).toEqual(places(take - 1));
            for (const place of places(take).filter(each => each <= it.spot + 64)) expect(places(take + 1), it.scenario.name).toContain(place + STEP);
        }
    });

    // where the queue's last stack stands from the spot when the first stack is taken, how many are taken, and the ticks from there to the drop
    test.each([
        ["left", 19, "one0", 0, 1], ["left", 19, "by2", 0, 1], ["right", 19, "one0", 0, 1],
        ["left", 20, "by2", -64, 3], ["left", 20, "by4", -64, 3],
        ["back", 31, "one0", -51, 2], ["front", 4, "one0", -13, 1],
    ] as const)("%s, %i stacks, %s: the last one stands at %i, the hand drops after %i", (approach, backlog, state, place, ticks) => {
        const it = named(approach, backlog, state);
        expect(last(it, firstTake(it))).toBe(place);
        expect(nextDrop(it)).toBe(ticks);
    });

    test("with the last stack 64 behind the spot one take brings it onto the spot and no further: the hand drops after the second", () => {
        for (const approach of ["left", "right"]) {
            const it = named(approach, 20, "one0"), [first, second] = it.lane.taken!.map(([tick]) => tick);
            expect(last(it, first)).toBe(-64);
            expect(last(it, second)).toBe(0);
            expect(nextDrop(it)).toBe(second + 1 - first);
        }
    });

    test("the rule gives every tick and landing on these lanes, for all five kinds and with an inserter as the taker", () => {
        const result = compare(standing.flatMap(it => it.ready.map(tick => ({it, tick}))));
        expect(result).toMatchObject({early: 0, late: 0, elsewhere: []});
        expect(new Set(standing.map(it => it.scenario.inserter)).size).toBe(5);
        expect(standing.filter(it => it.scenario.consumer)).toHaveLength(12);
    });
});

describe("a bend that runs from the side onto another belt right after the drop, or one straight belt later, at belt stack 4 and 1", () => {
    const joins = cells("joins-turbo"), bends = joins.filter(it => it.scenario.onto);
    const isOuter = (it: Cell) => /-(over|behind)$/.test(it.approach);

    test.each([["inner", false, 23, 106, 53], ["outer", true, 18, 295, 148]] as const)("the %s lane has the drop spot of any bend: the first stack on an empty lane lands 32 past it", (_, outer, count, length, spot) => {
        const mine = bends.filter(it => isOuter(it) === outer);
        expect(mine).toHaveLength(count);
        for (const it of mine) expect([it.lane.length, it.spot], it.scenario.name).toEqual([length, spot]);
        const empty = mine.filter(it => it.ready[0].places.length === 0);
        expect(empty.length).toBeGreaterThanOrEqual(8);
        for (const it of empty) expect(it.ready[0].landed, it.scenario.name).toBe(spot + STEP);
    });

    // ticks after the chest is filled: the receiving belt is empty until about 50, and its end shuts at 240
    test.each([
        ["inner", "empty", false, 0, 50, {ticks: 472, drops: 380}], ["inner", "moving with gaps", false, 50, 240, {ticks: 2_254, drops: 1_303}], ["inner", "backed up", false, 240, 9_999, {ticks: 6_426, drops: 839}],
        ["outer", "empty", true, 0, 50, {ticks: 208, drops: 144}], ["outer", "moving with gaps", true, 50, 240, {ticks: 915, drops: 607}], ["outer", "backed up", true, 240, 9_999, {ticks: 3_145, drops: 570}],
    ] as const)("%s lane, receiving belt %s: the rule for one line gives every drop tick and landing", (_lane, _state, outer, from, to, seen) => {
        const ticks = bends.filter(it => isOuter(it) === outer).flatMap(it => it.ready.filter(({tick}) => tick - it.from >= from && tick - it.from < to).map(tick => ({it, tick})));
        const {ticks: all, drops, ...wrong} = compare(ticks);
        expect(wrong).toEqual({early: 0, late: 0, elsewhere: []});
        expect({ticks: all, drops}).toEqual(seen);
    });

    test("the bend was one line with its neighbours in every tick a hand was ready", () => {
        for (const it of bends) for (const {tick} of it.ready) expect(lineState(it.lane, it.approach, tick), it.scenario.name).toBe("one");
    });

    test("a stack 1 to 10 behind the inner lane's spot does not hold the hand up, although the new stack then stands 21 from the end of the line", () => {
        const close = bends.filter(it => !isOuter(it)).flatMap(it => it.ready.filter(({places}) => Math.max(...places.filter(place => place <= it.lane.length)) - it.spot >= -10
            && places.every(place => place < it.spot)).map(tick => tick.landed! - it.spot));
        expect(close).toHaveLength(25);
        expect(new Set(close)).toEqual(new Set([STEP]));
    });

    // the inner lane alone: the end of the outer lane is not in the part of the lane that is kept
    test("when the first stack leaves the bend, the next one moves a full step only from a whole stack behind it; from closer it waits until the first stack is at the end", () => {
        let whole = 0;
        const closer: [first: number, next: number, moved: number][] = [];
        for (const it of bends.filter(each => !isOuter(each) && !each.scenario.onto!.gap)) {
            const paths = it.lane.stacks.map(([, from, start, ...moves]) => {
                const places = new Map([[from, start]]);
                let tick = from, place = start;
                for (let at = 0; at < moves.length; at += 2) for (let n = 0; n < moves[at]; n++) places.set(++tick, place += moves[at + 1]);
                return {last: tick, places};
            });
            const end = it.from + it.scenario.ticks!;
            for (const {last, places} of paths) {
                // places from the end of the line, as the first stack left it: it had less than a step to go
                const first = it.lane.length - places.get(last)!;
                if (first >= STEP || last >= end) continue;
                const behind = paths.filter(path => path.places.has(last) && path.places.has(last + 1)).map(path => [it.lane.length - path.places.get(last)!, it.lane.length - path.places.get(last + 1)!]);
                if (!behind.length) continue;
                const [next, then] = behind.reduce((a, b) => a[0] < b[0] ? a : b);
                if (next - first >= 64) { whole++; expect(next - then, `${it.scenario.name} tick ${last}`).toBe(STEP); }
                else closer.push([first, next, next - then]);
            }
        }
        expect(whole).toBe(1_991);
        expect(closer).toHaveLength(36);
        for (const [first, next, moved] of closer) {
            expect(first).toBe(21);
            // up to the end of the line the next one only closes up to a whole stack behind the first, then it moves the rest of the step
            const closed = Math.min(next, Math.max(next - first, 64));
            expect(moved, `${next} from the end`).toBe(next - closed + STEP - first);
        }
    });
});
