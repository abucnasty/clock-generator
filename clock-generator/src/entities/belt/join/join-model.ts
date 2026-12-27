import { hasNearStacks, LaneFront, movedLane } from "./close-stacks";
import {
    CURVE_INNER_LINE_LENGTH, CURVE_OUTER_LINE_LENGTH, GAP, LOADER_TAKE_POSITION, ReceivingEntity, SIDE_LOAD_POINT, SideLoadLane, SPLITTER_LANE_LENGTH, STEP,
    STRAIGHT_LINE_LENGTH, UNDERGROUND_END_LINE_LENGTH,
} from "./join-rules";
import { splitPlaces } from "./split-places";

/**
 * A per-tick model of the belt lines at a join: belt lanes that go onto another belt by a side load or by a splitter.
 * It is fed with put-on events only (where and when a stack comes onto a line) and moves every stack each tick, as the
 * game does on turbo belts. Positions and lengths are whole numbers in 1/256 tile; a position is the distance to the
 * downstream end of the stack's line. The rules and the recordings they are read from:
 * tests/game/mechanics/belt-join/README.md. The numbers: join-rules.ts.
 *
 * A line is one transport line of one entity (a belt, an underground end or its tunnel, a splitter's input or output, a
 * loader), as the game has them: each belt has two, one for each lane.
 */

/** What a line with no line after it does: a loader takes its stacks; a shut end holds them */
export type LineEnd = "loader" | "shut";

export interface JoinLine {
    id: string;
    /** The game's line_length, in 1/256 tile */
    length: number;
    /** The line it feeds in-line: the stacks that leave this line's end go onto it */
    feeds?: string;
    /** At the end of a lane: a loader or a shut end */
    end?: LineEnd;
    /**
     * A line of belts that ends at an underground entrance: with its whole tile, or with its own half alone, the tunnel's half
     * being the next line. An entrance whose own half is the whole line needs no mark.
     */
    entrance?: "whole tile" | "own half";
}

/** A sender lane that goes onto a receiving lane from the side; the sender line is the last line of the sender lane */
export interface SideLoad {
    sender: string;
    /** The line of the receiving lane on the entity that the sender lane goes onto */
    receiver: string;
    lane: SideLoadLane;
    entity: ReceivingEntity;
}

export type SplitterSide = "left" | "right";
export type SplitterPriority = SplitterSide | "none";

/** A splitter, by its lines: for each side, the line of lane 1 and of lane 2 */
export interface JoinSplitter {
    inputs: Record<SplitterSide, [string, string]>;
    outputs: Record<SplitterSide, [string, string]>;
    input_priority: SplitterPriority;
    output_priority: SplitterPriority;
}

export interface JoinLayout {
    lines: JoinLine[];
    side_loads?: SideLoad[];
    splitters?: JoinSplitter[];
    /**
     * Where inserters put stacks down, as the distance to the line's end: a drop cuts the lane before a splitter (`cutBefore`) and
     * splits every other lane (`splitPlaces`).
     */
    drops?: { line: string; spot: number }[];
}

/**
 * A stack put onto a line. A script's insert is put on before the tick's movement (it moves in its own tick); an
 * inserter's drop after it, at the position where it is first seen.
 */
export interface PutOn {
    line: string;
    position: number;
    time: "before-movement" | "after-movement";
}

/** An end changed in a tick acts from the next tick: given with the tick (`TickInput`), or after its movement (`JoinModel.changeEnd`) */
export interface EndChange {
    line: string;
    end: LineEnd;
}

export interface TickInput {
    put_ons?: PutOn[];
    end_changes?: EndChange[];
}

export interface JoinStack {
    /** In the order the stacks were put on, from 1; in a tick, the put-ons before the movement first */
    id: number;
    line: string;
    position: number;
}

interface Stack {
    id: number;
    position: number;
}

