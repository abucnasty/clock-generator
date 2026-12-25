import { STEP, STRAIGHT_LINE_LENGTH } from "../../../../src/entities/belt/join/join-rules";
import { Stream, streamTicks } from "../belt-join/cases";
import { OTHER, Side, SplitterCopy } from "./cases";
import type { MeasuredCut } from "./reference";
import { FILL, numbers } from "./shut-priority-cases";
import { Feed, Way, wayShape, WayShape } from "./shut-priority-shapes";

/**
 * Copies of a splitter with priorities for three questions. After the first side load onto a lane before the splitter, from
 * which tick on do stacks far behind no longer hold a front stack back, and which ones? Does an inserter's drop do the same?
 * When does the front stack go while the output with the priority has no room and still moves? See README.md.
 *
 * The tick of the first question is another one at another place in the game, so the copies have a fixed order.
 */

const TICKS_LOGGED = 1200;
const MOVING_TICKS = 700;

/** A stack's place is its way to the end of its input line in tick 0, as if it had always been on its way and never stood. It gets there `place / 32` ticks later */
type Place = [place: number, feed: Feed];

/** One stream a stack: it comes onto the first line of its feed in the first tick in which its place is on that line */
const streamsOf = (places: Place[], ticks: number): Stream[] => places.filter(([place]) => place < STEP * (ticks - 8)).map(([place, { line, way }]) => {
    const first = Math.ceil((place - way + 1) / STEP);
    if (first < 1) throw new Error(`a stack on ${line} would have to come before the build`);
    return { line, first, every: 1, count: 1, spot: place - STEP * first - way + STRAIGHT_LINE_LENGTH };
});

const belts = (count: number): Way => Array<"belt">(count).fill("belt");
type Lane = 1 | 2;
interface Draw { (from: number, to: number): number }
const drawing = (seed: number): Draw => {
    const next = numbers(seed);
    return (from, to) => from + Math.floor(next() * (to - from + 1));
};

// ---------------------------------------------------------------------------------------------------- side loads and drops

/**
 * Two stacks close to each other, then the next two: how far behind the first stack the next two come. The first stack goes
 * before it stands only when the next two do not count, so each distance asks whether stacks count that far back.
 */
const APART = [250, 560, 820, 330, 1080, 700, 460, 900, 1300, 380, 620];

interface SideCopy {
    name: string;
    about: string;
    fed: Side;
    way: Way;
    priority: [Side, Side];
    /** By the place of the side belt in the way: the pairs (from 0) with a stack that comes from it, and its lane */
    side?: { piece: number; from: "downstream" | "upstream"; pairs: (pair: number) => boolean }[];
    /** The inserter's chest gets a hand in this tick */
    hand?: number;
    seed?: number;
    /** The other input is fed too */
    both?: boolean;
    crossing?: Side;
}

/** The inserter's four stacks on a free belt, as the belt join family has them: how many ticks after the hand, and the position */
const HAND: [after: number, position: number][] = [[13, 96], [14, 128], [15, 160], [17, 160]];
/** The ticks after the hand that the inserter's four stacks need, with some to spare on each side: no other stack comes to its tile then */
const DROPS = { first: 6, last: 26 };

function pairPlaces(own: Feed, start: number, draw: Draw | null, offset: number, of: (pair: number) => Feed | null, blocked: (place: number) => boolean): Place[] {
    const places: Place[] = [];
    for (let pair = 0, place = start; place < STEP * TICKS_LOGGED; pair++) {
        const second = draw ? draw(66, 95) : 80;
        const side = of(pair);
        // the first stack of a pair comes from the side in turn with the second one
        const both: Place[] = [[place, side && pair % 2 === 0 ? side : own], [place + second, side && pair % 2 === 1 ? side : own]];
        places.push(...both.filter(([at]) => !blocked(at)));
        place += draw ? (draw(1, 8) === 1 ? own.way + 100 : draw(200, 1300)) : APART[(pair + offset) % APART.length];
    }
    return places;
}

