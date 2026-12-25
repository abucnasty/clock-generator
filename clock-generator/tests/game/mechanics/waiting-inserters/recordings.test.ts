import {describe, expect, test} from "vitest";
import {CELLS, DROP, FIRST, GAME, SETTLED, SETUP, type Contest, type WaitingCell} from "./cases";
import {acts, aloneAt, handOf, laneOf, loadRecording, movesOf, outcomeOf, setupFaults, statusOf, voidBy, type WaitingRecording} from "./recording";

/**
 * The retained game of inserters that wait at a belt or a container (waiting.game.test.ts, probe.lua), read offline. Row t is
 * the state before the game's update of tick t. The first take or drop comes in tick 450. See README.md.
 */
const game = loadRecording("waiting"), setup = loadRecording("setup");
const cellOf = (name: string) => CELLS.find(cell => cell.name === name)!;
const contests = CELLS.flatMap(cell => cell.contests.map(contest => ({name: `${cell.name} ${contest.w}`, cell, contest})));

test.each([[SETUP, setup], [GAME, game]])("$name: every line stands still and every inserter waits before the first take or drop", (run, recording) => {
    expect(recording.info.checks).toEqual([]);
    expect(recording.info.game_version).toBe("2.1.24");
    expect([recording.first, recording.last]).toEqual([0, run.end]);
    expect(recording.info.cells.map(cell => cell.name)).toEqual(run.cells.map(cell => cell.name));
    expect(setupFaults(recording, run)).toEqual([]);
});

test("every lane is one line for the first time long before the first take or drop", () => {
    const whole = [setup, game].flatMap(({cells}) => Object.values(cells).flatMap(({joins1, joins2}) => [joins1, joins2].filter(rows => rows !== undefined)
        .map(rows => rows.find(([, joins]) => !String(joins).includes("0"))?.[0] ?? Infinity)));
    expect([whole.length, Math.min(...whole) > 0, Math.max(...whole)]).toEqual([104, true, 176]);
});

/** Who is first, and the tick in which both come to the one item or the one place */
const OUTCOMES: Record<string, ["W" | "V", number]> = {
    "near-s0 W": ["W", 461], "near-s1 W": ["W", 457], "near-s2 W": ["V", 463], "near-after W": ["V", 457],
    "far-s0 W": ["W", 461], "far-mid W": ["V", 465], "pick-part-s0 W": ["W", 461], "pick-part-mid W": ["V", 465],
    "near-moves-first W": ["V", 491], "far-moves-first W": ["V", 489], "taker-upstream W": ["V", 489],
    "two-waiting W1": ["V", 463], "two-waiting W2": ["V", 463], "drop-starts-s0 W": ["W", 484], "drop-starts-mid W": ["V", 488],
    "yellow-before W": ["W", 481], "yellow-mid W": ["V", 465], "stacks-of-4-s0 W": ["W", 461], "stacks-of-4-mid W": ["V", 461],
    "full-s0 W": ["W", 463], "full-s1 W": ["V", 464], "full-s2 W": ["V", 459], "full-s4 W": ["V", 461],
    "drop-part-s0 W": ["W", 463], "drop-part-s4 W": ["V", 461], "other-lane-first W": ["W", 481],
    "car-take W": ["V", 455], "chest-take W": ["W", 455], "car-no-take W": ["W", 455], "chest-other-drop W": ["V", 455],
    "chest-before W": ["W", 455], "chest-after W": ["V", 455], "moving-belt W": ["V", 460],
};

test("every contest has an outcome here", () => expect(contests.map(({name}) => name).sort()).toEqual(Object.keys(OUTCOMES).sort()));

test.each(contests)("$name: both come in one tick, and one of them is first", ({name, cell, contest}) => {
    const [winner, tick] = OUTCOMES[name];
    expect(outcomeOf(game, cell, contest)).toEqual({winner, w: tick, v: tick, met: true});
    expect(contest.meet).toBe(tick);
});

/** The recording with these series of one cell in place of its own */
const changed = (name: string, series: WaitingRecording["cells"][string]): WaitingRecording =>
    ({...game, cells: {...game.cells, [name]: {...game.cells[name], ...series}}});