interface SplitterInput {
    splitter: Splitter;
    lane: 0 | 1;
    /** Only stacks nearer to this line's end than this count for its head (`cutBefore`); Infinity where all do */
    cut: number;
}

interface Splitter {
    inputs: Record<SplitterSide, [Line, Line]>;
    outputs: Record<SplitterSide, [Line, Line]>;
    input_priority: SplitterSide;
    output_priority: SplitterSide;
}

/** "opening": a shut loader that opens holds its stacks for one tick more and takes its front stack at that tick's end */
type EndState = LineEnd | "opening";

interface Line {
    id: string;
    length: number;
    feeds: Line | null;
    end: EndState | null;
    entrance: JoinLine["entrance"];
    /** As a sender of a side load that lands: its receiving line and side-load point */
    side: { receiver: Line; point: number } | null;
    splitter_input: SplitterInput | null;
    /** The lines that feed it in-line, in the layout's order */
    ups: Line[];
    /** The senders that land on it, in the layout's order */
    senders: Line[];
    /** Front (small position) first */
    stacks: Stack[];
}

/**
 * How many tiles nearer to a splitter than the touched one the game cuts a lane, `behind` the lengths of the lines after it: one
 * after a side load, or two with the inner lane of a turn right behind its tile, and two after a drop. The other numbers are for
 * the forms in which a recording shows another place (tests/game/mechanics/splitter/cut-places.test.ts); a form that no recording
 * shows has the one or two tiles.
 * On an underground entrance: 0, the end of the entrance, before its tunnel. Recorded for a drop with 2, 3, 4, 6, 8 and 9 free
 * tiles and for a side load with 1, 2, 3, 4 and 7. A length that is recorded for one of the two holds for both: a drop with 7 and
 * a side load with 6, 8 or 9 are not recorded.
 */
function tilesToCut(by: "side load" | "drop", entrance: boolean, touched: number, behind: readonly number[]): number {
    const [BELT, INNER, OUTER, END] = [STRAIGHT_LINE_LENGTH, CURVE_INNER_LINE_LENGTH, CURVE_OUTER_LINE_LENGTH, UNDERGROUND_END_LINE_LENGTH];
    const next = (...lengths: number[]) => lengths.every((length, index) => behind[index] === length);
    if (entrance) {
        // where a config states the tunnel's half of the tile by itself, the line after it goes on to the next place it names: the tunnel is known only where that is short
        const tunnel = behind[0] !== END ? behind[0] : behind[1] <= 2 * BELT ? behind[1] : Infinity, free = tunnel / BELT - 1;
        if (free === 0 && by === "side load") return 2;
        if (free <= 1 && by === "drop") return 3;
        // 5 and 10 free tiles are recorded for neither, as the only touch
        if (free !== 5 && free !== 10) return 0;
    }
    if (by === "side load") return next(BELT, INNER, BELT) || next(INNER) && !next(INNER, OUTER) ? 2 : 1;
    if (next(END, 4 * BELT)) return 1;
    return next(END, 2 * BELT) || next(BELT, INNER, BELT) || next(INNER, OUTER, END) || next(OUTER, INNER, END) || touched === OUTER && next(INNER, BELT, BELT) ? 3 : 2;
}

const OTHER: Record<SplitterSide, SplitterSide> = { left: "right", right: "left" };

function whole(value: number, what: string): number {
    if (!Number.isInteger(value)) throw new Error(`${what} is ${value}: positions and lengths are whole 1/256 tiles`);
    return value;
}

function insert(line: Line, stack: Stack): void {
    let index = line.stacks.length;
    while (index > 0 && (line.stacks[index - 1].position > stack.position
        || (line.stacks[index - 1].position === stack.position && line.stacks[index - 1].id > stack.id))) index--;
    line.stacks.splice(index, 0, stack);
}

