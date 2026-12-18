import { beforeAll, describe, expect, it } from "vitest";
import { ConfigSchema, MiningDrillConfigSchema } from "./config";
import { ItemSet, itemRef, sameItem } from "./data/item-ref";
import { config_paths } from "./config/config-paths";
import { loadConfigFromFile } from "./config/loader";
import { Entity, ReadableEntityRegistry } from "./entities";
import { Lane } from "./entities/belt/belt";
import { createEntityRegistryFromConfig } from "./crafting/sequence/config-registry";
import { drillWindowTicks } from "./crafting/candidates/round-robin-polling";
import { buildTraits } from "./entities/traits/build-traits";
import { withUnstatedLaneEnds } from "./entities/traits/lane-ends";
import { delayedHandRoomTicks, fuelHandRoomTicks, fuelRoomTicks, laneHandRoomTicks, miningDrillMaxInsertion, nearestLaneFirst } from "./rules-of-the-game";
import { test_config_paths } from "../tests/configs/paths";

/**
 * The tables of recorded cases of the rules of the game that have no table elsewhere (see rules-of-the-game.ts for
 * where the others are). Each case is a figure read off the game, in Factorio 2.1.21 unless said otherwise.
 */
const registryOf = async (path: string): Promise<ReadableEntityRegistry> => createEntityRegistryFromConfig(await loadConfigFromFile(path));