describe("a contest at a belt says nothing when its lines change", () => {
    test("that is so in one of them: the lane is split between the taker and W", () => {
        const found = contests.flatMap(({name, cell, contest}) => {
            const why = voidBy(game, cell, contest);
            return why === undefined ? [] : [[name, why]];
        });
        expect(found).toEqual([["near-after W", "lane 2 is split in row 449"]]);
    });

    // near-s0: V is set free in tick 450, W has the item in row 458, the contest is in tick 461
    const ONE = "1".repeat(11), cell = cellOf("near-s0"), [contest] = cell.contests;
    test.each<[string, "joins1" | "joins2", [number, string][], string | undefined]>([
        ["a split between X and W before W has the item", "joins2", [[0, ONE], [455, "10111111111"]], "lane 2 is split in row 455"],
        ["a split between X and W after W has the item", "joins2", [[0, ONE], [459, "10111111111"]], undefined],
        ["a split upstream of W", "joins2", [[0, ONE], [455, "11111011111"]], undefined],
        ["a join to the line of W", "joins2", [[0, "11111011111"], [455, ONE]], "lane 2 is joined in row 455"],
        ["a join to the line of W on the other lane", "joins1", [[0, "11111011111"], [455, ONE]], "lane 1 is joined in row 455"],
        ["a join of two lines that W does not stand at", "joins1", [[0, "11110111011"], [455, "11110111111"]], undefined],
        ["a join before V is set free", "joins2", [[0, "11111011111"], [450, ONE]], undefined],
    ])("%s", (_, series, rows, why) => expect(voidBy(changed("near-s0", {[series]: rows}), cell, contest)).toBe(why));
});

test("with the hands of the two exchanged the other one is first", () => {
    const cell = cellOf("near-s2"), {["W.hand"]: w, ["V.hand"]: v} = game.cells["near-s2"];
    const drops = (hand: typeof w) => hand.findIndex(([t]) => t === 464);
    expect([drops(w), drops(v) > 0]).toEqual([-1, true]);
    const recording = changed("near-s2", {"W.hand": [...w, [464, 0]], "V.hand": v.slice(0, drops(v))});
    expect(outcomeOf(recording, cell, cell.contests[0]).winner).toBe("W");
});

/** The first tick from which on something of the lane moves on one of the tiles, or anywhere */
function movesFrom(cell: WaitingCell, lanes: (1 | 2)[], tile?: number): number {
    const on = (lane: 1 | 2) => laneOf(game, cell.name, lane).map(row => tile === undefined ? row : row.filter(({place}) => place >= tile * 256 && place < tile * 256 + 256));
    return Math.min(...lanes.flatMap(lane => movesOf(on(lane)).filter(t => t >= SETTLED)));
}
const tileOf = (cell: WaitingCell, {w, over}: Contest) => {
    const {from, to} = game.info.cells.find(({name}) => name === cell.name)!.arms[w];
    return Number((over === "drop" ? from : to).replace("tile ", ""));
};
/** W is back among the inserters the game updates since tick `woken`: V, set free later, stands in front of it */
const expected = (cell: WaitingCell, {v}: Contest, woken: number) => woken < cell.arms[v].held! ? "V" : "W";
type Rule = (cell: WaitingCell, contest: Contest) => number;
const wrong = (over: Contest["over"], rule: Rule) => contests.filter(({cell, contest}) => cell.belt && !cell.flows && contest.over === over && voidBy(game, cell, contest) === undefined)
    .filter(({name, cell, contest}) => expected(cell, contest, rule(cell, contest)) !== OUTCOMES[name][0]).map(({name}) => name);
const leaves: Rule = (cell, {w, over}) => acts(handOf(game, cell.name, w), over === "drop" ? "takes" : "drops", FIRST)!;