/** The per-tick model of the lines of one layout. The run of the copies moves an output belt with it (crafting/shared-lanes/output-belt-run.ts). */
export class JoinModel {
    private readonly lines = new Map<string, Line>();
    private readonly order: Line[];
    private pending: EndChange[] = [];
    private next_id = 1;
    /** How far a stack goes in this tick, by its id: those that closed up behind a splitter's head and go on with it */
    private readonly closing = new Map<number, number>();
    /**
     * The places from a lane's end that cut it into pieces (`splitPlaces`), by its last line. A lane that is not in it moves line by line:
     * one whose places are not known, and one that ends at a splitter, since no recording shows near stacks behind a head that waits there.
     */
    private readonly pieces = new Map<Line, number[]>();

    constructor(layout: JoinLayout) {
        for (const spec of layout.lines) {
            if (this.lines.has(spec.id)) throw new Error(`line ${spec.id} is in the layout twice`);
            this.lines.set(spec.id, { id: spec.id, length: whole(spec.length, `the length of line ${spec.id}`), feeds: null,
                end: spec.end ?? null, entrance: spec.entrance, side: null, splitter_input: null, ups: [], senders: [], stacks: [] });
        }
        for (const spec of layout.lines) {
            if (spec.feeds !== undefined) {
                const line = this.line(spec.id);
                if (line.end) throw new Error(`line ${spec.id} has an end and feeds ${spec.feeds}`);
                line.feeds = this.line(spec.feeds);
            }
        }
        const senders = new Set<Line>();
        for (const load of layout.side_loads ?? []) {
            const sender = this.line(load.sender), receiver = this.line(load.receiver);
            if (sender.feeds || sender.end) throw new Error(`line ${load.sender} is a sender of a side load and has a way on of its own`);
            const point = SIDE_LOAD_POINT[load.entity][load.lane];
            // the hood shuts the other lane onto an underground end: it stands at its line's end
            if (point === null) sender.end = "shut";
            else sender.side = { receiver, point };
            senders.add(sender);
        }
        const splitters = (layout.splitters ?? []).map(spec => this.splitter(spec));
        for (const line of this.lines.values()) {
            if (!line.feeds && !line.end && !line.side && !line.splitter_input) {
                throw new Error(`line ${line.id} has no way on: it feeds no line, has no end, is no sender of a side load and no splitter's input`);
            }
        }
        // the lines in-line before each line, and the senders that land on it, in the layout's order
        for (const line of this.lines.values()) {
            if (line.feeds) line.feeds.ups.push(line);
            if (line.side) line.side.receiver.senders.push(line);
        }
        this.order = this.movementOrder(splitters);
        for (const splitter of splitters) for (const line of Object.values(splitter.inputs).flat()) line.splitter_input!.cut = this.cutBefore(line, layout.drops ?? []);
        for (const line of this.order) {
            const places = line.feeds || line.splitter_input ? null : splitPlaces(line, layout.drops ?? []);
            if (places) this.pieces.set(line, places);
        }
    }

    /**
     * Puts on the tick's stacks, moves every stack once, and returns the ids of the stacks put on, in the input's order.
     * An end opens ("opening") only from a change made here, and every opening end is a loader again by the tick's end:
     * so the lines are searched for one only in a tick that opened one. A tick with nothing to put on keeps no record of
     * ids, and the empty list of changes stays as it is.
     */
    tick(input: TickInput = {}): number[] {
        let opened = false;
        for (const change of this.pending) {
            const line = this.line(change.line);
            line.end = change.end === "loader" && line.end === "shut" ? "opening" : change.end;
            if (line.end === "opening") opened = true;
        }
        const changes = input.end_changes ?? [];
        if (changes.length > 0 || this.pending.length > 0) this.pending = changes.map(change => this.endChange(change));
        this.closing.clear();
        const put_ons = input.put_ons ?? [];
        for (const put_on of put_ons) {
            const line = this.line(put_on.line);
            whole(put_on.position, `a put-on's position on line ${put_on.line}`);
            if (put_on.position < 0 || put_on.position >= line.length) {
                throw new Error(`a put-on at ${put_on.position} is not on line ${put_on.line} of length ${line.length}`);
            }
        }
        if (put_ons.length === 0) {
            this.moveAll();
            if (opened) this.takeAtOpenings();
            return [];
        }
        const ids = new Map<PutOn, number>();
        const put = (time: PutOn["time"]) => {
            for (const put_on of put_ons) if (put_on.time === time) {
                const id = this.next_id++;
                ids.set(put_on, id);
                insert(this.line(put_on.line), { id, position: put_on.position });
            }
        };
        put("before-movement");
        this.moveAll();
        put("after-movement");
        if (opened) this.takeAtOpenings();
        return put_ons.map(put_on => ids.get(put_on)!);
    }

