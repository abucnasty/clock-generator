import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { copySpacingOf, OutputBelt, outputBeltGeometry } from "../config/output-belt";
import { EndChange, JoinLayout, JoinLine, JoinModel, JoinSplitter, JoinStack, LineEnd, PutOn, SideLoad, SplitterSide, TickInput } from "../entities/belt/join/join-model";
import { GAP, LOADER_LINE_LENGTH, LOADER_TAKE_POSITION, SIDE_LOAD_POINT, SPLITTER_INPUT_LINE_LENGTH, SPLITTER_LANE_LENGTH, SPLITTER_OUTPUT_LINE_LENGTH, STEP, STRAIGHT_LINE_LENGTH, UNDERGROUND_END_LINE_LENGTH } from "../entities/belt/join/join-rules";
import { OutputBeltJoin, outputBeltJoinOf } from "../entities/belt/join/output-belt-join";


/*
 * The output belt's model moves its stacks in place, keeps the copies' hands in place and skips the work of a tick with no
 * input (join-model.ts `move`, `tick`; output-belt-run.ts `advanceTo`, `handDone`). Compared here, tick by tick on random
 * input, with the model as it was before: the classes below are the old join model and the old run of the output belt,
 * copied as they were (476ee8f5), each on its own copy of the old model.
 */

// ---- the old join model (join-model.ts at 476ee8f5), unchanged but for its name ----

interface OldStack {
    id: number;
    position: number;
}

interface OldSplitterInput {
    splitter: OldSplitter;
    lane: 0 | 1;
}

interface OldSplitter {
    inputs: Record<SplitterSide, [OldLine, OldLine]>;
    outputs: Record<SplitterSide, [OldLine, OldLine]>;
    input_priority: SplitterSide;
    output_priority: SplitterSide;
}

type OldEndState = LineEnd | "opening";

interface OldLine {
    id: string;
    length: number;
    feeds: OldLine | null;
    end: OldEndState | null;
    side: { receiver: OldLine; point: number } | null;
    splitter_input: OldSplitterInput | null;
    ups: OldLine[];
    senders: OldLine[];
    stacks: OldStack[];
}

const OTHER: Record<SplitterSide, SplitterSide> = { left: "right", right: "left" };

function whole(value: number, what: string): number {
    if (!Number.isInteger(value)) throw new Error(`${what} is ${value}: positions and lengths are whole 1/256 tiles`);
    return value;
}

function oldInsert(line: OldLine, stack: OldStack): void {
    let index = line.stacks.length;
    while (index > 0 && (line.stacks[index - 1].position > stack.position
        || (line.stacks[index - 1].position === stack.position && line.stacks[index - 1].id > stack.id))) index--;
    line.stacks.splice(index, 0, stack);
}

class OldJoinModel {
    private readonly lines = new Map<string, OldLine>();
    private readonly order: OldLine[];
    private pending: EndChange[] = [];
    private next_id = 1;

