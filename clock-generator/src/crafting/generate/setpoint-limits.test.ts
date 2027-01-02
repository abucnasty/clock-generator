import { describe, expect, it } from "vitest";
import { itemRef } from "../../data/item-ref";
import { parseConfigFromObject } from "../../config/config-browser";
import type { Config } from "../../config/schema";
import { sticksAndRails } from "../../../tests/configs/sticks-and-rails";
import { setpointLimitsOf } from "./setpoint-limits";

const item = (name: string, quality: "normal" | "uncommon" = "normal") => itemRef(name, quality);

const deadEndLane = (name: string | null, extra: Record<string, unknown> = {}) => ({
    ingredient: name === null ? null : item(name),
    stack_size: 4,
    lane_end: { kind: "dead_end" as const },
    ...extra,
});

const outLane = (name: string | null) => ({
    ingredient: name === null ? null : item(name),
    stack_size: 4,
});

const stackArm = (
    id: number,
    source: { type: "belt" | "machine" | "chest"; id: number; front_end_supply?: "kept_fed" },
    sink: { type: "belt" | "machine" | "chest"; id: number },
    filters?: ReturnType<typeof item>[],
) => ({
    id,
    source,
    sink,
    prototype: "stack-inserter" as const,
    quality: "legendary" as const,
    stack_size: 16,
    ...(filters && { filters }),
});

/**
 * Two independent lines of furnace -> gear assembler -> output belt.
 * Electric furnace makes 1 iron-plate per 3.2 s: speed 64 -> 20 plates/s (10 gears/s), speed 48 -> 15 plates/s (7.5 gears/s).
 * Equal assemblers (speed 10 -> 20 gears/s each) split the setpoint equally, so the slow line caps the build at 15 gears/s.
 */
function twoLinesConfig(setpoint: number, copies = 1): Config {
    return parseConfigFromObject({
        format: 2,
        setpoint: { item: item("iron-gear-wheel"), items_per_second: setpoint, copies },
        machines: [
            { id: 1, recipe: item("iron-plate"), productivity: 0, crafting_speed: 64, prototype: "electric-furnace", quality: "normal" },
            { id: 2, recipe: item("iron-gear-wheel"), productivity: 0, crafting_speed: 10, prototype: "assembling-machine-3", quality: "normal" },
            { id: 3, recipe: item("iron-plate"), productivity: 0, crafting_speed: 48, prototype: "electric-furnace", quality: "normal" },
            { id: 4, recipe: item("iron-gear-wheel"), productivity: 0, crafting_speed: 10, prototype: "assembling-machine-3", quality: "normal" },
        ],
        inserters: [
            stackArm(1, { type: "belt", id: 1 }, { type: "machine", id: 1 }),
            stackArm(2, { type: "machine", id: 1 }, { type: "machine", id: 2 }),
            stackArm(3, { type: "machine", id: 2 }, { type: "belt", id: 2 }),
            stackArm(4, { type: "belt", id: 1 }, { type: "machine", id: 3 }),
            stackArm(5, { type: "machine", id: 3 }, { type: "machine", id: 4 }),
            stackArm(6, { type: "machine", id: 4 }, { type: "belt", id: 2 }),
        ],
        belts: [
            { id: 1, type: "turbo-transport-belt", lanes: [deadEndLane("iron-ore"), deadEndLane("iron-ore")] },
            { id: 2, type: "turbo-transport-belt", lanes: [outLane("iron-gear-wheel"), outLane(null)] },
        ],
        chests: [],
    });
}

/**
 * Two cells of (2 stone-brick furnaces -> 1 stone-wall assembler -> 1 uncommon military-science-pack assembler).
 * Cell 1 has two fast furnaces (speed 66, prod 50%); cell 2 has one fast (66) and one slower (57.622, prod 50%).
 * Stone-brick: 3.2 s craft, 1 brick/craft, prod 50% -> 1.5 bricks/craft.
 * Stone-wall: 5 bricks -> 1 wall; uncommon military-science-pack: 1 wall -> 2 science (no prod here).
 * Cell 2 brick rate = (66 + 57.622) / 3.2 * 1.5 = 57.9478125 bricks/s -> 11.5895625 walls/s -> 23.179125 science/s.
 * With 2 equal science assemblers, the highest setpoint is 2 * 23.179125 = 46.35825 science/s (1/5 of the 10-cell 231.79125).
 */
