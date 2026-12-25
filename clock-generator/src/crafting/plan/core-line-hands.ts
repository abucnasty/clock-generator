/** The hands of the core's `output_lines` member, each as it stood before a tick. */
import { z } from 'zod';
import { wire_number } from './core-run-wire';

const wire_join = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("side_load"), sender: z.string(), receiver: z.string() }),
    z.object({ kind: z.literal("splitter"), input: z.string(), output: z.string() }),
    z.object({ kind: z.literal("end"), line: z.string() }),
]);

const wire_terminal = z.object({ line: z.string(), belt: wire_number.optional(), lane: wire_number.optional() });

const wire_line_hand = z.object({
    inserter: z.coerce.number(), copy: z.coerce.number(), line: z.string(), arrival: z.coerce.number(),
    stacks: z.array(z.object({ put: z.coerce.number(), merged: wire_number.nullish(),
        terminal: wire_terminal.nullish() })).default([]),
    last: wire_number.nullish(), queued: wire_number.nullish(), held: wire_number.nullish(), crossed: wire_number.nullish(),
    join: wire_join.nullish(),
});

/** One hand of the core's member as it stood before tick `to` (its events at or after `to` left out) */
export interface HandAt {
    inserter: number;
    copy: number;
    line: string;
    arrival: number;
    /** Each stack put by then: its merge and the terminal it reached, where by then */
    stacks: { put: number; merged: number | null; terminal: { line: string; belt?: number; lane?: number } | null }[];
    last: number | null;
    /** The queue delay's start: the first queue refusal or hold */
    queued: number | null;
    held: number | null;
    join: z.infer<typeof wire_join> | null;
    crossed: number | null;
}

/** The terminal the hand's stacks reached: that of the last merge, and of the later stack where two merged in one tick */
export function lastTerminalOf(hand: HandAt): HandAt["stacks"][number]["terminal"] {
    let last: HandAt["stacks"][number] | undefined;
    for (const stack of hand.stacks) {
        if (stack.terminal !== null && (last === undefined || stack.merged! >= last.merged!)) last = stack;
    }
    return last?.terminal ?? null;
}

/** A hand of the core's member cut back to tick `to`: every event carries its tick, so the cut is exact */
function handAt(hand: z.infer<typeof wire_line_hand>, to: number): HandAt {
    const by = (tick: unknown): number | null => typeof tick === "number" && tick < to ? tick : null;
    const stacks = hand.stacks.filter(it => it.put < to).map(it => {
        const merged = by(it.merged);
        return { put: it.put, merged, terminal: merged === null ? null : (it.terminal ?? null) };
    });
    const [queued, held] = [by(hand.queued), by(hand.held)];
    return { inserter: hand.inserter, copy: hand.copy, line: hand.line, arrival: hand.arrival, stacks, last: by(hand.last),
        queued, held, join: queued === null && held === null ? null : hand.join ?? null, crossed: by(hand.crossed) };
}

/** A place in the member's `lines` */
function lineOf(place: unknown, lines: readonly z.infer<typeof wire_terminal>[]): z.infer<typeof wire_terminal> {
    const line = typeof place === "number" ? lines[place] : undefined;
    if (line === undefined) throw new Error(`the core's output_lines name no line ${String(place)}`);
    return line;
}

/**
 * The hands of the compact member (`members.line_events`), cut back as `handAt` cuts one: a row for each,
 * `[inserter, copy, line, arrival, last, queued, held, crossed, join]`, then `put, merged, terminal` for each of its stacks, a
 * line and a terminal by their place in `lines`. Read by hand, as a ladder reads the same rows at each of its ends.
 */
function* handsOfRows(member: Readonly<Record<string, unknown>>, to: number): Generator<HandAt> {
    const { events } = member;
    const lines = z.array(wire_terminal).parse(member.lines);
    if (!Array.isArray(events)) throw new Error("the core's output_lines give no list of hands");
    const tickOf = (value: unknown): number => {
        if (typeof value !== "number") throw new Error(`the core's output_lines give ${String(value)} where a number belongs`);
        return value;
    };
    const by = (value: unknown): number | null => value !== null && tickOf(value) < to ? tickOf(value) : null;
    for (const row of events as unknown[]) {
        if (!Array.isArray(row) || row.length < 9 || row.length % 3 !== 0) throw new Error("the core's output_lines give a hand that is no row");
        const arrival = tickOf(row[3]);
        if (arrival >= to) continue;
        const [queued, held] = [by(row[5]), by(row[6])];
        const stacks: HandAt["stacks"] = [];
        for (let at = 9; at < row.length; at += 3) {
            const put = tickOf(row[at]);
            if (put >= to) continue;
            const merged = by(row[at + 1]);
            stacks.push({ put, merged, terminal: merged === null || row[at + 2] === null ? null : lineOf(row[at + 2], lines) });
        }
        yield { inserter: tickOf(row[0]), copy: tickOf(row[1]), line: lineOf(row[2], lines).line, arrival, stacks, last: by(row[4]),
            queued, held, join: row[8] === null || (queued === null && held === null) ? null : wire_join.parse(row[8]), crossed: by(row[7]) };
    }
}

/** The hands of the member, whole or compact, that started before tick `to`, cut back to it */
export function* handsAt(member: Readonly<Record<string, unknown>>, to: number): Generator<HandAt> {
    if (member.events !== undefined) {
        yield* handsOfRows(member, to);
        return;
    }
    const { hands } = z.object({ hands: z.array(wire_line_hand) }).parse(member);
    for (const hand of hands) {
        if (hand.arrival < to) yield handAt(hand, to);
    }
}