describe("the rules of the game", () => {

    describe("the automated insertion limit", () => {
        let advanced_circuit: ReadableEntityRegistry;

        beforeAll(async () => {
            advanced_circuit = await registryOf(config_paths.ADVANCED_CIRCUIT_240);
        });

        // the cryogenic plant that makes plastic in the advanced circuit scaffold: with 100 plastic bars in its output
        // and the status full output it took coal at 69 and left its inserter waiting for space in the destination at 73
        it("is the amount a craft takes times the overload multiplier, rounded up: 73 coal for the plastic plant", () => {
            const plant = advanced_circuit.getAll().filter(Entity.isMachine).find(it => sameItem(it.output.item_name, itemRef("plastic-bar")))!;
            expect(plant.inputs.getOrThrow({ name: "coal", quality: "normal" }).automated_insertion_limit.quantity).toBe(73);
        });
    });

    describe("the mining drill limit", () => {
        // A drill adds its configured margin, or the default 64, to the larger of the stack and the insertion limit.
        const drillBuild = (recipe: string, stop_margin?: number, productivity = 440) => ConfigSchema.parse({
            setpoint: { item: itemRef(recipe), items_per_second: 0.1, copies: 1 }, belts: [], inserters: [],
            machines: [{ id: 1, recipe: { name: recipe, quality: 'normal' as const }, crafting_speed: 0.5, productivity: 0 }],
            drills: { configs: [{ id: 1, type: "big-mining-drill", mined_item_name: { name: "stone", quality: "normal" }, speed_bonus: 5, productivity,
                target: { type: "machine", id: 1, ...(stop_margin !== undefined && { stop_margin }) } }] } });

        // recorded in the game (the drills mechanics family, #308): a big mining drill on stone into an assembling
        // machine 1 stopped at 114 on rail (1 stone a craft, limit 3) and at 214 on landfill (50 a craft, limit 150),
        // at 0.43 to 1.35 stone a tick
        it.each([["rail", 3, 114], ["landfill", 150, 214]])("fills an assembler on %s (limit %i) to %i", (recipe, limit, stop) => {
            const registry = createEntityRegistryFromConfig(drillBuild(recipe as string));
            const drill = registry.getAll().filter(Entity.isDrill)[0];
            const machine = registry.getAll().filter(Entity.isMachine)[0];
            expect(machine.inputs.getOrThrow({ name: "stone", quality: "normal" }).automated_insertion_limit.quantity).toBe(limit);
            expect(miningDrillMaxInsertion(drill, machine)).toBe(stop);
        });

        it.each([[20, 70, 3], [0, 50, 4]])("uses a margin of %i for placement and drill windows", (margin, stop, ticks) => {
            const config = drillBuild("rail", margin, 79990);
            const registry = createEntityRegistryFromConfig(config);
            const drill = registry.getAll().filter(Entity.isDrill)[0];
            const machine = registry.getAll().filter(Entity.isMachine)[0];
            expect(buildTraits(config)[drill.entity_id.id]).toMatchObject({
                placement: { per_result: [{ into_machine_stop: stop }] },
            });
            expect(drillWindowTicks(drill, machine, 180)).toBe(ticks);
        });

        it("refuses a machine stop margin on a chest target", () => {
            const [drill] = drillBuild("rail").drills!.configs;
            const parsed = MiningDrillConfigSchema.safeParse({
                ...drill, target: { type: "chest", id: 1, stop_margin: 20 },
            });
            expect(parsed.success).toBe(false);
        });

        // the function on the stone brick sample, whose furnaces have a limit of 70 for stone, above the stack
        it("fills a stone furnace to its insertion limit for stone plus 64", async () => {
            const registry = await registryOf(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
            const drill = registry.getAll().filter(Entity.isDrill)[0];
            const furnace = registry.getAll().filter(Entity.isMachine).find(it => it.inputs.has({ name: "stone", quality: "normal" }))!;
            expect(furnace.inputs.getOrThrow({ name: "stone", quality: "normal" }).automated_insertion_limit.quantity).toBe(70);
            expect(drill.item.stack_size).toBe(50);
            expect(miningDrillMaxInsertion(drill, furnace)).toBe(70 + 64);
        });
    });

    describe("what an inserter takes off a belt first", () => {
        // the utility science scaffold: the inserter that brings processing units and low density structures took the
        // low density structures first while they were on its near lane, and the processing units first once the two
        // lanes were swapped, with the same filters both times
        const lanes: Lane[] = [{ ingredient_name: { name: "low-density-structure", quality: "normal" }, stack_size: 4 }, { ingredient_name: { name: "processing-unit", quality: "normal" }, stack_size: 4 }];
        const filters = () => new ItemSet([itemRef("processing-unit"), itemRef("low-density-structure")]);

        it("takes the item on the lane nearest to it first, whatever the order of its filters", () => {
            expect(Array.from(nearestLaneFirst(filters(), lanes, 1))).toEqual([{ name: "low-density-structure", quality: "normal" }, { name: "processing-unit", quality: "normal" }]);
            expect(Array.from(nearestLaneFirst(filters(), lanes, 2))).toEqual([{ name: "processing-unit", quality: "normal" }, { name: "low-density-structure", quality: "normal" }]);
        });

        it("keeps the order of the filters when the near lane has nothing it takes", () => {
            expect(Array.from(nearestLaneFirst(new ItemSet([itemRef("processing-unit")]), lanes, 1))).toEqual([{ name: "processing-unit", quality: "normal" }]);
        });
    });

    describe("room for one more hand", () => {
        type LaneEnd = { kind: "dead_end" } | { kind: "unknown" } | { kind: "infinite" };
        // one inserter of a hand of `hand` that takes iron plates off lane 1 and copper cable off lane 2 of a turbo belt
        const roomOf = (lanes: { iron_stack: number; iron_end?: LaneEnd; cable_stack?: number; cable_end?: LaneEnd },
            hand = 16, backed = false) => laneHandRoomTicks(createEntityRegistryFromConfig(withUnstatedLaneEnds(ConfigSchema.parse({
            setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "electronic-circuit", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
            inserters: [
                { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: hand },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16 },
            ],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [
                { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: lanes.iron_stack, ...(lanes.iron_end !== undefined && { lane_end: lanes.iron_end }) },
                { ingredient: { name: "copper-cable", quality: "normal" }, stack_size: lanes.cable_stack ?? lanes.iron_stack, ...(lanes.cable_end !== undefined && { lane_end: lanes.cable_end }) },
            ] }],
            chests: [{ id: 1, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
        }), backed ? "dead_end" : "infinite"))).get("inserter:1");

        it("is the ticks one more hand takes at one lane stack a tick: 4 for a hand of 16 from stacks of 4", () => {
            expect(roomOf({ iron_stack: 4 })).toBe(4);
        });

        it("is sized by the hand and the lane's stack, not a fixed count: 3 for a hand of 12 from stacks of 4, 16 for a hand of 16 from stacks of 1", () => {
            expect(roomOf({ iron_stack: 4 }, 12)).toBe(3);
            expect(roomOf({ iron_stack: 1 })).toBe(16);
        });

        it("is given on a lane that is a dead end, stated on the lane or for the whole build", () => {
            expect(roomOf({ iron_stack: 4, iron_end: { kind: "dead_end" }, cable_end: { kind: "dead_end" } })).toBe(4);
            expect(roomOf({ iron_stack: 4 }, 16, true)).toBe(4);
        });

        it("is set by every lane it takes from, a dead end or not, the slowest fill of those", () => {
            expect(roomOf({ iron_stack: 4, iron_end: { kind: "dead_end" }, cable_stack: 1 })).toBe(16);
            expect(roomOf({ iron_stack: 4, cable_stack: 1, cable_end: { kind: "dead_end" } })).toBe(16);
        });

        // a hand on a dead end can start later than in the planning run as well (it waits for its machine, or a hand
        // upstream empties the lane before it), so the end of the lane changes nothing of the room
        describe("of a pickup from a dead end, as of a pickup from a lane that flows on", () => {
            const dead_end: LaneEnd = { kind: "dead_end" }, infinite: LaneEnd = { kind: "infinite" };
            it.each<[string, { iron_stack: number; cable_stack?: number }, number]>([
                ["two items, one on each lane", { iron_stack: 4 }, 16],
                ["a hand of 12", { iron_stack: 4 }, 12],
                ["stacks of 1", { iron_stack: 1 }, 16],
                ["the slower lane sets it", { iron_stack: 4, cable_stack: 1 }, 16],
            ])("is the same: %s", (_, lanes, hand) => {
                const room = roomOf({ ...lanes, iron_end: dead_end, cable_end: dead_end }, hand);
                expect(room).toBe(roomOf({ ...lanes, iron_end: infinite, cable_end: infinite }, hand));
                expect(room).toBeDefined();
            });
        });

        // the end is not known, so the lane can move: the room is given as on a lane that is not a dead end
        it("is given on a lane whose end is unknown", () => {
            expect(roomOf({ iron_stack: 4, iron_end: { kind: "unknown" }, cable_end: { kind: "unknown" } }, 16, true)).toBe(4);
        });

        describe("of a side pickup that takes an item both lanes carry", () => {
            // one inserter of a hand of 16 that takes off a turbo belt of stacks of 4 into a machine making iron gear
            // wheels (it takes iron plates only); a pickup with no layout named is a side pickup on a straight belt
            const roomOfLanes = (lanes: [string, string], pickup: { pickup_layout?: "front-exit"; pickup_length?: 0.5 } = {},
                lane_end?: LaneEnd) => laneHandRoomTicks(createEntityRegistryFromConfig(ConfigSchema.parse({
                setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
                machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
                inserters: [
                    { id: 1, source: { type: "belt", id: 1, ...pickup }, sink: { type: "machine", id: 1 }, stack_size: 16 },
                    { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16 },
                ],
                belts: [{ id: 1, type: "turbo-transport-belt", lanes: lanes.map(name =>
                    ({ ingredient: name === "" ? null : itemRef(name), stack_size: 4, lane_end: lane_end ?? { kind: "infinite" } })) }],
                chests: [{ id: 1, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
            }))).get("inserter:1");

            it("is none: the far lane gives the hand what a gap on the near lane withholds", () => {
                expect(roomOfLanes(["iron-plate", "iron-plate"])).toBeUndefined();
            });

            it("is given where the item is on one lane only", () => {
                expect(roomOfLanes(["iron-plate", "coal"])).toBe(4);
                expect(roomOfLanes(["coal", "iron-plate"])).toBe(4);
            });

            it("is given where it takes two items, one on each lane", () => {
                expect(roomOf({ iron_stack: 4 })).toBe(4);
            });

            it("is given at a pickup that is not a side pickup, an underground exit picked up from the front", () => {
                expect(roomOfLanes(["iron-plate", "iron-plate"], { pickup_layout: "front-exit", pickup_length: 0.5 })).toBe(4);
            });

            it("is as on a lane that flows on where both lanes are dead ends: none at a side pickup, given at any other", () => {
                expect(roomOfLanes(["iron-plate", "iron-plate"], {}, { kind: "dead_end" })).toBeUndefined();
                expect(roomOfLanes(["iron-plate", "iron-plate"], { pickup_layout: "front-exit", pickup_length: 0.5 }, { kind: "dead_end" })).toBe(4);
                expect(roomOfLanes(["iron-plate", "coal"], {}, { kind: "dead_end" })).toBe(4);
            });
        });
    });

    describe("room for a hand of fuel", () => {
        // agricultural science: the three inserters that bring nutrients off the belt with their bioflux; without the
        // room the windows of batched swings closed on partly filled hands, 377 of 400 a window cycle in the game
        it("is the ticks a hand of fuel takes to fill, for an inserter that takes fuel off a belt as well as an ingredient", async () => {
            const registry = await registryOf(config_paths.AGRICULTURAL_SCIENCE_250);
            expect(Object.fromEntries(fuelHandRoomTicks(registry))).toEqual({ "inserter:1": 4, "inserter:2": 4, "inserter:11": 4 });
        });
    });

    describe("room for the hand a hand of fuel delays", () => {
        // agricultural science with the nutrients on the near lane, in the simulator (the game takes the same order): a hand of nutrients
        // filled at 228-231, swung, dropped at 235 and was back at 238; the bioflux hand planned for 228-231 would have
        // filled at 239-242, and the window, 1 tick after the planned hand was full and 4 of room for one more hand, closed at 236
        it("is the hand cycle less the tick after the planned last hand is full, less the room for one more hand: 6 of 11", async () => {
            const registry = await registryOf(test_config_paths.AGRICULTURAL_SCIENCE_50_FUEL_ON_NEAR_LANE);
            const lane_room = laneHandRoomTicks(registry);
            const room = delayedHandRoomTicks(registry);
            expect(Object.fromEntries(room)).toEqual({ "inserter:1": 6, "inserter:2": 6, "inserter:11": 6 });
            for (const [id, ticks] of room) {
                const inserter = registry.getAll().filter(Entity.isInserter).find(it => it.entity_id.id === id)!;
                const { pickup, rotation, drop, total } = inserter.animation;
                expect([pickup.ticks, rotation.ticks, drop.ticks, total.ticks]).toEqual([4, 3, 1, 11]);
                expect(ticks).toBe(total.ticks - 1 - lane_room.get(id)!);
                // the window ends a hand cycle after the planned last hand is full: no further hand can begin in it
                expect(ticks).toBeLessThan(total.ticks);
                expect(1 + lane_room.get(id)! + ticks).toBe(total.ticks);
            }
            // a clock made again for its fuel gets it in place of the room for a hand of fuel, which the room for one more hand holds
            expect(Object.fromEntries(fuelRoomTicks(registry))).toEqual(Object.fromEntries(room));
        });

        it("is none where the ingredient is on the near lane: the hand of fuel waits behind the planned hands", async () => {
            // the sample's config before its five copies: inserter 11 takes bioflux off its near lane; inserters 1 and 2 have the nutrients there
            expect(Object.fromEntries(delayedHandRoomTicks(await registryOf(test_config_paths.AGRICULTURAL_SCIENCE_250_BIOFLUX_ON_NEAR_LANE)))).toEqual({ "inserter:1": 6, "inserter:2": 6 });
            const iron_bacteria = await registryOf(config_paths.IRON_BACTERIA_380_CULTIVATION);
            expect(Object.fromEntries(fuelHandRoomTicks(iron_bacteria))).toEqual({ "inserter:9": 4, "inserter:10": 4 });
            expect(delayedHandRoomTicks(iron_bacteria).size).toBe(0);
            expect(fuelRoomTicks(iron_bacteria).size).toBe(0);
        });

        it("is none for an inserter that takes two ingredients off one belt, whatever its near lane", async () => {
            // utility science: inserter 2 takes processing units and low density structures off belt 2, neither a fuel
            for (const near_lane of [1, 2] as const) {
                const config = structuredClone(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120));
                config.inserters[1].source = { ...config.inserters[1].source as Extract<typeof config.inserters[1]["source"], { type: "belt" }>, near_lane };
                const registry = createEntityRegistryFromConfig(config);
                expect(laneHandRoomTicks(registry).get("inserter:2")).toBe(4);
                expect(delayedHandRoomTicks(registry).size).toBe(0);
                expect(fuelRoomTicks(registry).size).toBe(0);
            }
        });
    });
});