function sideCopy({ name, about, fed, way, priority, side = [], hand, seed, both, crossing }: SideCopy): SplitterCopy {
    const ways = { [fed]: way, [OTHER[fed]]: both ? belts(4) : [] } as Record<Side, Way>;
    const shape = wayShape(ways, priority, crossing);
    const draw = seed === undefined ? null : drawing(seed);
    const streams = ([1, 2] as const).flatMap((lane): Stream[] => {
        const own = shape.feeds[fed][lane - 1];
        const onto = side.filter(({ piece }) => shape.side_belts[fed].get(piece)!.onto === lane);
        const of = (pair: number) => {
            const found = onto.find(({ pairs }) => pairs(pair));
            return found ? shape.side_belts[fed].get(found.piece)!.feeds[found.from] : null;
        };
        const tile = shape.drop_line?.endsWith(`/${lane}`) ? wayTo(shape, shape.drop_line) : null;
        const blocked = (place: number) => tile !== null && place > STEP * (hand! + DROPS.first) + tile && place < STEP * (hand! + DROPS.last) + tile + STRAIGHT_LINE_LENGTH;
        const start = own.way - 1 + STEP * (FILL.first + FILL.every * FILL.count) + 200 * lane;
        return [{ line: own.line, ...FILL }, ...streamsOf(pairPlaces(own, start, draw, 4 * (lane - 1), of, blocked), TICKS_LOGGED)];
    });
    if (both) for (const [i, feed] of shape.feeds[OTHER[fed]].entries()) {
        const next = drawing(seed! + 500 + i), places: Place[] = [];
        for (let place = STEP * 260 + feed.way; place < STEP * TICKS_LOGGED; place += next(64, 700)) places.push([place, feed]);
        streams.push(...streamsOf(places, TICKS_LOGGED));
    }
    if (shape.crossing) streams.push({ line: shape.crossing.line, first: 121, every: 4, count: 265 });
    return { name, about, entities: shape.entities, layout: shape.layout, streams, priority, ticks: TICKS_LOGGED,
        ...(!crossing && { ends: [{ t: 0, action: "block", chests: [shape.chests[priority[1]]] }] }),
        ...(hand !== undefined && { hands: { t: hand, hands: 1 }, drops: { line: shape.drop_line!, stacks: HAND.map(([after, position]): [number, number] => [hand + after, position]) } }) };
}

/** How far a line's downstream end is from the end of the splitter's input line */
function wayTo(shape: WayShape, id: string): number {
    const lines = new Map(shape.layout.lines.map(line => [line.id, line]));
    let way = 0;
    for (let next = lines.get(id)!.feeds; next; next = lines.get(next)!.feeds) way += lines.get(next)!.length;
    return way;
}

const before = (count: number, piece: Way[number], after: Way): Way => [...belts(count), piece, ...after];
const from = (first: number, every: number) => (pair: number) => pair >= first && (pair - first) % every === 0;
const once = (pair: number) => (at: number) => at === pair;

