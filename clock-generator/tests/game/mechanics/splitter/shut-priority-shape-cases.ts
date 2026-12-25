import { STEP, STRAIGHT_LINE_LENGTH } from "../../../../src/entities/belt/join/join-rules";
import type { Stream } from "../belt-join/cases";
import { OTHER, Side, SplitterCopy } from "./cases";
import type { MeasuredCut } from "./reference";
import { FILL, numbers } from "./shut-priority-cases";
import { Feed, Way, wayShape, WayShape } from "./shut-priority-shapes";

/**
 * Copies of a splitter whose output with the priority is shut from the build, with a turn, an underground belt or a side belt
 * before it, or with both inputs fed. Which stacks before the splitter hold a front stack back, and does a stack on the other
 * input let it go? See README.md.
 *
 * As in shut-priority-cases.ts, a full stream first fills the shut output. Then come groups of stacks. A stack's place is its
 * way to the end of the splitter's input line, in 1/256 tile, as if no stack ever stood.
 */

const TICKS_LOGGED = 1200;

/** Where a stack comes from: the fed input's own belts, its side belt, or the other input */
type From = "own" | "side" | "other";
/** The front stack's place in the last step before the splitter (0 to 31), then each stack behind it: how far behind the front stack, and from where */
type Group = [phase: number, ...behind: (number | [number, From])[]];

interface Lane { feeds: Partial<Record<From, Feed>> & { own: Feed }; groups: Group[]; apart?: number[] }

/** A lane's streams, one stack a stream. The next group starts further back than the longest way, so that the one before it is gone or stands */
function laneStreams({ feeds, groups, apart = [] }: Lane): Stream[] {
    const longest = Math.max(...Object.values(feeds).map(feed => feed.way));
    let place = longest - 1 + STEP * (FILL.first + FILL.every * (FILL.count - 1));
    const streams: Stream[] = [{ line: feeds.own.line, ...FILL }];
    for (const [i, [phase, ...behind]] of groups.entries()) {
        place += apart[i] ?? longest + 2 * STEP;
        place += (((phase - place) % STEP) + STEP) % STEP;
        const stacks = [[0, "own"] as const, ...behind.map(b => (typeof b === "number" ? [b, "own"] as const : b))];
        const start = place;
        for (const [distance, from] of stacks) {
            const { line, way } = feeds[from]!, at = start + distance;
            const first = Math.ceil((at - way + 1) / STEP);
            if (first + longest / STEP + 5 > TICKS_LOGGED) throw new Error(`group ${i} on ${line} comes onto the belt in tick ${first}: too late to see it leave`);
            streams.push({ line, first, every: 1, count: 1, spot: at - STEP * first - way + STRAIGHT_LINE_LENGTH });
            place = Math.max(place, at);
        }
    }
    return streams;
}

/** The groups that still leave the splitter before the last tick */
function thatFit(lane: Lane): Stream[] {
    for (let count = lane.groups.length; ; count--) {
        try {
            return laneStreams({ ...lane, groups: lane.groups.slice(0, count) });
        } catch (error) {
            if (count === 1) throw error;
        }
    }
}

const copyOf = (name: string, about: string, shape: WayShape, priority: [Side, Side], lanes: Lane[]): SplitterCopy => ({
    name, about, entities: shape.entities, layout: shape.layout, streams: lanes.flatMap(thatFit),
    ends: [{ t: 0, action: "block", chests: [shape.chests[priority[1]]] }], priority, ticks: TICKS_LOGGED,
});

const STRAIGHT: Way = Array<"belt">(8).fill("belt");
const four = Array<"belt">(4).fill("belt"), three = Array<"belt">(3).fill("belt");
const WAYS: Record<"turn" | "underground" | "side-belt", Record<Side, Way>> = {
    turn: { left: [...four, "turn-left", ...three], right: [...four, "turn-right", ...three] },
    underground: { left: ["belt", "underground-3", "belt", "belt"], right: ["belt", "underground-3", "belt", "belt"] },
    "side-belt": { left: [...four, "belt-with-side-belt", ...three], right: [...four, "belt-with-side-belt", ...three] },
};
/** The way to the left input of the splitter in the sample automation-240: three right turns, an underground belt and a left turn */
const SAMPLE_WAY: Way = ["belt", "belt", "turn-right", "belt", "belt", "turn-right", "underground-6", "turn-right", "turn-left"];

/**
 * Groups for the turn and the underground belt. A next stack 1000 or 1100 behind stands on the turn or behind it, one from 720 on
 * at the exit or behind it. The two stacks of [0, 80] go close together only when nothing further back counts.
 */
