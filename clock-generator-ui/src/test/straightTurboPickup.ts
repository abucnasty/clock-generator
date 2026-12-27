import type { Config } from 'clock-generator/browser';

/** One gear assembler fed by a single side pickup, with four iron plates per stack on each fed lane; with one fed lane, lane 2 is empty. */
export function straightTurboPickup(lanes: 1 | 2, feeder: Partial<Config['inserters'][number]> = {}): Config {
    const lane = { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: 'infinite' } } as const;
    return {
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' }, crafting_speed: 1, productivity: 0 }],
        inserters: [
            { id: 1, source: { type: 'belt', id: 1, near_lane: 1, pickup_length: 1, pickup_layout: 'side-straight' },
                sink: { type: 'machine', id: 1 }, ...feeder },
            { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } },
        ],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: lanes === 1 ? [lane, { ingredient: null, stack_size: 4 }] : [lane, { ...lane }] }],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
    };
}

/**
 * The same assembler with plates on both lanes, of which lane 1 moves on and lane 2 is backed up. No game recording has
 * such lanes, so only the legendary stack inserter runs there.
 */
export function mixedEndsPickup(feeder: Partial<Config['inserters'][number]> = {}): Config {
    const config = straightTurboPickup(2, feeder);
    const [moving, other] = config.belts[0].lanes;
    return { ...config, belts: [{ ...config.belts[0], lanes: [moving, { ...other, lane_end: { kind: 'dead_end' } }] }] };
}
