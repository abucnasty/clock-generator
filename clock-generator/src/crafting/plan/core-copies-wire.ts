/** What the core sends of a run of the copies (`copies`, `copies_at_ends`) and of one copy alone (`drops`), as its readers take it. */
import { z } from 'zod';
import { wire_item } from './core-run-wire';

const wire_hand = z.object({
    tick: z.number(),
    item: wire_item.nullable(),
    items: z.number(),
});


export const wire_drops = z.object({
    drops: z.array(z.object({
        id: z.string(),
        hands: z.array(wire_hand),
        pickups: z.array(wire_hand),
        hand_ends: z.array(z.number()),
        last_tick: z.number(),
        hand_sizes: z.array(z.tuple([wire_item, z.number()])),
    })),
});

/** What the copies made at an end of a ladder run (`copies_at_ends[i].made`, flat: `[tick, amount, ...]`), in the `copies` member's shape */
export function madeAtEndsOf(made: unknown): { copy: number; kind: "machine" | "output_inserter"; id: number; counts: { tick: number; amount: number }[] }[] {
    const rows = z.array(z.object({ copy: z.coerce.number(), kind: z.enum(["machine", "output_inserter"]), id: z.coerce.number(),
        counts: z.array(z.coerce.number()) })).parse(made);
    return rows.map(entry => {
        const flat = entry.counts;
        if (!Array.isArray(flat) || flat.length % 2 !== 0) throw new Error("the core's copies_at_ends: counts are no flat pairs");
        const counts: { tick: number; amount: number }[] = [];
        for (let index = 0; index < flat.length; index += 2) counts.push({ tick: Number(flat[index]), amount: Number(flat[index + 1]) });
        return { copy: Number(entry.copy), kind: entry.kind, id: Number(entry.id), counts };
    });
}

/**
 * What `copyLaneTakes` reads of a run of the copies over (`recorded.read`, shared-lane-verdict.ts), from the core's `copies`
 * member: its lists as they are; a stop record's `pickups` and the `taker_hands`, given as
 * `[key, value]` pairs, as the Maps TypeScript keeps them in; the `output_belt` where the run has one (`outputBeltOf`, every
 * hand: the run's end). No `conditions` and no `timetable` (the maker log's: such a run is not asked).
 */
const wire_copies = z.object({
    takes: z.array(z.object({
        belt_id: z.number(), lane: z.union([z.literal(1), z.literal(2)]), item: wire_item, copy: z.number(), inserter_id: z.string(), hands: z.array(wire_hand),
    })),
    made: z.array(z.object({
        copy: z.number(), kind: z.enum(["machine", "output_inserter"]), id: z.number(),
        counts: z.array(z.object({ tick: z.number(), amount: z.number() })),
    })),
    last_tick: z.number(),
    stops: z.array(z.object({
        copy: z.number(), inserter_id: z.string(),
        stopped: z.array(z.object({ tick: z.number(), item: wire_item, stop: z.enum(["lane_empty", "machine_full", "other"]) })),
        pickups: z.array(z.tuple([wire_item, z.array(z.number())])),
    })),
    taker_hands: z.array(z.tuple([z.string(), z.array(wire_hand)])),
    output_belt: z.unknown().optional(),
});

const wire_flat_copies = wire_copies.omit({ made: true });

/** The core's `copies` member, whole or compact (`members.flat_copies`: the counts of `made` as flat pairs, in `made_flat`) */
export function copiesOfWire(value: unknown): z.infer<typeof wire_copies> {
    const flat = typeof value === "object" && value !== null && "made_flat" in value ? value.made_flat : undefined;
    return flat === undefined ? wire_copies.parse(value) : { ...wire_flat_copies.parse(value), made: madeAtEndsOf(flat) };
}