const CHOSEN: Record<"turn" | "underground", Group[][]> = {
    turn: [[[0, 1000], [0], [0, 80, 1400], [4, 1200], [0, 70, 1030], [0, 500]], [[0, 1200], [9], [0, 80, 1100], [0, 1900], [0, 88, 2000], [0]]],
    underground: [[[0, 760], [0], [0, 80, 1400], [4, 1700], [0, 70, 1900], [0]], [[0, 1200], [9], [0, 80, 790], [0, 1890], [0, 88, 2100], [0, 2050]]],
};
/** The lane of the side belt: stacks still on it when the front stack is at the splitter, and stacks that came from it; then the lane beside it, own stacks alone */
const CHOSEN_SIDE: Group[][] = [
    [[0, [1300, "side"]], [0, [500, "side"]], [0, 80, [1400, "side"]], [0], [0, 1100], [0, 80, [900, "side"]], [0, 1900]],
    [[0, 1100], [0], [0, 80, 1500], [4, 1000], [0, 1700], [0, 70, 1210]],
];

type Of = (next: () => number) => Group;
const whole = (next: () => number, from: number, to: number) => from + Math.floor(next() * (to - from + 1));
/** One to four stacks: close to each other, some way apart, or `far` apart */
const drawnGroup = (far: [number, number], side: boolean): Of => next => {
    let at = 0;
    const behind = Array.from({ length: whole(next, 0, 3) }, (): number | [number, From] => {
        const kind = next();
        at += kind < 0.45 ? whole(next, 64, 84) : kind < 0.55 ? whole(next, 85, 400) : whole(next, ...far);
        return side && next() < 0.5 ? [at, "side"] : at;
    });
    return [whole(next, 0, 31), ...behind];
};
/** The fed input's front stack with a next one some way behind, and one to three stacks on the other input around it */
const drawnFedBoth: Of = next => {
    const own = Array.from({ length: whole(next, 0, 2) }, () => whole(next, 64, 420)).map((_, i, all) => all.slice(0, i + 1).reduce((sum, x) => sum + x, 0));
    let at = whole(next, 0, 260);
    const other = Array.from({ length: whole(next, 1, 3) }, (_, i): [number, From] => [(at += i === 0 ? 0 : whole(next, 64, 300)), "other"]);
    return [whole(next, 0, 31), ...own, ...other];
};
/** How far behind a stack of a drawn group may be, in the two copies of an input. The second underground copy has stacks before its entrance */
const FAR: Record<"turn" | "underground", [number, number][]> = { turn: [[800, 1900], [800, 1900]], underground: [[560, 1800], [1600, 2100]] };
const drawn = (seed: number, of: Of): Group[] => {
    const next = numbers(seed);
    return Array.from({ length: 14 }, () => of(next));
};

/** Which input and output have the priority, in the copies of an input: it is fed with the priority, or without */
const PRIORITY: Record<Side, [Side, Side][]> = { left: [["left", "right"], ["right", "left"]], right: [["left", "right"], ["right", "left"]] };

const chosen: SplitterCopy[] = [], held_out: SplitterCopy[] = [];
for (const [s, side] of (["left", "right"] as const).entries()) {
    for (const [k, kind] of (["turn", "underground"] as const).entries()) {
        const make = (name: string, about: string, priority: [Side, Side], groups: Group[][]) => {
            const shape = wayShape(WAYS[kind], priority);
            return copyOf(`${kind}-${side}-input-${name}`, `${kind} before the ${side} input: ${about}`, shape, priority,
                groups.map((own, lane) => ({ feeds: { own: shape.feeds[side][lane] }, groups: own })));
        };
        chosen.push(make("chosen", "stacks on both sides of it", PRIORITY[side][0], CHOSEN[kind]));
        for (const n of [1, 2]) held_out.push(make(`drawn-${n}`, "groups drawn from a seed", PRIORITY[side][n - 1],
            [1, 2].map(lane => drawn(10000 + 1000 * k + 100 * s + 10 * n + lane, drawnGroup(FAR[kind][n - 1], false)))));
    }
    // the lane that the side belt goes onto: the left input's lane 1, the right input's lane 2
    const sideBeltCopy = (name: string, about: string, priority: [Side, Side], from: "downstream" | "upstream", [onto, beside]: Group[][]) => {
        const shape = wayShape(WAYS["side-belt"], priority), lane = side === "left" ? 0 : 1;
        return copyOf(`side-belt-${side}-input-${name}`, `a side belt before the ${side} input, its ${from} lane fed: ${about}`, shape, priority, [
            { feeds: { own: shape.feeds[side][lane], side: shape.side_feeds[side]![from] }, groups: onto }, { feeds: { own: shape.feeds[side][1 - lane] }, groups: beside }]);
    };
    chosen.push(sideBeltCopy("chosen", "stacks on it and past it", PRIORITY[side][1], s === 0 ? "downstream" : "upstream", CHOSEN_SIDE));
    for (const n of [1, 2]) held_out.push(sideBeltCopy(`drawn-${n}`, "groups drawn from a seed", PRIORITY[side][n - 1], n === 1 ? "upstream" : "downstream",
        [drawn(13001 + 100 * s + 10 * n, drawnGroup([800, 1700], true)), drawn(13002 + 100 * s + 10 * n, drawnGroup([800, 1900], false))]));
}