    /** At the end of a tick: an opening loader takes its stacks below LOADER_TAKE_POSITION and is a loader again */
    private takeAtOpenings(): void {
        for (const line of this.lines.values()) {
            if (line.end === "opening") {
                line.stacks = line.stacks.filter(stack => stack.position >= LOADER_TAKE_POSITION);
                line.end = "loader";
            }
        }
    }

    /**
     * Changes an end after the last tick's movement, as a script does in that tick: it acts from the next tick, as a change
     * given with the last tick does. A run that changes an end in the tick it has moved uses this, not the next tick's input.
     */
    changeEnd(change: EndChange): void {
        this.pending.push(this.endChange(change));
    }

    /** A line's end and the changes to it that act from the next tick, as a key: equal keys act the same from there */
    endKey(id: string): string {
        return [this.line(id).end, ...this.pending.filter(change => change.line === id).map(change => change.end)].join(">");
    }

    /** Every stack, by id */
    stacks(): JoinStack[] {
        const all: JoinStack[] = [];
        for (const line of this.lines.values()) for (const stack of line.stacks) all.push({ id: stack.id, line: line.id, position: stack.position });
        return all.sort((a, b) => a.id - b.id);
    }

    /** The positions of the stacks on one line, front first: what `stacks` gives for that line, without the others */
    positionsOn(id: string): number[] {
        return this.line(id).stacks.map(stack => stack.position);
    }

    private line(id: string): Line {
        const line = this.lines.get(id);
        if (!line) throw new Error(`line ${id} is not in the layout`);
        return line;
    }

    private endChange(change: EndChange): EndChange {
        if (!this.line(change.line).end) throw new Error(`line ${change.line} has no end to change`);
        return change;
    }

    private splitter(spec: JoinSplitter): Splitter {
        for (const [what, priority] of [["input", spec.input_priority], ["output", spec.output_priority]] as const) {
            if (priority !== "left" && priority !== "right") {
                throw new Error(`a splitter's ${what} priority is "${priority}": the model knows a splitter only with left or right on both`);
            }
        }
        const pair = (ids: [string, string]): [Line, Line] => [this.line(ids[0]), this.line(ids[1])];
        const splitter: Splitter = {
            inputs: { left: pair(spec.inputs.left), right: pair(spec.inputs.right) },
            outputs: { left: pair(spec.outputs.left), right: pair(spec.outputs.right) },
            input_priority: spec.input_priority as SplitterSide,
            output_priority: spec.output_priority as SplitterSide,
        };
        for (const side of ["left", "right"] as const) splitter.inputs[side].forEach((line, lane) => {
            if (line.feeds || line.end || line.side) throw new Error(`line ${line.id} is a splitter's input and has a way on of its own`);
            line.splitter_input = { splitter, lane: lane as 0 | 1, cut: Infinity };
        });
        return splitter;
    }

