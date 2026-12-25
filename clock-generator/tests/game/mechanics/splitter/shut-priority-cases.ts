import { SPLITTER_INPUT_LINE_LENGTH, STEP, STRAIGHT_LINE_LENGTH } from "../../../../src/entities/belt/join/join-rules";
import { COPIES as JOIN_COPIES, JoinCopy, layoutOf, SHAPES, Stream } from "../belt-join/cases";
import { OTHER, ROW, Side, SplitterCopy } from "./cases";

/**
 * Copies of a splitter with priorities whose output with the priority is shut from the build, with one input fed: when does
 * the front stack go to the other output? See README.md.
 *
 * Each lane first gets a full stream that fills the shut output. Then come groups of stacks with chosen distances. A group is
 * [phase, ...distances]: the phase is the position at which its first stack would come to the last step before the splitter
 * (0 to 31), and each distance is from a stack to the next one, in 1/256 tile, as they come along the belt.
 */

/** The last tick logged, and the belts before the splitter */
const TICKS_LOGGED = 900;
const BELTS = 8;
/** The length of the lane from the first belt's start to the splitter's input line's end, and more than that between groups */
const LANE = BELTS * STRAIGHT_LINE_LENGTH + SPLITTER_INPUT_LINE_LENGTH;
const APART = LANE + 2 * STEP;

export type Group = [phase: number, ...distances: number[]];

/** The full stream that fills the shut output: a stack every second tick at the belt's start */
export const FILL = { first: 121, every: 2, count: 40 };

/**
 * A lane's streams. A stack's place is where it would be in tick 0 on an endless belt; it is put on the first belt in the
 * first tick in which that place has come onto it, one stack a stream because each has a spot of its own.
 */
function laneStreams(line: string, groups: Group[], apart: (index: number) => number = () => APART): Stream[] {
    const start = LANE - STRAIGHT_LINE_LENGTH;
    let place = LANE - 1 + STEP * (FILL.first + FILL.every * (FILL.count - 1));
    const places = groups.flatMap(([phase, ...distances], i) => {
        place += apart(i);
        place += (((phase - place) % STEP) + STEP) % STEP;
        return [place, ...distances.map(distance => (place += distance))];
    });
    const last = Math.ceil((place - LANE + 1) / STEP);
    if (last + LANE / STEP + 5 > TICKS_LOGGED) throw new Error(`the last stack on ${line} comes onto the belt in tick ${last}: too late to see it leave`);
    return [{ line, ...FILL }, ...places.map((at): Stream => {
        const first = Math.ceil((at - LANE + 1) / STEP);
        return { line, first, every: 1, count: 1, spot: at - STEP * first - start };
    })];
}

const copyOf = (name: string, about: string, [input, output]: [Side, Side], fed: "priority" | "other", lanes: (line: string) => Stream[][]): SplitterCopy => {
    const side = fed === "priority" ? input : OTHER[input];
    const join: JoinCopy = { name, about, shape: "splitter", kept: false, streams: lanes(`0,${ROW[side]}`).flat(), priority: [input, output] };
    return { name: `shut-priority-${input}-${output}-${fed}-input-${name}`, about: `the ${side} input: ${about}`, entities: SHAPES.splitter, layout: layoutOf(join),
        streams: join.streams, ends: [{ t: 0, action: "block", chests: [[19, ROW[output]]] }], priority: [input, output], ticks: TICKS_LOGGED };
};

/** Two stacks: the second one 95, 96 and 97 behind a first one that stands (with phase 18 a tick later than with 0), or behind one still on its way */
const TWO: Group[] = [[18, 109], [18, 110], [18, 111], [0, 95], [0, 96], [0, 97], [18, 77], [18, 78]];
/** Three and four stacks: the parts beyond 64 come to 31, 32 and 33 together; or the third one is 64 behind the second */
const THREE: Group[] = [[0, 74, 85], [0, 74, 86], [0, 74, 87], [18, 109, 64], [0, 80, 64], [0, 70, 70, 70], [0, 70, 70, 84]];
/** The next stack, or the one after it, is belts away: past the belt before the splitter, and past the first belt (2250) */
const FAR: Group[] = [[18, 109, 600], [18, 700], [18, 109, 1500], [18, 2150], [18, 2250]];
/** A far stack behind three close ones; a stream that goes on after a gap; a head at other phases */
const MIXED: Group[] = [[0, 70, 64, 200], [30, 65], [31, 65], [18, 128, 128, 128, 900, 100, 90, 128], [5, 75, 64, 64, 64]];

/** The copies that may choose the rule */
export const SHUT_PRIORITY: SplitterCopy[] = (["priority", "other"] as const).flatMap(fed => {
    // the other input has the same groups with the lanes changed
    const lanes = (one: Group[], two: Group[]) => (row: string) =>
        (fed === "priority" ? [one, two] : [two, one]).map((groups, i) => laneStreams(`${row}/${i + 1}`, groups));
    return [
        copyOf("close", "two, three and four stacks close to each other", ["left", "right"], fed, lanes(TWO, THREE)),
        copyOf("far", "stacks belts away from each other, and a stream with a gap", ["left", "right"], fed, lanes(FAR, MIXED)),
    ];
});

/** A small generator of numbers from 0 to 1 that gives the same ones for a seed (mulberry32) */
export function numbers(seed: number): () => number {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
}

/** Groups of two to five stacks from a seed: distances mostly 64 to 88, at times to 200, and the groups 300 to APART apart */
function drawn(line: string, seed: number): Stream[] {
    const next = numbers(seed);
    const whole = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
    const distance = () => (next() < 0.25 ? 64 : next() < 0.8 ? whole(65, 88) : whole(89, 200));
    const groups = Array.from({ length: 9 }, (): Group => [whole(0, 31), ...Array.from({ length: whole(1, 4) }, distance)]);
    const apart = groups.map(() => (next() < 0.35 ? whole(300, 1200) : APART));
    // the groups that still leave the splitter before the last tick
    for (let count = groups.length; ; count--) {
        try {
            return laneStreams(line, groups.slice(0, count), i => (i === 0 ? APART : apart[i]));
        } catch (error) {
            if (count === 1) throw error;
        }
    }
}

/** Held out: they judge a rule and never help to find one. Each lane has its own groups. */
export const SHUT_PRIORITY_HELD_OUT: SplitterCopy[] = ([["left", "right"], ["right", "left"]] as const).flatMap(([input, output], i) =>
    (["priority", "other"] as const).flatMap((fed, j) => [1, 2].map(n => copyOf(`drawn-${n}`, "groups drawn from a seed", [input, output], fed,
        row => [1, 2].map(lane => drawn(`${row}/${lane}`, 1000 * i + 100 * j + 10 * n + lane))))));

/** Kept in shut-priority-recordings/: the copies that may choose the rule, and one held-out copy for each pair of priorities and input */
export const SHUT_PRIORITY_KEPT: SplitterCopy[] = [...SHUT_PRIORITY, ...SHUT_PRIORITY_HELD_OUT.filter(copy => copy.name.endsWith("drawn-1"))];

/** The committed recordings that the run must give again, one for each input */
export const SHUT_PRIORITY_CONTROLS: JoinCopy[] = ["splitter-output-shut", "splitter-shut-right-left-priority-input"]
    .map(name => JOIN_COPIES.find(copy => copy.name === name && copy.kept)!);
