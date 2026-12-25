import { JoinLayout, JoinSplitter, LineEnd } from "../../../../src/entities/belt/join/join-model";
import { GAP, LOADER_TAKE_POSITION, SIDE_LOAD_POINT, SPLITTER_LANE_LENGTH, STEP } from "../../../../src/entities/belt/join/join-rules";
import type { Side } from "./cases";

/**
 * A reference of one splitter for the tests of this family only: the movement of the join model
 * (src/entities/belt/join/join-model.ts) with a rule for a splitter without priorities, which that model refuses. With
 * priorities it is that model's splitter but for a head that the output with the priority refuses (`refused_head`), so the
 * committed belt join recordings check its movement. See README.md.
 */

/** The rules. Every other value than RULE's is a rule the copies are to tell apart from it. */
export interface Rule {
    /** The output and the input a lane tries first at the start; the first input was left open until the first run gave it */
    first_output: Side;
    first_input: Side;
    /** What a lane tries first after a stack: the output it did not go to, the other than before whichever took it, or always the same */
    output_memory: "not-taken" | "switch" | "fixed";
    /** Which input goes first after a stack: the one that did not hand it over, or always the same */
    input_memory: "not-served" | "fixed";
    /** Each lane has memories of its own, or both lanes share them */
    memories: "lane" | "splitter";
    /** Whose head goes to an output's back end when the spot behind the stack ahead is past it */
    back_end: "none" | "first-input" | "both";
    /**
     * With priorities, when a head that the output with the priority refuses goes to the other output while no stack on the
     * other input lets it go (`other_input`): at once; once the next stack is 64 behind it or there is none; or also in the tick in which every stack behind it
     * has closed up and a part of the step is left over
     */
    refused_head: "at-once" | "next-at-64" | "closed-up";
    /**
     * Which front stack of the other input lets a refused head go at once: one whose way to the end of that input and the room
     * behind the last stack of the refusing output are together at most a step and a gap (96), or any
     */
    other_input: "within-96" | "any";
    /**
     * With priorities, when an output that has no room for a head of the input without the priority may send it to the other
     * output: only while its last two stacks are 64 apart, or also while the last one still comes up to the one ahead of it
     */
    refusing_output: "closed-up" | "any";
}

export const RULE: Rule = {
    first_output: "right", first_input: "left", output_memory: "not-taken", input_memory: "not-served", memories: "lane", back_end: "none",
    refused_head: "closed-up", other_input: "within-96", refusing_output: "closed-up",
};

/** Rules that differ from RULE in one part */
export const OTHER_RULES: Record<string, Partial<Rule>> = {
    "first output left": { first_output: "left" },
    "first input right": { first_input: "right" },
    "the output switches after every stack": { output_memory: "switch" },
    "one output always first": { output_memory: "fixed" },
    "one input always first": { input_memory: "fixed" },
    "both lanes share the memories": { memories: "splitter" },
    "the first input goes to the back end": { back_end: "first-input" },
    "both inputs go to the back end": { back_end: "both" },
};

export interface Stack { id: number; line: string; position: number }
/**
 * From a tick on, stacks at `at` or further from the downstream edge of a splitter's input line do not count any more for a
 * refused head of that line. The recordings give the tick and the place (side-load-cases.ts): both are measured, copy by copy.
 */
export interface Cut { line: string; at: number }
/** A cut as the recordings give it: from which tick on at the earliest and at the latest. Every tick between gives the same rows */
export interface MeasuredCut extends Cut { from: number; to: number }
export interface ReferenceInput {
    put_ons: Stack[];
    /** Stacks that an inserter puts on after the tick's movement */
    drops?: Stack[];
    /** The cuts that act from this tick's movement on. A later cut of a lane takes the place of the earlier one */
    cuts?: Cut[];
    ends: { line: string; end: LineEnd }[];
    /** A stack that goes one step further on after the tick's movement (EXTRA_STEPS in cases.ts) */
    extra_step?: number;
}

