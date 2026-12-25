import { JoinLayout, JoinSplitter, LineEnd } from "../../../../src/entities/belt/join/join-model";
import { GAP, LOADER_TAKE_POSITION, SPLITTER_LANE_LENGTH, STEP } from "../../../../src/entities/belt/join/join-rules";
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
     * With priorities, when a head that the output with the priority refuses goes to the other output while the other input is
     * empty: at once; once the next stack is 64 behind it or there is none; or also in the tick in which every stack behind it
     * has closed up and a part of the step is left over
     */
    refused_head: "at-once" | "next-at-64" | "closed-up";
}

export const RULE: Rule = {
    first_output: "right", first_input: "left", output_memory: "not-taken", input_memory: "not-served", memories: "lane", back_end: "none",
    refused_head: "closed-up",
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
export interface ReferenceInput {
    put_ons: Stack[];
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
    input?: { side: Side; lane: 0 | 1 };
    /** Front first */
    stacks: { id: number; position: number }[];
}

const OTHER: Record<Side, Side> = { left: "right", right: "left" };

export class SplitterReference {
    private readonly lines: Map<string, Line>;
    private readonly splitter: JoinSplitter;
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
        this.splitter = layout.splitters![0];
        for (const side of ["left", "right"] as const) this.splitter.inputs[side].forEach((id, lane) => { this.line(id).input = { side, lane: lane as 0 | 1 }; });
        const memory = () => ({ output: rule.first_output, input: rule.first_input });
        const first = memory();
        this.memory = [first, rule.memories === "lane" ? memory() : first];
    }

    /** Puts on the tick's stacks, moves every stack once and gives them all; a change of an end acts from the next tick */
    tick({ put_ons, ends, extra_step }: ReferenceInput): Stack[] {
        for (const { line, end } of this.pending) {
            const at = this.line(line);
            at.end = end === "loader" && at.end === "shut" ? "opening" : end;
        }
        this.pending = ends;
        for (const { line, id, position } of put_ons) this.insert(this.line(line), { id, position });
        for (const lane of [0, 1] as const) {
            const { inputs, outputs, input_priority } = this.splitter;
            for (const side of ["left", "right"] as const) {
                const path = [this.line(outputs[side][lane])];
                while (path[0].feeds) path.unshift(path[0].feeds);
                for (const line of path) this.move(line);
            }
            const first = input_priority === "none" ? this.memory[lane].input : input_priority;
            for (const side of [first, OTHER[first]]) {
                for (let line: Line | undefined = this.line(inputs[side][lane]); line; line = line.before) this.move(line, side === first);
            }
        }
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

    /**
     * The part of the step that is left for a head once it stands at 0 and every stack behind it on the belts before the
     * splitter has closed up to 64: the head takes its way first, then each gap from the front on what it needs. Notes how
     * far the stacks behind it go. Null when nothing is left. The whole step when the next stack is 64 behind it already.
     */
    private leftAfterClosing(input: Line, from: number, behind: Line["stacks"]): number | null {
        const all = behind.map(stack => ({ ...stack }));
        let offset = input.length;
        for (let line = input.before; line; line = line.before) {
            for (const { id, position } of line.stacks) all.push({ id, position: position + offset });
            offset += line.length;
        }
        if (all.length === 0 || all[0].position - from <= GAP) return STEP - from;
        if (this.rule.refused_head === "next-at-64") return null;
        const closed = [from, ...all.map((stack, i) => stack.position - (i === 0 ? from : all[i - 1].position) - GAP)];
        const left = STEP - closed.reduce((sum, part) => sum + part, 0);
        if (left <= 0) return null;
        all.forEach(({ id, position }, i) => this.closing.set(id, position - (GAP * (i + 1) - left)));
        return left;
    }

    private handOver(input: Line, id: number, from: number, first: boolean, behind: Line["stacks"] = []): boolean {
        const { side, lane } = input.input!;
        const { outputs, input_priority, output_priority } = this.splitter;
        const memory = this.memory[lane];
        let natural = SPLITTER_LANE_LENGTH - input.length + from - STEP;
        const to_back_end = input_priority !== "none" ? side === input_priority
            : this.rule.back_end === "both" || (this.rule.back_end === "first-input" && first);
        const tried = output_priority === "none" ? memory.output : output_priority;
        for (const output_side of [tried, OTHER[tried]]) {
            if (output_priority !== "none" && output_side !== output_priority && this.rule.refused_head !== "at-once"
                && this.line(this.splitter.inputs[OTHER[side]][lane]).stacks.length === 0) {
                const left = this.leftAfterClosing(input, from, behind);
                if (left === null) return false;
                natural = SPLITTER_LANE_LENGTH - input.length - left;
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
            if (this.rule.output_memory === "not-taken") memory.output = OTHER[output_side];
            if (this.rule.output_memory === "switch") memory.output = OTHER[memory.output];
            if (this.rule.input_memory === "not-served") memory.input = OTHER[side];
            return true;
        }
        return false;
    }
}
