import type {Approach} from "./cases";
import type {DropRecording, DropScenarioInfo, KeptLane, KeptStack, TrimmedRecording} from "./recording";

/**
 * The lane a hand drops on, as the runs of cases.ts with `lane` keep it: every stack that came near the drop spot, tick by tick, and which of
 * the lane's transport lines the game held as one. A place is in 1/256 tile along the lane from the start of the drop line, the line of the
 * piece that holds the drop spot; it grows with the travel and is negative on the lines before.
 */
const UNITS = 256;

/** The drop spot of each approach as a place: on a straight tile, on a bend's inner and outer lane, on the half tile of an underground end */
const SPOTS: Partial<Record<Approach, number>> = {
    left: 128, right: 128, back: 179, front: 77,
    "entrance-left": 128, "entrance-right": 128, "entrance-from-upstream": 128, "entrance-from-downstream": 77,
    "exit-left": 1, "exit-right": 1, "exit-from-downstream": 1, "exit-from-upstream": 51,
};
export function spotOf(approach: Approach): number {
    return SPOTS[approach] ?? (/-(end-front|over|behind)$/.test(approach) ? 148 : 53);
}

/** How far from the drop spot, either way, a recording keeps the stacks of the lane */
export const KEPT_AROUND = 128;

/** The transport lines of the drop lane in order, each with the log's number for it, and which of them is the drop line */
function linesOf(info: DropScenarioInfo): {lines: {code: number; length: number}[]; drop: number} {
    const lane = info.lane ?? (info.approach.endsWith("right") && !info.approach.startsWith("bend") ? 1 : 2);
    const lines: {code: number; length: number}[] = [];
    const slot = info.drop_slot ?? ({back: 0, front: 7} as Record<string, number>)[info.approach] ?? 3;
    let drop = -1;
    info.pieces.forEach((piece, index) => {
        if (piece.side !== undefined || piece.onto) return;
        const length = (line: number) => Math.round((piece.lengths?.[line - 1] ?? 1) * UNITS);
        const end = info.approach.startsWith("entrance") ? "input" : "output";
        if (piece.io === undefined ? !/^(entrance|exit)/.test(info.approach) && piece.u === slot : piece.io === end) drop = lines.length;
        lines.push({code: (index + 1) * 8 + lane, length: length(lane)});
        // the tunnel's line belongs to the entrance
        if (piece.io === "input") lines.push({code: (index + 1) * 8 + lane + 2, length: length(lane + 2)});
    });
    return {lines, drop};
}

/** The kept lane of one scenario of a full recording */
export function keptLane(full: DropRecording, name: string): KeptLane {
    const info = full.info.scenarios.find(scenario => scenario.name === name)!;
    const {lines, drop} = linesOf(info), spot = spotOf(info.approach as Approach);
    const end_of = new Map<number, number>();
    let end = -lines.slice(0, drop).reduce((sum, line) => sum + line.length, 0);
    for (const line of lines) end_of.set(line.code, end += line.length);

    const stacks: KeptStack[] = [];
    const open = new Map<number, {stack: KeptStack; tick: number; place: number}>();
    for (const [tick, , , logged] of full.runs[name]) for (const [code, id, position, count_item] of logged) {
        if (!end_of.has(code)) continue;
        const place = end_of.get(code)! - position;
        if (Math.abs(place - spot) > KEPT_AROUND) continue;
        const known = open.get(id);
        if (known === undefined || known.tick !== tick - 1) {
            const stack: KeptStack = [count_item % 2, tick, place];
            stacks.push(stack);
            open.set(id, {stack, tick, place});
            continue;
        }
        const step = place - known.place, moves = known.stack;
        if (moves.length > 3 && moves.at(-1) === step) moves[moves.length - 2]!++;
        else moves.push(1, step);
        known.tick = tick;
        known.place = place;
    }
    const kept: KeptLane = {length: lines[drop]!.length, stacks};
    if (info.joins) {
        const lane = (lines[0]!.code % 8) - 1;
        kept.before = drop;
        kept.joins = [];
        for (const [tick, all] of info.joins) {
            const joins = all.split(" ")[lane]!;
            if (kept.joins.at(-1)?.[1] !== joins) kept.joins.push([tick, joins]);
        }
    }
    // Lua writes an empty list as {}
    if (Array.isArray(info.taken)) {
        const start = lines.slice(0, drop).reduce((sum, line) => sum + line.length, 0);
        kept.taken = info.taken.filter(([, , way]) => way !== "none").map(([tick, place, way]) => {
            if (way !== "stack") throw new Error(`${name}: a stack was not removed alone (${way})`);
            return [tick, place - start];
        });
    }
    return kept;
}

/** A stack on the lane in one tick; `fresh` when this is the first tick it is kept in */
export interface LaneStack {place: number; iron: boolean; fresh: boolean}