interface Line {
    id: string;
    length: number;
    feeds?: Line;
    end?: LineEnd | "opening";
    before?: Line;
    /** The head of this line goes onto `receiver` from the side, at `point`; `senders` are the lines that do so onto this one */
    side?: { receiver: Line; point: number };
    senders?: Line[];
    input?: { side: Side; lane: 0 | 1 };
    /** Front first */
    stacks: { id: number; position: number }[];
}

const OTHER: Record<Side, Side> = { left: "right", right: "left" };

export class SplitterReference {
    private readonly lines: Map<string, Line>;
    private readonly splitter: JoinSplitter;
    /** The lines that every output's way ends on: with an output that goes onto another belt from the side, that belt's last line */
    private readonly last_lines: Line[];
    private readonly cuts = new Map<Line, number>();
    private readonly memory: { output: Side; input: Side }[];
    private pending: ReferenceInput["ends"] = [];
    /** How far the stacks behind a head that went after they closed up go in this tick, by their numbers */
    private readonly closing = new Map<number, number>();

    constructor(layout: JoinLayout, private readonly rule: Rule = RULE) {
        this.lines = new Map(layout.lines.map(({ id, length, end }): [string, Line] => [id, { id, length, end, stacks: [] }]));
        for (const { id, feeds } of layout.lines) if (feeds !== undefined) {
            this.line(id).feeds = this.line(feeds);
            this.line(feeds).before = this.line(id);
        }
        for (const { sender, receiver, lane, entity } of layout.side_loads ?? []) {
            this.line(sender).side = { receiver: this.line(receiver), point: SIDE_LOAD_POINT[entity][lane]! };
            (this.line(receiver).senders ??= []).push(this.line(sender));
        }
        this.splitter = layout.splitters![0];
        for (const side of ["left", "right"] as const) this.splitter.inputs[side].forEach((id, lane) => { this.line(id).input = { side, lane: lane as 0 | 1 }; });
        this.last_lines = [...this.lines.values()].filter(line => !line.feeds && !line.side && !line.input);
        const memory = () => ({ output: rule.first_output, input: rule.first_input });
        const first = memory();
        this.memory = [first, rule.memories === "lane" ? memory() : first];
    }

    /** Puts on the tick's stacks, moves every stack once and gives them all; a change of an end acts from the next tick */
    tick({ put_ons, drops = [], cuts = [], ends, extra_step }: ReferenceInput): Stack[] {
        for (const { line, end } of this.pending) {
            const at = this.line(line);
            at.end = end === "loader" && at.end === "shut" ? "opening" : end;
        }
        this.pending = ends;
        for (const { line, id, position } of put_ons) this.insert(this.line(line), { id, position });
        for (const { line, at } of cuts) this.cuts.set(this.line(line), at);
        for (const line of this.last_lines) this.moveBack(line);
        for (const lane of [0, 1] as const) {
            const { inputs, input_priority } = this.splitter;
            const first = input_priority === "none" ? this.memory[lane].input : input_priority;
            for (const side of [first, OTHER[first]]) {
                this.moveBack(this.line(inputs[side][lane]), side === first);
            }
        }
        for (const { line, id, position } of drops) this.insert(this.line(line), { id, position });
        for (const line of this.lines.values()) if (line.end === "opening") {
            line.stacks = line.stacks.filter(stack => stack.position >= LOADER_TAKE_POSITION);
            line.end = "loader";
        }
        if (extra_step !== undefined) for (const line of this.lines.values()) for (const stack of line.stacks) if (stack.id === extra_step) stack.position -= STEP;
        return this.stacks();
    }

    /**
     * Whether a script's insert at `position` is done, before the tick's movement: not where a stack stands. Read from the
     * splitter copies of the belt join family: done 18 and more behind the last stack, refused on its spot.
     */
    hasRoom(line: string, position: number): boolean {
        return this.line(line).stacks.every(stack => stack.position !== position);
    }