function twoCellWallBuild(setpoint: number): Config {
    const u = (name: string) => item(name, "uncommon");
    return parseConfigFromObject({
        format: 2,
        setpoint: { item: u("military-science-pack"), items_per_second: setpoint, copies: 1 },
        machines: [
            { id: 1, recipe: u("stone-brick"), productivity: 50, crafting_speed: 66, prototype: "electric-furnace", quality: "legendary" },
            { id: 2, recipe: u("stone-brick"), productivity: 50, crafting_speed: 66, prototype: "electric-furnace", quality: "legendary" },
            { id: 3, recipe: u("stone-wall"), productivity: 0, crafting_speed: 20, prototype: "assembling-machine-3", quality: "legendary" },
            { id: 4, recipe: u("military-science-pack"), productivity: 100, crafting_speed: 150, prototype: "assembling-machine-3", quality: "legendary" },
            { id: 5, recipe: u("stone-brick"), productivity: 50, crafting_speed: 66, prototype: "electric-furnace", quality: "legendary" },
            { id: 6, recipe: u("stone-brick"), productivity: 50, crafting_speed: 57.622, prototype: "electric-furnace", quality: "legendary" },
            { id: 7, recipe: u("stone-wall"), productivity: 0, crafting_speed: 20, prototype: "assembling-machine-3", quality: "legendary" },
            { id: 8, recipe: u("military-science-pack"), productivity: 100, crafting_speed: 150, prototype: "assembling-machine-3", quality: "legendary" },
        ],
        inserters: [
            stackArm(1, { type: "belt", id: 1 }, { type: "machine", id: 1 }),
            stackArm(2, { type: "belt", id: 1 }, { type: "machine", id: 2 }),
            stackArm(3, { type: "machine", id: 1 }, { type: "machine", id: 3 }),
            stackArm(4, { type: "machine", id: 2 }, { type: "machine", id: 3 }),
            stackArm(5, { type: "machine", id: 3 }, { type: "machine", id: 4 }),
            stackArm(6, { type: "belt", id: 2 }, { type: "machine", id: 4 }),
            stackArm(7, { type: "machine", id: 4 }, { type: "belt", id: 3 }),
            stackArm(8, { type: "belt", id: 1 }, { type: "machine", id: 5 }),
            stackArm(9, { type: "belt", id: 1 }, { type: "machine", id: 6 }),
            stackArm(10, { type: "machine", id: 5 }, { type: "machine", id: 7 }),
            stackArm(11, { type: "machine", id: 6 }, { type: "machine", id: 7 }),
            stackArm(12, { type: "machine", id: 7 }, { type: "machine", id: 8 }),
            stackArm(13, { type: "belt", id: 2 }, { type: "machine", id: 8 }),
            stackArm(14, { type: "machine", id: 8 }, { type: "belt", id: 3 }),
        ],
        belts: [
            { id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: u("stone"), stack_size: 4, lane_end: { kind: "dead_end" } }, { ingredient: u("stone"), stack_size: 4, lane_end: { kind: "dead_end" } }] },
            { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: u("piercing-rounds-magazine"), stack_size: 4, lane_end: { kind: "dead_end" } }, { ingredient: u("grenade"), stack_size: 4, lane_end: { kind: "dead_end" } }] },
            { id: 3, type: "turbo-transport-belt", lanes: [{ ingredient: u("military-science-pack"), stack_size: 4 }, outLane(null)] },
        ],
        chests: [],
    });
}