describe("an inserter that waits for an item at a belt that stands still is woken by the first step of either lane", () => {
    const own = (cell: WaitingCell): 1 | 2 => cell.belt!.stacks.find(({item}) => item === "A")?.lane ?? 2;
    test.each<[string, Rule, string[]]>([
        ["the first step of either lane", cell => movesFrom(cell, [1, 2]), []],
        ["it does not sleep", () => 0, ["near-s0 W", "near-s1 W", "far-s0 W", "pick-part-s0 W", "drop-starts-s0 W", "yellow-before W", "stacks-of-4-s0 W"]],
        ["the take or drop itself", () => FIRST, ["near-s1 W"]],
        ["the first step of the lane with the item", cell => movesFrom(cell, [own(cell)]), ["near-moves-first W", "far-moves-first W"]],
        ["a stack that moves on its own tile", (cell, contest) => movesFrom(cell, [1, 2], tileOf(cell, contest)), ["taker-upstream W", "drop-starts-mid W"]],
        ["the item itself", leaves, ["near-s2 W", "far-mid W", "pick-part-mid W", "near-moves-first W", "far-moves-first W", "taker-upstream W",
            "two-waiting W1", "two-waiting W2", "drop-starts-mid W", "yellow-mid W", "stacks-of-4-mid W"]],
    ])("%s: the contests that say otherwise", (_, rule, names) => expect(wrong("drop", rule)).toEqual(names));

    test.each(["pick-part-s0", "pick-part-mid"])("%s: with a part of a hand it works from the row after that step on", name => {
        expect(statusOf(game, name, "W").slice(FIRST, FIRST + 4)).toEqual(["waiting_for_more_items", "waiting_for_more_items", "working", "working"]);
    });
});

describe("an inserter that waits for room on a lane that stands still is woken by the take from that lane", () => {
    const first = (cell: WaitingCell) => cell.name === "other-lane-first" ? acts(handOf(game, cell.name, "Y"), "takes", FIRST)! : FIRST;
    test.each<[string, Rule, string[]]>([
        ["the take from its lane", first, []],
        ["it does not sleep", () => 0, ["full-s0 W", "drop-part-s0 W", "other-lane-first W"]],
        ["the first step of its lane", cell => movesFrom(cell, [cell.name.startsWith("drop-part") ? 2 : 1]), ["full-s1 W"]],
        ["the first step of either lane, and it stays on the update list", cell => movesFrom(cell, [1, 2]), ["full-s1 W", "other-lane-first W"]],
        ["room under its hand", leaves, ["full-s1 W", "full-s2 W", "full-s4 W", "drop-part-s4 W"]],
    ])("%s: the contests that say otherwise", (_, rule, names) => expect(wrong("pickup", rule)).toEqual(names));

    test.each(["full-s0", "full-s1", "full-s2", "full-s4", "drop-part-s0", "drop-part-s4", "other-lane-first"])("%s: it is not shown as working before it drops", name => {
        const cell = cellOf(name);
        expect([...new Set(statusOf(game, name, "W").slice(FIRST, leaves(cell, cell.contests[0]) + 1))]).toEqual(["waiting_for_space_in_destination"]);
    });
});

describe("who is woken by a take that brings no room, and by a drop that brings no item it wants", () => {
    const ITEMS = "waiting_for_more_items", ROOM = "waiting_for_space_in_destination", ON = "working";
    // [the one that waits for items, the one that waits for room]
    test.each([
        ["steel-chest", [ITEMS, ON], [ON, ROOM]],
        ["cargo-wagon", [ITEMS, ON], [ON, ROOM]],
        ["car", [ON, ON], [ON, ON]],
        ["tank", [ON, ON], [ON, ON]],
    ])("%s", (container, take, drop) => {
        const name = `states-${container}`, row = (t: number) => ["WA", "WR"].map(id => statusOf(game, name, id)[t]);
        expect(acts(handOf(game, name, "X"), "takes", SETTLED)).toBe(FIRST);
        expect(acts(handOf(game, name, "L"), "drops", SETTLED)).toBe(DROP);
        expect([row(FIRST), row(FIRST + 1), row(FIRST + 2)]).toEqual([[ITEMS, ROOM], take, [ITEMS, ROOM]]);
        expect([row(DROP), row(DROP + 1), row(DROP + 2)]).toEqual([[ITEMS, ROOM], drop, [ITEMS, ROOM]]);
        expect(["WA", "WR"].map(id => new Set(handOf(game, name, id).slice(FIRST)).size)).toEqual([1, 1]);
    });
});

/** The run without rivals was played before the times of the game were set: in these cells A comes 3 ticks earlier, or the queue has another length and W another quality */
const OTHER_BUILD: Record<string, number> = {"drop-starts-s0": 481, "drop-starts-mid": 485, "full-s0": 462, "full-s1": 463, "full-s2": 464, "full-s4": 466,
    "drop-part-s0": 462, "drop-part-s4": 466, "other-lane-first": 480};
test.each(contests)("$name: alone it comes in the same tick, where the run without rivals has the same build", ({cell, contest}) => {
    expect(aloneAt(setup, cell, contest)).toBe(OTHER_BUILD[cell.name] ?? contest.meet);
});
