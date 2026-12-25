import { GAP, SPLITTER_LANE_LENGTH, STEP } from "../../../../src/entities/belt/join/join-rules";
import { streamTicks } from "../belt-join/cases";
import { OTHER, Side, SIDES, SplitterCopy } from "./cases";
import { Choice, choicesOf, linesBefore } from "./judge";
import type { SplitterRecording } from "./recording";
import { RULE } from "./reference";

/**
 * Two orders in one tick for an output whose stacks stood and move again: "output-first", the order of the reference (the
 * output moves, then the splitter's input tries it), and "input-first", a guess from one choice of the second run (the
 * input tries it before it moves, so it has room only if it had room a tick before). Written before the third run, for
 * the crossed feeds; the rule (reference.ts) has the first order and does not change. See README.md.
 */
export type Order = "output-first" | "input-first";
const ORDERS: Order[] = ["output-first", "input-first"];

type Recorded = Pick<SplitterRecording, "lines" | "rows">;
type To = { output: Side; position: number } | null;

/** A choice with the output that its lane remembers, by the rule, from the stacks that the recording shows */
interface Remembered extends Choice { remembered: Side }

/** Every choice of the judge with the remembered output: right at first, then the output that the last stack did not go to */
function rememberedChoices(copy: SplitterCopy, recording: Recorded): Remembered[] {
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
        const starts_again = SIDES.filter(side => startsAgain(on(t - 2, line(side), stack), on(t - 1, line(side), stack), on(t, line(side), stack)));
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