    /**
     * The lines move one at a time, downstream first: from each end, a line and then the lines in-line before it, and
     * after those the senders that land on it. A splitter's input lines move after both its outputs, the one with the
     * input priority first.
     */
    private movementOrder(splitters: Splitter[]): Line[] {
        const order: Line[] = [];
        const seen = new Set<Line>();
        const visit = (line: Line) => {
            if (seen.has(line)) throw new Error(`line ${line.id} is reached twice: the layout has a loop without a splitter`);
            seen.add(line);
            order.push(line);
            for (const up of line.ups) visit(up);
            for (const sender of line.senders) visit(sender);
        };
        for (const line of this.lines.values()) if (!line.feeds && !line.side && !line.splitter_input) visit(line);
        let waiting = splitters;
        while (waiting.length) {
            const ready = waiting.filter(splitter => (["left", "right"] as const).every(side => splitter.outputs[side].every(line => seen.has(line))));
            if (!ready.length) throw new Error("a splitter's output is not reached from any end");
            for (const splitter of ready) {
                const first = splitter.input_priority;
                for (const side of [first, OTHER[first]]) for (const line of splitter.inputs[side]) visit(line);
            }
            waiting = waiting.filter(splitter => !ready.includes(splitter));
        }
        const missing = [...this.lines.values()].filter(line => !seen.has(line));
        if (missing.length) throw new Error(`lines ${missing.map(line => line.id).join(", ")} are reached from no end`);
        return order;
    }

    /** The lines of a lane stand one after the other in the order, its last line first */
    private moveAll(): void {
        // how many of the next lines have moved with their lane
        let moved = 0;
        for (const line of this.order) {
            if (!line.feeds) moved = this.moveNearStacks(line);
            if (moved > 0) moved--;
            else this.move(line);
        }
    }

    /** Moves the lane that ends with line `last` as a whole, where a piece of it has two stacks nearer than GAP. Gives how many lines it moved, 0 where the lane moves line by line */
    private moveNearStacks(last: Line): number {
        const cuts = this.pieces.get(last);
        if (!cuts) return 0;
        const lane: Line[] = [];
        for (let line: Line | undefined = last; line; line = line.ups[0]) {
            // a lane with two lines before one, or that leads back onto itself, moves line by line
            if (line.ups.length > 1 || line === last.side?.receiver) return 0;
            lane.push(line);
        }
        const stacks: Stack[] = [];
        let offset = 0;
        for (const line of lane) {
            for (const stack of line.stacks) stacks.push({ id: stack.id, position: stack.position + offset });
            offset += line.length;
        }
        const places = stacks.map(stack => stack.position);
        if (!hasNearStacks(places, cuts) || places[0] < 0) return 0;
        // no recording shows a near stack behind one that a loader takes: from where it can be taken in this tick, also by a loader that opens,
        // the lane moves line by line
        if ((last.end === "loader" || last.end === "opening") && places[0] < LOADER_TAKE_POSITION + STEP) return 0;
        const front: LaneFront = last.end === "loader" ? "free" : last.side && places[0] < STEP && this.land(last, stacks[0]) ? "leaves" : "stops";
        if (front === "leaves") stacks.shift();
        movedLane(places, front, cuts).forEach((position, index) => { stacks[index].position = position; });
        let start = 0;
        lane.forEach((line, index) => {
            const from = start, to = index === lane.length - 1 ? Infinity : start + line.length;
            line.stacks = stacks.filter(({ position }) => position >= from && position < to).map(({ id, position }) => ({ id, position: position - from }));
            start = to;
        });
        return lane.length;
    }

