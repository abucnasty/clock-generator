/** A saved build written from the measured box profiles and the passive connections. */
import { itemRef as fixtureItem, recipeRef } from '../data/item-ref';

export function fluidRateHandConfig(metal: "iron" | "copper", copies = 1) {
    const copper = metal === "copper";
    const casting = copper ? { x: 13.5, y: 0.5 } : { x: 0.5, y: -5.5 };
    const quality = "normal" as const;
    const system = "system:10:1";
    const segment = "segment:20:1";
    const fluid = `molten-${metal}`;
    const foundry = { prototype: "foundry", quality, recipe_quality: quality, crafting_speed: 4, productivity: 50 };
    const melter = { ...foundry, recipe: `${metal}-ore-melting`, position: { x: 0.5, y: 0.5 }, direction: 0, mirror: false };
    const caster = { ...foundry, recipe: `casting-${metal}`, position: casting, direction: copper ? 4 : 0, mirror: copper };
    const box = { index: 1, fluid, system, segments: [segment], live_ports: 1 };
    const measured = (volume: number) => ({ kind: "known", source: "measured", volume } as const);
    const prototypeCapacity = (volume: number) => ({ kind: "known", source: "prototype", volume } as const);
    const storage = (entity_number: number, prototype: string, volume: number) => ({
        id: `${entity_number}:1`, entity_number, prototype, quality, capacity: prototypeCapacity(volume),
    });
    const connection = (a: string, b: string, kind: "surface" | "underground" = "surface") => ({ a, b, kind, segment });
    const fluid_topology = {
        prototype_version: "2.1.24", prototype_build: 87808, blueprint_version: "2.1.24.0",
        machines: [
            { ...melter, entity_number: 10, machine_id: 1, boxes: [{
                ...box, id: "10:1", role: "output", amount: 500, multiplier: 3,
                prototype_volumes: [100, 100], capacity: measured(2250),
                ports: [
                    { id: "10:1:3:1", position: { x: -0.5, y: -1.5 }, direction: 0, flow: "output", kind: "surface", prototype_box: 3 },
                    { id: "10:1:4:1", position: { x: 1.5, y: -1.5 }, direction: 0, flow: "output", kind: "surface", prototype_box: 4 },
                ],
            }] },
            { ...caster, entity_number: 30, machine_id: 2, boxes: [{
                ...box, id: "30:1", role: "input", amount: 20, multiplier: 10,
                prototype_volumes: [1000, 1000], capacity: measured(220),
                ports: [
                    { id: "30:1:1:1", position: copper ? { x: 11.5, y: 1.5 } : { x: -0.5, y: -3.5 },
                        direction: copper ? 12 : 8, flow: "input", kind: "surface", prototype_box: 1 },
                    { id: "30:1:2:1", position: copper ? { x: 11.5, y: -0.5 } : { x: 1.5, y: -3.5 },
                        direction: copper ? 12 : 8, flow: "input", kind: "surface", prototype_box: 2 },
                ],
            }] },
        ],
        systems: [{ id: system, fluid, segments: [segment] }],
        segments: [{
            id: segment, system, fluid, boxes: ["10:1", "30:1"], capacity: prototypeCapacity(copper ? 25300 : 100),
            storage: [
                storage(20, "pipe", 100),
                ...(copper ? [storage(21, "pipe-to-ground", 100), storage(22, "pipe-to-ground", 100), storage(23, "storage-tank", 25000)] : []),
            ],
        }],
        connections: [
            connection("10:1:3:1", "20:1:1:3"),
            ...(copper ? [
                connection("20:1:1:2", "21:1:1:1"),
                connection("21:1:1:2", "22:1:1:2", "underground"),
                connection("22:1:1:1", "23:1:1:4"),
                connection("23:1:1:2", "30:1:2:1"),
            ] : [connection("20:1:1:1", "30:1:1:1")]),
        ],
        pumps: [], boundaries: [], diagnostics: [],
    };
    const bulk = { prototype: "bulk-inserter", quality };
    const caster_arm = { x: casting.x + 3, y: casting.y };
    return {
        setpoint: { item: fixtureItem(fluid), items_per_second: 25 * copies, copies },
        machines: [melter, caster].map(({ recipe, recipe_quality, ...machine }, index) => ({ ...machine, id: index + 1, recipe: recipeRef(recipe, recipe_quality) })),
        belts: [],
        inserters: [
            { ...bulk, id: 1, stack_size: 5, position: { x: -0.5, y: 3.5 }, direction: 8,
                source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
            { ...bulk, id: 2, stack_size: 1, position: { x: 1.5, y: 3.5 }, direction: 8,
                source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 } },
            { ...bulk, id: 3, stack_size: 5, position: caster_arm, direction: 12,
                source: { type: "machine", id: 2 }, sink: { type: "chest", id: 3 } },
        ],
        chests: [
            { id: 1, type: "infinity-chest", position: { x: -0.5, y: 4.5 },
                item_filter: [{ item_name: fixtureItem(`${metal}-ore`), request_count: 50 }], remove_unfiltered_items: false },
            { id: 2, type: "infinity-chest", position: { x: 1.5, y: 4.5 },
                item_filter: [{ item_name: fixtureItem('calcite'), request_count: 10 }], remove_unfiltered_items: false },
            { id: 3, type: "infinity-chest", position: { x: casting.x + 4, y: casting.y }, item_filter: [], remove_unfiltered_items: true },
        ],
        fluid_topology,
    };
}

type OreLane = { ore: boolean; sharing?: "shared" | "per_copy" };

/** The iron build in 2 copies with its ore on a belt instead of in chest 1 */
export function fluidRateBeltConfig(lanes: readonly [OreLane, OreLane]) {
    const config = fluidRateHandConfig("iron", 2);
    return {
        ...config,
        chests: config.chests.filter(chest => chest.id !== 1),
        inserters: config.inserters.map(arm => arm.id === 1 ? { ...arm, source: { type: "belt", id: 1 } } : arm),
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: lanes.map(({ ore, sharing }) =>
            ({ ingredient: ore ? fixtureItem("iron-ore") : null, stack_size: 4, ...(sharing && { sharing }) })) }],
    };
}