    private stacks(): Stack[] {
        return [...this.lines.values()].flatMap(line => line.stacks.map(stack => ({ ...stack, line: line.id })));
    }

    private line(id: string): Line {
        const line = this.lines.get(id);
        if (!line) throw new Error(`line ${id} is not in the layout`);
        return line;
    }

    private insert(line: Line, stack: { id: number; position: number }): void {
        line.stacks.push(stack);
        line.stacks.sort((a, b) => a.position - b.position);
    }

    /** Moves a line, those before it and then the side belts onto it, as the join model orders them */
    private moveBack(line: Line, first = false): void {
        this.move(line, first);
        if (line.before) this.moveBack(line.before, first);
        for (const sender of line.senders ?? []) this.moveBack(sender, first);
    }

    private move(line: Line, first = false): void {
        const stacks = line.stacks;
        line.stacks = [];
        for (const [i, { id, position: from }] of stacks.entries()) {
            const ahead = line.stacks.at(-1)?.position ?? (line.input ? null : this.lastAfter(line));
            let position = Math.min(from, Math.max(from - STEP, ahead === null ? -Infinity : ahead + GAP));
            const closing = this.closing.get(id);
            if (closing !== undefined) position = from - closing;
            this.closing.delete(id);
            if (line.end === "loader" && position < LOADER_TAKE_POSITION) continue;
            if (position < 0) {
                if (line.input && this.handOver(line, id, from, first, stacks.slice(i + 1))) continue;
                if (line.side && this.land(line.side, id, from)) continue;
                if (line.feeds) {
                    this.insert(line.feeds, { id, position: line.feeds.length + position });
                    continue;
                }
                position = 0;
            }
            line.stacks.push({ id, position });
        }
    }

    /** The last stack on the lines after `line`, in `line`'s positions */
    private lastAfter(line: Line): number | null {
        let offset = 0;
        for (let next = line.feeds; next; next = next.feeds) {
            offset -= next.length;
            if (next.stacks.length) return next.stacks.at(-1)!.position + offset;
        }
        return null;
    }

    /** The stacks on the lines before `line`, front first, in `line`'s positions; a side belt is no line before another */
    private stacksBefore(line: Line): Line["stacks"] {
        const all: Line["stacks"] = [];
        let offset = line.length;
        for (let at = line.before; at; at = at.before) {
            for (const { id, position } of at.stacks) all.push({ id, position: position + offset });
            offset += at.length;
        }
        return all;
    }

    /** A head comes onto a belt from the side as in the join model (`land` in join-model.ts) */
    private land({ receiver, point }: NonNullable<Line["side"]>, id: number, from: number): boolean {
        const near = [this.lastAfter(receiver) ?? -Infinity, ...receiver.stacks.map(({ position }) => position), ...this.stacksBefore(receiver).map(({ position }) => position)];
        let spot = point - STEP + from;
        for (const position of near) if (spot - GAP < position && (position <= spot || position <= point)) spot = position + GAP;
        if (spot >= point + GAP) return false;
        if (spot < receiver.length) this.insert(receiver, { id, position: spot });
        else this.insert(receiver.before!, { id, position: spot - receiver.length });
        return true;
    }