/** The copies that may choose a rule */
export const SIDE_LOADS: SplitterCopy[] = [
    sideCopy({ name: "side-load-once-3-belts", about: "one side load, three belts before the splitter", fed: "left", way: before(4, "belt-with-left-side-belt", belts(3)), priority: ["right", "left"],
        side: [{ piece: 4, from: "upstream", pairs: once(2) }] }),
    sideCopy({ name: "side-load-every-third-2-belts", about: "side loads that go on, two belts before the splitter", fed: "left", way: before(5, "belt-with-right-side-belt", belts(2)), priority: ["left", "right"],
        side: [{ piece: 5, from: "downstream", pairs: from(1, 3) }] }),
    sideCopy({ name: "side-load-every-second-3-belts", about: "side loads that go on, three belts before the splitter", fed: "right", way: before(4, "belt-with-left-side-belt", belts(3)), priority: ["left", "right"],
        side: [{ piece: 4, from: "downstream", pairs: from(3, 2) }] }),
    sideCopy({ name: "side-load-1-belt", about: "side loads one belt before the splitter", fed: "right", way: before(6, "belt-with-right-side-belt", belts(1)), priority: ["right", "left"],
        side: [{ piece: 6, from: "upstream", pairs: from(2, 4) }] }),
    sideCopy({ name: "side-load-no-belt", about: "side loads onto the last belt before the splitter", fed: "left", way: before(6, "belt-with-left-side-belt", []), priority: ["left", "right"],
        side: [{ piece: 6, from: "downstream", pairs: from(2, 3) }] }),
    sideCopy({ name: "side-load-inner-turn", about: "the inner lane of a turn between the side load and the splitter", fed: "left", way: before(3, "belt-with-left-side-belt", ["turn-left", ...belts(2)]), priority: ["right", "left"],
        side: [{ piece: 3, from: "downstream", pairs: from(2, 3) }] }),
    sideCopy({ name: "side-load-outer-turn", about: "the outer lane of a turn between the side load and the splitter", fed: "right", way: before(3, "belt-with-right-side-belt", ["turn-left", ...belts(2)]), priority: ["left", "right"],
        side: [{ piece: 3, from: "upstream", pairs: from(1, 3) }] }),
    sideCopy({ name: "side-load-then-nearer", about: "side loads five belts before the splitter, and later also two belts before it", fed: "right",
        way: [...belts(2), "belt-with-left-side-belt", ...belts(2), "belt-with-left-side-belt", ...belts(2)], priority: ["right", "left"],
        side: [{ piece: 2, from: "downstream", pairs: from(1, 4) }, { piece: 5, from: "upstream", pairs: from(10, 4) }] }),
    sideCopy({ name: "drop-3-belts", about: "one hand of an inserter, three belts before the splitter", fed: "left", way: before(4, "belt-with-left-inserter", belts(3)), priority: ["left", "right"], hand: 300 }),
    sideCopy({ name: "drop-1-belt", about: "one hand of an inserter, one belt before the splitter", fed: "right", way: before(6, "belt-with-right-inserter", belts(1)), priority: ["left", "right"], hand: 290 }),
];

/** The way to the left input of the splitter in the sample automation-240, with a side belt and one belt more behind its last turn */
const SAMPLE_WAY: Way = ["belt", "belt", "turn-right", "belt", "belt", "turn-right", "underground-6", "turn-right", "turn-left", "belt-with-left-side-belt", "belt"];

