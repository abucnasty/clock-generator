import {describe, expect, test} from "vitest";
import {movedLane} from "../../../../src/entities/belt/join/close-stacks";
import {Approach, DropCase, DropRun, FIRST_TRIES, keptScenarios, NAMED_RUNS, STEP} from "./cases";
import {landingOnOneLine, laneByTick, lineState, movedAtEnd, readyTicks, ReadyTick, spotOf} from "./lane";
import {KeptLane, loadRecording, TrimmedRecording, TrimmedScenario} from "./recording";

/**
 * What the game did in the runs that keep the lane, read offline (lane.ts): the rule by which a stack lands on a lane that the game holds as one
 * line, and what differs where it holds the drop line apart from its neighbours. All of it is the turbo belt at belt stack size 1. The
 * simulator is not asked here: it uses the rule for one line except at an underground entrance with a tunnel of two tiles or
 * more. See README.md.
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
        for (const it of lineCells(NAMED_RUNS.map(each => each.name).filter(name => name !== "joins-turbo" && name !== "close-turbo"))) for (const tick of it.ready) if (tick.places.includes(it.spot)) {
            ticks++;
            expect(tick.landed, `${it.scenario.name} tick ${tick.tick}`).toBeNull();
        }
        expect(ticks).toBe(68_832);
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

describe("where a lane is split at an underground entrance, by the length of the tunnel and with a second inserter upstream", () => {
    // the boundaries of the lane by what lies on either side, counted from the drop line
    const BOUNDARIES: Record<number, string> = {[-2]: "between the second and the first belt before the entrance", [0]: "entrance | tunnel", [1]: "tunnel | exit", [2]: "exit | belt", [3]: "behind the first belt after the exit"};
    /** The boundaries at which the lane is split when the log ends */
    const splits = (it: Cell) => [...it.lane.joins!.at(-1)![1]].flatMap((digit, index) => digit === "0" ? [BOUNDARIES[index - it.lane.before!] ?? `boundary ${index}`] : []);
    /** The hands of four stacks that met no other hand's stack within half a tile of the drop spot, while the lanes kept their last state or, with `before`, the joined one */
    const hands = (it: Cell, before = false) => {
        const split = it.lane.joins!.at(-1)![0], rows = laneByTick(recording("tunnels-turbo"), it.scenario.name), seen = new Set<string>();
        let count = 0;
        it.kept.hands.forEach((hand, index) => {
            const ticks = offsets(it, index), first = hand.drops[0]?.[0], last = hand.drops.at(-1)?.[0];
            if (ticks.length < 4 || first === undefined || last === undefined || (before ? last >= split : first < split)) return;
            for (let tick = first; tick <= last; tick++) if (rows.get(tick)?.some(stack => !stack.iron)) return;
            seen.add(ticks.slice(0, 4).join());
            count++;
        });
        return {seen: [...seen], count};
    };
    const named = (tunnel: number, state: string) => cells("tunnels-turbo").filter(it => it.scenario.name.includes(`-tunnel${tunnel}-${state}`));

    test("every lane was one line when the first hand came, took it at 0,1,2,4, and was split 71 to 577 ticks after the first drop", () => {
        const unseen: string[] = [];
        const after = cells("tunnels-turbo").map(it => {
            const [[, joined], [split]] = it.lane.joins!.slice(-2);
            expect(joined, it.scenario.name).toMatch(/^1+$/);
            const {seen, count} = hands(it, true);
            if (count) expect(seen, it.scenario.name).toEqual(["0,1,2,4"]); else unseen.push(it.scenario.name);
            return split - it.kept.hands[0].drops[0][0];
        });
        // this lane was split at tick 716, and each hand before that met a stack of the second inserter
        expect(unseen).toEqual(["entrance-left-east-legendary-stack-tunnel1-second3"]);
        expect([after.length, Math.min(...after), Math.max(...after)]).toEqual([28, 71, 577]);
    });

    test.each([
        [0, "behind the first belt after the exit", "0,1,2,4"],
        [1, "exit | belt", "0,1,2,4"],
        [2, "entrance | tunnel", "0,1,3,5"],
        [3, "entrance | tunnel", "0,1,3,5"],
        [4, "entrance | tunnel", "0,1,3,5"],
    ])("a tunnel of %i, one inserter, from either side and from upstream: split at %s, hands at %s", (tunnel, place, ticks) => {
        const list = named(tunnel, "alone");
        expect(list.map(it => it.approach)).toEqual(["entrance-left", "entrance-right", "entrance-from-upstream", "entrance-from-upstream"]);
        for (const it of list) {
            expect(splits(it), it.scenario.name).toEqual([place]);
            expect(hands(it).seen, it.scenario.name).toEqual([ticks]);
        }
    });

    test.each([
        [1, ["tunnel | exit"], "0,1,2,4"],
        [2, ["entrance | tunnel"], "0,1,3,5"],
        [3, ["entrance | tunnel"], "0,1,3,5"],
        [4, ["between the second and the first belt before the entrance", "exit | belt"], "0,1,2,4"],
    ])("a tunnel of 1 and a second inserter on belt %i before the entrance: split at %j, hands at the entrance at %s", (before, places, ticks) => {
        const list = named(1, `second${before}`);
        expect(list.map(it => it.approach)).toEqual(["entrance-left", "entrance-right"]);
        for (const it of list) {
            expect(it.scenario.second!.slot).toBe(-before);
            expect(splits(it), it.scenario.name).toEqual(places);
            expect(hands(it).seen, it.scenario.name).toEqual([ticks]);
        }
    });

    test("while the entrance and its tunnel are one line, the rule for one line gives every drop tick and landing, also with the second inserter's stacks on the lane", () => {
        const result = compare(inState(cells("tunnels-turbo"), "one"));
        expect(result).toMatchObject({early: 0, late: 0, elsewhere: []});
        expect({ticks: result.ticks, drops: result.drops}).toEqual({ticks: 16_761, drops: 8_823});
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

describe("stacks closer than a stack's room, on the inner lane of a bend that runs from the side onto another belt and on a straight line that stops and starts", () => {
    const close = cells("close-turbo"), bends = close.filter(it => it.scenario.onto && !it.scenario.onto.gap), straight = close.filter(it => it.approach === "front");
    const spot = 53;
    /** The kept stacks of a bend's lane by tick, as distances from its end, nearest first, each with its number */
    const fromEnd = (it: Cell) => {
        const rows = new Map<number, [number, number][]>();
        it.lane.stacks.forEach(([, first, start, ...moves], id) => {
            let tick = first, place = start;
            const put = () => { const row = rows.get(tick) ?? []; row.push([it.lane.length - place, id]); rows.set(tick, row); };
            put();
            for (let at = 0; at < moves.length; at += 2) for (let n = 0; n < moves[at]!; n++) { tick++; place += moves[at + 1]!; put(); }
        });
        for (const row of rows.values()) row.sort((a, b) => a[0] - b[0]);
        return rows;
    };

    test("the rule for one line gives every drop tick and landing at belt stack 4, 3 and 2, but for the first drop beside a receiving belt that is still empty", () => {
        const all = close.flatMap(it => it.ready.map(tick => ({it, tick})));
        const {early, elsewhere, late, ...seen} = compare(all);
        expect({early, elsewhere, late}).toEqual({early: 0, elsewhere: [], late: 4});
        expect(seen).toEqual({ticks: 9_421, drops: 2_534});
        const waited = all.filter(({it, tick}) => tick.landed === null && landingOnOneLine(tick.places, it.spot) !== null);
        expect(waited.map(({it, tick}) => [tick.tick - it.from, it.spot - tick.places.filter(place => place < it.spot).reduce((a, b) => Math.max(a, b))])).toEqual([[5, 1], [5, 4], [5, 7], [5, 10]]);
        // no stack was on the receiving belt yet: no script puts any there, and these are the first ones of their lanes
        for (const {it} of waited) expect(it.scenario.onto!.puts).toBeUndefined();
    });

    test("a stack 1 to 31 behind the inner lane's spot and none ahead: the hand drops, and the new stack stands 21 from the end", () => {
        const seen: Record<number, number> = {};
        for (const it of bends) for (const tick of it.ready) {
            const next = it.spot - Math.max(...tick.places.filter(place => place <= it.lane.length));
            if (tick.landed === null || next < 1 || next >= STEP || tick.places.some(place => place >= it.spot && place <= it.lane.length)) continue;
            expect(it.lane.length - tick.landed, `${it.scenario.name} tick ${tick.tick}`).toBe(spot - STEP);
            seen[next] = (seen[next] ?? 0) + 1;
        }
        const count = (from: number, to: number) => Object.entries(seen).reduce((sum, [next, times]) => Number(next) >= from && Number(next) <= to ? sum + times : sum, 0);
        expect({close: count(1, 10), farther: count(11, 31)}).toEqual({close: 23, farther: 48});
    });

    test("the first stack leaves 0 to 31 from the end: the next one, 33 to 63 behind it, keeps its room behind it up to there and then moves the rest of the step", () => {
        const first: Record<number, number> = {};
        let three = 0;
        for (const it of bends) {
            const rows = fromEnd(it), last = it.from + it.scenario.ticks!;
            for (const [tick, row] of rows) {
                const after = new Map((rows.get(tick + 1) ?? []).map(([at, id]) => [id, at]));
                if (tick >= last || row.length < 2 || row[0]![0] >= STEP || after.has(row[0]![1]) || row[1]![0] - row[0]![0] >= 64) continue;
                first[row[0]![0]] = (first[row[0]![0]] ?? 0) + 1;
                if (row.length > 2 && row[2]![0] - row[1]![0] < 64) three++;
                expect(row.slice(1).map(([, id]) => after.get(id)), `${it.scenario.name} tick ${tick}: ${row.map(([at]) => at).join()}`).toEqual(movedAtEnd(row.map(([at]) => at), false));
                expect(row.slice(1).map(([, id]) => after.get(id)), `the join model, ${it.scenario.name} tick ${tick}`).toEqual(movedLane(row.map(([at]) => at), "leaves", []));
            }
        }
        expect(Object.keys(first)).toHaveLength(STEP);
        expect({all: Object.values(first).reduce((a, b) => a + b), three}).toEqual({all: 376, three: 140});
    });

    test("the receiving belt refuses the first stack: the next ones go back to a whole stack behind it, 32 at most in all, unless nothing on the lane can move", () => {
        // the join model is not held against these rows: they lack the stacks further than half a tile from the drop spot, whose gaps decide how far the near ones go back
        let back = 0, stayed = 0;
        for (const it of bends) {
            const rows = fromEnd(it);
            for (const [tick, row] of rows) {
                const after = new Map((rows.get(tick + 1) ?? []).map(([at, id]) => [id, at])), gaps = row.map(([at]) => at);
                // a stack put down in the tick after is not among those that moved
                if (row.length < 2 || gaps[0]! === 0 || gaps[0]! >= STEP || !after.has(row[0]![1]) || row[1]![0] - row[0]![0] >= 64) continue;
                const got = row.map(([, id]) => after.get(id)), rule = movedAtEnd(gaps, true);
                if (JSON.stringify(got) !== JSON.stringify(rule)) {
                    stayed++;
                    expect(gaps.every((at, index) => index === 0 || at - gaps[index - 1]! <= 64), `${it.scenario.name} tick ${tick}: ${gaps.join()} to ${got.join()}, by the rule ${rule.join()}`).toBe(true);
                } else if (got.some((at, index) => at! > gaps[index]!)) back++;
            }
        }
        expect({back, stayed}).toEqual({back: 39, stayed: 1});
    });

    test("a straight line that stops: a stack goes back until it is a whole stack behind the next one, or the gap has grown by 32", () => {
        let back = 0;
        for (const it of straight) {
            const rows = fromEnd(it);
            for (const [tick, row] of rows) {
                const after = new Map((rows.get(tick + 1) ?? []).map(([at, id]) => [id, at]));
                row.forEach(([at, id], index) => {
                    const then = after.get(id);
                    if (then === undefined || then <= at) return;
                    back++;
                    const gap = then - after.get(row[index - 1]![1])!;
                    expect(gap === 64 || gap === at - row[index - 1]![0] + STEP, `${it.scenario.name} tick ${tick}`).toBe(true);
                });
            }
        }
        expect(back).toBe(8);
    });

    test("the same stream on lines 600 ticks older gives the same hands", () => {
        const old = cell("joins-turbo", "front-line-stops-2"), older = cell("close-turbo", "front-line-stops-old-line"), by = older.from - old.from;
        const later = old.kept.hands.map(hand => ({...hand, pickup: hand.pickup + by, drops: hand.drops.map(([tick, ...rest]) => [tick + by, ...rest])}));
        expect(older.kept.hands).toEqual(later);
    });
});

describe("where and when the game splits a lane that takes drops or a side load", () => {
    const LOGGED = [...STATED, "joins-turbo", "close-turbo"];
    /** Belts after the drop tile's belt at which a state of the lines is split, counted from the drop tile: 0 is right behind it, 2 behind the second belt after it */
    const splitsAt = ({before}: KeptLane, joins: string) => [...joins].flatMap((joined, at) => joined === "0" ? [at - before!] : []);
    const beltsAfter = ({before, joins}: KeptLane) => joins![0][1].length - before!;
    const isLoaded = ({side, side_traffic, lane}: DropCase) => side_traffic !== undefined && (side === "both" || side === (lane === 1 ? "left" : "right"));
    const slotOf = ({approach, drop_slot}: DropCase) => approach === "back" ? 0 : drop_slot ?? 3;
    /** The place the timing page names for a scenario, with the words it has for it */
    function placeOf(scenario: DropCase): [string, number] {
        if (isLoaded(scenario)) {
            const tile = (scenario.side_slot ?? 3) - slotOf(scenario);
            return [tile === 0 ? "side load and drop on one tile" : tile < 0 ? "side load just before the drop tile" : "side load just after the drop tile", tile + 1];
        }
        if (scenario.approach.startsWith("entrance")) return ["entrance", 0];
        return /^bend-.*-over$/.test(scenario.approach) ? ["drop, then a turn's inner lane", 3] : ["drop", 2];
    }
    const lanes = LOGGED.flatMap(name => keptScenarios(run(name)).map(scenario => ({name, scenario, kept: recording(name).scenarios[scenario.name]})))
        // an entrance is measured with a tunnel of two tiles, the default of cases.ts
        .filter(({scenario}) => !scenario.approach.startsWith("entrance") || (scenario.tunnel ?? 2) === 2);

    test("every split is at the place that the timing page names", () => {
        const seen: Record<string, number> = {};
        for (const {name, scenario, kept} of lanes) {
            const last = kept.lane!.joins!.filter(([, joins]) => joins.includes("0") && joins.includes("1")).at(-1);
            if (!last) continue;
            const [words, place] = placeOf(scenario);
            expect(splitsAt(kept.lane!, last[1]), `${name} ${scenario.name}`).toEqual([place]);
            seen[words] = (seen[words] ?? 0) + 1;
        }
        expect(seen).toEqual({
            "drop": 681, "drop, then a turn's inner lane": 22, "entrance": 246,
            "side load and drop on one tile": 114, "side load just before the drop tile": 33, "side load just after the drop tile": 33,
        });
    });

    test("with one belt or none after the drop tile no lane was split; one belt was there in 5 lanes", () => {
        const short = lanes.filter(({kept}) => kept.hands.some(hand => hand.drops.length) && beltsAfter(kept.lane!) < 2);
        let joined_lanes = 0;
        for (const {scenario, kept} of short) {
            const states = kept.lane!.joins!.map(([, joins]) => joins), joined = states.findIndex(joins => !joins.includes("0"));
            for (const joins of states) expect(new Set(joins).size, scenario.name).toBe(1);
            // a lane that is one line stays one: with a single joint the check above cannot tell a split from a new belt
            if (joined < 0) continue;
            joined_lanes++;
            expect(states.slice(joined).join(""), scenario.name).not.toContain("0");
        }
        expect(joined_lanes).toBe(156);
        expect(short.filter(({kept}) => beltsAfter(kept.lane!) === 1).map(({name}) => name)).toEqual([...Array<string>(4).fill("joins-turbo"), "close-turbo"]);
        // the probe logs every lane's lines until the longest scenario of the run ends, the hands only for their own scenario's ticks
        const watched = lineCells(["joins-turbo", "close-turbo"]).filter(({kept, lane}) => kept.hands.length && beltsAfter(lane) === 1)
            .map(it => Math.max(...it.run.scenarios.map(({go, ticks}) => (go ?? it.run.go) + (ticks ?? it.run.ticks))) - it.ready[0].tick);
        expect(watched).toEqual([1_195, 1_195, 1_190, 1_190, 545]);
    });

    test("a joined lane without a side load was split 1 to 595 ticks after the hand was first ready, in 9 cells before its first drop", () => {
        const from_ready: number[] = [], from_drop: number[] = [];
        for (const it of lineCells(LOGGED)) {
            const joins = it.lane.joins!, split = joins.findIndex(([, now], at) => now.includes("0") && at > 0 && !joins[at - 1][1].includes("0"));
            if (split < 0 || isLoaded(it.scenario)) continue;
            from_ready.push(joins[split][0] - it.ready[0].tick);
            from_drop.push(joins[split][0] - it.ready.find(tick => tick.landed !== null)!.tick);
        }
        expect([from_ready.length, Math.min(...from_ready), Math.max(...from_ready)]).toEqual([600, 1, 595]);
        expect([from_drop.filter(ticks => ticks < 0).length, Math.min(...from_drop), Math.max(...from_drop)]).toEqual([9, -61, 595]);
    });

    // the 33 cells and the 3,002 ticks after the last drop are held by ../splitter/cut-places.test.ts
    test("the split stays while drops go on", () => {
        for (const {scenario, kept} of lanes) {
            const joins = kept.lane!.joins!, drops = kept.hands.flatMap(hand => hand.drops.map(([tick]) => tick));
            const end = joins.findIndex(([, now], at) => !now.includes("0") && joins.slice(0, at).some(([, earlier]) => earlier.includes("0") && earlier.includes("1")));
            if (scenario.brief) {
                // hands go on for 5,000 ticks and the lines do not change after the split
                expect(splitsAt(kept.lane!, joins.at(-1)![1]), scenario.name).toEqual([placeOf(scenario)[1]]);
                expect(joins.at(-1)![0], scenario.name).toBeLessThanOrEqual(602);
                expect(kept.repeated!.at(-1)!.pickup, scenario.name).toBeGreaterThan(5_000);
            }
            if (end >= 0) expect(joins[end][0], scenario.name).toBeGreaterThan(drops.at(-1)!);
        }
        expect(lanes.filter(({scenario}) => scenario.brief).length).toBe(46);
    });
});