/** Two unequal furnaces (20 and 15 plates/s) feeding 2 equal assemblers through a shared belt or chest. */
function sharedIntermediaryConfig(via: "belt" | "chest", setpoint: number, lane_extra: Record<string, unknown> = {}): Config {
    const belts = [
        { id: 1, type: "turbo-transport-belt" as const, lanes: [deadEndLane("iron-ore"), deadEndLane("iron-ore")] },
        { id: 2, type: "turbo-transport-belt" as const, lanes: [outLane("iron-gear-wheel"), outLane(null)] },
        ...(via === "belt" ? [{ id: 3, type: "turbo-transport-belt" as const, lanes: [deadEndLane("iron-plate", lane_extra), outLane(null)] }] : []),
    ];
    const chests = via === "chest" ? [{ id: 1, type: "buffer-chest" as const, storage_size: 48, item_filter: item("iron-plate") }] : [];
    const mid = via === "belt" ? { type: "belt" as const, id: 3 } : { type: "chest" as const, id: 1 };
    return parseConfigFromObject({
        format: 2,
        setpoint: { item: item("iron-gear-wheel"), items_per_second: setpoint, copies: 1 },
        machines: [
            { id: 1, recipe: item("iron-plate"), productivity: 0, crafting_speed: 64, prototype: "electric-furnace", quality: "normal" },
            { id: 2, recipe: item("iron-gear-wheel"), productivity: 0, crafting_speed: 10, prototype: "assembling-machine-3", quality: "normal" },
            { id: 3, recipe: item("iron-plate"), productivity: 0, crafting_speed: 48, prototype: "electric-furnace", quality: "normal" },
            { id: 4, recipe: item("iron-gear-wheel"), productivity: 0, crafting_speed: 10, prototype: "assembling-machine-3", quality: "normal" },
        ],
        inserters: [
            stackArm(1, { type: "belt", id: 1 }, { type: "machine", id: 1 }),
            stackArm(2, { type: "machine", id: 1 }, mid),
            stackArm(3, mid, { type: "machine", id: 2 }),
            stackArm(4, { type: "machine", id: 2 }, { type: "belt", id: 2 }),
            stackArm(5, { type: "belt", id: 1 }, { type: "machine", id: 3 }),
            stackArm(6, { type: "machine", id: 3 }, mid),
            stackArm(7, mid, { type: "machine", id: 4 }),
            stackArm(8, { type: "machine", id: 4 }, { type: "belt", id: 2 }),
        ],
        belts,
        chests,
    });
}

