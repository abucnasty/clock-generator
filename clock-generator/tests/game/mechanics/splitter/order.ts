import { GAP, SPLITTER_LANE_LENGTH, STEP, STRAIGHT_LINE_LENGTH } from "../../../../src/entities/belt/join/join-rules";
import { JoinModel } from "../../../../src/entities/belt/join/join-model";
import { streamTicks } from "../belt-join/cases";
import type { Side, SplitterCopy } from "./cases";
import { Choice, choicesOf, linesBefore } from "./judge";
import type { SplitterRecording, StackRow } from "./recording";
import { RULE, SplitterReference } from "./reference";

/**
 * Two orders in one tick for an output whose stacks stood and move again: "output-first", the order of the reference (the
 * output moves, then the splitter's input tries it), and "input-first", a guess from one choice of the second run (the
 * input tries it before it moves, so it has room only if it had room a tick before). Written before the third run, for
 * the crossed feeds; the rule (reference.ts) has the first order and does not change. See README.md.
 */
export type Order = "output-first" | "input-first";
export const ORDERS: Order[] = ["output-first", "input-first"];

type Recorded = Pick<SplitterRecording, "lines" | "rows">;
type To = { output: Side; position: number } | null;
const OTHER: Record<Side, Side> = { left: "right", right: "left" };

/** A choice with the output that its lane remembers, by the rule, from the stacks that the recording shows */
export interface Remembered extends Choice { remembered: Side }

/** Every choice of the judge with the remembered output: right at first, then the output that the last stack did not go to */
export function rememberedChoices(copy: SplitterCopy, recording: Recorded): Remembered[] {
    const memory = new Map<string, Side>();
    return choicesOf(copy, recording).map(choice => {
        const lane = `${choice.splitter}/${choice.lane}`;
        const remembered = memory.get(lane) ?? RULE.first_output;
        if (choice.game) memory.set(lane, OTHER[choice.game.output]);
        return { ...choice, remembered };
    });
}

/** How many stacks went to the other output than the remembered one, by the head's phase: its position on the input line modulo 32 */
export function refusalsByPhase(copy: SplitterCopy, recording: Recorded): Record<number, number> {
    const refused: Record<number, number> = {};
    for (const { game, remembered, from } of rememberedChoices(copy, recording)) if (game && game.output !== remembered) refused[from % STEP] = (refused[from % STEP] ?? 0) + 1;
    return refused;
}

/** The stacks before a splitter that stand from one tick to the next: the tick, the line and the position */
export function standing(copy: SplitterCopy, { lines, rows }: Recorded): string[] {
    const before = linesBefore(copy);
    return rows.slice(1).flatMap((stacks, t) => {
        const last = new Map(rows[t].map(([line, position, id]) => [id, `${lines[line][0]}@${position}`]));
        return stacks.filter(([line, position, id]) => before.has(lines[line][0]) && last.get(id) === `${lines[line][0]}@${position}`)
            .map(([line, position, id]) => `tick ${t + 1}: ${lines[line][0]}@${position}#${id}`);
    });
}

/** The inserts of the copy's streams that a run does not have: the game or the reference refused them */
export function refusedInserts(copy: SplitterCopy, { put_ons }: Pick<SplitterRecording, "put_ons">): string[] {
    const done = new Set(put_ons.map(([t, line]) => `${t}:${line}`));
    return copy.streams.flatMap(s => streamTicks(s).filter(t => t <= copy.ticks!).map(t => `${t}:${s.line}`)).filter(at => !done.has(at));
}

/** The stack nearest behind a splitter on a lane of an output in a tick, in the output line's positions */
interface Nearest { id: number; at: number }
type Stacks = { id: number; at: number }[];

const nearest = (stacks: Stacks): Nearest | undefined => stacks.reduce<Nearest | undefined>((last, stack) => (!last || stack.at > last.at ? stack : last), undefined);

/** Whether the nearest stack stood in the tick before and moves, or is gone, in this one */
function startsAgain(two_before: Stacks, before: Stacks, now: Stacks): boolean {
    const stack = nearest(before);
    if (!stack) return false;
    return two_before.find(({ id }) => id === stack.id)?.at === stack.at && now.find(({ id }) => id === stack.id)?.at !== stack.at;
}