/** Held out: they judge a rule and never help to find one. Their pairs are drawn from seeds */
export const SIDE_LOADS_HELD_OUT: SplitterCopy[] = [
    ...([
        ["side-load-drawn-1", "left", before(3, "belt-with-right-side-belt", belts(3)), ["left", "right"], 3, "upstream", from(2, 3)],
        ["side-load-drawn-2", "right", before(5, "belt-with-left-side-belt", belts(2)), ["left", "right"], 5, "upstream", once(3)],
        ["side-load-drawn-3", "left", before(2, "belt-with-left-side-belt", belts(5)), ["left", "right"], 2, "downstream", from(1, 2)],
        ["side-load-drawn-4", "right", before(4, "belt-with-right-side-belt", belts(3)), ["right", "left"], 4, "downstream", from(4, 2)],
        ["side-load-drawn-1-belt", "left", before(5, "belt-with-right-side-belt", belts(1)), ["right", "left"], 5, "downstream", from(2, 3)],
        ["side-load-drawn-no-belt", "right", before(6, "belt-with-left-side-belt", []), ["right", "left"], 6, "upstream", from(1, 2)],
        ["side-load-drawn-inner-turn", "right", before(3, "belt-with-right-side-belt", ["turn-right", ...belts(3)]), ["left", "right"], 3, "upstream", from(2, 2)],
        ["side-load-drawn-outer-turn", "left", before(3, "belt-with-left-side-belt", ["turn-right", ...belts(2)]), ["right", "left"], 3, "downstream", from(2, 3)],
    ] as [string, Side, Way, [Side, Side], number, "downstream" | "upstream", (pair: number) => boolean][]).map(([name, fed, way, priority, piece, lane, pairs], i) =>
        sideCopy({ name, about: "pairs drawn from a seed", fed, way, priority, side: [{ piece, from: lane, pairs }], seed: 20000 + 10 * i })),
    sideCopy({ name: "side-load-drawn-then-nearer", about: "a second side belt nearer to the splitter that starts later, pairs drawn from a seed", fed: "left",
        way: [...belts(2), "belt-with-left-side-belt", "belt", "belt-with-left-side-belt", ...belts(3)], priority: ["left", "right"],
        side: [{ piece: 2, from: "upstream", pairs: from(2, 3) }, { piece: 4, from: "downstream", pairs: from(7, 3) }], seed: 20200 }),
    sideCopy({ name: "drop-drawn-3-belts", about: "one hand of an inserter, pairs drawn from a seed", fed: "right", way: before(4, "belt-with-right-inserter", belts(3)), priority: ["right", "left"], hand: 310, seed: 20300 }),
    sideCopy({ name: "drop-drawn-4-belts", about: "one hand of an inserter, pairs drawn from a seed", fed: "left", way: before(3, "belt-with-right-inserter", belts(4)), priority: ["right", "left"], hand: 320, seed: 20310 }),
    sideCopy({ name: "drop-drawn-1-belt", about: "one hand of an inserter, pairs drawn from a seed", fed: "left", way: before(6, "belt-with-left-inserter", belts(1)), priority: ["left", "right"], hand: 280, seed: 20320 }),
    sideCopy({ name: "sample-way-side-load-both-inputs", about: "the way to the left input of automation-240 with a side belt, both inputs fed", fed: "left", way: SAMPLE_WAY, priority: ["right", "right"],
        side: [{ piece: 9, from: "downstream", pairs: from(2, 3) }], seed: 20400, both: true }),
    sideCopy({ name: "side-load-output-moves", about: "side loads, both inputs fed, and an output with the priority that drains slowly", fed: "left", way: before(3, "belt-with-left-side-belt", belts(3)), priority: ["right", "right"],
        side: [{ piece: 3, from: "upstream", pairs: from(1, 3) }], seed: 20410, both: true, crossing: "right" }),
];

// ---------------------------------------------------------------------------------------------------- an output that moves

/** Places on both inputs around a tick: the output's last stack, the stack behind it, and the other input's front stack in the same tick or later */
interface Meeting { ahead: number | null; phase: number; other: number; behind: number[] }
interface MovingCopy { name: string; about: string; priority: [Side, Side]; lanes: (feeds: Record<"priority" | "other", Feed>, lane: Lane) => Place[]; crossing?: number }

function movingCopy({ name, about, priority, lanes, crossing }: MovingCopy): SplitterCopy {
    const shape = wayShape({ left: belts(4), right: belts(4) }, priority, crossing === undefined ? undefined : priority[1]);
    const streams = ([1, 2] as const).flatMap(lane => streamsOf(lanes({ priority: shape.feeds[priority[0]][lane - 1], other: shape.feeds[OTHER[priority[0]]][lane - 1] }, lane), MOVING_TICKS));
    if (shape.crossing) streams.push({ line: shape.crossing.line, first: 121, every: crossing!, count: Math.floor((MOVING_TICKS - 130) / crossing!) });
    return { name, about, entities: shape.entities, layout: shape.layout, streams, priority, ticks: MOVING_TICKS };
}

const START = STEP * 180;
/** Meetings one after the other, each on empty belts */
const meetings = (all: Meeting[]) => ({ priority, other }: Record<"priority" | "other", Feed>): Place[] => all.flatMap(({ ahead, phase, other: later, behind }, i): Place[] => {
    const tick = START + i * STEP * 46;
    return [...(ahead === null ? [] : [[tick + phase - ahead, priority] as Place]), [tick + phase, priority], ...[0, ...behind].map((back): Place => [tick + later + back, other])];
});
/** A stream that goes over and over the same distances */
const repeated = (feed: Feed, distances: number[], start = START): Place[] => {
    const places: Place[] = [];
    for (let place = start, i = 0; place < STEP * MOVING_TICKS; place += distances[i++ % distances.length]) places.push([place, feed]);
    return places;
};
const drawnStream = (feed: Feed, draw: Draw, close: number, far: [number, number], start = START): Place[] => {
    const places: Place[] = [];
    for (let place = start; place < STEP * MOVING_TICKS; place += draw(1, 100) <= close ? draw(64, 72) : draw(...far)) places.push([place, feed]);
    return places;
};