    /**
     * The part of the step that is left for a head once it stands at 0 and every stack behind it on the belts before the
     * splitter has closed up to 64: the head takes its way first, then each gap from the front on what it needs. With it, how
     * far each stack behind goes in this tick when the head does go over. Null when nothing is left. The whole step when the
     * next stack is 64 behind it already. After a cut of the lane only the stacks up to it close up, and with none there the
     * head goes only when the next stack behind the cut is 64 behind it.
     */
    private leftAfterClosing(input: Line, from: number, behind: Line["stacks"]): { left: number; closing: [number, number][] } | null {
        const before = [...behind, ...this.stacksBefore(input)], cut = this.cuts.get(input) ?? Infinity;
        const all = before.filter(({ position }) => position < cut);
        if (all.length === 0 && cut !== Infinity && !(before[0]?.position - from <= GAP)) return null;
        if (all.length === 0 || all[0].position - from <= GAP) return { left: STEP - from, closing: [] };
        if (this.rule.refused_head === "next-at-64") return null;
        let left = STEP - from, place = 0, ahead = from;
        const places = all.map(({ position }) => {
            // a stack nearer than 64 keeps its distance
            const gap = Math.min(position - ahead, GAP);
            left -= position - ahead - gap;
            ahead = position;
            return (place += gap);
        });
        return left <= 0 ? null : { left, closing: all.map(({ id, position }, i) => [id, position - (places[i] - left)]) };
    }

    /** Whether the front stack of the other input lets a head go that the output with the priority refuses */
    private letsGo(other: Line, refusing: Line): boolean {
        const front = (other.stacks[0] ?? this.stacksBefore(other)[0])?.position;
        if (front === undefined || this.rule.other_input === "any") return front !== undefined;
        const last = refusing.stacks.at(-1)?.position ?? this.lastAfter(refusing)!;
        return front + refusing.length - last <= STEP + GAP;
    }

    /** Whether the last two stacks on an output and the lines after it are 64 apart */
    private closedUp(output: Line): boolean {
        const last: number[] = [];
        let offset = 0;
        for (let line: Line | undefined = output; line && last.length < 2; line = line.feeds) {
            last.push(...line.stacks.slice(-2).reverse().map(({ position }) => position + offset));
            offset -= line.feeds?.length ?? 0;
        }
        return last.length > 1 && last[0] - last[1] <= GAP;
    }

    private handOver(input: Line, id: number, from: number, first: boolean, behind: Line["stacks"] = []): boolean {
        const { side, lane } = input.input!;
        const { outputs, input_priority, output_priority } = this.splitter;
        const memory = this.memory[lane];
        let natural = SPLITTER_LANE_LENGTH - input.length + from - STEP;
        let closing: [number, number][] = [];
        const to_back_end = input_priority !== "none" ? side === input_priority
            : this.rule.back_end === "both" || (this.rule.back_end === "first-input" && first);
        const tried = output_priority === "none" ? memory.output : output_priority;
        for (const output_side of [tried, OTHER[tried]]) {
            const by_priority = output_priority !== "none" && output_side !== output_priority;
            // the input with the priority is refused only by a stack at the back end, and then the output is full
            if (by_priority && !to_back_end && this.rule.refusing_output === "closed-up" && !this.closedUp(this.line(outputs[output_priority][lane]))) return false;
            if (by_priority && this.rule.refused_head !== "at-once"
                && !this.letsGo(this.line(this.splitter.inputs[OTHER[side]][lane]), this.line(outputs[output_priority][lane]))) {
                const after = this.leftAfterClosing(input, from, behind);
                if (after === null) return false;
                natural = SPLITTER_LANE_LENGTH - input.length - after.left;
                closing = after.closing;
            }
            const output = this.line(outputs[output_side][lane]);
            const back = output.length - 1;
            const last = output.stacks.at(-1)?.position ?? this.lastAfter(output);
            let spot = last === null ? natural : Math.max(natural, last + GAP);
            if (spot > back) {
                if (!to_back_end || last === null || last >= back) continue;
                spot = back;
            }
            this.insert(output, { id, position: spot });
            for (const [stack, way] of closing) this.closing.set(stack, way);
            if (this.rule.output_memory === "not-taken") memory.output = OTHER[output_side];
            if (this.rule.output_memory === "switch") memory.output = OTHER[memory.output];
            if (this.rule.input_memory === "not-served") memory.input = OTHER[side];
            return true;
        }
        return false;
    }
}