/** Where a head at `from` goes on an output line of `length`: `last` is the nearest stack of this tick, `last_before` that of the tick before */
function spotOn(length: number, input_length: number, from: number, last: Nearest | undefined, last_before?: Nearest): number | null {
    const natural = SPLITTER_LANE_LENGTH - input_length + from - STEP;
    if (last_before && Math.max(natural, last_before.at + GAP) >= length) return null;
    const spot = last ? Math.max(natural, last.at + GAP) : natural;
    return spot < length ? spot : null;
}

/** A choice where an output that is tried starts again in that tick, and what each order gives */
export interface RestartChoice {
    t: number; splitter: number; lane: 1 | 2; stack: number; from: number; remembered: Side;
    /** The outputs that start again */
    starts_again: Side[];
    orders: Record<Order, To>;
    game: To;
}

/** Every choice at an output that starts again, from the recorded stacks around it. One input of each splitter is fed, so a lane has one head at most in a tick. */
export function restartChoices(copy: SplitterCopy, recording: Recorded): RestartChoice[] {
    const by_id = new Map(copy.layout.lines.map(line => [line.id, line]));
    const places = recording.rows.map(stacks => stacks.map(([line, position, id]) => ({ id, line: recording.lines[line][0], position })));
    const on = (t: number, output: string, without: number): Stacks => {
        const offsets = new Map<string, number>();
        let offset = 0;
        for (let line = by_id.get(output); line; line = line.feeds === undefined ? undefined : by_id.get(line.feeds)) {
            if (line.id !== output) offset -= line.length;
            offsets.set(line.id, offset);
        }
        return (places[t] ?? []).filter(({ id, line }) => id !== without && offsets.has(line)).map(({ id, line, position }) => ({ id, at: position + offsets.get(line)! }));
    };
    return rememberedChoices(copy, recording).flatMap(({ t, splitter, lane, input, stack, from, remembered, game }): RestartChoice[] => {
        const { inputs, outputs } = copy.layout.splitters![splitter];
        const line = (side: Side) => outputs[side][lane - 1];
        const starts_again = (["left", "right"] as const).filter(side => startsAgain(on(t - 2, line(side), stack), on(t - 1, line(side), stack), on(t, line(side), stack)));
        const input_length = by_id.get(inputs[input][lane - 1])!.length;
        const tried = new Set<Side>();
        const go = (order: Order): To => {
            for (const output of [remembered, OTHER[remembered]]) {
                tried.add(output);
                const before = order === "input-first" && starts_again.includes(output) ? nearest(on(t - 1, line(output), stack)) : undefined;
                const position = spotOn(by_id.get(line(output))!.length, input_length, from, nearest(on(t, line(output), stack)), before);
                if (position !== null) return { output, position };
            }
            return null;
        };
        const orders = { "output-first": go("output-first"), "input-first": go("input-first") };
        return starts_again.some(side => tried.has(side)) ? [{ t, splitter, lane, stack, from, remembered, starts_again, orders, game }] : [];
    });
}

/** Which of the stored orders a choice follows: one of them alone, both where they give the same, or neither */
export function followed({ orders, game }: RestartChoice): Order | "both" | "neither" {
    const same = ORDERS.filter(order => orders[order]?.output === game?.output && orders[order]?.position === game?.position);
    return same.length === 2 ? "both" : same[0] ?? "neither";
}

/**
 * The rows of a crossed copy before any game run, in one order: the join model moves the lines behind the splitters, with
 * the landings from the side, and a SplitterReference for each splitter moves its inputs and hands over. The first landing on each
 * empty lane is known to be a step off in this model (README.md), so the rows are a prediction of the choice, not of every tick.
 */