const MEETINGS: Record<Lane, Meeting[]> = {
    1: [
        { ahead: 64, phase: 25, other: 5, behind: [] }, { ahead: 64, phase: 25, other: 5, behind: [300] }, { ahead: 65, phase: 25, other: 5, behind: [] }, { ahead: 65, phase: 25, other: 5, behind: [300] },
        { ahead: null, phase: 30, other: 0, behind: [] }, { ahead: 200, phase: 19, other: 0, behind: [400] }, { ahead: 200, phase: 18, other: 0, behind: [] }, { ahead: 64, phase: 31, other: 12, behind: [90] },
        { ahead: 96, phase: 28, other: 20, behind: [64] }, { ahead: 80, phase: 22, other: 32, behind: [500] },
    ],
    2: [
        { ahead: 100, phase: 31, other: 0, behind: [600] }, { ahead: 100, phase: 31, other: 0, behind: [] }, { ahead: 64, phase: 20, other: 0, behind: [90] }, { ahead: 64, phase: 20, other: 10, behind: [700] },
        { ahead: 66, phase: 24, other: 7, behind: [80] }, { ahead: 66, phase: 24, other: 7, behind: [64, 128] }, { ahead: null, phase: 26, other: 1, behind: [200] }, { ahead: 70, phase: 10, other: 0, behind: [] },
        { ahead: 64, phase: 29, other: 0, behind: [] }, { ahead: 128, phase: 27, other: 3, behind: [350] },
    ],
};
const drawnMeetings = (seed: number): Meeting[] => {
    const draw = drawing(seed);
    return Array.from({ length: 10 }, () => ({ ahead: draw(1, 5) < 3 ? 64 : draw(65, 260), phase: draw(16, 31), other: draw(0, 40), behind: [[], [draw(65, 100)], [draw(200, 900)], [draw(200, 900)]][draw(0, 3)] }));
};
const PRIORITIES: [Side, Side][] = [["left", "left"], ["right", "left"], ["right", "right"], ["left", "right"]];

/** An output with the priority that drains freely or onto a crossing belt: the copies that may choose a rule */
export const MOVING: SplitterCopy[] = [
    movingCopy({ name: "moving-free-both-inputs", about: "a stack of each input in the same tick, the output free", priority: ["left", "left"], lanes: (feeds, lane) => meetings(MEETINGS[lane])(feeds) }),
    movingCopy({ name: "moving-slow-priority-input", about: "the input with the priority alone, a gap of 192 as in logistic-240, onto an output that drains slowly", priority: ["right", "right"], crossing: 5,
        lanes: ({ priority }, lane) => repeated(priority, lane === 1 ? [64, 64, 64, 192] : [64, 192, 64, 64, 96, 192]) }),
    movingCopy({ name: "moving-slow-other-input", about: "the input with the priority full, the other one with gaps of 700 to 960 as in automation-240, onto an output that drains slowly", priority: ["right", "right"], crossing: 6,
        lanes: ({ priority, other }, lane) => [...repeated(priority, lane === 1 ? [64, 64, 130] : [64, 200]), ...repeated(other, lane === 1 ? [64, 960, 722] : [786, 64, 64, 960], START + 300)] }),
];

