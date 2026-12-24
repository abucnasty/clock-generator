/** Small builds with a by-product on a belt that leaves the build, for the tests of the rule (src/config/by-product-lanes.ts) and of its callers */
import { ConfigSchema, type Config } from "../../src/config/schema";
import { itemRef, type ItemRef } from "../../src/data/item-ref";

type End = Config["inserters"][number]["source"];
export type Rates = readonly (number | undefined)[];

const item = (of: string | ItemRef) => typeof of === "string" ? itemRef(of) : of;
export const belt = (id: number, first: string | ItemRef, second: string | ItemRef | null = first, rates: Rates = []) => ({
    id, type: "turbo-transport-belt", ...(rates.some(rate => rate !== undefined) && { strategy: "export" }),
    lanes: [first, second].map((of, index) => ({ ingredient: of === null ? null : item(of), stack_size: 4, ...(rates[index] !== undefined && { consumption_per_second: rates[index] }) })),
});
/** A lane that inserters take from, on both lanes of its belt */
export const supply = (id: number, of: string | ItemRef) => ({ ...belt(id, of), lanes: [1, 2].map(() => ({ ingredient: item(of), stack_size: 4, lane_end: { kind: "infinite" } })) });
export const machine = (id: number, recipe: string, prototype: string, crafting_speed: number, extra: object = {}) =>
    ({ id, recipe: { name: recipe, quality: "normal" }, prototype, crafting_speed, productivity: 0, ...extra });
export const at = (id: number): End => ({ type: "machine", id });
export const on = (id: number): End => ({ type: "belt", id, near_lane: 1 });
export const chest = (id: number): End => ({ type: "chest", id });
/** An inserter: from, to and its filters */
export type Arm = readonly [End, End, ...(string | ItemRef)[]];

export function buildOf(setpoint: string | ItemRef, items_per_second: number, parts: { machines: object[]; belts: object[]; arms: readonly Arm[]; chests?: object[]; drills?: object }, copies = 1): Config {
    const { arms, ...rows } = parts;
    return ConfigSchema.parse({
        setpoint: { item: item(setpoint), items_per_second, copies }, chests: [], ...rows,
        inserters: arms.map(([source, { ...sink }, ...filters], index) => {
            if (sink.type === "belt") delete (sink as { near_lane?: number }).near_lane;
            return { id: index + 1, source, sink, stack_size: 16, ...(filters.length > 0 && { filters: filters.map(item) }) };
        }),
    });
}

/** Jellynut processing with its seeds on belt 4; `more` adds to its parts. `units` machines stand on the same belts */
export function jellynut(rates: Rates = [], { setpoint = "jelly" as string | ItemRef, items_per_second = 4, copies = 1, units = 1, seed_filters = ["jellynut-seed"] as (string | ItemRef)[],
    machines = [] as object[], belts = [] as object[], arms = [] as readonly Arm[], chests = [] as object[] } = {}): Config {
    const ids = Array.from({ length: units }, (_, index) => index + 1);
    return buildOf(setpoint, items_per_second, {
        machines: [...ids.map(id => machine(id, "jellynut-processing", "biochamber", 2)), ...machines],
        belts: [supply(1, "jellynut"), supply(2, "nutrients"), belt(3, "jelly"), belt(4, "jellynut-seed", "jellynut-seed", rates), ...belts],
        arms: [...ids.flatMap((id): Arm[] => [[on(1), at(id)], [on(2), at(id)], [at(id), on(3), "jelly"], [at(id), on(4), ...seed_filters]]), ...arms], chests,
    }, copies);
}

/** Jellynut to jelly to bioflux, where the seeds come from the first machine */
export const bioflux = (rates: Rates = [], items_per_second = 3): Config => buildOf("bioflux", items_per_second, {
    machines: [machine(1, "jellynut-processing", "biochamber", 4), machine(2, "bioflux", "biochamber", 6)],
    belts: [supply(1, "jellynut"), supply(2, "nutrients"), supply(3, "yumako-mash"), belt(4, "bioflux"), belt(5, "jellynut-seed", "jellynut-seed", rates)],
    arms: [[on(1), at(1)], [on(2), at(1)], [at(1), at(2), "jelly"], [at(1), on(5), "jellynut-seed"], [on(3), at(2)], [on(2), at(2)], [at(2), on(4), "bioflux"]],
});