    /**
     * Moves the stacks of one line, front first, in place: a stack that stays on the line gets its new position and goes
     * to the next kept slot of the same list (never ahead of the stack being moved), and the list is cut to the kept
     * stacks at the end. Nothing this calls reads or changes this line: a head lands on its receiving lane, goes onto a
     * splitter's output or onto the line it feeds, and the stack ahead on the path is on the lines it feeds; a sender of a
     * side load, a splitter's input and a line in a layout without loops are none of those. The stacks are this model's
     * own (`stacks` and `positionsOn` give copies), so changing them in place is the same as making new ones.
     */
    private move(line: Line): void {
        const stacks = line.stacks;
        const count = stacks.length;
        if (count === 0) return;
        let kept = 0;
        for (let at = 0; at < count; at++) {
            const stack = stacks[at];
            if (kept === 0 && stack.position - STEP < 0 && (line.side || line.splitter_input)) {
                // a side head lands or a splitter's head goes onto an output; else it stands at its line's end
                if (line.side ? this.land(line, stack) : this.handOver(line, stack, stacks.slice(at + 1))) continue;
                stack.position = 0;
                stacks[kept++] = stack;
                continue;
            }
            const ahead = kept > 0 ? stacks[kept - 1].position : this.aheadOnPath(line);
            let position = stack.position - STEP;
            if (ahead !== null) position = Math.min(stack.position, Math.max(position, ahead + GAP));
            const closing = this.closing.get(stack.id);
            if (closing !== undefined) position = stack.position - closing;
            if (line.end === "loader" && position < LOADER_TAKE_POSITION) continue;
            if (position < 0) {
                if (line.feeds) {
                    insert(line.feeds, { id: stack.id, position: line.feeds.length + position });
                    continue;
                }
                position = 0;
            }
            stack.position = position;
            stacks[kept++] = stack;
        }
        stacks.length = kept;
    }

    /** The last stack on the lines that `line` feeds in-line (moved already in this tick), in `line`'s positions */
    private aheadOnPath(line: Line): number | null {
        let offset = 0;
        for (let next = line.feeds; next; next = next.feeds) {
            offset -= next.length;
            if (next.stacks.length) return next.stacks[next.stacks.length - 1].position + offset;
        }
        return null;
    }

    /**
     * A side head whose step would take it past its line's end lands at the first spot at or behind S - STEP + p that is
     * GAP clear of the receiving lane's stacks: a stack of the receiving lane at or ahead of the spot, or at or past S,
     * goes first. Only if that spot is at most S + GAP - 1; else the head stands.
     */
    private land(sender: Line, stack: Stack): boolean {
        const { receiver, point } = sender.side!;
        let spot = point - STEP + stack.position;
        // a stack further than GAP behind the first spot never moves it, nor one past the last spot that can land
        const near = this.receivingLane(receiver, spot - GAP, point + GAP - 1);
        for (let moved = true; moved;) {
            moved = false;
            for (const position of near) {
                if (spot - GAP < position && (position <= spot || position <= point)) {
                    spot = position + GAP;
                    moved = true;
                }
            }
        }
        if (spot > point + GAP - 1) return false;
        let line = receiver;
        while (spot >= line.length && line.ups.length) {
            spot -= line.length;
            line = line.ups[0];
        }
        insert(line, { id: stack.id, position: spot });
        return true;
    }

    /** The positions of the receiving lane's stacks from `low` to `high`, in the receiving line's positions */
    private receivingLane(receiver: Line, low: number, high: number): number[] {
        const positions: number[] = [];
        const add = (line: Line, offset: number) => {
            for (const stack of line.stacks) if (stack.position + offset >= low && stack.position + offset <= high) positions.push(stack.position + offset);
        };
        add(receiver, 0);
        for (let line = receiver, offset = 0; line.ups.length && offset <= high;) {
            offset += line.length;
            line = line.ups[0];
            add(line, offset);
        }
        for (let line = receiver, offset = 0; line.feeds && offset > low;) {
            line = line.feeds;
            offset -= line.length;
            add(line, offset);
        }
        return positions.sort((a, b) => a - b);
    }