    constructor(layout: JoinLayout) {
        for (const spec of layout.lines) {
            if (this.lines.has(spec.id)) throw new Error(`line ${spec.id} is in the layout twice`);
            this.lines.set(spec.id, { id: spec.id, length: whole(spec.length, `the length of line ${spec.id}`), feeds: null,
                end: spec.end ?? null, side: null, splitter_input: null, ups: [], senders: [], stacks: [] });
        }
        for (const spec of layout.lines) {
            if (spec.feeds !== undefined) {
                const line = this.line(spec.id);
                if (line.end) throw new Error(`line ${spec.id} has an end and feeds ${spec.feeds}`);
                line.feeds = this.line(spec.feeds);
            }
        }
        const senders = new Set<OldLine>();
        for (const load of layout.side_loads ?? []) {
            const sender = this.line(load.sender), receiver = this.line(load.receiver);
            if (sender.feeds || sender.end) throw new Error(`line ${load.sender} is a sender of a side load and has a way on of its own`);
            const point = SIDE_LOAD_POINT[load.entity][load.lane];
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
        for (const line of this.lines.values()) {
            if (line.feeds) line.feeds.ups.push(line);
            if (line.side) line.side.receiver.senders.push(line);
        }
        this.order = this.movementOrder(splitters);
    }

    tick(input: TickInput = {}): number[] {
        for (const change of this.pending) {
            const line = this.line(change.line);
            line.end = change.end === "loader" && line.end === "shut" ? "opening" : change.end;
        }
        this.pending = (input.end_changes ?? []).map(change => this.endChange(change));
        const put_ons = input.put_ons ?? [];
        for (const put_on of put_ons) {
            const line = this.line(put_on.line);
            whole(put_on.position, `a put-on's position on line ${put_on.line}`);
            if (put_on.position < 0 || put_on.position >= line.length) {
                throw new Error(`a put-on at ${put_on.position} is not on line ${put_on.line} of length ${line.length}`);
            }
        }
        const ids = new Map<PutOn, number>();
        const put = (time: PutOn["time"]) => {
            for (const put_on of put_ons) if (put_on.time === time) {
                const id = this.next_id++;
                ids.set(put_on, id);
                oldInsert(this.line(put_on.line), { id, position: put_on.position });
            }
        };
        put("before-movement");
        for (const line of this.order) this.move(line);
        put("after-movement");
        for (const line of this.lines.values()) {
            if (line.end === "opening") {
                line.stacks = line.stacks.filter(stack => stack.position >= LOADER_TAKE_POSITION);
                line.end = "loader";
            }
        }
        return put_ons.map(put_on => ids.get(put_on)!);
    }

    changeEnd(change: EndChange): void {
        this.pending.push(this.endChange(change));
    }

    endKey(id: string): string {
        return [this.line(id).end, ...this.pending.filter(change => change.line === id).map(change => change.end)].join(">");
    }

    stacks(): JoinStack[] {
        const all: JoinStack[] = [];
        for (const line of this.lines.values()) for (const stack of line.stacks) all.push({ id: stack.id, line: line.id, position: stack.position });
        return all.sort((a, b) => a.id - b.id);
    }

    positionsOn(id: string): number[] {
        return this.line(id).stacks.map(stack => stack.position);
    }

    private line(id: string): OldLine {
        const line = this.lines.get(id);
        if (!line) throw new Error(`line ${id} is not in the layout`);
        return line;
    }

    private endChange(change: EndChange): EndChange {
        if (!this.line(change.line).end) throw new Error(`line ${change.line} has no end to change`);
        return change;
    }

    private splitter(spec: JoinSplitter): OldSplitter {
        for (const [what, priority] of [["input", spec.input_priority], ["output", spec.output_priority]] as const) {
            if (priority !== "left" && priority !== "right") {
                throw new Error(`a splitter's ${what} priority is "${priority}": the model knows a splitter only with left or right on both`);
            }
        }
        const pair = (ids: [string, string]): [OldLine, OldLine] => [this.line(ids[0]), this.line(ids[1])];
        const splitter: OldSplitter = {
            inputs: { left: pair(spec.inputs.left), right: pair(spec.inputs.right) },
            outputs: { left: pair(spec.outputs.left), right: pair(spec.outputs.right) },
            input_priority: spec.input_priority as SplitterSide,
            output_priority: spec.output_priority as SplitterSide,
        };
        for (const side of ["left", "right"] as const) splitter.inputs[side].forEach((line, lane) => {
            if (line.feeds || line.end || line.side) throw new Error(`line ${line.id} is a splitter's input and has a way on of its own`);
            line.splitter_input = { splitter, lane: lane as 0 | 1 };
        });
        return splitter;
    }

    private movementOrder(splitters: OldSplitter[]): OldLine[] {
        const order: OldLine[] = [];
        const seen = new Set<OldLine>();
        const visit = (line: OldLine) => {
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

    private move(line: OldLine): void {
        const keep: OldStack[] = [];
        for (const stack of line.stacks) {
            if (!keep.length && stack.position - STEP < 0 && (line.side || line.splitter_input)) {
                if (line.side ? this.land(line, stack) : this.handOver(line, stack)) continue;
                keep.push({ id: stack.id, position: 0 });
                continue;
            }
            const ahead = keep.length ? keep[keep.length - 1].position : this.aheadOnPath(line);
            let position = stack.position - STEP;
            if (ahead !== null) position = Math.min(stack.position, Math.max(position, ahead + GAP));
            if (line.end === "loader" && position < LOADER_TAKE_POSITION) continue;
            if (position < 0) {
                if (line.feeds) {
                    oldInsert(line.feeds, { id: stack.id, position: line.feeds.length + position });
                    continue;
                }
                position = 0;
            }
            keep.push({ id: stack.id, position });
        }
        line.stacks = keep;
    }

    private aheadOnPath(line: OldLine): number | null {
        let offset = 0;
        for (let next = line.feeds; next; next = next.feeds) {
            offset -= next.length;
            if (next.stacks.length) return next.stacks[next.stacks.length - 1].position + offset;
        }
        return null;
    }

    private land(sender: OldLine, stack: OldStack): boolean {
        const { receiver, point } = sender.side!;
        let spot = point - STEP + stack.position;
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
        oldInsert(line, { id: stack.id, position: spot });
        return true;
    }

    private receivingLane(receiver: OldLine, low: number, high: number): number[] {
        const positions: number[] = [];
        const add = (line: OldLine, offset: number) => {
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

    private handOver(input: OldLine, stack: OldStack): boolean {
        const { splitter, lane } = input.splitter_input!;
        const priority = splitter.inputs[splitter.input_priority][lane] === input;
        const natural = SPLITTER_LANE_LENGTH - input.length + stack.position - STEP;
        for (const side of [splitter.output_priority, OTHER[splitter.output_priority]]) {
            const output = splitter.outputs[side][lane];
            const back = output.length - 1;
            const last = output.stacks.length ? output.stacks[output.stacks.length - 1].position : this.aheadOnPath(output);
            let spot: number | null = last === null ? natural : Math.max(natural, last + GAP);
            if (spot > back) spot = priority && last! < back ? back : null;
            if (spot !== null) {
                oldInsert(output, { id: stack.id, position: spot });
                return true;
            }
        }
        return false;
    }
}

// ---- the old run of the output belt (output-belt-run.ts at 476ee8f5, OutputBeltRun), on the old model ----

function random(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const STRAIGHT: JoinLayout = { lines: [
    { id: "a", length: STRAIGHT_LINE_LENGTH, feeds: "b" },
    { id: "b", length: STRAIGHT_LINE_LENGTH, feeds: "loader" },
    { id: "loader", length: LOADER_LINE_LENGTH, end: "loader" },
] };

const SHUT_END: JoinLayout = { lines: [
    { id: "a", length: STRAIGHT_LINE_LENGTH, feeds: "b" },
    { id: "b", length: UNDERGROUND_END_LINE_LENGTH, end: "shut" },
] };

function sideLoaded(entity: SideLoad["entity"], lane: SideLoad["lane"], receiving: number): JoinLayout {
    return {
        lines: [
            { id: "u", length: STRAIGHT_LINE_LENGTH, feeds: "r" },
            { id: "r", length: receiving, feeds: "loader" },
            { id: "loader", length: LOADER_LINE_LENGTH, end: "loader" },
            { id: "f", length: STRAIGHT_LINE_LENGTH, feeds: "s" },
            { id: "s", length: STRAIGHT_LINE_LENGTH },
        ],
        side_loads: [{ sender: "s", receiver: "r", lane, entity }],
    };
}

function splitterLayout(input_priority: SplitterSide, output_priority: SplitterSide, shut: SplitterSide | null): JoinLayout {
    const lines: JoinLine[] = [];
    for (const side of ["left", "right"] as const) for (const lane of [1, 2]) {
        const s = `${side}${lane}`;
        lines.push({ id: `in-belt-${s}`, length: STRAIGHT_LINE_LENGTH, feeds: `in-${s}` });
        lines.push({ id: `in-${s}`, length: SPLITTER_INPUT_LINE_LENGTH });
        if (shut === side) {
            lines.push({ id: `out-${s}`, length: SPLITTER_OUTPUT_LINE_LENGTH, end: "shut" });
        } else {
            lines.push({ id: `out-${s}`, length: SPLITTER_OUTPUT_LINE_LENGTH, feeds: `out-belt-${s}` });
            lines.push({ id: `out-belt-${s}`, length: STRAIGHT_LINE_LENGTH, feeds: `loader-${s}` });
            lines.push({ id: `loader-${s}`, length: LOADER_LINE_LENGTH, end: "loader" });
        }
    }
    return { lines, splitters: [{
        inputs: { left: ["in-left1", "in-left2"], right: ["in-right1", "in-right2"] },
        outputs: { left: ["out-left1", "out-left2"], right: ["out-right1", "out-right2"] },
        input_priority, output_priority,
    }] };
}

/** The output belts of the samples that state one, as the run of the copies has them */
const SAMPLES = [
    "intermediates/flying-robot-frame/flying-robot-frame-80.json",
    "science/automation/automation-240.json",
    "science/logistic/logistic-240.json",
    "science/military/military-240.json",
    "science/utility/utility-120-processing-unit-and-lds-on-one-belt.json",
    "smelting/iron-plate/iron-plate-80-car-chest.json",
    "smelting/lithium-plate/lithium-plate-80-silo-chest.json",
];
const JOINS: [string, OutputBeltJoin][] = SAMPLES.map(file => {
    const sample = JSON.parse(fs.readFileSync(path.join(__dirname, "../../resources/config-samples", file), "utf-8"));
    return [file, outputBeltJoinOf(outputBeltGeometry(sample.output_belt as OutputBelt, copySpacingOf(sample.setpoint.copy_offset) ?? 0))];
});

const LAYOUTS: [string, JoinLayout][] = [
    ["straight", STRAIGHT],
    ["shut end", SHUT_END],
    ...(["belt", "underground-exit", "underground-entrance"] as const).flatMap(entity => (["downstream", "upstream"] as const)
        .map((lane): [string, JoinLayout] => [`side load onto ${entity} from ${lane}`,
            sideLoaded(entity, lane, entity === "belt" ? STRAIGHT_LINE_LENGTH : UNDERGROUND_END_LINE_LENGTH)])),
    ...(["left", "right"] as const).flatMap(input => (["left", "right"] as const).flatMap(output => ([null, "left", "right"] as const)
        .map((shut): [string, JoinLayout] => [`splitter ${input}/${output}, shut ${shut}`, splitterLayout(input, output, shut)]))),
    ...JOINS.map(([file, join]): [string, JoinLayout] => [`output belt of ${file}`, join.layout]),
];

/** The two sides agree: compared as JSON text (quick in a loop of many steps), and through `expect` where they differ */
function same(actual: unknown, expected: unknown, where: string): void {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) expect(actual, where).toEqual(expected);
}

/** Every line's stacks, front first, by line, and every end's key: what the two models must agree on after each step */
function stateOf(model: JoinModel | OldJoinModel, layout: JoinLayout, ended: string[]): unknown {
    return { stacks: model.stacks(), lines: layout.lines.map(line => model.positionsOn(line.id)), ends: ended.map(id => model.endKey(id)) };
}

const SEEDS = 4;
const TICKS = 500;

describe("the join model's movement in place", () => {
    it("moves every stack as the model did with new lists, tick by tick, on random put-ons and end changes", () => {
        let compared = 0;
        for (const [name, layout] of LAYOUTS) {
            const ended = layout.lines.filter(line => line.end !== undefined).map(line => line.id);
            for (let seed = 1; seed <= SEEDS; seed++) {
                const next = random(seed * 7919 + name.length);
                const old_model = new OldJoinModel(layout), model = new JoinModel(layout);
                // a busy or a quiet run: how often stacks are put on
                const rate = [0.05, 0.3, 0.8][seed % 3];
                for (let t = 0; t < TICKS; t++) {
                    const put_ons: PutOn[] = [];
                    while (next() < rate && put_ons.length < 4) {
                        const line = layout.lines[Math.floor(next() * layout.lines.length)];
                        put_ons.push({ line: line.id, position: Math.floor(next() * line.length), time: next() < 0.5 ? "before-movement" : "after-movement" });
                    }
                    const end_changes: EndChange[] = [];
                    if (ended.length > 0 && next() < 0.04) {
                        end_changes.push({ line: ended[Math.floor(next() * ended.length)], end: next() < 0.5 ? "shut" : "loader" });
                    }
                    // a tick given no input at all, as a run of the output belt gives a tick with nothing put down
                    const input: TickInput | undefined = put_ons.length === 0 && end_changes.length === 0 && next() < 0.5 ? undefined
                        : { put_ons, end_changes };
                    same(model.tick(input), old_model.tick(input), `${name} seed ${seed} tick ${t}: ids`);
                    if (ended.length > 0 && next() < 0.02) {
                        const change: EndChange = { line: ended[Math.floor(next() * ended.length)], end: next() < 0.5 ? "shut" : "loader" };
                        old_model.changeEnd(change);
                        model.changeEnd(change);
                    }
                    same(stateOf(model, layout, ended), stateOf(old_model, layout, ended), `${name} seed ${seed} tick ${t}`);
                    compared++;
                }
            }
        }
        expect(compared).toBe(LAYOUTS.length * SEEDS * TICKS);
    });
});
