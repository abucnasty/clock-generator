import type { EndAction, Stream } from "../belt-join/cases";
import type { Side, SplitterCopy } from "./cases";
import { crossed, facing, Shape } from "./shapes";

/**
 * The copies made after the rule was fixed (reference.ts), so that they can refute it: other directions, other phases of the
 * stacks, unequal lanes, an end that shuts twice, one stack before two inputs compete, two splitters in a row. With them,
 * in the same game: the crossed feeds, judged only on each splitter's choices, and two copies of the first run again, from
 * tick 120 and from tick 300. See README.md. No copy here has an entry in EXTRA_STEPS.
 */

/** The last tick logged; the controls keep their own */
export const HELD_OUT_TICKS = 1000;

const SIDES = ["left", "right"] as const;
const OTHER: Record<Side, Side> = { left: "right", right: "left" };
const BOTH = [1, 2] as const;

/** An input's stream on some lanes: the first tick, every how many ticks, how many stacks, the insert spot */
export interface Feed { side: Side; lanes?: readonly (1 | 2)[]; first?: number; every?: number; count?: number; spot?: number }
/** An end shut at the first tick and opened at the second, if there is one */
export interface Shut { side: Side; from: number; to?: number }

export function copy(name: string, about: string, shape: Shape, feeds: Feed[], shuts: Shut[] = []): SplitterCopy {
    return {
        name, about, entities: shape.entities, layout: shape.layout, priority: ["none", "none"], ticks: HELD_OUT_TICKS,
        streams: feeds.flatMap(({ side, lanes = BOTH, first = 301, every = 2, count = 300, spot }) =>
            lanes.map((lane): Stream => ({ line: `${shape.feeds[side]}/${lane}`, first, every, count, ...(spot !== undefined && { spot }) }))),
        ends: shuts.flatMap(({ side, from, to }): EndAction[] => [{ t: from, action: "block", chests: [shape.ends[side].chest] },
            ...(to === undefined ? [] : [{ t: to, action: "release" as const, chests: [shape.ends[side].chest] }])]),
        end_loaders: Object.fromEntries(SIDES.map(side => [shape.ends[side].chest.join(), shape.ends[side].loader])),
    };
}

const FULL: Feed[] = [{ side: "left" }, { side: "right" }];
const halfFull = (first: number, count = 150): Feed[] => [{ side: "left", first, every: 4, count }, { side: "right", first: first + 1, every: 4, count }];
const HALF_FULL = halfFull(300);

const east = (bare?: Side) => facing("east", [8], 16, bare);
/** North and south have five belts on each side: a cell of the probe is 18 tiles high */
const upright = (to: "north" | "south") => facing(to, [5], 10);
const row = () => facing("east", [5, 11], 16);

/** One end shut from the build and opened at 600 */
const shut = (side: Side): Shut[] => [{ side, from: 0, to: 600 }];

export const HELD_OUT: SplitterCopy[] = [
    copy("west-free", "facing west, both inputs full, both outputs free", facing("west", [8], 16), FULL),
    ...SIDES.map(side => copy(`west-shut-${side}`, `facing west, both inputs full; the ${side} output shut from the build and opened at 600`, facing("west", [8], 16), FULL, shut(side))),
    copy("west-two-into-left", "facing west, both inputs full; no belt behind the right output", facing("west", [8], 16, "right"), FULL),
    ...(["north", "south"] as const).flatMap(to => [
        copy(`${to}-free`, `facing ${to}, both inputs full, both outputs free`, upright(to), FULL),
        copy(`${to}-shut-left`, `facing ${to}, both inputs full; the left output shut from the build and opened at 600`, upright(to), FULL, shut("left")),
    ]),
    ...[247, 239, 231].flatMap(spot => SIDES.map(side =>
        copy(`spot-${spot}-shut-${side}`, `both inputs full, put on at ${spot}; the ${side} output shut from the build and opened at 600`, east(), FULL.map(f => ({ ...f, spot })), shut(side)))),
    ...SIDES.flatMap(side => BOTH.map(lane => {
        const other = lane === 1 ? 2 : 1;
        return copy(`lane-${lane}-full-shut-${side}`, `both inputs full on lane ${lane} and a quarter full on lane ${other}; the ${side} output shut from the build and opened at 600`, east(),
            SIDES.flatMap((input): Feed[] => [{ side: input, lanes: [lane] }, { side: input, lanes: [other], every: 8, count: 75 }]), shut(side));
    })),
    ...SIDES.flatMap(side => ([["both", FULL], [OTHER[side], [{ side: OTHER[side] }]]] as [string, Feed[]][]).map(([fed, feeds]) =>
        copy(`shut-${side}-twice-fed-${fed}`, `fed from ${fed}, full; the ${side} output shut at 350, opened at 500, shut at 620, opened at 770`, east(), feeds,
            [{ side, from: 350, to: 500 }, { side, from: 620, to: 770 }]))),
    ...SIDES.map(side => copy(`one-from-${side}-then-both`, `one stack a lane from the ${side} input, then both inputs full from 401; the ${OTHER[side]} output shut from the build`, east(),
        [{ side, count: 1 }, ...SIDES.map((input): Feed => ({ side: input, first: 401, count: 250 }))], [{ side: OTHER[side], from: 0 }])),
    ...SIDES.flatMap(side => ([["full", FULL], ["half-full", HALF_FULL]] as const).map(([density, feeds]) =>
        copy(`row-shut-${side}-${density}`, `two splitters in a row, both inputs ${density}; the second one's ${side} output shut from the build and opened at 600`, row(), feeds, shut(side)))),
];

/**
 * Two splitters that face each other and feed the same two belts from the sides. The rule for two lanes that land on one
 * lane is not modelled, so there is no prediction of every row: judge.ts judges each splitter's choices. "left" is the belt
 * that heads north here.
 */
export const CROSSED: SplitterCopy[] = ([["full", FULL], ["half-full", HALF_FULL]] as const).flatMap(([density, feeds]) => [
    copy(`crossed-${density}-free`, `crossed feeds, ${density}; both belts free`, crossed(), feeds),
    copy(`crossed-${density}-shut`, `crossed feeds, ${density}; the belt that heads north shut from the build`, crossed(), feeds, [{ side: "left", from: 0 }]),
    copy(`crossed-${density}-shut-and-opened`, `crossed feeds, ${density}; the belt that heads north shut at 400 and opened at 650`, crossed(), feeds, [{ side: "left", from: 400, to: 650 }]),
]);

/** The two copies of the first run with a step more than the rule before the splitter, as they were (120) and later (300): not held out */
export const STEP_AGAIN: SplitterCopy[] = [120, 300].flatMap(first => [
    copy(`two-into-two-half-full-from-${first}`, `both inputs half-full from ${first}, both outputs free`, east(), halfFull(first, 100)),
    copy(`two-into-left-full-from-${first}`, `both inputs full from ${first + 1}; no belt behind the right output`, east("right"),
        SIDES.map(side => ({ side, first: first + 1, count: 200 }))),
]);

export const SECOND_RUN: SplitterCopy[] = [...HELD_OUT, ...CROSSED, ...STEP_AGAIN];