describe("setpointLimitsOf", () => {
    it("marks only the slow furnace on the two-line build, handles both sides of 15/s, feasibility-refused 18/s, and two pools at 22/s", () => {
        // Exact arithmetic: furnace 3 speed 48 / 3.2 = 15 plates/s -> 7.5 gears/s -> 15 gears/s with equal shares
        const expected_max = 48 / 3.2 / 2 * 2;
        expect(setpointLimitsOf(twoLinesConfig(expected_max)).limited).toEqual([]);
        expect(setpointLimitsOf(twoLinesConfig(expected_max * (1 + 1e-10))).limited).toEqual([]);

        // Hair above 15: marked with 15
        const above = setpointLimitsOf(twoLinesConfig(expected_max + 0.01));
        expect(above.highest_setpoint).toBeCloseTo(expected_max, 9);
        expect(above.limited.map(m => `${m.kind}:${m.id}`)).toEqual(["machine:3"]);

        // At 16/s: furnace 3 capacity 15, planned 16 (106.7%), highest setpoint 15
        const at16 = setpointLimitsOf(twoLinesConfig(16));
        expect(at16.highest_setpoint).toBeCloseTo(15, 9);
        expect(at16.limited).toHaveLength(1);
        expect(at16.limited[0].id).toBe(3);
        expect(at16.limited[0].capacity_per_second).toBeCloseTo(15, 9);
        expect(at16.limited[0].planned_per_second).toBeCloseTo(16, 9);
        expect(at16.limited[0].planned_share).toBeCloseTo(16 / 15, 9);
        expect(at16.limited[0].assumed_internal_belts).toEqual([]);
        expect(at16.free_share_highest_setpoint).toBeCloseTo(17.5, 9);
        expect(at16.uneven_shares_can_hold).toBe(true);

        // At 18/s (refused by feasibility pass because 20 + 15 = 35 < 36 plates/s): still marks furnace 3 with 15,
        // and even uneven shares top out at 17.5/s -> uneven_shares_can_hold is false
        const at18 = setpointLimitsOf(twoLinesConfig(18));
        expect(at18.highest_setpoint).toBeCloseTo(15, 9);
        expect(at18.free_share_highest_setpoint).toBeCloseTo(17.5, 9);
        expect(at18.uneven_shares_can_hold).toBe(false);
        expect(at18.limited.map(m => m.id)).toEqual([3]);

        // At 22/s: two pools (furnace 3 at 15, furnace 1 at 20), build highest is lowest (15), uneven shares cannot hold
        const at22 = setpointLimitsOf(twoLinesConfig(22));
        expect(at22.highest_setpoint).toBeCloseTo(15, 9);
        expect(at22.free_share_highest_setpoint).toBeCloseTo(17.5, 9);
        expect(at22.uneven_shares_can_hold).toBe(false);
        expect(at22.pools).toHaveLength(2);
        expect(at22.limited.map(m => ({ id: m.id, max: Math.round(m.highest_setpoint) }))).toEqual([
            { id: 1, max: 20 },
            { id: 3, max: 15 },
        ]);
    });

    it("reports uneven_shares_can_hold=false for a single furnace alone at 15/s with 16/s asked", () => {
        const single = (setpoint: number) => parseConfigFromObject({
            format: 2,
            setpoint: { item: item("iron-plate"), items_per_second: setpoint, copies: 1 },
            machines: [
                { id: 1, recipe: item("iron-plate"), productivity: 0, crafting_speed: 48, prototype: "electric-furnace", quality: "normal" },
            ],
            inserters: [
                stackArm(1, { type: "belt", id: 1 }, { type: "machine", id: 1 }),
                stackArm(2, { type: "machine", id: 1 }, { type: "belt", id: 2 }),
            ],
            belts: [
                { id: 1, type: "turbo-transport-belt", lanes: [deadEndLane("iron-ore"), outLane(null)] },
                { id: 2, type: "turbo-transport-belt", lanes: [outLane("iron-plate"), outLane(null)] },
            ],
            chests: [],
        });
        expect(setpointLimitsOf(single(15)).limited).toEqual([]);
        const at16 = setpointLimitsOf(single(16));
        expect(at16.highest_setpoint).toBeCloseTo(15, 9);
        expect(at16.free_share_highest_setpoint).toBeCloseTo(15, 9);
        expect(at16.uneven_shares_can_hold).toBe(false);
        expect(at16.limited.map(m => m.id)).toEqual([1]);
    });

    it("lets a fast neighbour furnace make up for a slow one up to their combined wall-cell limit, then marks only the slow furnace", () => {
        const expected_max = ((66 + 57.622) / 3.2 * 1.5) / 5 * 2 * 2;
        const slow_cap = 57.622 / 3.2 * 1.5;

        // At 46/s (below 46.35825, even though slow furnace equal share is 46 / 2 / 2 * 5 / 2 = 28.75 > 27.01): NO mark
        expect(46 / 2 / 2 * 5 / 2).toBeGreaterThan(slow_cap);
        expect(setpointLimitsOf(twoCellWallBuild(46)).limited).toEqual([]);
        expect(setpointLimitsOf(twoCellWallBuild(expected_max)).limited).toEqual([]);

        // A hair above 46.35825: ONLY slow furnace 6 is marked (its 66 neighbour 5 has planned share < 1)
        const over = setpointLimitsOf(twoCellWallBuild(expected_max + 0.05));
        expect(over.highest_setpoint).toBeCloseTo(expected_max, 6);
        expect(over.limited.map(m => m.id)).toEqual([6]);
        expect(over.limited[0].capacity_per_second).toBeCloseTo(slow_cap, 6);
    });

    it("shares capacity across a shared belt and a chest, and respects stated belt lane supply", () => {
        // Combined plates = 20 + 15 = 35 -> 17.5 gears/s
        const combined_max = (64 + 48) / 3.2 / 2;
        for (const via of ["belt", "chest"] as const) {
            // At 16/s (slow furnace equal share is 16 > 15): neighbour makes up for it -> no mark
            expect(setpointLimitsOf(sharedIntermediaryConfig(via, 16)).limited).toEqual([]);
            expect(setpointLimitsOf(sharedIntermediaryConfig(via, combined_max)).limited).toEqual([]);

            // Above 17.5/s: only the slow furnace (3) is marked with 17.5; belt without stated supply is named
            const over = setpointLimitsOf(sharedIntermediaryConfig(via, 18));
            expect(over.highest_setpoint).toBeCloseTo(combined_max, 9);
            expect(over.limited.map(m => m.id)).toEqual([3]);
            expect(over.limited[0].assumed_internal_belts).toEqual(via === "belt" ? [3] : []);
        }

        // Stated supply_rate = 5 plates/s on the shared belt raises combined max to (35 + 5) / 2 = 20 gears/s
        expect(setpointLimitsOf(sharedIntermediaryConfig("belt", 19, { supply_rate: 5 })).limited).toEqual([]);
        // At 21 gears/s (42 plates/s, equal split 21 each), both furnace 1 (cap 20) and furnace 3 (cap 15) exceed 100%,
        // and the belt is NOT named as an unstated internal belt because its supply rate is already stated
        const over_stated = setpointLimitsOf(sharedIntermediaryConfig("belt", 21, { supply_rate: 5 }));
        expect(over_stated.highest_setpoint).toBeCloseTo(20, 9);
        expect(over_stated.limited.map(m => m.id)).toEqual([1, 3]);
        expect(over_stated.limited.every(m => m.assumed_internal_belts.length === 0)).toBe(true);

        // Infinite lane end without a finite supply_rate counts as unlimited outside supply -> no mark on furnaces
        expect(setpointLimitsOf(sharedIntermediaryConfig("belt", 18, { lane_end: { kind: "infinite" } })).limited).toEqual([]);
    });

    it("handles two levels (drill -> furnace -> assembler) and treats drills like machines", () => {
        // Big mining drill base speed = 2.5 ore/s; iron-ore mining_time = 1 -> speed_bonus 380% => 2.5 * 4.8 = 12 ore/s
        // Furnace 3 speed 48 => 15 plates/s. With 2 equal assemblers, drill 1 caps line 2 at 12 gears/s and furnace 3 at 15 gears/s.
        const build = (setpoint: number) => parseConfigFromObject({
            format: 2,
            setpoint: { item: item("iron-gear-wheel"), items_per_second: setpoint, copies: 1 },
            machines: [
                { id: 1, recipe: item("iron-plate"), productivity: 0, crafting_speed: 64, prototype: "electric-furnace", quality: "normal" },
                { id: 2, recipe: item("iron-gear-wheel"), productivity: 0, crafting_speed: 10, prototype: "assembling-machine-3", quality: "normal" },
                { id: 3, recipe: item("iron-plate"), productivity: 0, crafting_speed: 48, prototype: "electric-furnace", quality: "normal" },
                { id: 4, recipe: item("iron-gear-wheel"), productivity: 0, crafting_speed: 10, prototype: "assembling-machine-3", quality: "normal" },
            ],
            inserters: [
                stackArm(1, { type: "belt", id: 1 }, { type: "machine", id: 1 }),
                stackArm(2, { type: "machine", id: 1 }, { type: "machine", id: 2 }),
                stackArm(3, { type: "machine", id: 2 }, { type: "belt", id: 2 }),
                stackArm(4, { type: "machine", id: 3 }, { type: "machine", id: 4 }),
                stackArm(5, { type: "machine", id: 4 }, { type: "belt", id: 2 }),
            ],
            belts: [
                { id: 1, type: "turbo-transport-belt", lanes: [deadEndLane("iron-ore"), deadEndLane("iron-ore")] },
                { id: 2, type: "turbo-transport-belt", lanes: [outLane("iron-gear-wheel"), outLane(null)] },
            ],
            chests: [],
            drills: {
                configs: [{
                    id: 1,
                    type: "big-mining-drill",
                    mined_item_name: item("iron-ore"),
                    speed_bonus: 3.8,
                    productivity: 0,
                    target: { type: "machine", id: 3 },
                }],
            },
        });

        const drill_cap = 2.5 * (1 + 380 / 100); // 12 ore/s -> 12 gears/s across 2 equal assemblers
        expect(setpointLimitsOf(build(drill_cap)).limited).toEqual([]);

        // At 14/s: only drill 1 limits (furnace 3 can make 15 >= 14)
        const at14 = setpointLimitsOf(build(14));
        expect(at14.highest_setpoint).toBeCloseTo(drill_cap, 9);
        expect(at14.limited.map(m => `${m.kind}:${m.id}`)).toEqual(["drill:1"]);
        expect(at14.limited[0].capacity_per_second).toBeCloseTo(12, 9);
        expect(at14.limited[0].planned_per_second).toBeCloseTo(14, 9);

        // At 16/s: drill 1 (max 12) and furnace 3 (max 15) are both marked in separate pools
        const at16 = setpointLimitsOf(build(16));
        expect(at16.highest_setpoint).toBeCloseTo(12, 9);
        expect(at16.limited.map(m => ({ ref: `${m.kind}:${m.id}`, max: Math.round(m.highest_setpoint) }))).toEqual([
            { ref: "machine:3", max: 15 },
            { ref: "drill:1", max: 12 },
        ]);
    });

    it("accounts for net production in a recipe loop (Kovarex enrichment)", () => {
        // kovarex-enrichment-process: 60 s craft, takes 40 U-235 + 5 U-238, makes 41 U-235 + 2 U-238 -> net 1 U-235/craft
        // Crafting speed 60 => 1 craft/s => net 1 U-235/s
        const kovarex = (setpoint: number) => parseConfigFromObject({
            format: 2,
            setpoint: { item: item("uranium-235"), items_per_second: setpoint, copies: 1 },
            machines: [
                { id: 1, recipe: item("kovarex-enrichment-process"), productivity: 0, crafting_speed: 60, prototype: "centrifuge", quality: "normal" },
            ],
            inserters: [
                stackArm(1, { type: "belt", id: 1 }, { type: "machine", id: 1 }, [item("uranium-238")]),
                stackArm(2, { type: "machine", id: 1 }, { type: "chest", id: 1 }, [item("uranium-235")]),
                stackArm(3, { type: "chest", id: 1 }, { type: "machine", id: 1 }, [item("uranium-235")]),
                stackArm(4, { type: "chest", id: 1 }, { type: "belt", id: 2 }, [item("uranium-235")]),
                stackArm(5, { type: "machine", id: 1 }, { type: "belt", id: 3 }, [item("uranium-238")]),
            ],
            belts: [
                { id: 1, type: "turbo-transport-belt", lanes: [deadEndLane("uranium-238"), outLane(null)] },
                { id: 2, type: "turbo-transport-belt", lanes: [outLane("uranium-235"), outLane(null)] },
                { id: 3, type: "turbo-transport-belt", lanes: [outLane("uranium-238"), outLane(null)] },
            ],
            chests: [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: item("uranium-235") }],
        });

        expect(setpointLimitsOf(kovarex(1)).limited).toEqual([]);
        const over = setpointLimitsOf(kovarex(1.2));
        expect(over.highest_setpoint).toBeCloseTo(1, 9);
        expect(over.limited.map(m => m.id)).toEqual([1]);
    });

    it("tracks by-product supply when a downstream machine consumes a secondary recipe result", () => {
        // uranium-processing: 12 s craft, makes 0.007 U-235 + 0.993 U-238 (main is U-238 or U-235; both are results).
        // Speed 120 => 10 crafts/s => 0.07 U-235/s.
        // uranium-fuel-cell: 10 s craft, takes 1 U-235 + 19 U-238 + 10 iron-plate -> 10 uranium-fuel-cell.
        // So 0.07 U-235/s supports 0.07 * 10 = 0.7 uranium-fuel-cell/s.
        const byproduct = (setpoint: number) => parseConfigFromObject({
            format: 2,
            setpoint: { item: item("uranium-fuel-cell"), items_per_second: setpoint, copies: 1 },
            machines: [
                { id: 1, recipe: item("uranium-processing"), productivity: 0, crafting_speed: 120, prototype: "centrifuge", quality: "normal" },
                { id: 2, recipe: item("uranium-fuel-cell"), productivity: 0, crafting_speed: 10, prototype: "assembling-machine-3", quality: "normal" },
            ],
            inserters: [
                stackArm(1, { type: "belt", id: 1 }, { type: "machine", id: 1 }, [item("uranium-ore")]),
                stackArm(2, { type: "machine", id: 1 }, { type: "machine", id: 2 }, [item("uranium-235")]),
                stackArm(3, { type: "machine", id: 1 }, { type: "belt", id: 3 }, [item("uranium-238")]),
                stackArm(4, { type: "belt", id: 2 }, { type: "machine", id: 2 }),
                stackArm(5, { type: "machine", id: 2 }, { type: "belt", id: 4 }),
            ],
            belts: [
                { id: 1, type: "turbo-transport-belt", lanes: [deadEndLane("uranium-ore"), outLane(null)] },
                { id: 2, type: "turbo-transport-belt", lanes: [deadEndLane("iron-plate"), deadEndLane("uranium-238")] },
                { id: 3, type: "turbo-transport-belt", lanes: [outLane("uranium-238"), outLane(null)] },
                { id: 4, type: "turbo-transport-belt", lanes: [outLane("uranium-fuel-cell"), outLane(null)] },
            ],
            chests: [],
        });

        const expected_max = (120 / 12) * 0.007 * 10; // 0.7 fuel cells/s
        expect(setpointLimitsOf(byproduct(expected_max)).limited).toEqual([]);
        const over = setpointLimitsOf(byproduct(0.8));
        expect(over.highest_setpoint).toBeCloseTo(expected_max, 9);
        expect(over.limited).toHaveLength(1);
        expect(over.limited[0].id).toBe(1);
        expect(over.limited[0].item).toEqual(item("uranium-235"));
        expect(over.limited[0].capacity_per_second).toBeCloseTo(0.07, 9);
        expect(over.limited[0].planned_per_second).toBeCloseTo(0.08, 9);
        expect(over.limited[0].planned_share).toBeCloseTo(0.08 / 0.07, 9);
    });

    it("marks splitter-fed furnaces when their combined output limits downstream takers", () => {
        // Two electric furnaces (speed 2 => 2 / 3.2 = 0.625 plates/s each, 1.25 plates/s combined) feed belts 1 and 2.
        // Splitters route both belts onto belts 3 and 4, which feed two equal gear assemblers (2 plates/gear).
        // Combined limit is 1.25 / 2 = 0.625 gears/s. At 1 gear/s, each furnace is asked for 1 plate/s (160%).
        const splitterFed = (setpoint: number) => parseConfigFromObject({
            format: 2,
            setpoint: { item: item("iron-gear-wheel"), items_per_second: setpoint, copies: 1 },
            machines: [
                { id: 1, recipe: item("iron-plate"), productivity: 0, crafting_speed: 2, prototype: "electric-furnace", quality: "normal" },
                { id: 2, recipe: item("iron-plate"), productivity: 0, crafting_speed: 2, prototype: "electric-furnace", quality: "normal" },
                { id: 3, recipe: item("iron-gear-wheel"), productivity: 0, crafting_speed: 1.25, prototype: "assembling-machine-3", quality: "normal" },
                { id: 4, recipe: item("iron-gear-wheel"), productivity: 0, crafting_speed: 1.25, prototype: "assembling-machine-3", quality: "normal" },
            ],
            inserters: [
                stackArm(1, { type: "belt", id: 5 }, { type: "machine", id: 1 }),
                stackArm(2, { type: "machine", id: 1 }, { type: "belt", id: 1 }),
                stackArm(3, { type: "belt", id: 5 }, { type: "machine", id: 2 }),
                stackArm(4, { type: "machine", id: 2 }, { type: "belt", id: 2 }),
                {
                    id: 5,
                    source: {
                        type: "belt" as const,
                        id: 3,
                        splitter_feeds: [
                            { inserter: 2, belt: 1, lane: 1, item: item("iron-plate") },
                            { inserter: 4, belt: 2, lane: 2, item: item("iron-plate") },
                        ],
                    },
                    sink: { type: "machine" as const, id: 3 },
                    prototype: "stack-inserter" as const,
                    quality: "legendary" as const,
                    stack_size: 16,
                },
                stackArm(6, { type: "machine", id: 3 }, { type: "belt", id: 6 }),
                {
                    id: 7,
                    source: {
                        type: "belt" as const,
                        id: 4,
                        splitter_feeds: [
                            { inserter: 2, belt: 1, lane: 2, item: item("iron-plate") },
                            { inserter: 4, belt: 2, lane: 1, item: item("iron-plate") },
                        ],
                    },
                    sink: { type: "machine" as const, id: 4 },
                    prototype: "stack-inserter" as const,
                    quality: "legendary" as const,
                    stack_size: 16,
                },
                stackArm(8, { type: "machine", id: 4 }, { type: "belt", id: 6 }),
            ],
            belts: [
                { id: 1, type: "turbo-transport-belt", lanes: [outLane(null), outLane("iron-plate")] },
                { id: 2, type: "turbo-transport-belt", lanes: [outLane(null), outLane("iron-plate")] },
                { id: 3, type: "turbo-transport-belt", lanes: [deadEndLane("iron-plate"), deadEndLane("iron-plate")] },
                { id: 4, type: "turbo-transport-belt", lanes: [deadEndLane("iron-plate"), deadEndLane("iron-plate")] },
                { id: 5, type: "turbo-transport-belt", lanes: [deadEndLane("iron-ore"), outLane(null)] },
                { id: 6, type: "turbo-transport-belt", lanes: [outLane("iron-gear-wheel"), outLane(null)] },
            ],
            chests: [],
        });

        const expected_max = (2 * (2 / 3.2)) / 2; // 0.625 gears/s
        expect(setpointLimitsOf(splitterFed(0.62)).limited).toEqual([]);
        expect(setpointLimitsOf(splitterFed(expected_max)).limited).toEqual([]);
        const over = setpointLimitsOf(splitterFed(1));
        expect(over.highest_setpoint).toBeCloseTo(expected_max, 9);
        expect(over.limited.map(m => m.id)).toEqual([1, 2]);
        for (const m of over.limited) {
            expect(m.capacity_per_second).toBeCloseTo(0.625, 9);
            expect(m.planned_per_second).toBeCloseTo(1, 9);
            expect(m.planned_share).toBeCloseTo(1.6, 9);
        }
    });

    it("counts what the build takes back of the setpoint, also where its lane states an infinite end", () => {
        // a craft of half a second at speed 1.25 makes 2 sticks, 5 a second. 2 rails a second take 1 stick.
        for (const lane_end of [undefined, { kind: "infinite" }]) {
            const raw = sticksAndRails(20, 2);
            const [sticks, rails] = raw.belts[0].lanes;
            const config = parseConfigFromObject({ ...raw, belts: [{ ...raw.belts[0], lanes: [{ ...sticks, ...(lane_end !== undefined && { lane_end }) }, rails] }] });
            expect(setpointLimitsOf(config)).toMatchObject({ highest_setpoint: 4, limited: [{ kind: "machine", id: 1, item: item("iron-stick") }] });
        }
    });

    it("scales the highest setpoint across all copies together", () => {
        // 4 copies of twoLinesConfig -> highest setpoint is 4 * 15 = 60/s
        expect(setpointLimitsOf(twoLinesConfig(60, 4)).limited).toEqual([]);
        const over = setpointLimitsOf(twoLinesConfig(64, 4));
        expect(over.highest_setpoint).toBeCloseTo(60, 9);
        expect(over.limited.map(m => ({ id: m.id, max: m.highest_setpoint }))).toEqual([{ id: 3, max: 60 }]);
    });

    it("returns empty limits and never throws for invalid or empty configs", () => {
        const empty = { limited: [], pools: [], highest_setpoint: null, free_share_highest_setpoint: null, uneven_shares_can_hold: true };
        const no_target = { ...twoLinesConfig(16), setpoint: { item: item("copper-cable"), items_per_second: 16, copies: 1 } };
        expect(setpointLimitsOf(no_target)).toEqual(empty);

        const zero_rate = { ...twoLinesConfig(16), setpoint: { item: item("iron-gear-wheel"), items_per_second: 0, copies: 1 } };
        expect(setpointLimitsOf(zero_rate)).toEqual(empty);

        const bad_recipe = {
            ...twoLinesConfig(16),
            machines: [{ ...twoLinesConfig(16).machines[0], recipe: item("not-a-real-recipe") }],
        };
        expect(setpointLimitsOf(bad_recipe)).toEqual(empty);
    });
});