    /**
     * A splitter's head whose step would take it past its input line's end goes onto the output with the output priority,
     * else, when it does not wait (`leftForOther`), onto the other, on its own lane, at SPLITTER_LANE_LENGTH - input length
     * less the rest of its step (its natural spot). An output takes it GAP behind the stack ahead on its path (the output's
     * last stack, or one on the lines after the output line) when its natural spot is nearer than that, if that is on the
     * output line; past the output's back end, at the back end only for the head of the input with the input priority,
     * and only when the back end is behind that stack.
     */
    private handOver(input: Line, stack: Stack, behind: Stack[]): boolean {
        const { splitter, lane } = input.splitter_input!;
        const priority = splitter.inputs[splitter.input_priority][lane] === input;
        const goesOnto = (output: Line, left: number): boolean => {
            const natural = SPLITTER_LANE_LENGTH - input.length - left;
            const back = output.length - 1;
            // the stack ahead on the head's path: the output's last stack, or one on the lines after it (rule 1)
            const last = this.lastTwo(output)[0] ?? null;
            let spot: number | null = last === null ? natural : Math.max(natural, last + GAP);
            if (spot > back) spot = priority && last! < back ? back : null;
            if (spot === null) return false;
            insert(output, { id: stack.id, position: spot });
            return true;
        };
        const first = splitter.outputs[splitter.output_priority][lane];
        if (goesOnto(first, STEP - stack.position)) return true;
        const other_input = splitter.inputs[priority ? OTHER[splitter.input_priority] : splitter.input_priority][lane];
        const going = this.leftForOther(input, stack.position, behind, first, priority, other_input);
        if (going === null || !goesOnto(splitter.outputs[OTHER[splitter.output_priority]][lane], going.left)) return false;
        for (const [id, way] of going.closing) this.closing.set(id, way);
        return true;
    }

    /**
     * What is left of the step at 0 for a head at `from` that the output with the priority, `full`, has no room for: with it
     * the head goes onto the other output. Null when it waits at 0 (tests/game/mechanics/splitter/README.md):
     * - The head of the input without the priority waits while the last two stacks on `full` are more than GAP apart. That it
     *   does so with a near stack on the other input too is not measured.
     * - The front stack of the other input lets the head go when its way to its line's end and the room behind the last stack
     *   on `full` are together at most STEP + GAP.
     * - Else the stacks behind the head up to the cut (`cutBefore`) count. With the nearest one GAP behind, the head goes. If
     *   not, they first close up to GAP, the nearest gap first, and that takes from the head's step; those that closed up go
     *   on with the head by what is left (`closing`: how far each goes, by its id). With none up to a cut the head waits; with none and no cut it goes.
     */
    private leftForOther(input: Line, from: number, behind: Stack[], full: Line, priority: boolean, other_input: Line): { left: number; closing: [number, number][] } | null {
        const whole = { left: STEP - from, closing: [] };
        const [last, ahead_of_last] = this.lastTwo(full);
        if (!priority && !(last - ahead_of_last <= GAP)) return null;
        const front = other_input.stacks[0] ?? this.stacksBefore(other_input)[0];
        if (front && front.position + full.length - last <= STEP + GAP) return whole;
        const all = [...behind, ...this.stacksBefore(input)], { cut } = input.splitter_input!;
        if (all.length ? all[0].position - from <= GAP : cut === Infinity) return whole;
        const counted = all.filter(({ position }) => position < cut);
        if (!counted.length) return null;
        let { left } = whole, ahead = from, place = 0;
        const places = counted.map(({ position }) => {
            // a stack nearer than GAP keeps its distance
            const gap = Math.min(position - ahead, GAP);
            left -= position - ahead - gap;
            ahead = position;
            return (place += gap);
        });
        return left <= 0 ? null : { left, closing: counted.map(({ id, position }, i) => [id, position - places[i] + left]) };
    }

    /** The positions of the last two stacks on an output and the lines after it, the last one first, in the output's positions */
    private lastTwo(output: Line): number[] {
        const last: number[] = [];
        let offset = 0;
        for (let line: Line | null = output; line && last.length < 2; line = line.feeds) {
            for (const { position } of line.stacks.slice(-2).reverse()) last.push(position + offset);
            offset -= line.feeds?.length ?? 0;
        }
        return last;
    }