/** Held out, drawn from seeds */
export const MOVING_HELD_OUT: SplitterCopy[] = [
    ...[1, 2].map(n => movingCopy({ name: `moving-free-drawn-${n}`, about: "both inputs, the output free, drawn from a seed", priority: PRIORITIES[n],
        lanes: (feeds, lane) => meetings(drawnMeetings(21000 + 10 * n + lane))(feeds) })),
    ...[1, 2].map(n => movingCopy({ name: `moving-slow-priority-input-drawn-${n}`, about: "the input with the priority alone, the output drains slowly, drawn from a seed", priority: PRIORITIES[3 * (n - 1)], crossing: 3 + n,
        lanes: ({ priority }, lane) => drawnStream(priority, drawing(21100 + 10 * n + lane), 60, [80, 260]) })),
    ...[1, 2, 3].map(n => movingCopy({ name: `moving-slow-both-inputs-drawn-${n}`, about: "both inputs, the output drains slowly, drawn from a seed", priority: PRIORITIES[n], crossing: 3 + n,
        lanes: ({ priority, other }, lane) => {
            const draw = drawing(21200 + 10 * n + lane);
            return [...drawnStream(priority, draw, 60, [80, 300]), ...drawnStream(other, draw, 40, [200, 1000], START + 200)];
        } })),
];

/** The order of the copies in the game: it sets where each one stands */
const ORDER = [
    "side-load-drawn-3", "moving-free-drawn-1", "moving-slow-both-inputs-drawn-1", "side-load-outer-turn",
    "side-load-drawn-inner-turn", "side-load-drawn-1-belt", "side-load-drawn-2", "side-load-drawn-4",
    "moving-slow-priority-input", "drop-drawn-4-belts", "moving-slow-priority-input-drawn-2", "moving-slow-both-inputs-drawn-2",
    "drop-drawn-3-belts", "side-load-drawn-1", "moving-slow-priority-input-drawn-1", "side-load-every-third-2-belts",
    "side-load-once-3-belts", "side-load-output-moves", "drop-drawn-1-belt", "drop-1-belt",
    "moving-free-both-inputs", "moving-slow-both-inputs-drawn-3", "side-load-drawn-outer-turn", "moving-slow-other-input",
    "side-load-every-second-3-belts", "drop-3-belts", "moving-free-drawn-2", "side-load-drawn-no-belt",
    "side-load-1-belt", "side-load-then-nearer", "side-load-inner-turn", "side-load-no-belt",
    "sample-way-side-load-both-inputs", "side-load-drawn-then-nearer",
];
const all = [...SIDE_LOADS, ...SIDE_LOADS_HELD_OUT, ...MOVING, ...MOVING_HELD_OUT];
export const SIDE_LOAD_RUN: SplitterCopy[] = ORDER.map(name => all.find(copy => copy.name === name)!);
export const SIDE_LOAD_RUN_HELD_OUT = new Set([...SIDE_LOADS_HELD_OUT, ...MOVING_HELD_OUT].map(copy => copy.name));

// ---------------------------------------------------------------------------------------------------- what the game gave

/**
 * The ticks and the place at which stacks stop to count on a lane with a side load or a drop, read from the recordings. With
 * them the rule gives the rows. The four copies with fewer belts between the splitter and the tile have none. See README.md.
 */
