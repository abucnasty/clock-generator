export const item = (name: string) => ({ name, quality: "normal" });
export const at = (type: string, id: number) => ({ type, id });
export const arm = (id: number, source: object, sink: object, ...filters: string[]) =>
    ({ id, source, sink, prototype: "stack-inserter", quality: "legendary", stack_size: 16, ...(filters.length > 0 && { filters: filters.map(item) }) });

/**
 * Machine 1 makes iron sticks, which inserter 2 drops onto lane 1 of belt 1. Inserter 3 takes sticks back off that lane into
 * machine 2, which makes rails; inserter 5 drops them onto lane 2. Both products leave on belt 1: the sticks that consumers get
 * are those that inserter 2 drops, less those that inserter 3 takes.
 */
export const sticksAndRails = (sticks: number, rails: number) => ({
    format: 2,
    setpoints: [{ item: item("iron-stick"), items_per_second: sticks }, { item: item("rail"), items_per_second: rails }],
    copies: 1,
    machines: [
        { id: 1, recipe: item("iron-stick"), prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 },
        { id: 2, recipe: item("rail"), prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 },
    ],
    belts: [{ id: 1, type: "turbo-transport-belt", flow_direction: 4, lanes: [{ ingredient: item("iron-stick"), stack_size: 4 }, { ingredient: item("rail"), stack_size: 4 }] }],
    chests: [{ id: 1, type: "infinity-chest", item_filter: ["iron-plate", "stone", "steel-plate"].map(name => ({ item_name: item(name), request_count: 200 })) }],
    inserters: [
        arm(1, at("chest", 1), at("machine", 1), "iron-plate"),
        arm(2, at("machine", 1), at("belt", 1), "iron-stick"),
        arm(3, at("belt", 1), at("machine", 2), "iron-stick"),
        arm(4, at("chest", 1), at("machine", 2), "stone", "steel-plate"),
        arm(5, at("machine", 2), at("belt", 1), "rail"),
    ],
});

/**
 * The build of `sticksAndRails` with rails first, 2 a second of each, and a second output inserter of sticks: inserter 6 drops
 * sticks from machine 1 onto lane 1 of belt 2, which nothing takes from. The sticks' lane of belt 1 states an infinite end: the
 * sticks leave on both belts.
 */
export function withSecondStickBelt() {
    const raw = sticksAndRails(2, 2);
    return {
        ...raw,
        setpoints: [...raw.setpoints].reverse(),
        belts: [{ ...raw.belts[0], lanes: [{ ...raw.belts[0].lanes[0], lane_end: { kind: "infinite" } }, raw.belts[0].lanes[1]] },
            { id: 2, type: "turbo-transport-belt", flow_direction: 4, lanes: [{ ingredient: item("iron-stick"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
        inserters: [...raw.inserters, arm(6, at("machine", 1), at("belt", 2), "iron-stick")],
    };
}
