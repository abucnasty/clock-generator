import { itemRef, type ItemRef } from "../../src/data/item-ref";

const lane = (ingredient: ItemRef | null, fields: object = {}) => ({ ingredient, stack_size: 4, lane_end: { kind: "infinite" }, ...fields });
const plate = itemRef("iron-plate");
const cable = itemRef("copper-cable");

/** Lanes and hand of a build; two items go into electronic circuits, iron plates alone into gear wheels */
interface OlderBend { name: string; lanes: ReturnType<typeof lane>[]; hand?: number; two_items?: boolean; not_tested?: RegExp }

/** The builds that ran at the upstream side of a right bend before its pickup named the physical lines */
export const OLDER_BENDS: readonly OlderBend[] = [
    { name: "one item on both lanes", lanes: [lane(plate), lane(plate)] },
    { name: "one item on lane 1 only", lanes: [lane(plate), lane(null)] },
    { name: "one item on lane 2 only", lanes: [lane(null), lane(plate)] },
    { name: "two items", lanes: [lane(plate), lane(cable)], two_items: true },
    { name: "two items on backed-up lanes", lanes: [lane(plate, { lane_end: { kind: "dead_end" } }), lane(cable, { lane_end: { kind: "dead_end" } })], two_items: true },
    { name: "a hand of 1", lanes: [lane(plate), lane(plate)], hand: 1, not_tested: /1-item hand/ },
    { name: "a hand of 12", lanes: [lane(plate), lane(plate)], hand: 12, not_tested: /12-item hand/ },
    ...[1, 2, 3].map(stack_size => ({ name: `belt stacks of ${stack_size}`, lanes: [lane(plate, { stack_size }), lane(plate, { stack_size })],
        not_tested: new RegExp(`${stack_size}-item belt stacks`) })),
    { name: "one item with different lane ends", lanes: [lane(plate, { lane_end: { kind: "dead_end" } }), lane(plate)] },
    { name: "two items with different lane ends", lanes: [lane(plate, { lane_end: { kind: "dead_end" } }), lane(cable)], two_items: true },
    { name: "lanes that state no end", lanes: [lane(plate, { lane_end: undefined }), lane(plate, { lane_end: undefined })] },
];

/** The capture that the import wrote for the pickup of these builds */
export const OLDER_BEND_CAPTURE = { status: "supported", model: "belt", model_version: 3, entity_type: "transport-belt", entity_name: "turbo-transport-belt" };

/** A saved build with one of these pickups, as it was written: with its capture, or without one for a build made by hand */
export function olderBendBuild({ lanes, hand = 16, two_items = false }: OlderBend, captured = true) {
    const product = itemRef(two_items ? "electronic-circuit" : "iron-gear-wheel");
    return {
        setpoint: { item: product, items_per_second: 2, copies: 1 },
        machines: [{ id: 1, recipe: product, crafting_speed: 10, productivity: 0 }],
        inserters: [
            { id: 1, source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "bend-right-upstream", ...(captured && { pickup_capture: OLDER_BEND_CAPTURE }) },
                sink: { type: "machine", id: 1 }, prototype: "stack-inserter", quality: "legendary", stack_size: hand },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16 },
        ],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes }],
        chests: [{ id: 1, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
    };
}