export const SIDE_LOAD_CUTS: Record<string, MeasuredCut[]> = {
    "drop-3-belts": [{ line: "8,3/2", at: 435, from: 666, to: 690 }],
    "side-load-1-belt": [{ line: "8,0/4", at: 179, from: 691, to: 710 }],
    "side-load-every-second-3-belts": [{ line: "8,2/3", at: 691, from: 766, to: 801 }],
    "side-load-every-third-2-belts": [{ line: "8,0/2", at: 435, from: 477, to: 512 }],
    "side-load-inner-turn": [{ line: "8,4/1", at: 435, from: 706, to: 732 }],
    "side-load-once-3-belts": [{ line: "8,3/1", at: 691, from: 833, to: 871 }],
    "side-load-outer-turn": [{ line: "8,3/4", at: 691, from: 607, to: 703 }],
    "side-load-then-nearer": [{ line: "8,2/3", at: 1203, from: 239, to: 434 }, { line: "8,2/3", at: 435, from: 568, to: 601 }],
    "drop-drawn-3-belts": [{ line: "8,0/3", at: 435, from: 434, to: 454 }],
    "drop-drawn-4-belts": [{ line: "8,0/1", at: 691, from: 878, to: 917 }],
    "sample-way-side-load-both-inputs": [{ line: "12,3/1", at: 179, from: 849, to: 948 }],
    "side-load-drawn-1": [{ line: "8,0/2", at: 691, from: 446, to: 499 }],
    "side-load-drawn-1-belt": [{ line: "8,0/2", at: 179, from: 737, to: 798 }],
    "side-load-drawn-2": [{ line: "8,2/3", at: 435, from: 357, to: 405 }],
    "side-load-drawn-3": [{ line: "8,3/1", at: 1203, from: 301, to: 421 }],
    "side-load-drawn-4": [{ line: "8,0/4", at: 691, from: 826, to: 862 }],
    "side-load-drawn-inner-turn": [{ line: "8,0/4", at: 691, from: 417, to: 517 }],
    "side-load-drawn-outer-turn": [{ line: "8,0/1", at: 691, from: 755, to: 818 }],
    "side-load-drawn-then-nearer": [{ line: "8,3/1", at: 1203, from: 267, to: 345 }, { line: "8,3/1", at: 691, from: 482, to: 501 }],
    "side-load-output-moves": [{ line: "8,3/1", at: 691, from: 565, to: 756 }],
};

/**
 * Where the rows of a copy first differ from the rule with these cuts. In the first two the splitter chooses as if an output
 * that starts to move again in that tick still stood. In the others a stack is one step further on at a place where two
 * belts join, or behind the splitter, and no choice at the splitter differs in that tick.
 */
export const SIDE_LOAD_FIRST_DIFFERENCES: Record<string, { lane: 1 | 2; t: number }[]> = {
    "moving-slow-both-inputs-drawn-1": [{ lane: 1, t: 575 }, { lane: 2, t: 627 }],
    "moving-slow-both-inputs-drawn-2": [{ lane: 1, t: 397 }, { lane: 2, t: 343 }],
    "moving-free-both-inputs": [{ lane: 1, t: 174 }],
    "moving-free-drawn-2": [{ lane: 1, t: 186 }],
    "moving-slow-both-inputs-drawn-3": [{ lane: 1, t: 663 }, { lane: 2, t: 663 }],
    "moving-slow-priority-input-drawn-2": [{ lane: 1, t: 557 }, { lane: 2, t: 557 }],
    "sample-way-side-load-both-inputs": [{ lane: 1, t: 1133 }],
    "side-load-drawn-then-nearer": [{ lane: 1, t: 713 }],
    "side-load-output-moves": [{ lane: 1, t: 275 }, { lane: 2, t: 275 }],
};

/** Every stack that a copy puts on, in the order of the recordings: its streams, and in a tick after them the inserter's drops */
export function plannedPutOns({ streams, drops }: SplitterCopy): [number, string, number, 0 | 1][] {
    const planned = streams.flatMap(s => streamTicks(s).map((t): [number, string, number, 0 | 1] => [t, s.line, s.spot ?? STRAIGHT_LINE_LENGTH - 1, 0]));
    if (drops) planned.push(...drops.stacks.map(([t, position]): [number, string, number, 1] => [t, drops.line, position, 1]));
    return planned.sort((a, b) => a[0] - b[0] || a[3] - b[3]);
}

const KEPT = [
    "side-load-1-belt", "side-load-then-nearer", "side-load-drawn-3", "side-load-drawn-inner-turn", "side-load-drawn-no-belt",
    "drop-drawn-4-belts", "drop-drawn-1-belt", "sample-way-side-load-both-inputs",
    "moving-slow-priority-input", "moving-slow-other-input", "moving-free-drawn-1", "moving-slow-both-inputs-drawn-2",
];
/** Kept in side-load-recordings/: each place of a cut, no cut, a second one, the drops, and an output that moves in each way */
export const SIDE_LOAD_KEPT = SIDE_LOAD_RUN.filter(copy => KEPT.includes(copy.name));
