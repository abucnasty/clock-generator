/** The hands of the core's `output_lines` member, each as it stood before a tick. */
import { z } from 'zod';
import { wire_number } from './core-run-wire';

const wire_join = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("side_load"), sender: z.string(), receiver: z.string() }),
    z.object({ kind: z.literal("splitter"), input: z.string(), output: z.string() }),
    z.object({ kind: z.literal("end"), line: z.string() }),
]);

const wire_line_hand = z.object({
    inserter: z.coerce.number(), copy: z.coerce.number(), line: z.string(), arrival: z.coerce.number(),
    stacks: z.array(z.object({ put: z.coerce.number(), merged: wire_number.nullish(),
        terminal: z.object({ line: z.string(), belt: wire_number.optional(), lane: wire_number.optional() }).nullish() })).default([]),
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

/** The hands of the member that started before tick `to`, cut back to it */
export function* handsAt(member: Readonly<Record<string, unknown>>, to: number): Generator<HandAt> {
    const { hands } = z.object({ hands: z.array(wire_line_hand) }).parse(member);
    for (const hand of hands) {
        if (hand.arrival < to) yield handAt(hand, to);
    }
}
