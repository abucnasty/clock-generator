import { itemRef as fixtureItem, type ItemRef } from '../data/item-ref';
import { describe, expect, it } from "vitest";
import { BELT_PICKUP_PLACES } from "../entities/inserter/metadata/inserter-spec";
import { buildToNameOf } from "../crafting/names/build-names";
import { ConfigSchema } from "./schema";
import { Config } from "./index";
import { generateClockAlternatives } from "../crafting/alternatives";
import { insertersScopeProblem } from "./inserter-scope";
import { modelLanesOf } from "../crafting/shared-lane-lanes";
import { beltPickupNotTestedNote, describeUncalibratedPickup, uncalibratedBeltPickups } from "./pickup-calibration";

/** One item on lane 1 of an input belt: lane 2 is empty, at the same belt stack */
const withEmptyLane = (lanes: { ingredient: ItemRef | null; stack_size: number }[]) => lanes.length === 1 ? [...lanes, { ingredient: null, stack_size: lanes[0].stack_size }] : lanes;

/** A gear assembler fed from a belt by inserter 1, emptied into a chest by inserter 2 */
const gears = (fields: { lanes?: { ingredient: ItemRef | null; stack_size: number }[]; feeder?: object; output?: object; belt?: string } = {}): Config => ConfigSchema.parse({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
    inserters: [
        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, ...fields.feeder },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, ...fields.output },
    ],
    // the belt moves on past the build: each lane with an item has an infinite end
    belts: [{ id: 1, type: fields.belt ?? "turbo-transport-belt", lanes: withEmptyLane(fields.lanes ?? [{ ingredient: fixtureItem('iron-plate'), stack_size: 4 }])
        .map(lane => lane.ingredient === null ? lane : { ...lane, lane_end: { kind: "infinite" } }) }],
    chests: [{ id: 1, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
});
/** In front of an underground belt's entrance, where the legendary stack inserter has known mismatches on a moving belt */
const FRONT = { source: { type: "belt", id: 1, pickup_layout: "front-entrance", pickup_length: 0.5 } };
const warnings = () => {
    const warned: string[] = [];
    return { warned, logger: { log() { }, warn: (message: string) => { warned.push(message); }, error() { }, debug() { } } };
};