/** The kept stacks of a scenario by tick */
export function laneByTick(recording: TrimmedRecording, name: string): Map<number, LaneStack[]> {
    const rows = new Map<number, LaneStack[]>();
    const put = (tick: number, stack: LaneStack) => { const row = rows.get(tick); if (row) row.push(stack); else rows.set(tick, [stack]); };
    for (const [item, first, start, ...moves] of recording.scenarios[name].lane!.stacks) {
        let tick = first, place = start;
        put(tick, {place, iron: item === 0, fresh: true});
        for (let at = 0; at < moves.length; at += 2) for (let n = 0; n < moves[at]!; n++) put(++tick, {place: place += moves[at + 1]!, iron: item === 0, fresh: false});
    }
    return rows;
}

/** Whether the game held the drop line as one with the line before and with the line after it; undefined where there is none */
export function joinedAt(kept: KeptLane, tick: number): {before?: boolean; after?: boolean} {
    let joins = "";
    for (const [from, digits] of kept.joins!) if (from <= tick) joins = digits;
    const at = (index: number) => index < 0 || index >= joins.length ? undefined : joins[index] === "1";
    return {before: at(kept.before! - 1), after: at(kept.before!)};
}

/**
 * `one`: the drop line is one with both its neighbours, `two`: with neither, `part`: with one of them. At an underground entrance only the
 * tunnel counts: the drop spot is where the two meet.
 */
export function lineState(kept: KeptLane, approach: Approach, tick: number): "one" | "two" | "part" {
    const {before, after} = joinedAt(kept, tick);
    const sides = (approach.startsWith("entrance") ? [after] : [before, after]).filter(side => side !== undefined);
    return sides.every(Boolean) ? "one" : sides.some(Boolean) ? "part" : "two";
}

/** Room a stack takes on a lane and the way the belt moves it in a tick */
const ROOM = 64, STEP = 32;

/**
 * The landing rule measured on a lane that the game holds as one line: a new stack lands one step past the drop spot, or right behind every
 * stack at or past the spot, or at or past that landing, if that is further back; a whole stack behind the spot or more and the hand waits.
 * `places` are the lane's stacks after they moved in this tick. Null when the hand waits.
 */
export function landingOnOneLine(places: number[], spot: number): number | null {
    let landing = spot + STEP;
    for (const place of [...places].sort((a, b) => b - a)) if (place >= spot || place >= landing) landing = Math.min(landing, place - ROOM);
    return landing <= spot - ROOM ? null : landing;
}

/**
 * How a lane moves in a tick, measured on lanes that end at a side load or at a shut end. `gaps` are the distances of its stacks from that end, nearest first.
 * The first stack goes up to the end. A stack at least a stack's room behind the next one closes up to that room. A gap below it widens back to it,
 * nearest first, by at most `way` for all gaps together, even where a stack has to go back for that.
 */
function movedBy(gaps: number[], way: number): number[] {
    const moved: number[] = [];
    let widen = way;
    gaps.forEach((at, index) => {
        if (index === 0) { moved.push(Math.max(at - way, 0)); return; }
        const gap = at - gaps[index - 1]!, front = moved[index - 1]!;
        if (gap >= ROOM) { moved.push(Math.max(at - way, front + ROOM)); return; }
        const more = Math.min(ROOM - gap, widen);
        widen -= more;
        moved.push(front + gap + more);
    });
    return moved;
}
/** The next tick of a lane whose first stack is less than a step from the end: up to there the lane moves as one, then the rest of the step without the first stack, or behind it when the side load `refused` it */
export function movedAtEnd(gaps: number[], refused: boolean): number[] {
    const first = gaps[0]!, there = movedBy(gaps, first);
    return movedBy(refused ? there : there.slice(1), STEP - first);
}

/** One tick in which a hand was ready to drop: where its stack landed (null: it waited), and the other stacks of the lane in that tick */
export interface ReadyTick {tick: number; hand: number; landed: number | null; places: number[]}

/** Every tick a hand of a scenario was ready to drop, `wait` ticks after its pickup on, until it was empty or the log ended in tick `last` */
export function readyTicks(recording: TrimmedRecording, name: string, wait: number, last: number): ReadyTick[] {
    const rows = laneByTick(recording, name);
    return recording.scenarios[name].hands.flatMap((hand, index) => {
        const ready: ReadyTick[] = [];
        const dropped = hand.drops.reduce((sum, drop) => sum + drop[4], 0);
        const end = dropped === hand.held ? hand.drops.at(-1)![0] : last;
        for (let tick = hand.pickup + wait; tick <= end; tick++) {
            const row = rows.get(tick) ?? [];
            const landed = row.filter(stack => stack.iron && stack.fresh);
            // a stack is taken after the hand's turn, so the hand still met it
            const taken = (recording.scenarios[name].lane!.taken ?? []).filter(([at]) => at === tick).map(([, place]) => place);
            if (landed.length > 1) throw new Error(`${name}: two stacks in tick ${tick}`);
            ready.push({tick, hand: index, landed: landed[0]?.place ?? null, places: [...row.filter(stack => stack !== landed[0]).map(stack => stack.place), ...taken]});
        }
        return ready;
    });
}
