import { JoinLayout, SplitterPriority } from "../../../../src/entities/belt/join/join-model";
import { COPIES as JOIN_COPIES, EndAction, JoinCopy, layoutOf, ShapeEntity, SHAPES, Stream } from "../belt-join/cases";

/**
 * The copies of the splitter family: a turbo splitter with both priorities "none", built and fed by the probe of the belt
 * join family (../belt-join/probe.lua), with copies of that family beside them as controls. See README.md.
 *
 * The shape is that family's `splitter`: the splitter on tile 8 of rows 0 (left) and 1 (right), eight belts before and
 * after it on each row, a loader and an end chest behind each output.
 */

export type Side = "left" | "right";
export const SIDES = ["left", "right"] as const;
export const OTHER: Record<Side, Side> = { left: "right", right: "left" };
export const ROW: Record<Side, 0 | 1> = { left: 0, right: 1 };

export interface SplitterCopy {
    name: string;
    /** What the copy is for */
    about: string;
    entities: ShapeEntity[];
    layout: JoinLayout;
    streams: Stream[];
    ends?: EndAction[];
    /** The splitter's input and output priority, as the probe sets them */
    priority: [SplitterPriority, SplitterPriority];
    /** The last tick logged, when it is not TICKS */
    ticks?: number;
    /** The inserter's chest gets a hand at `t`, `hands` times in all */
    hands?: { t: number; hands: number };
    /** Where its stacks are to be seen first: the line, and for each stack the tick and the position */
    drops?: { line: string; stacks: [t: number, position: number][] };
    /** For a shape that is not the belt join family's: the loader before each end chest, by the chest's tile */
    end_loaders?: Record<string, string>;
}

/** The entities of the shape; without the belts, the loader and the chest behind the output `bare` */
const entitiesOf = (bare?: Side): ShapeEntity[] =>
    SHAPES.splitter.filter(e => bare === undefined || e.x < 9 || Math.floor(e.y) !== ROW[bare]);

/** The shape's lines; the output `bare`, with no belt behind it, ends at the splitter's edge */
function layoutWithout(bare?: Side): JoinLayout {
    const { lines, splitters } = layoutOf({ name: "", about: "", kept: false, shape: "splitter", streams: [], priority: ["left", "left"] });
    const [splitter] = splitters!;
    const outputs: string[] = bare === undefined ? [] : splitter.outputs[bare];
    const behind = (id: string) => bare !== undefined && Number(id.split(",")[0]) >= 9 && id.split(",")[1].startsWith(`${ROW[bare]}/`);
    return {
        lines: lines.filter(line => !behind(line.id)).map(line => (outputs.includes(line.id) ? { id: line.id, length: line.length, end: "shut" } : line)),
        splitters: [{ ...splitter, input_priority: "none", output_priority: "none" }],
    };
}

const copy = (name: string, about: string, streams: Stream[], ends?: EndAction[], bare?: Side): SplitterCopy =>
    ({ name, about, streams, ends, entities: entitiesOf(bare), layout: layoutWithout(bare), priority: ["none", "none"] });

/** A stream onto the first belt of an input */
const feed = (side: Side, lanes: readonly (1 | 2)[], first: number, every: number, count: number): Stream[] =>
    lanes.map(lane => ({ line: `0,${ROW[side]}/${lane}`, first, every, count }));
const BOTH = [1, 2] as const;
const full = (side: Side): Stream[] => feed(side, BOTH, 121, 2, 200);
const end = (side: Side, t: number, action: EndAction["action"]): EndAction => ({ t, action, chests: [[19, ROW[side]]] });

const FED: Record<Side | "both", Stream[]> = { left: full("left"), right: full("right"), both: [...full("left"), ...full("right")] };
/** Half-full belts, a stack every fourth tick, the right input one tick after the left */
const HALF_FULL = [...feed("left", BOTH, 120, 4, 100), ...feed("right", BOTH, 121, 4, 100)];

/** The first copies recorded with no priority: the rule may be corrected from them, so they do not prove it */
export const NO_PRIORITY: SplitterCopy[] = [
    ...SIDES.flatMap(side => ([["lane-1", [1]], ["lane-2", [2]], ["both-lanes", BOTH]] as const).map(([name, lanes]) =>
        copy(`one-into-two-${side}-${name}`, `only the ${side} input fed, full; both outputs free`, feed(side, lanes, 121, 2, 60)))),
    copy("two-into-two-full", "both inputs full, both outputs free", FED.both),
    copy("two-into-two-half-full", "both inputs half-full, the right one a tick later; both outputs free", HALF_FULL),
    ...SIDES.flatMap(shut => (["left", "right", "both"] as const).map(fed =>
        copy(`shut-${shut}-fed-${fed}`, `the ${shut} output shut from the build and opened at 400; fed from ${fed}, full`, FED[fed],
            [end(shut, 0, "block"), end(shut, 400, "release")]))),
    ...SIDES.map(shut => copy(`shut-${shut}-in-the-run`, `both inputs full; the ${shut} output shut at 250 and opened at 450`, FED.both,
        [end(shut, 250, "block"), end(shut, 450, "release")])),
    copy("lane-memory-1-then-2", "left input: three stacks on lane 1, then four on lane 2", [...feed("left", [1], 121, 2, 3), ...feed("left", [2], 221, 2, 4)]),
    copy("lane-memory-2-then-1", "right input: three stacks on lane 2, then four on lane 1", [...feed("right", [2], 121, 2, 3), ...feed("right", [1], 221, 2, 4)]),
    ...SIDES.flatMap(open => {
        const bare = OTHER[open];
        return [
            copy(`two-into-${open}-full`, `both inputs full; no belt behind the ${bare} output`, FED.both, undefined, bare),
            copy(`two-into-${open}-half-full`, `both inputs half-full, the right one a tick later; no belt behind the ${bare} output`, HALF_FULL, undefined, bare),
        ];
    }),
];

/** A stack (by the place of its put-on, from 1) that the game has one step further on than the rule from a tick on */
export interface ExtraStep { t: number; stack: number }

/**
 * Where the game differs from the rule: in these two copies the first stack on lane 2 of the right input comes onto the
 * splitter's input line one step (32) further on, 184 ticks after the build. The belt join family saw such steps at a cut
 * between two lines up to 137 ticks after a build. With this one step the rule gives every later row of both copies.
 */
export const EXTRA_STEPS: Record<string, ExtraStep> = {
    "two-into-two-half-full": { t: 184, stack: 4 },
    "two-into-left-full": { t: 184, stack: 4 },
};

/** Copies of the belt join family with a committed recording: a run counts only when the game gives them again */
export const CONTROLS: JoinCopy[] = ["splitter-cross-lane-1", "splitter-full-left-right", "splitter-output-shut", "splitter-one-output"]
    .map(name => JOIN_COPIES.find(c => c.name === name && c.kept)!);

export const controlCopy = (c: JoinCopy): SplitterCopy =>
    ({ name: c.name, about: c.about, streams: c.streams, ends: c.ends, entities: SHAPES[c.shape], layout: layoutOf(c), priority: c.priority! });