describe("belt pickups outside 16-item hands on 4-item belt stacks", () => {
    it("are none for a stack inserter with its full hand on 4-item belt stacks", () => {
        expect(uncalibratedBeltPickups(gears())).toEqual([]);
        expect(uncalibratedBeltPickups(gears({ feeder: { stack_size: 16 } }))).toEqual([]);
        expect(beltPickupNotTestedNote([])).toBeNull();
    });

    it.each([1, 2, 3])("include an item taken in %i-item belt stacks", stack_size => {
        expect(uncalibratedBeltPickups(gears({ lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size }], feeder: FRONT, belt: "fast-transport-belt" }))).toEqual([
            { inserter_id: 1, belt_id: 1, item: fixtureItem('iron-plate'), lane_stack_sizes: [stack_size], hand_size: null, item_stack_size: null },
        ]);
    });

    it.each([1, 8, 12, 20])("include an item taken with a hand of %i", stack_size => {
        expect(uncalibratedBeltPickups(gears({ feeder: { stack_size } }))).toEqual([
            { inserter_id: 1, belt_id: 1, item: fixtureItem('iron-plate'), lane_stack_sizes: [], hand_size: stack_size, item_stack_size: null },
        ]);
    });

    it("are none beside a straight belt, but for a hand not recorded and a known mismatch", () => {
        const both = (stack_size: number, hand: number, belt = "turbo-transport-belt", kind = "infinite") => {
            const made = gears({ lanes: [1, 2].map(() => ({ ingredient: fixtureItem('iron-plate'), stack_size })), feeder: { stack_size: hand } });
            return ConfigSchema.parse({ ...made, belts: [{ ...made.belts[0], type: belt, lanes: made.belts[0].lanes.map(lane => ({ ...lane, lane_end: { kind } })) }] });
        };
        const warned = (config: Config) => uncalibratedBeltPickups(config).length;
        expect([warned(both(2, 16)), warned(both(4, 15)), warned(both(1, 4))]).toEqual([0, 0, 0]);
        expect(warned(both(4, 12)), "a hand not recorded").toBe(1);
        expect(warned(both(2, 16, "fast-transport-belt", "dead_end")), "a known mismatch").toBe(1);
        expect(warned(both(2, 16, "fast-transport-belt", "unknown")), "a lane that may be the known mismatch").toBe(1);
        expect(warned(both(2, 16, "fast-transport-belt"))).toBe(0);
        // the item on one lane, and a place whose recordings do not clear it
        expect(warned(gears({ lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 2 }] }))).toBe(0);
        const uncleared = BELT_PICKUP_PLACES.map(place => ({ ...place, clears_not_tested_warning: false }));
        expect(uncalibratedBeltPickups(both(2, 16), uncleared), "no place clears it").toHaveLength(1);
    });

    it("are none beside an underground belt with the item on one lane, whichever end, lane, belt and recorded hand", () => {
        const beside = (layout: string, lanes: (string | null)[], stack_size: number, hand: number, type = "turbo-transport-belt") => {
            const made = gears({ lanes: lanes.map(item => ({ ingredient: item === null ? null : fixtureItem(item), stack_size })),
                feeder: { source: { type: "belt", id: 1, near_lane: 1, pickup_layout: layout, pickup_length: 0.5 }, stack_size: hand } });
            return uncalibratedBeltPickups(ConfigSchema.parse({ ...made, belts: [{ ...made.belts[0], type }] })).length;
        };
        const one_lane = [["iron-plate", null], [null, "iron-plate"]];
        for (const layout of ["side-entrance", "side-exit"]) for (const lanes of one_lane) for (const type of ["transport-belt", "fast-transport-belt", "express-transport-belt", "turbo-transport-belt"]) {
            for (const stack_size of [1, 2, 3, 4]) for (const hand of [4, 15, 16]) expect(beside(layout, lanes, stack_size, hand, type)).toBe(0);
        }
        for (const layout of ["side-entrance", "side-exit"]) {
            for (const lanes of one_lane) expect(beside(layout, lanes, 4, 12), "a hand not recorded").toBe(1);
            expect(beside(layout, ["iron-plate", "iron-plate"], 2, 16), "both lanes").toBe(0);
        }
    });

    it("in line with an underground belt are the known mismatches, a belt stack that was not recorded and a hand that was not", () => {
        const at = (pickup_layout: string, stack_size: number, hand: number, belt: string, kind: string) => {
            const made = gears({ lanes: [1, 2].map(() => ({ ingredient: fixtureItem('iron-plate'), stack_size })), belt,
                feeder: { source: { type: "belt", id: 1, near_lane: 1, pickup_layout, pickup_length: 0.5 }, stack_size: hand } });
            return uncalibratedBeltPickups(ConfigSchema.parse({ ...made, belts: [{ ...made.belts[0], lanes: made.belts[0].lanes.map(lane => ({ ...lane, lane_end: { kind } })) }] }));
        };
        for (const layout of ["front-entrance", "front-exit", "over-hood-exit"]) for (const [stack, hand] of [[1, 16], [2, 15], [4, 4], [4, 16]]) {
            expect(at(layout, stack, hand, "transport-belt", "dead_end"), `${layout}, belt stack ${stack}, hand ${hand}`).toEqual([]);
        }
        expect(at("over-hood-exit", 2, 16, "transport-belt", "infinite")).toEqual([]);
        expect(at("front-entrance", 3, 16, "turbo-transport-belt", "infinite")).toEqual([]);
        expect(at("front-entrance", 3, 16, "express-transport-belt", "infinite")).toEqual([]);
        expect(at("over-hood-exit", 4, 12, "turbo-transport-belt", "dead_end"), "a hand not recorded").toHaveLength(1);
        // a hand of 16 on belt stacks of 4 too, where the recording differs
        for (const belt of ["transport-belt", "fast-transport-belt", "turbo-transport-belt"]) {
            expect(beltPickupNotTestedNote(at("front-entrance", 4, 16, belt, "infinite"))).toBe("Not tested: Inserter 1 picks up iron plate from belt 1. The clock may not match the game.");
        }
        expect(at("front-entrance", 4, 16, "express-transport-belt", "infinite")).toEqual([]);
    });

    it("read the hand the simulator picks up with: an item that stacks to less than 16 cuts it", () => {
        const barrels = ConfigSchema.parse({
            ...gears(),
            setpoint: { item: fixtureItem('barrel'), items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "empty-water-barrel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "water-barrel", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
        });
        const [pickup] = uncalibratedBeltPickups(barrels);
        expect(pickup).toEqual({ inserter_id: 1, belt_id: 1, item: { name: "water-barrel", quality: "normal" }, lane_stack_sizes: [], hand_size: 10, item_stack_size: 10 });
        expect(describeUncalibratedPickup(pickup)).toBe("Inserter 1 picks up water barrel from belt 1 with a 10-item hand (water barrel stacks to 10).");
    });

    it("name each lane of the item that is off, and both the stacks and the hand", () => {
        const both_lanes = gears({
            lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 3 }, { ingredient: fixtureItem('iron-plate'), stack_size: 2 }],
            feeder: { stack_size: 8 },
        });
        expect(uncalibratedBeltPickups(both_lanes).map(pickup => describeUncalibratedPickup(pickup))).toEqual([
            "Inserter 1 picks up iron plate from belt 1 in 2- and 3-item belt stacks with an 8-item hand.",
        ]);
        const one_lane_off = gears({ lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 4 }, { ingredient: fixtureItem('iron-plate'), stack_size: 1 }] });
        expect(uncalibratedBeltPickups(one_lane_off).map(pickup => describeUncalibratedPickup(pickup))).toEqual([
            "Inserter 1 picks up iron plate from belt 1 in 1-item belt stacks.",
        ]);
    });

    it("leave out a lane of an item the inserter does not take: its sink does not, or its filters leave it", () => {
        expect(uncalibratedBeltPickups(gears({
            lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 4 }, { ingredient: fixtureItem('copper-plate'), stack_size: 2 }],
        }))).toEqual([]);
        expect(uncalibratedBeltPickups(gears({
            lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 2 }, { ingredient: fixtureItem('copper-plate'), stack_size: 4 }],
            feeder: { filters: [fixtureItem('copper-plate')] },
        }))).toEqual([]);
    });

    it("include a burner machine's fuel taken off a belt", () => {
        const fuel = ConfigSchema.parse({
            setpoint: { item: fixtureItem('yumako-mash'), items_per_second: 1, copies: 1 },
            machines: [{ id: 1, prototype: "biochamber", recipe: { name: "yumako-processing", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
            inserters: [
                { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } },
                { id: 2, source: { ...FRONT.source, id: 2 }, sink: { type: "machine", id: 1 } },
            ],
            belts: [
                { id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "yumako", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] },
                { id: 2, type: "fast-transport-belt", lanes: [{ ingredient: { name: "nutrients", quality: "normal" }, stack_size: 2 }, { ingredient: null, stack_size: 2 }] },
            ],
        });
        expect(uncalibratedBeltPickups(fuel).map(pickup => describeUncalibratedPickup(pickup))).toEqual([
            "Inserter 2 picks up nutrients from belt 2 in 2-item belt stacks.",
        ]);
    });

    it("leave out drops onto a belt, which were measured at belt stack sizes 1-4", () => {
        const drop = ConfigSchema.parse({
            ...gears(),
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 8 },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 8 },
            ],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 2 }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 2 }] }],
            chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: fixtureItem('iron-plate'), request_count: 100 }] }],
        });
        expect(uncalibratedBeltPickups(drop)).toEqual([]);
    });

    it("leave out a belt pickup by another inserter that is refused, and one that the game recordings hold", () => {
        const refused = gears({ lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 3 }], belt: "fast-transport-belt",
            feeder: { source: { type: "belt", id: 1, pickup_layout: "over-hood-exit", pickup_length: 0.5 }, prototype: "inserter", quality: "rare" } });
        expect(uncalibratedBeltPickups(refused)).toEqual([]);
        expect(insertersScopeProblem(refused)).toContain("Inserter 1: picking up from a belt with a rare inserter (hand 4, belt stack 3, fast-transport-belt) is not supported yet");
        // a recorded hand on recorded belt stacks: no warning, whatever the belt stack size
        const both = (stack_size: number) => [{ ingredient: fixtureItem('iron-plate'), stack_size }, { ingredient: fixtureItem('iron-plate'), stack_size }];
        for (const feeder of [{ prototype: "bulk-inserter" }, { prototype: "bulk-inserter", quality: "normal", stack_size: 10 }, { prototype: "inserter", quality: "uncommon", stack_size: 1 }]) {
            expect(uncalibratedBeltPickups(gears({ lanes: both(2), feeder }))).toEqual([]);
            expect(insertersScopeProblem(gears({ lanes: both(2), feeder }))).toBeNull();
        }
    });

    it("include another inserter's hand that was not recorded, with the hands that were", () => {
        const both = [{ ingredient: fixtureItem('iron-plate'), stack_size: 4 }, { ingredient: fixtureItem('iron-plate'), stack_size: 4 }];
        for (const stack_size of [11, 6, 20]) {
            const pickups = uncalibratedBeltPickups(gears({ lanes: both, feeder: { prototype: "bulk-inserter", quality: "normal", stack_size } }));
            expect(pickups).toEqual([{ inserter_id: 1, belt_id: 1, item: fixtureItem('iron-plate'), lane_stack_sizes: [], hand_size: stack_size, item_stack_size: null, recorded_hands: [10, 12] }]);
        }
        expect(beltPickupNotTestedNote(uncalibratedBeltPickups(gears({ lanes: both, feeder: { prototype: "bulk-inserter", stack_size: 11 } })))).toBe(
            "Not tested: Inserter 1 picks up iron plate from belt 1 with an 11-item hand. Belt pickup by another inserter than the legendary stack inserter is compared with the game for one inserter on a full lane. The hands compared are 1 and 4 (bulk inserter: 10 and 12; stack inserter: 4, 15 and 16). In other builds the clock may not match the game.");
    });

    it("include another inserter on a lane that the copies share, or that is not full", () => {
        const both = (more: object = {}) => [{ ingredient: fixtureItem('iron-plate'), stack_size: 4, ...more }, { ingredient: fixtureItem('iron-plate'), stack_size: 4, ...more }];
        const shared = { ...gears({ lanes: both(), feeder: { prototype: "bulk-inserter" } }) };
        shared.setpoint = { ...shared.setpoint, copies: 2 };
        expect(uncalibratedBeltPickups(shared)).toEqual([{ inserter_id: 1, belt_id: 1, item: fixtureItem('iron-plate'), lane_stack_sizes: [], hand_size: null, item_stack_size: null, recorded_hands: [12], lane_supply: "shared" }]);
        expect(describeUncalibratedPickup(uncalibratedBeltPickups(shared)[0])).toBe("Inserter 1 picks up iron plate from belt 1 on a lane that the copies share.");
        // one copy with two takers of the belt shares its lanes as two copies do
        const taker = { source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "side-straight" }, sink: { type: "machine", id: 1 }, prototype: "bulk-inserter", filters: [fixtureItem('iron-plate')] };
        const two_takers = { ...gears({ lanes: both(), feeder: { prototype: "bulk-inserter" } }) };
        two_takers.inserters = [{ ...taker, id: 1, position: { x: 0.5, y: 1.5 } }, { ...taker, id: 2, position: { x: 1.5, y: 1.5 } }, ...two_takers.inserters.slice(1).map((it, k) => ({ ...it, id: k + 3 }))] as typeof two_takers.inserters;
        expect(two_takers.setpoint.copies).toBe(1);
        expect(modelLanesOf(ConfigSchema.parse(two_takers)).map(lane => lane.shared)).toEqual([true, true]);
        expect(uncalibratedBeltPickups(two_takers)).toMatchObject([{ inserter_id: 1, lane_supply: "shared" }, { inserter_id: 2, lane_supply: "shared" }]);
        // each copy with a lane of its own is the recorded case
        const own = { ...gears({ lanes: both({ sharing: "per_copy" }), feeder: { prototype: "bulk-inserter" } }) };
        own.setpoint = { ...own.setpoint, copies: 2 };
        expect(uncalibratedBeltPickups(own)).toEqual([]);
        // a turbo lane of 4-item stacks carries 120 items a second
        const underfed = gears({ lanes: both({ supply_rate: 60 }), feeder: { prototype: "bulk-inserter" } });
        expect(uncalibratedBeltPickups(underfed)).toMatchObject([{ hand_size: null, lane_supply: "underfed" }]);
        expect(describeUncalibratedPickup(uncalibratedBeltPickups(underfed)[0])).toBe("Inserter 1 picks up iron plate from belt 1 on a lane that is not full.");
        expect(uncalibratedBeltPickups(gears({ lanes: both({ supply_rate: 120 }), feeder: { prototype: "bulk-inserter" } }))).toEqual([]);
        // the legendary stack inserter keeps its own warnings and gains none
        const legacy = { ...gears({ lanes: both({ supply_rate: 60 }) }) };
        legacy.setpoint = { ...legacy.setpoint, copies: 2 };
        expect(uncalibratedBeltPickups(legacy)).toEqual([]);
    });

    it("tell both kinds in one note, each with what it was compared on", () => {
        const config = ConfigSchema.parse({
            ...gears({ lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 4 }, { ingredient: fixtureItem('iron-plate'), stack_size: 4 }], feeder: { stack_size: 12 } }),
        });
        config.inserters.push({ ...config.inserters[0], id: 3, prototype: "bulk-inserter", stack_size: 11 });
        expect(beltPickupNotTestedNote(uncalibratedBeltPickups(config))).toBe(
            "Not tested: Inserter 1 picks up iron plate from belt 1 with a 12-item hand. The clock may not match the game. "
            + "Inserter 3 picks up iron plate from belt 1 with an 11-item hand. Belt pickup by another inserter than the legendary stack inserter is compared with the game for one inserter on a full lane. The hands compared are 1 and 4 (bulk inserter: 10 and 12; stack inserter: 4, 15 and 16). In other builds the clock may not match the game.");
    });

    it("never throw on a half-made build: an unknown recipe or belt takes nothing", () => {
        const unknown_recipe = { ...gears({ lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 2 }] }) };
        unknown_recipe.machines = [{ ...unknown_recipe.machines[0], recipe: { name: "no-such-recipe", quality: 'normal' as const } }];
        expect(uncalibratedBeltPickups(unknown_recipe)).toEqual([]);
        const missing_belt = { ...gears({ lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 2 }] }) };
        missing_belt.belts = [];
        expect(uncalibratedBeltPickups(missing_belt)).toEqual([]);
    });

    it("are told in one note: what is not tested, and that the clock may not match the game", () => {
        expect(beltPickupNotTestedNote(uncalibratedBeltPickups(gears({ lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 2 }], feeder: { stack_size: 12 } })))).toBe(
            "Not tested: Inserter 1 picks up iron plate from belt 1 in 2-item belt stacks with a 12-item hand. The clock may not match the game.");
    });
});