export function predictCrossed(copy: SplitterCopy, order: Order): Pick<SplitterRecording, "lines" | "put_ons" | "rows"> {
    const before = linesBefore(copy);
    const { lines, splitters, side_loads } = copy.layout;
    const behind = new JoinModel({ lines: lines.filter(({ id }) => !before.has(id)), side_loads });
    const references = splitters!.map(splitter => {
        const own = new Set([...Object.values(splitter.inputs), ...Object.values(splitter.outputs)].flat());
        for (let size = 0; size !== own.size;) {
            size = own.size;
            for (const { id, feeds } of lines) if (feeds !== undefined && (own.has(id) || own.has(feeds))) own.add(id).add(feeds);
        }
        return new SplitterReference({ lines: lines.filter(({ id }) => own.has(id)), splitters: [splitter] }, RULE);
    });
    const index = new Map(lines.map(({ id }, i) => [id, i]));
    const put_ons: SplitterRecording["put_ons"] = [];
    const rows: StackRow[][] = [];
    const streams = copy.streams.map(s => ({ line: s.line, position: s.spot ?? STRAIGHT_LINE_LENGTH - 1, ticks: new Set(streamTicks(s)) }));
    const path = (reference: SplitterReference, output: string): Stacks => {
        const stacks: Stacks = [];
        let offset = 0;
        for (let line = reference["line"](output), first = true; line; line = line.feeds!, first = false) {
            if (!first) offset -= line.length;
            stacks.push(...line.stacks.map(({ id, position }) => ({ id, at: position + offset })));
        }
        return stacks;
    };
    const history: Map<string, Stacks>[] = [new Map(), new Map()];
    for (let t = 0; t <= copy.ticks!; t++) {
        const now = new Map<string, Stacks>();
        behind.tick({ end_changes: (copy.ends ?? []).filter(end => end.t === t).flatMap(({ action, chests }) => chests.flatMap(chest =>
            [1, 2].map(lane => ({ line: `${copy.end_loaders![chest.join()]}/${lane}`, end: action === "block" ? "shut" as const : "loader" as const })))) });
        for (const [i, reference] of references.entries()) {
            const { inputs, outputs } = splitters![i];
            for (const line of reference["lines"].values()) if (!before.has(line.id)) line.stacks = behind["line"](line.id).stacks;
            for (const { line, position, ticks } of streams) if (reference["lines"].has(line) && ticks.has(t) && reference.hasRoom(line, position)) {
                put_ons.push([t, line, position, 0]);
                reference["insert"](reference["line"](line), { id: put_ons.length, position });
            }
            for (const lane of [0, 1] as const) {
                const first = reference["memory"][lane].input;
                for (const side of [first, OTHER[first]]) {
                    for (let line: ReturnType<SplitterReference["line"]> | undefined = reference["line"](inputs[side][lane]); line; line = line.before) {
                        // in the guessed order an output that starts again and had no room a tick before is as good as full
                        const full = line.input && line.stacks.length && line.stacks[0].position < STEP && order === "input-first" ? (["left", "right"] as const).filter(output => {
                            const id = outputs[output][lane];
                            const moved = path(reference, id);
                            const was = history[1].get(id) ?? [];
                            return startsAgain(history[0].get(id) ?? [], was, moved)
                                && spotOn(reference["line"](id).length, line!.length, line!.stacks[0].position, nearest(moved), nearest(was)) === null;
                        }).map(output => reference["line"](outputs[output][lane])) : [];
                        for (const output of full) output.stacks.push({ id: 0, position: output.length - 1 });
                        reference["move"](line, side === first);
                        for (const output of full) output.stacks.splice(output.stacks.findIndex(({ id }) => id === 0), 1);
                    }
                }
            }
            for (const id of Object.values(outputs).flat()) now.set(id, path(reference, id));
        }
        history.shift();
        history.push(now);
        const all = new Map(references.flatMap(reference => [...reference["lines"].values()]).filter(({ id }) => before.has(id)).map(line => [line.id, line.stacks]));
        rows.push(lines.flatMap(({ id }) => (all.get(id) ?? behind["line"](id).stacks).map((stack): StackRow => [index.get(id)!, stack.position, stack.id]))
            .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]));
    }
    return { lines: lines.map(({ id, length }) => [id, length]), put_ons, rows };
}