/**
 * Both inputs fed. The front stack of the fed input waits for a next one far behind; a lone stack on the other input comes
 * `behind` it: 95 or 96 at some tick, 32 or 33, on its way together with it, or beside a stack that has already gone.
 */
const FED_BOTH: Group[][] = [
    [159, 160, 161, 222, 224, 225, 95, 96, 300].map((d): Group => [0, 600, [d, "other"]]),
    [33, 32, 0, 1, 64, 128, 352, 353, 400].map((d, i): Group => (i % 3 === 2 ? [7, 300, [d, "other"], [d + 200, "other"]] : [0, 84, 700, [d, "other"]])),
];
const fedBoth = (name: string, about: string, ways: Record<Side, Way>, priority: [Side, Side], fed: Side, groups: Group[][]): SplitterCopy => {
    const shape = wayShape(ways, priority);
    return copyOf(name, about, shape, priority, groups.map((own, lane) => ({ feeds: { own: shape.feeds[fed][lane], other: shape.feeds[OTHER[fed]][lane] }, groups: own })));
};
for (const [i, priority] of ([["left", "right"], ["right", "left"]] as [Side, Side][]).entries()) {
    const [first] = priority;
    // the shut output is filled from the fed input: by the input with the priority or by the other one
    chosen.push(fedBoth(`both-inputs-${priority.join("-")}-chosen`, "lone stacks on the other input at chosen distances", { left: STRAIGHT, right: STRAIGHT }, priority,
        i === 0 ? first : OTHER[first], FED_BOTH));
    for (const n of [1, 2]) held_out.push(fedBoth(`both-inputs-${priority.join("-")}-drawn-${n}`, "both inputs drawn from a seed", { left: STRAIGHT, right: STRAIGHT }, priority,
        n === 1 ? first : OTHER[first], [1, 2].map(lane => drawn(14000 + 100 * i + 10 * n + lane, drawnFedBoth))));
}
/** The two parts together as in the sample: its turns and underground belt before the left input, which has no priority, alone and with the right input fed */
const sample = { left: SAMPLE_WAY, right: STRAIGHT };
held_out.push(...[false, true].map(both => fedBoth(`sample-way-${both ? "both-inputs" : "alone"}-drawn`, "the way to the left input of automation-240, groups drawn from a seed", sample,
    ["right", "right"], "left", [1, 2].map(lane => drawn(15000 + (both ? 10 : 0) + lane, both ? drawnFedBoth : drawnGroup([400, 1900], false))))));

/** The copies that may choose a rule, and the held-out ones: they judge a rule and never help to find one */
export const SHAPE_COPIES = chosen;
export const SHAPE_COPIES_HELD_OUT = held_out;

/**
 * From which tick and which place on stacks do not count any more on the lane that the side belt goes onto, read from the
 * recordings. With it the rule gives every row of the copies with a side belt. See README.md.
 */
export const SIDE_BELT_CUTS: Record<string, MeasuredCut[]> = {
    "side-belt-left-input-chosen": [{ line: "8,3/1", at: 691, from: 865, to: 995 }],
    "side-belt-left-input-drawn-1": [{ line: "8,3/1", at: 691, from: 445, to: 549 }],
    "side-belt-left-input-drawn-2": [{ line: "8,3/1", at: 691, from: 964, to: 1035 }],
    "side-belt-right-input-chosen": [{ line: "8,3/4", at: 691, from: 659, to: 764 }],
    "side-belt-right-input-drawn-1": [{ line: "8,3/4", at: 691, from: 779, to: 851 }],
    "side-belt-right-input-drawn-2": [{ line: "8,3/4", at: 691, from: 310, to: 340 }],
};

const KEPT = [
    "turn-left-input-chosen", "turn-right-input-drawn-2", "underground-left-input-chosen", "underground-right-input-drawn-2",
    "both-inputs-right-left-chosen", "both-inputs-left-right-drawn-2", "sample-way-alone-drawn", "sample-way-both-inputs-drawn",
    "side-belt-right-input-chosen", "side-belt-left-input-drawn-1",
];
/** Kept in shut-priority-recordings/: together they refute every rule that README.md names, each shape before both inputs */
export const SHAPE_COPIES_KEPT = [...chosen, ...held_out].filter(copy => KEPT.includes(copy.name));