describe("a generation with a belt pickup outside the calibration", () => {
    it("is generated, with a build insight on every clock and one warning in the log", () => {
        const { warned, logger } = warnings();
        const { alternatives } = generateClockAlternatives(gears({ lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 2 }], feeder: { stack_size: 12 } }), { logger });
        expect(alternatives.length).toBeGreaterThan(0);
        for (const alternative of alternatives) {
            expect(alternative.insights.filter(it => it.id === "belt-pickup-not-tested")).toEqual([{
                id: "belt-pickup-not-tested",
                scope: "build",
                title: "Not tested: belt pickup outside 16-item hands on 4-item belt stacks",
                what: "The inserter that takes iron plate picks up iron plate from the iron plate belt in 2-item belt stacks with a 12-item hand.",
                why: "The timing of this belt pickup is not tested in the game.",
                explanation: "The clock may not match the game: its rate, stability and wakeups are worked out from pickup timing "
                    + "never checked there.",
            }]);
        }
        // the log says it as the form does: the inserter and the belt by their items, with their numbers
        const config = gears({ lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 2 }], feeder: { stack_size: 12 } });
        expect(warned).toEqual([beltPickupNotTestedNote(uncalibratedBeltPickups(config), buildToNameOf(config))]);
        expect(warned[0]).toContain("Not tested: The inserter (inserter 1) that takes iron plate picks up iron plate from the iron plate belt (belt 1) in 2-item belt stacks with a 12-item hand.");
    });

    it.each([11, 6])("by a bulk inserter with a hand of %i that was not recorded: a clock, an insight of its own and one warning", stack_size => {
        const { warned, logger } = warnings();
        const both = [{ ingredient: fixtureItem('iron-plate'), stack_size: 4 }, { ingredient: fixtureItem('iron-plate'), stack_size: 4 }];
        const { alternatives } = generateClockAlternatives(gears({ lanes: both, feeder: { prototype: "bulk-inserter", stack_size }, output: { stack_size } }), { logger });
        expect(alternatives.length).toBeGreaterThan(0);
        for (const alternative of alternatives) {
            expect(alternative.insights.filter(it => it.id.startsWith("belt-pickup-not-"))).toEqual([{
                id: "belt-pickup-not-recorded",
                scope: "build",
                title: "Not tested: belt pickup outside the game recordings",
                what: `The inserter that takes iron plate picks up iron plate from the iron plate belt with ${stack_size === 11 ? "an" : "a"} ${stack_size}-item hand.`,
                why: "Belt pickup by another inserter than the legendary stack inserter is compared with the game for one inserter on a full lane. The hands compared are 1 and 4 (bulk inserter: 10 and 12; stack inserter: 4, 15 and 16).",
                explanation: "The clock may not match the game: its rate, stability and wakeups are worked out from pickup timing "
                    + "never checked there.",
            }]);
        }
        expect(warned.filter(message => message.startsWith("Not tested:"))).toHaveLength(1);
    });

    it("by a legendary bulk inserter with its recorded hand of 12 on a turbo belt of 4-item stacks: a clock and no warning", () => {
        const { warned, logger } = warnings();
        const both = [{ ingredient: fixtureItem('iron-plate'), stack_size: 4 }, { ingredient: fixtureItem('iron-plate'), stack_size: 4 }];
        const { alternatives } = generateClockAlternatives(gears({ lanes: both, feeder: { prototype: "bulk-inserter", stack_size: 12 } }), { logger });
        expect(alternatives.length).toBeGreaterThan(0);
        expect(alternatives.flatMap(it => it.insights).filter(it => it.id.startsWith("belt-pickup-not-"))).toEqual([]);
        expect(warned).toEqual([]);
    });

    it("by a bulk inserter in two copies that share the belt's lanes: a clock, with the warning that such a lane was not recorded", () => {
        const { warned, logger } = warnings();
        const both = [{ ingredient: fixtureItem('iron-plate'), stack_size: 4 }, { ingredient: fixtureItem('iron-plate'), stack_size: 4 }];
        const config = { ...gears({ lanes: both, feeder: { prototype: "bulk-inserter" } }) };
        config.setpoint = { ...config.setpoint, copies: 2 };
        const { alternatives } = generateClockAlternatives(config, { logger });
        expect(alternatives.length).toBeGreaterThan(0);
        for (const alternative of alternatives) {
            expect(alternative.insights.filter(it => it.id.startsWith("belt-pickup-not-")).map(it => [it.id, it.what])).toEqual([
                ["belt-pickup-not-recorded", "The inserter that takes iron plate picks up iron plate from the iron plate belt on a lane that the copies share."],
            ]);
        }
        expect(warned.filter(message => message.startsWith("Not tested:"))).toHaveLength(1);
    });

    it("is not told about a build inside the calibration", () => {
        const { warned, logger } = warnings();
        const { alternatives } = generateClockAlternatives(gears(), { logger });
        expect(alternatives.flatMap(it => it.insights).filter(it => it.id === "belt-pickup-not-tested")).toEqual([]);
        expect(warned).toEqual([]);
    });
});