    /** The stacks on the lines before `line`, front first, in its positions */
    private stacksBefore(line: Line): Stack[] {
        const all: Stack[] = [];
        let offset = line.length;
        for (let up = line.ups[0]; up; up = up.ups[0]) {
            for (const { id, position } of up.stacks) all.push({ id, position: position + offset });
            offset += up.length;
        }
        return all;
    }

    /**
     * Where the stacks before a splitter's input line stop to count for its head, in that line's positions. Each side load and
     * each inserter's drop cuts the lane `tilesToCut` tiles nearer to the splitter; the nearest cut holds, and there is none
     * where fewer tiles are left. From the lane's start on, a drop that lies before the cut of an earlier touch makes no cut of
     * its own, nor does a side load that lies before the cut of an earlier drop; on one tile the side load comes first.
     * The game makes a cut some time after the first stack comes onto the tile (within 948 ticks of the build in the
     * recordings), the model has it from the start. The game can make a lane whole again long after its last drop, the model
     * keeps the cut. A line longer than a tile counts as straight belts, before an entrance's own half where it ends at one.
     * Recorded: tests/game/mechanics/splitter/cut-places.test.ts; what is not: README.md there.
     */
    private cutBefore(input: Line, drops: NonNullable<JoinLayout["drops"]>): number {
        /** The downstream edges of the tiles from the input line back */
        const edges: number[] = [];
        /** The lengths of the lines behind the one looked at, the nearest to it first */
        const behind: number[] = [];
        const touches: { by: "side load" | "drop"; tile: number; cut: number }[] = [];
        let offset = input.length;
        const pass = (length: number, half = 0) => {
            if (half) edges.push(offset);
            const belts = length - half, tiles = belts > CURVE_OUTER_LINE_LENGTH ? Math.ceil(belts / STRAIGHT_LINE_LENGTH) : belts > 0 ? 1 : 0;
            for (let tile = 0; tile < tiles; tile++) edges.push(offset + half + tile * STRAIGHT_LINE_LENGTH);
            behind.unshift(length);
            offset += length;
        };
        for (let line = input.ups[0]; line; line = line.ups[0]) {
            // of an entrance's tile, the last half is the tunnel's: a piece of its own, as `outputBeltJoinOf` has it for a side load
            const tunnel_half = line.entrance === "whole tile" ? UNDERGROUND_END_LINE_LENGTH : 0;
            if (tunnel_half) pass(tunnel_half);
            const length = line.length - tunnel_half, half = line.entrance ? UNDERGROUND_END_LINE_LENGTH : 0;
            const touch = (by: "side load" | "drop", entrance: boolean, tile: number) => {
                const tiles = tilesToCut(by, entrance, length, behind);
                touches.push({ by, tile, cut: tiles ? edges.filter(edge => edge < tile).at(-tiles) ?? Infinity : tile });
            };
            for (const { spot } of drops.filter(drop => drop.line === line.id)) {
                const from_end = spot - tunnel_half;
                // with no mark, the spot on a line of half a tile shows whether it is an entrance's or an exit's
                if (half ? from_end < half : length === UNDERGROUND_END_LINE_LENGTH && spot < length / 2) touch("drop", true, offset);
                else touch("drop", false, offset + half + Math.floor((from_end - half) / STRAIGHT_LINE_LENGTH) * STRAIGHT_LINE_LENGTH);
            }
            if (line.senders.length) touch("side load", line.senders.some(({ side }) => side!.point === SIDE_LOAD_POINT["underground-entrance"].upstream), offset);
            pass(length, half);
        }
        let cut = Infinity, cut_by: "side load" | "drop" | null = null;
        for (const touch of touches.reverse()) {
            if (touch.tile >= cut && (touch.by === "drop" || cut_by === "drop")) continue;
            if (touch.cut < cut) ({ cut, by: cut_by } = touch);
        }
        return cut;
    }
}
