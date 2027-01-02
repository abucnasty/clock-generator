import { describe, expect, it } from "vitest";
import { ConfigSchema } from "./schema";
import { InserterConfigSchema } from "./schema-entities";
import { Config } from "./index";
import { ItemMap, ItemSet, itemRef, type ItemQuality, type ItemRef } from "../data/item-ref";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import { toPlannerFacts } from "../crafting/facts/to-planner-facts";
import { validateConfig } from "../crafting/plan/validate-config";
import { generateClockAlternatives, generateQuietClockAlternatives } from "../crafting/alternatives/alternatives";
import { generateClockForConfig } from "../crafting/generate/generate-clock";
import { computeMachineTargetRates } from "../crafting/generate/machine-target-rates";
import { Entity } from "../entities/entity";
import { EntityId } from "../entities/entity-id";
import { itemsPutInto } from "../entities/chest/items-put-into";
import { assertInsertersInScope, beltPickupKeysOf, beltPickupSinkRefusal, cellOf, cellOfFacts, insertersScopeProblem, type BeltPickupCell, type BeltPickupFacts } from "./inserter-scope";
import { BELT_PICKUP_PLACES, beltPickupKeyText, beltPickupRecordedKeys, type BeltPickupKey, type BeltPickupPlace } from "../entities/inserter/metadata/inserter-spec";
import { BeltPickupSinkError } from "./errors";
import { createInserterCoverageValidator, validateInserterCoverage } from "./inserter-coverage-validator";
import { config_paths } from "./config-paths";
import { loadConfigFromFile } from "./loader";
import { pasteRefusals } from "./paste-refusals";
import { setGameWords, type TextWords } from "../crafting/names/entity-name";
import { beltPickupItemsOf } from "./belt-buffer";
import { beltPickupNotTestedNote, uncalibratedBeltPickups } from "./pickup-calibration";

const base = () => ({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
    inserters: [
        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16 },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16 },
    ],
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 4 }] }],
    chests: [{ id: 1, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
});
/** The base build with the given fields set on its belt-fed inserter (1) or its machine-to-chest inserter (2) */
const withInserter = (id: 1 | 2, fields: object): Config => {
    const config = base();
    return ConfigSchema.parse({ ...config, inserters: config.inserters.map(inserter => inserter.id === id ? { ...inserter, ...fields } : inserter) });
};
/** A gear build fed from a chest, which has no belt pickup at all */
const chestFed = (fields: object): Config => ConfigSchema.parse({
    ...base(),
    inserters: [
        { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, ...fields },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, stack_size: 16, ...fields },
    ],
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }] }],
    chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] }],
});
const quiet = { log() {}, warn() {}, error() {}, debug() {} };

const lane = (name: string, stack_size = 4, kind: "infinite" | "dead_end" | null = "infinite", quality: ItemQuality = "normal") => ({
    ingredient: name === "" ? null : itemRef(name, quality), stack_size, ...(kind && { lane_end: { kind } }),
});
/** The base build with the given fields on its belt-fed inserter and the given lanes on its belt (iron plate on both, moving, by default) */
const fed = (feeder: object, lanes: object[] = [lane("iron-plate"), lane("iron-plate")]): Config => {
    const config = base();
    return ConfigSchema.parse({ ...config, belts: [{ ...config.belts[0], lanes }],
        inserters: config.inserters.map(inserter => inserter.id === 1 ? { id: 1, source: inserter.source, sink: inserter.sink, ...feeder } : inserter) });
};
/** What the lookup reads of a bulk inserter beside a straight turbo belt with iron plate on both lanes */
const facts = (fields: Partial<BeltPickupFacts> = {}): BeltPickupFacts => ({
    prototype: "bulk-inserter", quality: "normal", hand: 12, belt: "turbo-transport-belt", layout: "side-straight", near_lane: 1,
    lanes: [{ item: { name: "iron-plate", quality: "normal" }, stack: 4, end: "infinite" }, { item: { name: "iron-plate", quality: "normal" }, stack: 4, end: "infinite" }], items: [{ name: "iron-plate", quality: "normal" }], ...fields,
});
const refusedAs = (cell: BeltPickupCell | null) => cell?.outcome === "refused" ? [cell.reason, cell.problem] : [cell?.outcome];
const throwsOf = (run: () => unknown): unknown => {
    try { run(); } catch (error) { return error; }
    return undefined;
};
const expectNoScopeRefusal = (config: Config, context?: string) => {
    expect(beltPickupSinkRefusal(config)?.message ?? null, context).toBeNull();
    expect(insertersScopeProblem(config), context).toBeNull();
};
const expectAdmittedBuild = (config: Config) => {
    expect(insertersScopeProblem(config)).toBeNull();
    expect(() => validateConfig(config)).not.toThrow();
    expect(() => computeMachineTargetRates(config)).not.toThrow();
    expect(() => createEntityRegistryFromConfig(config)).not.toThrow();
};
const expectRefusedAcrossPipeline = (config: Config, expected: { inserter_ids: number[]; inserters?: object[]; message: string }) => {
    for (const run of [
        () => validateConfig(config),
        () => generateClockAlternatives(config, { logger: quiet }),
        () => computeMachineTargetRates(config),
    ]) {
        const thrown = throwsOf(run);
        expect(thrown).toBeInstanceOf(BeltPickupSinkError);
        expect(thrown).toMatchObject(expected);
    }
};

describe("belt pickups with item quality", () => {
    const intoInfinity = (filters?: ItemRef[]) => fed({ prototype: "long-handed-inserter", quality: "normal", filters,
        sink: { type: "chest", id: 1 } }, [lane("iron-plate"), lane("iron-plate", 4, "infinite", "uncommon")]);

    it("reads plates of two qualities, one on each lane, as two items", () => {
        const config = intoInfinity();
        const [pickup] = config.inserters;
        expect(beltPickupItemsOf(config, pickup)).toEqual([{ name: "iron-plate", quality: "normal" }, { name: "iron-plate", quality: "uncommon" }]);
        expect(cellOf(config, pickup)).toMatchObject({ outcome: "admitted", keys: [{ lanes: "two-items", hand: 4 }] });
    });

    it("admits the recorded far lane when the exact filter takes only uncommon plates", () => {
        const config = intoInfinity([itemRef("iron-plate", "uncommon")]);
        const [pickup] = config.inserters;
        expect(beltPickupItemsOf(config, pickup)).toEqual([{ name: "iron-plate", quality: "uncommon" }]);
        expect(cellOf(config, pickup)).toMatchObject({ outcome: "admitted", keys: [{ lanes: "far", hand: 4 }] });
    });

    const toGears = (qualified: boolean, feeder: object, stack = 4) => ConfigSchema.parse({
        ...fed(feeder, [lane("iron-plate"), lane("iron-plate", stack, "infinite", qualified ? "uncommon" : "normal")]),
        machines: [{ ...base().machines[0], recipe: { name: "iron-gear-wheel", quality: qualified ? "uncommon" : "normal" } }],
        setpoint: { ...base().setpoint, item: itemRef("iron-gear-wheel", qualified ? "uncommon" : "normal") },
    });

    it("admits the qualified lane that an uncommon recipe takes without a filter", () => {
        const config = toGears(true, { prototype: "long-handed-inserter", quality: "normal" });
        expect(cellOf(config, config.inserters[0])).toMatchObject({ outcome: "admitted", keys: [{ lanes: "far" }] });
    });

    it.each([false, true])("retains the legendary stack pickup advisory (qualified: %s)", qualified => {
        const config = toGears(qualified, { prototype: "stack-inserter", quality: "legendary", stack_size: 12 }, 2);
        expect(cellOf(config, config.inserters[0])).toEqual({ outcome: "legacy" });
        const pickups = uncalibratedBeltPickups(config);
        expect(pickups).toEqual([{ inserter_id: 1, belt_id: 1, item: itemRef("iron-plate", qualified ? "uncommon" : "normal"),
            lane_stack_sizes: [2], hand_size: 12, item_stack_size: null }]);
        expect(beltPickupNotTestedNote(pickups)).toContain("in 2-item belt stacks with a 12-item hand");
    });
});

describe("a belt pickup by an inserter other than the legendary stack inserter", () => {
    it.each([
        { prototype: "inserter", quality: "normal" },
        { prototype: "long-handed-inserter", quality: "uncommon" },
        { prototype: "fast-inserter", quality: "rare" },
        { prototype: "bulk-inserter", quality: "epic" },
        { prototype: "bulk-inserter", quality: "legendary", stack_size: 10 },
        { prototype: "stack-inserter", quality: "normal" },
        { prototype: "stack-inserter", quality: "rare", stack_size: 15 },
    ])("runs where the game recordings hold it and the simulator matches them ($quality $prototype)", feeder => {
        const config = fed(feeder);
        expect(cellOf(config, config.inserters[0])?.outcome).toBe("admitted");
        expectAdmittedBuild(config);
    });

    it("admits a rare long-handed inserter on a moving turbo belt with stacks of 2", () => {
        const config = fed({ prototype: "long-handed-inserter", quality: "rare" }, [lane("iron-plate", 2), lane("iron-plate", 2)]);
        expectAdmittedBuild(config);
        expect(() => validateConfig(fed({ prototype: "long-handed-inserter", quality: "rare" }, [lane("iron-plate", 2, "dead_end"), lane("iron-plate", 2, "dead_end")]))).not.toThrow();
    });

    it("admits unstated lane ends as dead ends and refuses mixed ends", () => {
        const unstated = [lane("iron-plate", 2, null), lane("iron-plate", 2, null)];
        const long_handed = fed({ prototype: "long-handed-inserter", quality: "rare" }, unstated);
        expect(cellOf(long_handed, long_handed.inserters[0])).toMatchObject({ outcome: "admitted", keys: [{ supply: "backed" }] });
        const bulk = fed({ prototype: "bulk-inserter" }, unstated);
        expect(cellOf(bulk, bulk.inserters[0])).toMatchObject({ outcome: "admitted", keys: [{ supply: "backed" }] });
        // two lanes whose stated ends differ were not recorded, also for a pickup that runs with each supply
        for (const feeder of [{ prototype: "long-handed-inserter", quality: "rare" }, { prototype: "bulk-inserter" }]) {
            const opposite = fed(feeder, [lane("iron-plate", 2, "dead_end"), lane("iron-plate", 2, "infinite")]);
            expect(refusedAs(cellOf(opposite, opposite.inserters[0]))).toEqual(["not recorded", expect.stringContaining("this combination is not in the game recordings (one lane is backed up and the other moves)")]);
        }
        // the item on one lane: the other lane's end is not the pickup's
        const one_lane = fed({ prototype: "bulk-inserter" }, [lane("iron-plate", 4, "dead_end"), lane("copper-plate", 4, "infinite")]);
        expect(cellOf(one_lane, one_lane.inserters[0])).toMatchObject({ outcome: "admitted" });
    });

    it("refuses unknown lane ends when only the backed-up pickup is admitted", () => {
        // Every recorded key is now admitted for both supplies. Refuse the moving key for this test.
        const long_handed = facts({ prototype: "long-handed-inserter", quality: "rare", hand: 4 });
        const moving = beltPickupKeyText({
            kind: "long-handed-inserter", quality: "rare", hand: 4, belt: "turbo-transport-belt", stack: 4,
            supply: "moving", layout: "side-straight", lanes: "both",
        });
        const withEnds = (end: "dead_end" | "unknown") => ({
            ...long_handed, lanes: long_handed.lanes.map(lane => ({ ...lane, end })),
        });

        expect(cellOfFacts(withEnds("dead_end"), [moving])).toMatchObject({ outcome: "admitted", keys: [{ supply: "backed" }] });
        expect(refusedAs(cellOfFacts(withEnds("unknown"), [moving]))).toEqual(
            ["not matched", expect.stringContaining("this combination does not match the game recordings")]);
    });

    it("is refused for what the game recordings do not hold, one reason each", () => {
        const told = (config: Config) => refusedAs(cellOf(config, config.inserters[0]));
        // belt stack: no belt stack of 8
        expect(told(fed({ prototype: "fast-inserter" }, [lane("iron-plate", 8), lane("iron-plate", 8)]))).toEqual(["not recorded", expect.stringContaining("(no belt stack of 8). The nearest supported combination: a legendary fast-inserter with hand 4 on belt stack 4 of a turbo-transport-belt")]);
        // layout: one that the recordings leave out; in front of an underground exit none with a belt that goes on
        expect(refusedAs(cellOfFacts(facts({ layout: "front-straight-end" }), [], BELT_PICKUP_PLACES.filter(({ layout }) => layout !== "front-straight-end")))).toEqual(
            ["layout", expect.stringContaining('(no pickup layout "front-straight-end" for this inserter). take from this belt with a legendary stack inserter')]);
        const front_exit = { id: 1, type: "belt", pickup_layout: "front-exit", pickup_length: 0.5 };
        for (const prototype of ["bulk-inserter", "long-handed-inserter"]) {
            expect(told(fed({ prototype, source: front_exit }))).toEqual(["not recorded",
                expect.stringMatching(/^picking up from a belt with a \S+ \S+ \(hand \d+, belt stack 4, turbo-transport-belt\) is not supported in front of an underground exit when the belt goes on\.$/)]);
            // a belt that ends there, and a lane whose end is not known
            for (const end of ["dead_end", null] as const) expect(told(fed({ prototype, source: front_exit }, [lane("iron-plate", 4, end), lane("iron-plate", 4, end)]))).toEqual(["admitted"]);
        }
        // mixed lanes: two belt stack sizes
        expect(told(fed({ prototype: "fast-inserter" }, [lane("iron-plate", 2), lane("iron-plate", 4)]))).toEqual(["mixed lanes", expect.stringContaining("(hand 4, belt stack 2 and 4, turbo-transport-belt)")]);
        // kind, belt tier, and a build that does not say which belt it is
        expect(refusedAs(cellOfFacts(facts({ prototype: "burner-inserter" })))[0]).toBe("kind");
        expect(refusedAs(cellOfFacts(facts({ belt: "foo-belt" })))).toEqual(["belt tier", expect.stringContaining("(no foo-belt)")]);
        expect(refusedAs(cellOfFacts(facts({ belt: null })))).toEqual(["unknown", expect.stringContaining("the build does not say which belt this is")]);
    });

    describe("with one item, on one lane or on both", () => {
        const beside = (pickup_layout: string, near_lane: number, feeder: object, lanes: ReturnType<typeof lane>[]) =>
            fed({ quality: "normal", source: { type: "belt", id: 1, pickup_layout, pickup_length: pickup_layout === "side-straight" ? 1 : 0.5, near_lane }, ...feeder }, lanes);

        it.each(["side-straight", "side-entrance", "side-exit"])("runs for every inserter, hand and belt stack of the recordings, with no text: %s", layout => {
            for (const feeder of [{ prototype: "inserter" }, { prototype: "long-handed-inserter", quality: "epic" }, { prototype: "fast-inserter", stack_size: 1 },
                { prototype: "bulk-inserter", quality: "legendary" }, { prototype: "stack-inserter", quality: "rare", stack_size: 15 }]) for (const near of [1, 2]) for (const other of ["", "iron-plate"]) for (const stack of [1, 4]) {
                const config = beside(layout, near, feeder, [lane("iron-plate", stack), lane(other, stack, other === "" ? null : "infinite")]);
                expect(insertersScopeProblem(config), `${feeder.prototype}, near lane ${near}, lane 2 "${other}", belt stack ${stack}`).toBeNull();
                expect(() => validateConfig(config)).not.toThrow();
                expect(uncalibratedBeltPickups(config)).toEqual([]);
            }
        });

        it.each([
            { layout: "over-hood-exit", belt: "fast-transport-belt", kind: "inserter", quality: "rare", hand: 4, lanes: "far", supply: "moving", differs: [4], nearest: "a rare inserter with hand 1 on belt stack 1 of a fast-transport-belt" },
            { layout: "front-entrance", belt: "transport-belt", kind: "inserter", quality: "epic", hand: 4, lanes: "both", supply: "moving", differs: [4], nearest: "an epic inserter with hand 1 on belt stack 1 of a transport-belt" },
            { layout: "front-entrance", belt: "transport-belt", kind: "bulk-inserter", quality: "uncommon", hand: 12, lanes: "both", supply: "backed", differs: [10, 12], nearest: "an uncommon bulk-inserter with hand 12 on belt stack 2 of a transport-belt" },
        ] as (Omit<BeltPickupKey, "stack"> & { differs: number[]; nearest: string })[])("names the nearest one that runs where a recording does not match: $quality, $layout, $belt", ({ layout, belt: type, kind, hand, quality, lanes, supply, differs, nearest }) => {
            // every recorded key is admitted: this list says that these differ
            const not_admitted = differs.map(at => beltPickupKeyText({ kind, quality, hand: at, belt: type, stack: 1, supply, layout, lanes }));
            const plates = lane("iron-plate", 1, supply === "moving" ? "infinite" : "dead_end");
            const made = beside(layout, 2, { prototype: kind, quality }, [plates, lanes === "both" ? plates : lane("", 4, null)]);
            const config = ConfigSchema.parse({ ...made, belts: made.belts.map(belt => ({ ...belt, type })) });
            expect(refusedAs(cellOf(config, config.inserters[0], not_admitted))).toEqual(["not matched",
                `picking up from a belt with ${/^[eu]/.test(quality) ? "an" : "a"} ${quality} ${kind} (hand ${hand}, belt stack 1, ${type}) is not supported yet: `
                    + `this combination does not match the game recordings. The nearest supported combination: ${nearest}`]);
            expect(cellOf(config, config.inserters[0])).toMatchObject({ outcome: "admitted" });
            expect(() => validateConfig(config)).not.toThrow();
        });

        it("gives one text for a refusal in the scope check, the validation and the paste", () => {
            const config = beside("side-straight", 1, { prototype: "fast-inserter" }, [lane("iron-plate", 2), lane("iron-plate", 4)]);
            const text = insertersScopeProblem(config)!;
            expect(text).toMatch(/^Inserter 1: picking up from a belt with a normal fast-inserter \(hand 4, belt stack 2 and 4, turbo-transport-belt\) is not supported yet: /);
            expect(() => validateConfig(config)).toThrow(new Error(text));
            expect(pasteRefusals(config)).toEqual([{ inserter_ids: [1], text, kind: "scope" }]);
        });

        it("gives the legendary stack inserter no 'not tested' note beside an exit or in front of an entrance with a recorded hand", () => {
            const notes = (layout: string, stack_size: number, stack: number, type: string) => {
                const made = beside(layout, 1, { prototype: "stack-inserter", quality: "legendary", stack_size }, [lane("iron-plate", stack), lane("iron-plate", stack)]);
                return uncalibratedBeltPickups(ConfigSchema.parse({ ...made, belts: made.belts.map(belt => ({ ...belt, type })) })).length;
            };
            for (const layout of ["side-exit", "front-entrance"]) for (const type of ["transport-belt", "fast-transport-belt", "express-transport-belt", "turbo-transport-belt"]) {
                for (const stack of [1, 2, 3, 4]) for (const hand of [4, 15, 16]) expect(notes(layout, hand, stack, type), `${layout}, ${type}, belt stack ${stack}, hand ${hand}`).toBe(0);
                expect(notes(layout, 12, 4, type), `${layout}, ${type}: a hand not recorded`).toBe(1);
            }
        });
    });

    describe("that takes two items, one off each lane", () => {
        /** An inserter of the given fields that makes electronic circuits from copper cable on lane 1 and iron plates on lane 2 */
        const circuits = (feeder: object, layout = "side-straight", lanes = [lane("copper-cable"), lane("iron-plate")], type = "turbo-transport-belt") => {
            const made = fed({ quality: "legendary", source: { type: "belt", id: 1, pickup_layout: layout, pickup_length: layout === "side-straight" ? 1 : 0.5, near_lane: 1 }, ...feeder }, lanes);
            return ConfigSchema.parse({ ...made, setpoint: { ...made.setpoint, item: itemRef("electronic-circuit") },
                machines: made.machines.map(machine => ({ ...machine, recipe: itemRef("electronic-circuit") })), belts: made.belts.map(belt => ({ ...belt, type })) });
        };

        it.each(["side-straight", "side-entrance", "side-exit"])("runs for every inserter, hand and belt stack of the recordings, with no text: %s", layout => {
            for (const feeder of [{ prototype: "inserter" }, { prototype: "long-handed-inserter", quality: "epic" }, { prototype: "fast-inserter", stack_size: 1 },
                { prototype: "bulk-inserter" }, { prototype: "stack-inserter", quality: "rare", stack_size: 15 }]) for (const stack of [1, 4]) for (const end of ["infinite", "dead_end"] as const) {
                const config = circuits(feeder, layout, [lane("copper-cable", stack, end), lane("iron-plate", stack, end)]);
                expect(cellOf(config, config.inserters[0])).toMatchObject({ outcome: "admitted", keys: [{ lanes: "two-items", layout, stack }] });
                expect(() => validateConfig(config)).not.toThrow();
                expect(uncalibratedBeltPickups(config)).toEqual([]);
            }
        });

        it("is refused where the two lanes differ in belt stack or in movement", () => {
            const refused = (lanes: ReturnType<typeof lane>[]) => {
                const config = circuits({ prototype: "bulk-inserter" }, "side-straight", lanes);
                expect(() => validateConfig(config)).toThrow("is not supported yet");
                return refusedAs(cellOf(config, config.inserters[0]));
            };
            expect(refused([lane("copper-cable", 2), lane("iron-plate", 4)])).toEqual(["mixed lanes", expect.stringContaining("(the two lanes carry different belt stack sizes)")]);
            for (const ends of [["dead_end", "infinite"], ["infinite", "dead_end"], [null, "infinite"]] as const) {
                expect(refused([lane("copper-cable", 4, ends[0]), lane("iron-plate", 4, ends[1])])).toEqual(["not recorded", expect.stringContaining("(one lane is backed up and the other moves)")]);
            }
        });

        it("is judged on the hand of each item, and each must be a recorded one", () => {
            const two = (hand: number, items: [ItemRef, ItemRef], not_admitted: string[] = []) => cellOfFacts(facts({ hand, items, lanes: items.map(item => ({ item, stack: 4, end: "infinite" as const })) }), not_admitted);
            const plate = itemRef("iron-plate"), barrel = itemRef("water-barrel");
            // barrels stack to 10, a recorded hand of the bulk inserter
            for (const items of [[plate, barrel], [barrel, plate]] as [ItemRef, ItemRef][]) {
                const cell = two(12, items);
                expect(cell.outcome === "admitted" && cell.keys.map(key => key.hand).sort()).toEqual([10, 12]);
                const [ten] = cell.outcome === "admitted" ? cell.keys.filter(key => key.hand === 10) : [];
                expect(refusedAs(two(12, items, [beltPickupKeyText(ten)]))).toEqual(["not matched", expect.stringMatching(/\(hand 10, .*this combination does not match the game recordings/)]);
                expect(refusedAs(two(11, items))).toEqual(["hand", expect.stringMatching(/\(hand 11, .*\(no hand of 11 here\)\. The nearest supported combination: a normal bulk-inserter with hand 12 /)]);
            }
        });

        it("keeps the note on a lane that the copies share or that is not full, for each of the two items", () => {
            const underfed = circuits({ prototype: "bulk-inserter" }, "side-straight", [{ ...lane("copper-cable"), supply_rate: 60 }, lane("iron-plate")] as ReturnType<typeof lane>[]);
            expect(uncalibratedBeltPickups(underfed)).toMatchObject([{ item: itemRef("copper-cable"), lane_supply: "underfed", recorded_hands: [12] }]);
            const shared = circuits({ prototype: "bulk-inserter" });
            shared.setpoint = { ...shared.setpoint, copies: 2 };
            expect(uncalibratedBeltPickups(shared)).toMatchObject([{ item: itemRef("copper-cable"), lane_supply: "shared" }, { item: itemRef("iron-plate"), lane_supply: "shared" }]);
        });

        it("has no 'not tested' note for the legendary stack inserter with a recorded hand", () => {
            const notes = (stack_size: number, stack: number) => uncalibratedBeltPickups(circuits({ prototype: "stack-inserter", stack_size }, "side-straight", [lane("copper-cable", stack), lane("iron-plate", stack)])).length;
            expect([notes(16, 4), notes(15, 1), notes(4, 3)]).toEqual([0, 0, 0]);
            expect(notes(12, 4)).toBe(2);
        });
    });

    it("is refused by quality, belt tier or hand where the table of the pickups that differ says so", () => {
        const differ = (where: (key: BeltPickupKey) => boolean) => beltPickupRecordedKeys().filter(where).map(beltPickupKeyText);
        expect(refusedAs(cellOfFacts(facts({ quality: "epic" }), differ(key => key.quality === "epic")))[0]).toBe("not matched");
        expect(refusedAs(cellOfFacts(facts({ belt: "fast-transport-belt" }), differ(key => key.belt === "fast-transport-belt")))[0]).toBe("not matched");
        expect(refusedAs(cellOfFacts(facts({ belt: "fast-transport-belt" }), differ(key => key.belt === "turbo-transport-belt")))).toEqual(["admitted"]);
        // a hand that was not recorded runs where a recorded hand of the same pickup is admitted, and is refused where none is
        expect(cellOfFacts(facts({ hand: 11 }))).toEqual({ outcome: "hand not recorded", item: { name: "iron-plate", quality: "normal" }, hand: 11, recorded_hands: [10, 12] });
        expect(cellOfFacts(facts({ hand: 11 }), differ(key => key.hand === 10))).toMatchObject({ outcome: "hand not recorded" });
        expect(refusedAs(cellOfFacts(facts({ hand: 11 }), differ(key => key.kind === "bulk-inserter" && key.quality === "normal")))).toEqual(
            ["hand", expect.stringContaining("(no hand of 11, and this combination is not supported with a recorded hand). The nearest supported combination: an uncommon bulk-inserter with hand 12 on belt stack 4 of a turbo-transport-belt")]);
    });

    it("runs in a place that is recorded once the place has an entry, and only as recorded there", () => {
        const [everywhere] = BELT_PICKUP_PLACES;
        const added: BeltPickupPlace = { layout: "side-exit", lanes: "near", hands: { "bulk-inserter": [12] }, qualities: ["normal", "rare"], belts: ["fast-transport-belt"], stacks: [2], supplies: ["backed"],
            limits: "the words of this place" };
        const cell = (fields: Partial<BeltPickupFacts> = {}, end: "dead_end" | "infinite" | null = "dead_end", stack = 2) => cellOfFacts(facts({
            layout: "side-exit", quality: "rare", belt: "fast-transport-belt", lanes: [{ item: itemRef("iron-plate"), stack, end }, { item: null, stack, end: null }], ...fields,
        }), [], [everywhere, added]);
        expect(cell()).toMatchObject({ outcome: "admitted", keys: [{ layout: "side-exit", lanes: "near", supply: "backed" }] });
        expect(cell({ hand: 11 })).toMatchObject({ outcome: "hand not recorded", recorded_hands: [12] });
        expect(refusedAs(cell({ quality: "epic" }))).toEqual(["not recorded", expect.stringContaining("(the words of this place). The nearest supported combination: a rare bulk-inserter with hand 12 on belt stack 2 of a fast-transport-belt")]);
        // another belt stack, a supply that was not recorded, a lane that may have it, a hand recorded elsewhere, a kind that was not recorded here
        for (const refused of [cell({}, "dead_end", 4), cell({}, "infinite"), cell({}, null), cell({ hand: 10 }), cell({ prototype: "fast-inserter", hand: 4 })]) {
            expect(refused.outcome).toBe("refused");
        }
        // the far lane there has no entry
        expect(refusedAs(cell({ near_lane: 2 }))).toEqual(["not recorded", expect.stringContaining('(no pickup layout "side-exit" for this inserter)')]);
    });

    it("is judged on the hand it takes the item with: an item that stacks lower cuts the hand", () => {
        // a bulk inserter set to 12 or 20 takes barrels (they stack to 10) with a hand of 10, which was recorded
        const barrels = { lanes: [{ item: itemRef("water-barrel"), stack: 4, end: "infinite" as const }, { item: itemRef("water-barrel"), stack: 4, end: "infinite" as const }], items: [itemRef("water-barrel")] };
        expect(cellOfFacts(facts({ hand: 12, ...barrels }))).toMatchObject({ outcome: "admitted", keys: [{ hand: 10 }] });
        expect(cellOfFacts(facts({ hand: 20, ...barrels }))).toMatchObject({ outcome: "admitted", keys: [{ hand: 10 }] });
        // an override above the research hand stays a hand that was not recorded
        expect(cellOfFacts(facts({ hand: 20 }))).toMatchObject({ outcome: "hand not recorded", hand: 20 });
        expect(cellOfFacts(facts({ prototype: "stack-inserter", hand: 20 }))).toMatchObject({ outcome: "hand not recorded", hand: 20, recorded_hands: [4, 15, 16] });
    });

    it("is read with the item on one lane as the near or the far lane, and a pickup of one item of two by what the sink takes", () => {
        // the gear assembler takes the iron plate only: the item is on the lane near to the inserter (lane 1 when it names none)
        const near = fed({ prototype: "long-handed-inserter" }, [lane("iron-plate"), lane("copper-plate")]);
        expect(cellOf(near, near.inserters[0])).toMatchObject({ outcome: "admitted", keys: [{ lanes: "near" }] });
        const far = fed({ prototype: "long-handed-inserter", source: { type: "belt", id: 1, near_lane: 2 } }, [lane("iron-plate"), lane("copper-plate")]);
        expect(cellOf(far, far.inserters[0])).toMatchObject({ outcome: "admitted", keys: [{ lanes: "far" }] });
        // an admission on both lanes, or on the near one, does not stand in for the far lane, which this list refuses
        const far_differs = [beltPickupKeyText({ kind: "inserter", quality: "normal", hand: 4, belt: "transport-belt", stack: 4, supply: "moving", layout: "side-straight", lanes: "far" })];
        const plate = { item: itemRef("iron-plate"), stack: 4, end: "infinite" as const }, none = { item: null, stack: 4, end: null };
        const basic = (near_lane: number, other = none as BeltPickupFacts["lanes"][number]) => refusedAs(cellOfFacts(facts({ prototype: "inserter", hand: 4, belt: "transport-belt", near_lane, lanes: [plate, other] }), far_differs))[0];
        expect([basic(1, plate), basic(1), basic(2)]).toEqual(["admitted", "admitted", "not matched"]);
    });

    it("admits a Sidecar capture with a rare long-handed inserter across save and reload", () => {
        let config = ConfigSchema.parse({ ...fed({ prototype: "long-handed-inserter", quality: "rare" }, [lane("iron-plate", 3), lane("iron-plate", 3)]) });
        for (let reload = 0; reload < 3; reload++) {
            config = ConfigSchema.parse(JSON.parse(JSON.stringify(config)));
            expect(config.inserters[0]).toMatchObject({ prototype: "long-handed-inserter", quality: "rare" });
            expect(() => validateConfig(config)).not.toThrow();
        }
    });

    it("is refused for the burner inserter and an unknown name for what they are, not for the belt", () => {
        expect(() => validateConfig(withInserter(1, { prototype: "burner-inserter" }))).toThrow("burner inserter needs fuel");
        expect(() => validateConfig(withInserter(1, { prototype: "assembling-machine-3" }))).toThrow("not an inserter of the game data");
    });

    it("is not refused for the legendary stack inserter, named or not, whatever its hand, lanes or layout", () => {
        for (const fields of [{}, { prototype: "stack-inserter" }, { quality: "legendary" }, { prototype: "stack-inserter", quality: "legendary" }]) {
            expect(() => validateConfig(withInserter(1, fields))).not.toThrow();
        }
        expect(cellOfFacts(facts({ prototype: "stack-inserter", quality: "legendary", hand: 20, layout: "side-exit", belt: null,
            lanes: [{ item: { name: "iron-plate", quality: "normal" }, stack: 2, end: null }, { item: { name: "copper-plate", quality: "normal" }, stack: 4, end: null }], items: [{ name: "iron-plate", quality: "normal" }, { name: "copper-plate", quality: "normal" }] }))).toEqual({ outcome: "legacy" });
    });
});

describe("another inserter than the legendary stack inserter at a bend", () => {
    const BENDS = ["bend-right-upstream", "bend-right-open-side", "bend-right-terminal", "bend-left-upstream", "bend-left-open-side", "bend-left-terminal"];
    const HANDS = { "inserter": 4, "long-handed-inserter": 4, "fast-inserter": 4, "bulk-inserter": 12, "stack-inserter": 16 };
    type Lane = BeltPickupFacts["lanes"][number];
    const plate = (fields: Partial<Lane> = {}): Lane => ({ item: itemRef("iron-plate"), stack: 4, end: "dead_end", ...fields });
    const empty: Lane = { item: null, stack: 4, end: null };
    /** A legendary bulk inserter at the open side of a right bend, on backed-up lanes with the plates on both */
    const at = (fields: Partial<BeltPickupFacts> = {}) => facts({ quality: "legendary", layout: "bend-right-open-side", pickup_lane_lines: [1, 2], lanes: [plate(), plate()], ...fields });
    const cell = (fields: Partial<BeltPickupFacts> = {}) => refusedAs(cellOfFacts(at(fields)));

    it.each(BENDS)("runs with each kind and its hand of all the research at %s, backed up", layout => {
        for (const [prototype, hand] of Object.entries(HANDS)) {
            const quality = prototype === "stack-inserter" ? "epic" : "legendary";
            for (const [lanes, use] of [[[plate(), plate()], "both"], [[plate(), empty], "near"], [[empty, plate()], "far"]] as const) {
                expect(cellOfFacts(at({ prototype, quality, hand, layout, lanes })), `${prototype}, ${use}`)
                    .toEqual({ outcome: "admitted", keys: [{ kind: prototype, quality, hand, belt: "turbo-transport-belt", stack: 4, supply: "backed", layout, lanes: use }] });
            }
        }
    });

    it("is read by the physical line of each lane, whichever lane of the configuration it is", () => {
        const keyOf = (fields: Partial<BeltPickupFacts>) => { const made = cellOfFacts(at(fields)); return made.outcome === "admitted" ? made.keys.map(key => key.lanes) : made.outcome; };
        // lane 1 of the configuration is physical line 2
        expect(keyOf({ pickup_lane_lines: [2, 1], near_lane: 2, lanes: [plate(), empty] })).toEqual(["far"]);
        expect(keyOf({ pickup_lane_lines: [2, 1], near_lane: 2, lanes: [empty, plate()] })).toEqual(["near"]);
        // a belt with one lane: the lane that is taken from first is lane 1 on either line
        expect(keyOf({ pickup_lane_lines: [1], near_lane: 1, lanes: [plate()] })).toEqual(["near"]);
        expect(keyOf({ pickup_lane_lines: [2], near_lane: 1, lanes: [plate()] })).toEqual(["far"]);
        // a list that refuses an uncommon stack inserter on the longer line alone
        const moving = plate({ end: "infinite" });
        const longer = [beltPickupKeyText({ kind: "stack-inserter", quality: "uncommon", hand: 16, belt: "turbo-transport-belt", stack: 4, supply: "moving", layout: "bend-right-upstream", lanes: "near" })];
        const uncommon = (line: 1 | 2) => refusedAs(cellOfFacts(at({ prototype: "stack-inserter", quality: "uncommon", hand: 16, layout: "bend-right-upstream", pickup_lane_lines: [line], near_lane: 1, lanes: [moving] }), longer))[0];
        expect([uncommon(1), uncommon(2)]).toEqual(["not matched", "admitted"]);
    });

    it("is refused outside a turbo belt, belt stacks of 4 and the hand of all the research", () => {
        for (const belt of ["transport-belt", "fast-transport-belt", "express-transport-belt"]) expect(cell({ belt })).toEqual(["not recorded", "This bend pickup requires a turbo belt."]);
        for (const stack of [1, 2, 3]) expect(cell({ lanes: [plate({ stack }), plate({ stack })] })).toEqual(["not recorded", "This bend pickup requires belt stacks of four."]);
        for (const [prototype, full] of Object.entries(HANDS)) for (const hand of [1, full - 1, full + 1]) {
            expect(cell({ prototype, hand }), `${prototype}, hand ${hand}`).toEqual(["not recorded", `This bend pickup requires a hand of ${full}.`]);
        }
    });

    it("is refused for an item that stacks to less than its hand, which the legendary stack inserter still takes", () => {
        const taking = (name: string) => ({ lanes: [plate({ item: itemRef(name) }), plate({ item: itemRef(name) })], items: [itemRef(name)] });
        // barrels stack to 10, nuclear fuel to 1
        expect(cell(taking("water-barrel"))).toEqual(["not recorded", "This bend pickup requires a hand of 12."]);
        expect(cell({ prototype: "stack-inserter", quality: "rare", hand: 16, ...taking("water-barrel") })).toEqual(["not recorded", "This bend pickup requires a hand of 16."]);
        expect(cell({ prototype: "fast-inserter", hand: 4, ...taking("nuclear-fuel") })).toEqual(["not recorded", "This bend pickup requires a hand of 4."]);
        expect(cell({ prototype: "fast-inserter", hand: 4, ...taking("water-barrel") })).toEqual(["admitted"]);
        expect(cell({ prototype: "stack-inserter", hand: 16, ...taking("water-barrel") })).toEqual(["admitted"]);
    });

    it("needs dead ends where the belt ends, and the same item with the same end on both lanes", () => {
        for (const end of ["infinite", null, "unknown"] as const) {
            expect(cell({ layout: "bend-left-terminal", lanes: [plate({ end }), plate({ end })] })).toEqual(["not recorded", "A terminal bend needs a dead end on each pickup lane."]);
        }
        const alike = ["not recorded", "Both bend lanes must carry the same item with matching lane ends."];
        expect(cell({ lanes: [plate(), plate({ item: itemRef("copper-plate") })], items: [itemRef("iron-plate"), itemRef("copper-plate")] })).toEqual(alike);
        expect(cell({ lanes: [plate(), plate({ end: "infinite" })] })).toEqual(alike);
    });

    it("is refused where its recordings do not match, with both supplies judged for a lane whose end is not known", () => {
        const moving = [beltPickupKeyText({ kind: "inserter", quality: "normal", hand: 4, belt: "turbo-transport-belt", stack: 4, supply: "moving", layout: "bend-right-open-side", lanes: "both" })];
        const normal = (end: Lane["end"], not_admitted = moving) => refusedAs(cellOfFacts(at({ prototype: "inserter", quality: "normal", hand: 4, lanes: [plate({ end }), plate({ end })] }), not_admitted));
        expect(normal("dead_end")).toEqual(["admitted"]);
        for (const end of ["infinite", null, "unknown"] as const) {
            expect(normal(end)).toEqual(["not matched", "picking up from a belt with a normal inserter (hand 4, belt stack 4, turbo-transport-belt) is not supported yet: this combination does not match the game recordings. "
                + "The nearest supported combination: an uncommon inserter with hand 4 on belt stack 4 of a turbo-transport-belt"]);
            expect(normal(end, [])).toEqual(["admitted"]);
        }
    });

    it("is refused without its physical lines", () => {
        const config = fed({ source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "bend-right-upstream" } });
        delete (config.inserters[0].source as { pickup_lane_lines?: number[] }).pickup_lane_lines;
        expect(cellOf(config, config.inserters[0])).toEqual({ outcome: "refused", reason: "layout", problem: "Choose a distinct physical line for each configured bend lane." });
    });
});

describe("another inserter than the legendary stack inserter at the end of a straight belt", () => {
    const HANDS = { "inserter": 4, "long-handed-inserter": 4, "fast-inserter": 4, "bulk-inserter": 12, "stack-inserter": 16 };
    type Lane = BeltPickupFacts["lanes"][number];
    const lane = (name: string | null = "iron-plate"): Lane => ({ item: name === null ? null : itemRef(name), stack: 4, end: "dead_end" });
    const at = (fields: Partial<BeltPickupFacts>) => cellOfFacts(facts({ layout: "front-straight-end", lanes: [lane(), lane()], ...fields }));

    it("runs with each kind and its hand of all the research, on both lanes, on one, and with two items", () => {
        for (const [prototype, hand] of Object.entries(HANDS)) for (const quality of ["normal", "uncommon", "rare", "epic", "legendary"]) {
            if (prototype === "stack-inserter" && quality === "legendary") continue;
            for (const [lanes, use] of [[[lane(), lane()], "both"], [[lane(), lane(null)], "near"], [[lane(null), lane()], "far"], [[lane(), lane("copper-plate")], "two-items"]] as const) {
                expect(at({ prototype, quality, hand, lanes, items: [itemRef("iron-plate"), itemRef("copper-plate")] }), `${quality} ${prototype}, ${use}`)
                    .toEqual({ outcome: "admitted", keys: [{ kind: prototype, quality, hand, belt: "turbo-transport-belt", stack: 4, supply: "backed", layout: "front-straight-end", lanes: use }] });
            }
        }
    });

    it("is refused with another hand, also one that the item's stack size cuts", () => {
        for (const [prototype, full] of Object.entries(HANDS)) for (const hand of [1, full - 1, full + 1]) {
            expect(refusedAs(at({ prototype, quality: "epic", hand })), `${prototype}, hand ${hand}`).toEqual(["hand", `This front pickup requires a hand of ${full}.`]);
        }
        // barrels stack to 10
        const barrels = { lanes: [lane("water-barrel"), lane("water-barrel")], items: [itemRef("water-barrel")] };
        expect(refusedAs(at({ hand: 12, ...barrels }))).toEqual(["hand", "This front pickup requires a hand of 12."]);
        expect(at({ prototype: "fast-inserter", hand: 4, ...barrels })).toMatchObject({ outcome: "admitted", keys: [{ hand: 4 }] });
        expect(at({ prototype: "stack-inserter", quality: "legendary", hand: 16, ...barrels })).toEqual({ outcome: "legacy" });
    });
});

describe("the unmirrored legendary stack inserter opposite the way out of a right bend", () => {
    const plate = { item: itemRef("iron-plate"), stack: 4, end: "dead_end" } as const;
    const copper = { ...plate, item: itemRef("copper-plate") };
    const both = [itemRef("iron-plate"), itemRef("copper-plate")];
    const at = (fields: Partial<BeltPickupFacts> = {}) => cellOfFacts(facts({ prototype: "stack-inserter", quality: "legendary", hand: 16, layout: "bend-right-upstream", pickup_lane_lines: [1, 2], lanes: [plate, plate], ...fields }));
    const CASES: [string, Partial<BeltPickupFacts>][] = [
        ["two items", { lanes: [plate, copper], items: both }],
        ["a hand of 12", { hand: 12 }],
        ["a hand of 1", { hand: 1 }],
        ["belt stacks of 1", { lanes: [{ ...plate, stack: 1 }, { ...plate, stack: 1 }] }],
        ["belt stacks of 2 and 3", { lanes: [{ ...plate, stack: 2 }, { ...plate, stack: 3 }] }],
        ["one item with different lane ends", { lanes: [plate, { ...plate, end: "infinite" }] }],
        ["two items with different lane ends", { lanes: [plate, { ...copper, end: null }], items: both }],
    ];

    it.each(CASES)("runs with %s on a turbo belt only", (_name, fields) => {
        expect(at(fields)).toEqual({ outcome: "admitted", keys: [] });
        expect(at({ ...fields, belt: "express-transport-belt" })).toMatchObject({ outcome: "refused", problem: "This bend pickup requires a turbo belt." });
    });

    it.each(CASES)("keeps the limits of a bend with %s when it is mirrored, of another quality or kind, or at another bend", (_name, fields) => {
        for (const other of [{ mirrored: true }, { quality: "epic" }, { prototype: "fast-inserter" }, { layout: "bend-left-upstream" }, { layout: "bend-right-open-side" }, { layout: "bend-right-terminal" }]) {
            expect(at({ ...fields, ...other }), JSON.stringify(other)).toMatchObject({ outcome: "refused" });
        }
    });

    it("is named by the keys of its recordings with one item, on either line", () => {
        const keysOf = (lanes: object[]) => {
            const config = fed({ source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "bend-right-upstream", pickup_lane_lines: [1, 2] } }, lanes);
            return beltPickupKeysOf(config, config.inserters[0])?.map(key => key.lanes);
        };
        expect(keysOf([lane("iron-plate"), lane("iron-plate")])).toEqual(["both"]);
        expect(keysOf([lane("iron-plate"), { ...lane("iron-plate"), ingredient: null }])).toEqual(["near"]);
        expect(keysOf([{ ...lane("iron-plate"), ingredient: null }, lane("iron-plate")])).toEqual(["far"]);
    });

    it("runs mirrored within the limits of a bend", () => {
        expect(at({ mirrored: true })).toEqual({ outcome: "admitted", keys: [] });
    });

    it("reads from the capture that the inserter is mirrored", () => {
        const refusal = (capture: object) => {
            const config = fed({ stack_size: 12, source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "bend-right-upstream", pickup_lane_lines: [1, 2],
                pickup_capture: { status: "supported", model: "belt", model_version: 4, entity_type: "transport-belt", ...capture } } });
            return cellOf(config, config.inserters[0])?.outcome;
        };
        expect(refusal({})).toBe("admitted");
        expect(refusal({ mirrored: true })).toBe("refused");
    });
});

describe("another inserter kind or quality away from a belt pickup", () => {
    it.each([
        { prototype: "fast-inserter", quality: "normal" },
        { prototype: "long-handed-inserter", quality: "rare" },
        { prototype: "stack-inserter", quality: "rare" },
    ])("keeps working into a chest from a machine ($quality $prototype)", fields => {
        const config = withInserter(2, fields);
        expect(() => validateConfig(config)).not.toThrow();
        const [, output] = createEntityRegistryFromConfig(config).getAll().filter(Entity.isInserter);
        expect(output.metadata).toMatchObject({ type: fields.prototype, quality: fields.quality });
    });

    it("keeps working from a chest and onto a belt", () => {
        expect(() => validateConfig(chestFed({ prototype: "bulk-inserter", quality: "normal" }))).not.toThrow();
    });
});

describe("filters that are a blacklist", () => {
    it("are kept by the schema, never stripped and read as the items to move", () => {
        const inserter = { source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, filters: [{ name: "iron-gear-wheel", quality: "normal" }], filter_mode: "blacklist" };
        expect(InserterConfigSchema.parse(inserter)).toMatchObject({ filter_mode: "blacklist", filters: [{ name: "iron-gear-wheel", quality: "normal" }] });
        expect(() => InserterConfigSchema.parse({ ...inserter, filter_mode: "greylist" })).toThrow();
    });

    it("builds and checks the items left on a belt pickup", () => {
        const config = fed({ filters: [{ name: "copper-plate", quality: "normal" }], filter_mode: "blacklist" }, [lane("copper-plate"), lane("iron-plate")]);
        expect(() => validateConfig(config)).not.toThrow();
        const registry = createEntityRegistryFromConfig(config);
        expect(registry.getEntityById(EntityId.forInserter(1))).toMatchObject({
            filtered_items: new ItemSet([itemRef("iron-plate")]), hand_sizes: new ItemMap([[itemRef("iron-plate"), 16]]),
        });
    });

    it("matches a belt blacklist and a quality-aware recipe by full item key", () => {
        const config = fed({ prototype: "fast-inserter", quality: "normal", filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: "blacklist" },
            [lane("iron-plate", 4, "infinite", "uncommon"), lane("iron-plate")]);
        config.machines[0].recipe = { name: "iron-gear-wheel", quality: "uncommon" };
        config.setpoint.item = { name: "iron-gear-wheel", quality: "uncommon" };
        expect(cellOf(config, config.inserters[0])).toMatchObject({ outcome: "admitted", keys: [{ lanes: "near" }] });
        const registry = createEntityRegistryFromConfig(config);
        expect(registry.getEntityById(EntityId.forInserter(1))).toMatchObject({ filtered_items: new ItemSet([itemRef("iron-plate", "uncommon")]) });
    });

    it("admits qualified belt exclusions for a normal recipe", () => {
        const config = fed({ filters: [{ name: "iron-plate", quality: "uncommon" }], filter_mode: "blacklist",
            source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "side-straight" } },
        [lane("iron-plate", 4, "dead_end"), lane("iron-plate", 4, "dead_end", "uncommon")]);
        config.setpoint.items_per_second = 4;
        config.machines[0].crafting_speed = 3.125;
        expect(() => validateConfig(config)).not.toThrow();
        const clock = generateClockForConfig(config, { logger: quiet });
        expect(clock.stability_check.actual_output_items).toBeGreaterThan(0);
        expect(createEntityRegistryFromConfig(config).getEntityById(EntityId.forInserter(1)))
            .toMatchObject({ filtered_items: new ItemSet([itemRef("iron-plate")]) });
    });

    it("keeps a nonempty blacklist refused away from belt pickups", () => {
        const says = (id: number) => `Inserter ${id}: \`filter_mode\` "blacklist" is refused: this inserter does not pick up from a belt`;
        expect(() => validateConfig(chestFed({ filters: [{ name: "copper-plate", quality: "normal" }], filter_mode: "blacklist" }))).toThrow(says(1));
        const from_machine = withInserter(2, { filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: "blacklist" });
        expect(() => validateConfig(from_machine)).toThrow(says(2));
        expect(() => generateClockAlternatives(from_machine, { logger: quiet })).toThrow(says(2));
        expect(() => createEntityRegistryFromConfig(from_machine)).toThrow(says(2));
    });

    it("are refused across save and reload of a Sidecar capture", () => {
        let config = ConfigSchema.parse({ ...withInserter(2, { filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: "blacklist" }) });
        for (let reload = 0; reload < 3; reload++) {
            config = ConfigSchema.parse(JSON.parse(JSON.stringify(config)));
            expect(() => validateConfig(config)).toThrow(/Inserter 2: `filter_mode` "blacklist" is refused/);
        }
    });

    it("are not refused when they name nothing, nor is a whitelist", () => {
        expect(() => validateConfig(withInserter(2, { filter_mode: "blacklist" }))).not.toThrow();
        expect(() => validateConfig(withInserter(2, { filter_mode: "blacklist", filters: [] }))).not.toThrow();
        expect(() => validateConfig(withInserter(2, { filter_mode: "whitelist", filters: [{ name: "iron-gear-wheel", quality: "normal" }] }))).not.toThrow();
    });
});

describe("the live check of what is out of scope", () => {
    it("names the first inserter that is out of scope, or none", () => {
        expect(insertersScopeProblem(withInserter(2, { filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: "blacklist" })))
            .toMatch(/^Inserter 2: `filter_mode` "blacklist" is refused/);
        expect(insertersScopeProblem(withInserter(1, { prototype: "fast-inserter", quality: "epic", stack_size: 4, source: { type: "belt", id: 1, pickup_layout: "front-exit", pickup_length: 0.5 } })))
            .toMatch(/^Inserter 1: picking up from a belt with an epic fast-inserter \(hand 4, belt stack 4, turbo-transport-belt\) is not supported in front of an underground exit when the belt goes on\.$/);
        expect(insertersScopeProblem(withInserter(1, { prototype: "assembling-machine-3" }))).toMatch(/^Inserter 1: .*not an inserter of the game data/);
        expect(insertersScopeProblem(withInserter(2, { prototype: "fast-inserter", filters: [itemRef("iron-gear-wheel")] }))).toBeNull();
        expect(insertersScopeProblem(base() as unknown as Config)).toBeNull();
    });

    it("is what Check refuses with, word for word", () => {
        const config = withInserter(2, { filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: "blacklist" });
        expect(() => validateConfig(config)).toThrow(insertersScopeProblem(config)!);
    });
});

describe("coverage of an inserter whose filters are a blacklist", () => {
    // the build a blacklist capture gives: the output inserter leaves iron plates, so it still takes the gears out
    const blacklisting = (items: string[]) => withInserter(2, { filters: items.map(name => itemRef(name)), filter_mode: "blacklist" });

    it("reads the filters as the items it leaves, never as the items it moves", () => {
        expect(validateInserterCoverage(blacklisting(["iron-plate"]))).toEqual([]);
        expect(createInserterCoverageValidator()(blacklisting(["iron-plate"]))).toEqual([]);
        // read as a whitelist, the same filters would leave the gears without an output inserter
        expect(validateInserterCoverage(withInserter(2, { filters: [itemRef("iron-plate")] }))).toMatchObject([{ kind: "missing_output_inserter", item_name: { name: "iron-gear-wheel", quality: "normal" } }]);
    });

    it("misses the item it names, with its filters to review", () => {
        expect(validateInserterCoverage(blacklisting(["iron-gear-wheel"]))).toMatchObject([{
            kind: "missing_output_inserter", item_name: { name: "iron-gear-wheel", quality: "normal" },
            fix_options: expect.arrayContaining([{ type: "review_filters", inserter_id: 2, item_name: { name: "iron-gear-wheel", quality: "normal" } }]),
        }]);
    });

    it("is checked again in the live editor when only the filter mode changes", () => {
        const live = createInserterCoverageValidator();
        expect(live(withInserter(2, { filters: [itemRef("iron-plate")] }))).toHaveLength(1);
        expect(live(blacklisting(["iron-plate"]))).toEqual([]);
    });
});

describe("a belt pickup that drops where a belt pickup cannot", () => {
    /** The shape of the build: belts fill two chests by inserter, and a machine takes from one of them */
    const beltIntoChests = (): Config => {
        const config = base();
        return ConfigSchema.parse({
            ...config,
            inserters: [
                ...config.inserters,
                { id: 3, source: { type: "belt", id: 2 }, sink: { type: "chest", id: 2 }, stack_size: 16 },
                { id: 4, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 }, stack_size: 16 },
                { id: 5, source: { type: "belt", id: 3 }, sink: { type: "chest", id: 3 }, stack_size: 16 },
            ],
            belts: [
                ...config.belts,
                { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "steel-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] },
                { id: 3, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "stone", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] },
            ],
            chests: [
                ...config.chests,
                { id: 2, type: "buffer-chest", storage_size: 1, item_filter: { name: "steel-plate", quality: "normal" }, prototype: "linked-chest" },
                { id: 3, type: "buffer-chest", storage_size: 1, item_filter: { name: "stone", quality: "normal" }, prototype: "linked-chest" },
            ],
        });
    };
    const both = "Inserters 3 and 5 take from a belt and drop into something a belt pickup cannot drop into: "
        + "Inserter 3 takes from Belt 2 and drops into Chest 2; Inserter 5 takes from Belt 3 and drops into Chest 3. "
        + "A belt pickup can drop into a machine or into a plain chest, and nowhere else, so this build cannot be clocked. "
        + "Make each of them drop into a machine or into a plain chest.";

    it("is refused before any simulation, naming every such inserter by its id", () => {
        expectRefusedAcrossPipeline(beltIntoChests(), {
            name: "BeltPickupSinkError",
            inserter_ids: [3, 5],
            inserters: [
                { inserter_id: 3, belt_id: 2, sink: { type: "chest", id: 2 } },
                { inserter_id: 5, belt_id: 3, sink: { type: "chest", id: 3 } },
            ],
            message: both,
        } as { inserter_ids: number[]; inserters: object[]; message: string });
    });

    it("is the live refusal of the editor, the same text", () => {
        expect(insertersScopeProblem(beltIntoChests())).toBe(both);
    });

    it("says it in the singular for one inserter", () => {
        const config = beltIntoChests();
        const one = ConfigSchema.parse({ ...config, inserters: config.inserters.filter(inserter => inserter.id !== 5) });
        expect(beltPickupSinkRefusal(one)).toMatchObject({
            inserter_ids: [3],
            inserters: [{ inserter_id: 3, belt_id: 2, sink: { type: "chest", id: 2 } }],
            message: "Inserter 3 takes from Belt 2 and drops into Chest 2. A belt pickup can drop into a machine or into a plain chest, "
                + "and nowhere else, so this build cannot be clocked. Make that inserter drop into a machine or into a plain chest.",
        });
    });

    it("names a belt as the sink with onto, and an inserter without an id by its place in the list", () => {
        const config = beltIntoChests();
        const onto = ConfigSchema.parse({ ...config, inserters: [
            ...config.inserters.filter(inserter => inserter.id !== 3 && inserter.id !== 5),
            { source: { type: "belt", id: 2 }, sink: { type: "belt", id: 3 }, stack_size: 16 },
        ] });
        expect(beltPickupSinkRefusal(onto)).toMatchObject({
            inserter_ids: [4],
            inserters: [{ inserter_id: 4, belt_id: 2, sink: { type: "belt", id: 3 } }],
            message: "Inserter 4 takes from Belt 2 and drops onto Belt 3. Taking from a belt onto a belt is not supported, "
                + "so this build cannot be clocked. Make that inserter drop into a machine or into a plain chest.",
        });
    });

    it("names the configured container in the text and keeps the chest endpoint in the error", () => {
        const config = beltIntoChests();
        const wagon = ConfigSchema.parse({
            ...config,
            chests: [config.chests![0], { id: 2, type: "cargo-wagon" }, { id: 3, type: "cargo-wagon" }],
            inserters: config.inserters.filter(inserter => inserter.id !== 5),
        });
        const refusal = beltPickupSinkRefusal(wagon)!;
        expect(refusal.inserters).toEqual([{ inserter_id: 3, belt_id: 2, sink: { type: "chest", id: 2 } }]);
        expect(refusal.inserter_ids).toEqual([3]);
        const ending = " A belt pickup can drop into a machine or into a plain chest, and nowhere else, so this build "
            + "cannot be clocked. Make that inserter drop into a machine or into a plain chest.";
        expect(refusal.message).toBe("Inserter 3 takes from Belt 2 and drops into Cargo wagon 2." + ending);
        expect(new BeltPickupSinkError(refusal.inserters).message).toBe("Inserter 3 takes from Belt 2 and drops into Chest 2." + ending);
    });

    it("keeps config order and refuses the route before pickup kind, blacklist and coverage", () => {
        const config = beltIntoChests();
        const competing = ConfigSchema.parse({
            ...config,
            inserters: config.inserters.filter(inserter => inserter.id !== 2).reverse().map(inserter => inserter.id === 3
                ? { ...inserter, prototype: "long-handed-inserter", filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: "blacklist" }
                : inserter),
        });
        expect(() => validateConfig(competing)).toThrow(BeltPickupSinkError);
        const refusal = beltPickupSinkRefusal(competing)!;
        expect(refusal.inserter_ids).toEqual([5, 3]);
        expect(refusal.inserters).toEqual([
            { inserter_id: 5, belt_id: 3, sink: { type: "chest", id: 3 } },
            { inserter_id: 3, belt_id: 2, sink: { type: "chest", id: 2 } },
        ]);
        expect(refusal.message).toMatch(/^Inserters 5 and 3 .*: Inserter 5 takes from Belt 3 and drops into Chest 3; Inserter 3 takes from Belt 2 /);
    });

    it("leaves one that carries nothing alone: its chest takes none of the belt's items, or its filters leave them out", () => {
        const config = beltIntoChests();
        const none = ConfigSchema.parse({ ...config, belts: config.belts.map(belt => belt.id === 2 ? { ...belt, lanes: [{ ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] } : belt) });
        expect(insertersScopeProblem(none)).toMatch(/^Inserter 5 takes from Belt 3 /);
        const filtered = ConfigSchema.parse({ ...config, inserters: config.inserters.map(inserter => inserter.id === 5 ? { ...inserter, filters: [itemRef("iron-plate")] } : inserter) });
        expect(insertersScopeProblem(filtered)).toMatch(/^Inserter 3 takes from Belt 2 /);
        expect(beltPickupSinkRefusal({ ...config, chests: [config.chests![0]], belts: [] })).toBeNull();
    });

    it("leaves a belt that feeds a machine, and a machine into a chest, alone", () => {
        expect(() => validateConfig(withInserter(1, {}))).not.toThrow();
        expect(insertersScopeProblem(withInserter(2, {}))).toBeNull();
    });
});

describe("a belt pickup into a chest", () => {
    const lane = { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "dead_end" } };
    type Extra = { inserters?: object[]; belts?: object[]; chests?: object[]; lanes?: object[]; filters?: ItemRef[] | null };
    /** A machine fed from a belt through chest 1, which is `chest`, as written (not parsed) */
    const rawThroughChest = (chest: object, extra: Extra = {}) => ({
        setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second: 2, copies: 1 },
        machines: [{ id: 1, recipe: { name: "electronic-circuit", quality: 'normal' as const }, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: extra.lanes ?? [lane, lane] }, ...(extra.belts ?? [])],
        inserters: [
            { id: 1, source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "side-straight" },
                sink: { type: "chest", id: 1 }, prototype: "stack-inserter", quality: "legendary", stack_size: 16,
                ...(extra.filters === null ? {} : { filters: extra.filters ?? [itemRef("iron-plate")] }) },
            { id: 2, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "stack-inserter", quality: "legendary", stack_size: 16 },
            { id: 3, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 }, prototype: "stack-inserter", quality: "legendary",
                stack_size: 6, filters: [{ name: "copper-cable", quality: "normal" }] },
            { id: 4, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 }, prototype: "stack-inserter", quality: "legendary",
                stack_size: 16, filters: [{ name: "electronic-circuit", quality: "normal" }] },
            ...(extra.inserters ?? []),
        ],
        chests: [
            { id: 1, ...chest },
            { id: 2, type: "infinity-chest", item_filter: [{ item_name: { name: "copper-cable", quality: "normal" }, request_count: 192 }] },
            { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ...(extra.chests ?? []),
        ],
    });
    const throughChest = (chest: object, extra: Extra = {}): Config => ConfigSchema.parse(rawThroughChest(chest, extra));
    const steel48 = { type: "buffer-chest", storage_size: 48, item_filter: { name: "iron-plate", quality: "normal" }, prototype: "steel-chest" };
    /**
     * The build parsed with a plain steel chest at chest 1, then `chest` put in its place: an empty infinity chest fed by a
     * belt pickup does not pass the parse of an older build, so a reader is reached only this way there
     */
    const beltFed = (chest: object, extra: Extra = {}): Config => {
        const parsed = throughChest(steel48, extra);
        return { ...parsed, chests: parsed.chests!.map(it => it.id === 1 ? { id: 1, ...chest } as typeof it : it) };
    };
    const raw = (chest: object, extra: Extra = {}) => rawThroughChest(chest, extra) as unknown as Config;
    const empty_lane = { ingredient: null, stack_size: 4, lane_end: { kind: "dead_end" } };
    const idle_belt = { id: 2, type: "turbo-transport-belt", lanes: [empty_lane, empty_lane] };
    const copper = { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "dead_end" } };
    const copper_belt = { id: 2, type: "turbo-transport-belt", lanes: [copper, copper] };
    const moves_one = "A belt pickup into a chest moves one item, so this build cannot be clocked.";
    const armInto = (id: number, belt: number, chest: number) => ({ id, source: { type: "belt", id: belt, near_lane: 1, pickup_length: 1,
        pickup_layout: "side-straight" }, sink: { type: "chest", id: chest }, prototype: "stack-inserter", quality: "legendary", stack_size: 16 });
    const empty = { type: "infinity-chest", item_filter: [] };
    const removes = { type: "infinity-chest", item_filter: [], remove_unfiltered_items: true };
    const textA = (inserter = 1, chest = 1) => `Inserter ${inserter} takes from Belt 1 and drops into Chest ${chest}, an infinity chest that removes `
        + "unfiltered items. A belt pickup can drop into an infinity chest only when the chest keeps the items, so this build cannot "
        + `be clocked. Turn off "Remove unfiltered items" on Chest ${chest}.`;
    const text_b = "Inserter 1 takes from Belt 1 and drops into Chest 1, an infinity chest with filters. A belt pickup can drop into "
        + "an infinity chest only when the chest has no filters, so this build cannot be clocked. Clear the filters of Chest 1.";

    const idlePickup = (id: number, belt: number, chest: number, why: string, setting = "removes unfiltered items") =>
        `Inserter ${id} picks up nothing: ${why}. Chest ${chest} ${setting}, so this build cannot be clocked. Remove Inserter ${id}.`;
    const filtersLeaveOut = (belt: number) => `its filters leave out every item on Belt ${belt}`;
    const noBeltItem = (belt: number) => `Belt ${belt} has no item set`;

    describe("an idle belt pickup into an infinity chest that cannot buffer its items", () => {
        const filtered = { ...empty, item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] };
        const whitelist = [itemRef("copper-plate")];
        it.each([
            { name: "a removing chest and a fully blank belt", chest: removes, extra: { lanes: [empty_lane, empty_lane] }, why: noBeltItem(1), setting: "removes unfiltered items" },
            { name: "a removing chest and a belt with one blank lane", chest: removes, extra: { lanes: [lane, empty_lane], filters: whitelist }, why: filtersLeaveOut(1), setting: "removes unfiltered items" },
            { name: "a filtered chest and a fully blank belt", chest: filtered, extra: { lanes: [empty_lane, empty_lane] }, why: noBeltItem(1), setting: "has filters set" },
        ])("names the idle pickup for $name", ({ chest, extra, why, setting }) => {
            expect(beltPickupSinkRefusal(raw(chest, extra))).toMatchObject({ inserter_ids: [1], message: idlePickup(1, 1, 1, why, setting) });
        });

        it("gives each idle pickup's removal in config order", () => {
            const config = raw(removes, { filters: whitelist, inserters: [armInto(7, 2, 1), armInto(5, 2, 1)], belts: [idle_belt] });
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1, 7, 5],
                message: [idlePickup(1, 1, 1, filtersLeaveOut(1)), idlePickup(7, 2, 1, noBeltItem(2)), idlePickup(5, 2, 1, noBeltItem(2))].join(" ") });
        });

        it("appends the idle pickup after a refusal at another chest, with ids in config order", () => {
            const config = raw(removes, { filters: whitelist, inserters: [armInto(5, 1, 4)], chests: [{ id: 4, ...removes }] });
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1, 5],
                message: `${textA(5, 4)} ${idlePickup(1, 1, 1, filtersLeaveOut(1))}` });
        });

        it("keeps the put fix on a belt whose idle blacklisting pickup is being removed", () => {
            const idle = { ...armInto(6, 2, 4), filter_mode: "blacklist", filters: [{ name: "copper-plate", quality: "normal" }] };
            const config = raw(steel48, { inserters: [armInto(5, 2, 1), idle], belts: [copper_belt], chests: [{ id: 4, ...removes }] });
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [5, 6], message:
                "Inserter 5 takes from Belt 2 and drops into Chest 1, which holds iron plate. "
                + `${moves_one} Put iron plate on Belt 2 or move Inserter 5 to a belt that carries it, and set the filters of Inserter 5 `
                + `to iron plate only; or remove Inserter 5. ${idlePickup(6, 2, 4, filtersLeaveOut(2))}` });
        });

        it("leaves a pickup whose belt is missing to the config check", () => {
            const config = raw(removes);
            expect(beltPickupSinkRefusal({ ...config, belts: [] })).toBeNull();
        });
    });

    const refusedMessageEverywhere = (config: Config, message: string) => {
        expect(beltPickupSinkRefusal(config)?.message).toBe(message);
        expect(insertersScopeProblem(config)).toBe(message);
        expect(() => validateConfig(config)).toThrow(message);
    };

    describe("into an infinity chest that keeps what it is given", () => {
        it.each([
            { name: "removal absent", chest: empty },
            { name: "removal off", chest: { ...empty, remove_unfiltered_items: false } },
            { name: "no item_filter member", chest: { type: "infinity-chest" } },
            { name: "removal off, an item filter left out", chest: { type: "infinity-chest", remove_unfiltered_items: false } },
        ])("the scope checks leave it alone on the rows as written: $name", ({ chest }) => {
            expectNoScopeRefusal(raw(chest));
        });

        it.each([
            { name: "removal absent", chest: empty, extra: {} },
            { name: "removal off", chest: { ...empty, remove_unfiltered_items: false }, extra: {} },
            { name: "a belt of iron plate and an empty lane", chest: empty, extra: { lanes: [lane, empty_lane] } },
            { name: "two belt arms of iron plate", chest: empty, extra: { inserters: [armInto(5, 1, 1)] } },
            { name: "a carrying arm and an idle arm on its own empty belt", chest: empty, extra: { inserters: [armInto(5, 2, 1)], belts: [idle_belt] } },
        ])("is clocked as a chest of 48 slots: $name", ({ chest, extra }) => {
            const config = beltFed(chest, extra);
            expectNoScopeRefusal(config);
            expect(() => validateConfig(config)).not.toThrow();
        });

        it("is clocked into a chest of 48 slots whose prototype is an infinity chest", () => {
            const config = throughChest({ ...steel48, prototype: "infinity-chest" });
            expectNoScopeRefusal(config);
            expect(() => validateConfig(config)).not.toThrow();
        });

        it("refuses one that removes unfiltered items, saying to turn removal off", () => {
            refusedMessageEverywhere(throughChest(removes), textA());
        });

        it("refuses one that removes unfiltered items and makes another item, saying to turn removal off and clear its filters", () => {
            const config = throughChest({ ...removes, item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 10 }] });
            const says = "Inserter 1 takes from Belt 1 and drops into Chest 1, an infinity chest that removes unfiltered items and has filters. "
                + "A belt pickup can drop into an infinity chest only when the chest keeps the items. A belt pickup can drop into an infinity "
                + "chest only when the chest has no filters. This build cannot be clocked. Turn off \"Remove unfiltered items\" on Chest 1. "
                + "Clear the filters of Chest 1.";
            refusedMessageEverywhere(config, says);
            // both fixes followed: Check passes
            const repaired = ConfigSchema.parse({ ...config, chests: config.chests!.map(it => it.id === 1
                ? { ...it, remove_unfiltered_items: false, item_filter: [] } as typeof it : it) });
            expect(beltPickupSinkRefusal(repaired)).toBeNull();
            expect(validateInserterCoverage(repaired)).toEqual([]);
            expect(() => validateConfig(repaired)).not.toThrow();
        });

        it("names only the carrying arm when an idle arm drops into the same chest that removes", () => {
            const config = throughChest(removes, { inserters: [armInto(5, 2, 1)], belts: [idle_belt] });
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1], message: textA() });
        });

        it.each([
            { name: "makes 100 of its item", filter: { item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 } },
            { name: "keeps 0 of its item", filter: { item_name: { name: "iron-plate", quality: "normal" }, request_count: 0 } },
            { name: "keeps 0 of another item", filter: { item_name: { name: "copper-plate", quality: "normal" }, request_count: 0 } },
            { name: "makes another item", filter: { item_name: { name: "copper-plate", quality: "normal" }, request_count: 10 } },
        ])("refuses an infinity chest whose filter $name, saying to clear its filters", ({ filter }) => {
            refusedMessageEverywhere(beltFed({ type: "infinity-chest", item_filter: [filter] }), text_b);
        });

        it("asks to remove the idle arm into a chest that removes unfiltered items", () => {
            const config = throughChest(removes, { filters: [itemRef("copper-plate")] });
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1], message: idlePickup(1, 1, 1, filtersLeaveOut(1)) });
        });

        it("refuses one that two items reach from the belt, naming both and the filters to set", () => {
            const config = beltFed(empty, { lanes: [lane, copper], filters: null });
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1], message: "Inserter 1 takes from Belt 1 and drops into "
                + `Chest 1, which gets iron plate and copper plate. ${moves_one} Set the filters of Inserter 1 to one of iron plate and copper plate.` });
            expect(insertersScopeProblem(config)).toBe(beltPickupSinkRefusal(config)?.message);
        });

        it("lists a linked chest and an infinity chest that removes with each rule and fix once", () => {
            const config = throughChest({ ...steel48, prototype: "linked-chest", storage_size: 16 },
                { inserters: [armInto(5, 1, 4)], chests: [{ id: 4, ...removes }] });
            expect(beltPickupSinkRefusal(config)?.message).toBe("Inserters 1 and 5 take from a belt and drop into something a belt pickup "
                + "cannot drop into: Inserter 1 takes from Belt 1 and drops into Chest 1; Inserter 5 takes from Belt 1 and drops into "
                + "Chest 4, an infinity chest that removes unfiltered items. A belt pickup can drop into a machine or into a plain chest. "
                + "A belt pickup can drop into an infinity chest only when the chest keeps the items. This build cannot be clocked. "
                + "Make Inserter 1 drop into a machine or into a plain chest. Turn off \"Remove unfiltered items\" on Chest 4.");
        });

        it("lifts a belt arm beside a machine's output into one chest, and the coverage check refuses the machine's output", () => {
            const parsed = throughChest(steel48);
            const config: Config = {
                ...parsed,
                inserters: parsed.inserters.map(it => it.id === 4 ? { ...it, sink: { type: "chest", id: 1 } } as typeof it : it),
                chests: parsed.chests!.map(it => it.id === 1 ? { id: 1, ...empty } as typeof it : it),
            };
            expectNoScopeRefusal(config);
            const thrown = throwsOf(() => validateConfig(config));
            expect(String(thrown)).toMatch(/missing output inserter for 'electronic-circuit'/);
            expect(String(thrown)).not.toMatch(/'iron-plate'/);
        });
    });
    const chestText = (into: string) => `Inserter 1 takes from Belt 1 and drops into ${into}. A belt pickup can drop into a machine or `
        + "into a plain chest, and nowhere else, so this build cannot be clocked. "
        + "Make that inserter drop into a machine or into a plain chest.";

    it.each([
        { name: "a wooden chest of 16 slots", chest: { ...steel48, prototype: "wooden-chest", storage_size: 16 } },
        { name: "an iron chest of 32 slots", chest: { ...steel48, prototype: "iron-chest", storage_size: 32 } },
        { name: "a steel chest of 48 slots", chest: steel48 },
        { name: "a chest of 48 slots that names no prototype", chest: { type: "buffer-chest", storage_size: 48, item_filter: { name: "iron-plate", quality: "normal" } } },
        { name: "a steel chest limited to 10 slots", chest: { ...steel48, storage_size: 10 } },
        { name: "a passive provider chest of 48 slots", chest: { ...steel48, prototype: "passive-provider-chest" } },
        // the prototype sets no upper bound: a chest of better quality has more slots (a legendary steel chest has 120)
        { name: "a wooden chest of 17 slots", chest: { ...steel48, prototype: "wooden-chest", storage_size: 17 } },
        { name: "a steel chest of 120 slots", chest: { ...steel48, storage_size: 120 } },
        { name: "a wooden chest of 48 slots", chest: { ...steel48, prototype: "wooden-chest" } },
        { name: "a steel chest of 49 slots", chest: { ...steel48, storage_size: 49 } },
    ])("is not refused into $name", ({ chest }) => {
        const config = throughChest(chest);
        expectNoScopeRefusal(config);
        expect(() => validateConfig(config)).not.toThrow();
    });

    it.each([
        { name: "a chest whose prototype is a linked chest", chest: { ...steel48, prototype: "linked-chest", storage_size: 16 }, into: "Chest 1" },
        { name: "a chest whose prototype is no chest of the game data", chest: { ...steel48, prototype: "no-such-chest", storage_size: 16 }, into: "Chest 1" },
        { name: "a bottomless chest", chest: { ...steel48, prototype: "bottomless-chest", storage_size: 1 }, into: "Chest 1" },
        { name: "a car", chest: { type: "car" }, into: "Car 1" },
        { name: "a tank", chest: { type: "tank" }, into: "Tank 1" },
        { name: "a cargo wagon", chest: { type: "cargo-wagon" }, into: "Cargo wagon 1" },
    ])("is refused into $name, before any simulation", ({ chest, into }) => {
        const config = throughChest(chest);
        expect(beltPickupSinkRefusal(config)?.message).toBe(chestText(into));
        expect(() => validateConfig(config)).toThrow(BeltPickupSinkError);
        expect(() => validateConfig(config)).toThrow(chestText(into));
    });

    describe("moves one item into a chest", () => {
        const holds = (inserter: number, belt: number, chest: number) =>
            `Inserter ${inserter} takes from Belt ${belt} and drops into Chest ${chest}, which holds iron plate.`;
        /** The refusal of one arm into a chest of iron plate whose belt carries iron plate: its filters fix it */
        const filter_fix = `${holds(1, 1, 1)} ${moves_one} Set the filters of Inserter 1 to iron plate only.`;
        /** The refusal of arm 5 off the copper belt into chest 1 of iron plate: no filter fixes it */
        const supply_fix = `${holds(5, 2, 1)} ${moves_one} Put iron plate on Belt 2 or move Inserter 5 to a belt `
            + "that carries it, and set the filters of Inserter 5 to iron plate only; or remove Inserter 5.";
        const blank = { ...steel48, item_filter: null };
        /** Arm 1 moved to belt 2, which the extra rows add */
        const offBelt2 = (config: Config): Config => ({ ...config, inserters: config.inserters.map(it => it.id === 1
            ? { ...it, source: { ...it.source, id: 2 } } as typeof it : it) });
        const refusedWith = (config: Config, message: string, inserter_ids: number[]) => {
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids, message });
            expect(insertersScopeProblem(config)).toBe(message);
        };
        /** Arm 1 with its filters read as the given mode */
        const offFilterMode = (config: Config, filter_mode: "whitelist" | "blacklist"): Config => ({ ...config,
            inserters: config.inserters.map(it => it.id === 1 ? { ...it, filter_mode } as typeof it : it) });

        describe.each([
            { fixture: "a plain chest of iron plate", into: (extra: Extra) => throughChest(steel48, extra) },
            { fixture: "an infinity chest the belt fills with iron plate", into: (extra: Extra) => beltFed(empty, extra) },
        ])("$fixture", ({ into }) => {
            it("refuses a whitelist of two items, with the filters to set, before the core", () => {
                const config = into({ filters: [itemRef("iron-plate"), itemRef("copper-plate")] });
                refusedWith(config, filter_fix, [1]);
                expect(() => validateConfig(config)).toThrow(filter_fix);
            });
        });

        it.each([
            { name: "left out", filters: null },
            { name: "an empty list", filters: [] },
        ])("refuses an arm with no filters on a belt of two items, filters $name", ({ filters }) => {
            const config = throughChest(steel48, { lanes: [lane, copper], filters });
            refusedWith(config, filter_fix, [1]);
            expect(() => validateConfig(config)).toThrow(filter_fix);
        });

        it.each([
            { name: "with no filters", more: {} },
            { name: "with a whitelist of copper plate", more: { filters: [itemRef("copper-plate")] } },
        ])("refuses a second arm off a belt of copper plate $name, naming it alone with the supply to change", ({ more }) => {
            const config = throughChest(steel48, { inserters: [{ ...armInto(5, 2, 1), ...more }], belts: [copper_belt] });
            refusedWith(config, supply_fix, [5]);
            expect(() => validateConfig(config)).toThrow(supply_fix);
        });

        it("refuses a whitelist of one item the belt does not carry, with the belt's item to set", () => {
            const config = throughChest(steel48, { filters: [itemRef("copper-plate")] });
            refusedWith(config, filter_fix, [1]);
            expect(() => validateConfig(config)).toThrow(filter_fix);
        });

        it("lists two wrong arms into two chests of iron plate with a fix each", () => {
            const config = throughChest(steel48, { filters: [itemRef("copper-plate")], inserters: [armInto(5, 2, 4)], belts: [copper_belt],
                chests: [{ id: 4, ...steel48 }] });
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1, 5], message: "Inserters 1 and 5 take from a belt: "
                + `Inserter 1 takes from Belt 1 and drops into Chest 1, which holds iron plate; Inserter 5 takes from Belt 2 and drops into Chest 4, `
                + `which holds iron plate. ${moves_one} Set the filters of Inserter 1 to iron plate only. Put iron plate on Belt 2 or move `
                + "Inserter 5 to a belt that carries it, and set the filters of Inserter 5 to iron plate only; or remove Inserter 5." });
        });

        it("admits a blacklist that leaves the chest's item and refuses the reversed exclusion", () => {
            const config = throughChest(steel48, { lanes: [lane, copper], filters: [itemRef("copper-plate")], inserters: [] });
            const blacklist = offFilterMode(config, "blacklist");
            expectNoScopeRefusal(blacklist);
            const reversed = offFilterMode(throughChest(steel48, { lanes: [lane, copper], filters: [itemRef("iron-plate")] }), "blacklist");
            refusedWith(reversed, `${holds(1, 1, 1)} ${moves_one} Set the filters of Inserter 1 to a whitelist of iron plate only.`, [1]);
        });

        describe("a blacklisted steel chest feeder", () => {
            const blocked = () => offFilterMode(throughChest(steel48), "blacklist");
            const message = "Inserter 1 takes from Belt 1 and drops into Chest 1. Its blacklist excludes every item on Belt 1. "
                + "Remove iron plate from Inserter 1's blacklist.";

            it("names the feeder whose blacklist excludes both lanes", () => {
                const config = blocked();
                expect(throwsOf(() => assertInsertersInScope(config))).toBeInstanceOf(BeltPickupSinkError);
                refusedWith(config, message, [1]);
            });

            it("names the same cause for a legacy buffer without a prototype", () => {
                const config = blocked();
                refusedWith({ ...config, chests: config.chests?.map(chest => chest.id === 1 ? { ...chest, prototype: undefined } : chest) }, message, [1]);
            });

            it.each([
                { name: "the chest's item is permitted", lanes: [lane, lane], filters: [itemRef("copper-plate")] },
                { name: "only the other lane is excluded", lanes: [lane, copper], filters: [itemRef("copper-plate")] },
                { name: "the blacklist is empty", lanes: [lane, lane], filters: [] },
                { name: "both lanes are blank", lanes: [empty_lane, empty_lane], filters: [itemRef("copper-plate")] },
            ])("admits the pickup when $name", ({ lanes, filters }) => {
                expect(() => assertInsertersInScope(offFilterMode(throughChest(steel48, { lanes, filters }), "blacklist"))).not.toThrow();
            });

            it("refuses a blank-lane feeder whose blacklist excludes the chest's item by the container rule, not as BeltPickupSinkError", () => {
                const config = offFilterMode(throughChest(steel48, { lanes: [empty_lane, empty_lane], filters: [itemRef("iron-plate")] }), "blacklist");
                const thrown = throwsOf(() => assertInsertersInScope(config));
                expect(thrown).not.toBeInstanceOf(BeltPickupSinkError);
                expect(thrown).toBeInstanceOf(Error);
                if (thrown instanceof Error) {
                    expect(thrown.message).toBe(
                        "Chest 1 is emptied, and its item setting accepts nothing that is brought. Change its item or what fills it, or remove the inserter that empties it.",
                    );
                }
            });

            it("keeps BeltPickupSinkError ahead of the unsimulated belt item message when a whitelist misses every lane", () => {
                const config = throughChest(steel48, { lanes: [lane, lane], filters: [itemRef("copper-plate")] });
                expect(throwsOf(() => assertInsertersInScope(config))).toBeInstanceOf(BeltPickupSinkError);
            });

            it("admits a blacklisted pickup into an unused chest", () => {
                const config = blocked();
                expect(() => assertInsertersInScope({ ...config, inserters: config.inserters.filter(arm => arm.id !== 2) })).not.toThrow();
            });

            it("admits a blacklisted pickup beside another inserter that supplies the chest", () => {
                const config = offFilterMode(throughChest(steel48, { inserters: [armInto(5, 1, 1)] }), "blacklist");
                expect(() => assertInsertersInScope(config)).not.toThrow();
            });

            it("admits a blacklisted pickup beside a drill that supplies the chest", () => {
                const config = blocked();
                const ore = ConfigSchema.parse({
                    ...config,
                    setpoint: { ...config.setpoint, item: { name: "iron-plate", quality: "normal" } },
                    machines: [{ id: 1, recipe: { name: "iron-plate", quality: 'normal' as const }, prototype: "electric-furnace", crafting_speed: 2, productivity: 0 }],
                    belts: [{ ...config.belts[0], lanes: [{ ...lane, ingredient: itemRef("iron-ore") }, { ...lane, ingredient: itemRef("iron-ore") }] }],
                    chests: [{ id: 1, ...steel48, item_filter: itemRef("iron-ore") }, config.chests![2]],
                    inserters: [{ ...config.inserters[0], filters: [itemRef("iron-ore")] }, config.inserters[1], { ...config.inserters[3], filters: [itemRef("iron-plate")] }],
                    drills: { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: { name: "iron-ore", quality: "normal" }, speed_bonus: 0,
                        productivity: 0, target: { type: "chest", id: 1 } }] },
                });
                expect(() => assertInsertersInScope(ore)).not.toThrow();
            });

            it("admits a blacklisted pickup beside a recycler that supplies the chest", () => {
                const config = blocked();
                const recycler = ConfigSchema.parse({
                    ...config,
                    machines: [...config.machines, { id: 2, recipe: { name: "iron-gear-wheel-recycling", quality: 'normal' as const }, prototype: "recycler", crafting_speed: 1,
                        productivity: 0, result_target: { type: "chest", id: 1 } }],
                });
                expect(() => assertInsertersInScope(recycler)).not.toThrow();
            });
        });

        it("refuses a blacklist that leaves two items in with the same whitelist fix", () => {
            const config = offFilterMode(throughChest(steel48, { lanes: [lane, copper], filters: [itemRef("stone")] }), "blacklist");
            refusedWith(config, `${holds(1, 1, 1)} ${moves_one} Set the filters of Inserter 1 to a whitelist of iron plate only.`, [1]);
        });

        describe("into a buffer chest with no item set", () => {
            const unset = (inserter: number, belt: number) => `Inserter ${inserter} takes from Belt ${belt} and drops into Chest 1, which has no item set.`;

            it("refuses an arm of iron plate, with the chest's item to set", () => {
                refusedWith(raw(blank), `${unset(1, 1)} ${moves_one} Set the item of Chest 1 to iron plate.`, [1]);
            });

            it("names the belt's item, never an item of the filters the belt does not carry", () => {
                const config = raw(blank, { filters: [itemRef("copper-plate")] });
                refusedWith(config, `${unset(1, 1)} ${moves_one} Set the item of Chest 1 to iron plate, and the filters of Inserter 1 to iron plate only.`, [1]);
                expect(beltPickupSinkRefusal(config)?.message).not.toContain("Set the item of Chest 1 to copper plate");
            });

            it("asks for the supply when the belt carries no item", () => {
                const config = offBelt2(raw(blank, { filters: [itemRef("copper-plate")], belts: [idle_belt] }));
                refusedWith(config, `${unset(1, 2)} ${moves_one} Put copper plate on Belt 2, and set the item of Chest 1 to copper plate; `
                    + "or remove Inserter 1.", [1]);
            });

            it("offers the belt's two items for an arm that moves both", () => {
                const config = raw(blank, { lanes: [lane, copper], filters: null });
                refusedWith(config, `${unset(1, 1)} ${moves_one} Set the item of Chest 1 to one of iron plate and copper plate, `
                    + "and the filters of Inserter 1 to that item.", [1]);
            });

            it("gives one fix for the chest when arms of two items drop into it", () => {
                const config = raw(blank, { inserters: [armInto(5, 2, 1)], belts: [copper_belt] });
                expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1, 5], message: "Inserters 1 and 5 take from a belt: "
                    + "Inserter 1 takes from Belt 1 and drops into Chest 1, which has no item set; Inserter 5 takes from Belt 2 and drops into "
                    + `Chest 1, which has no item set. ${moves_one} Set the item of Chest 1, and let only that item reach it: set the filters of `
                    + "Inserters 1 and 5 to that item only, and move or remove those whose belts do not carry it." });
            });
        });

        describe("into an empty infinity chest that keeps what it is given, whose arm's filters give it no item", () => {
            it("names the blacklist when it excludes all items from an infinity chest", () => {
                const config = offFilterMode(beltFed(empty, { lanes: [lane, copper], filters: [itemRef("iron-plate"), itemRef("copper-plate")] }), "blacklist");
                expect(() => validateConfig(config)).toThrow(", which gets no item through this inserter's blacklist");
            });

            it("names the filters and the belt's item, before the parse's removal advice", () => {
                const says = "Inserter 1 takes from Belt 1 and drops into Chest 1, which gets no item: the filters of Inserter 1 name copper "
                    + `plate and stone, and Belt 1 carries iron plate. ${moves_one} Set the filters of Inserter 1 to iron plate only.`;
                refusedWith(beltFed(empty, { filters: [itemRef("copper-plate"), itemRef("stone")] }), says, [1]);
                let parsed: Config | undefined;
                expect(() => { parsed = throughChest(empty, { filters: [itemRef("copper-plate"), itemRef("stone")] }); }).not.toThrow();
                expect(() => validateConfig(parsed!)).toThrow(says);
            });

            it("offers the belt's two items", () => {
                refusedWith(beltFed(empty, { lanes: [lane, copper], filters: [itemRef("stone")] }), "Inserter 1 takes from Belt 1 and drops into Chest 1, "
                    + "which gets no item: the filters of Inserter 1 name stone, and Belt 1 carries iron plate and copper plate. "
                    + `${moves_one} Set the filters of Inserter 1 to one of iron plate and copper plate.`, [1]);
            });

            it.each([
                { filters: [itemRef("copper-plate")], named: "copper plate", fix: "Put copper plate on Belt 2, or remove Inserter 1." },
                { filters: [itemRef("copper-plate"), itemRef("stone")], named: "copper plate and stone", fix: "Put one of copper plate and stone on Belt 2, "
                    + "and set the filters of Inserter 1 to that item only; or remove Inserter 1." },
            ])("asks for the supply off a belt that carries no item: $named", ({ filters, named, fix }) => {
                const config = offBelt2(beltFed(empty, { belts: [idle_belt], filters }));
                refusedWith(config, `Inserter 1 takes from Belt 2 and drops into Chest 1, which gets no item: the filters of Inserter 1 name ${named}, `
                    + `and Belt 2 carries no item. ${moves_one} ${fix}`, [1]);
            });

            it("asks to remove the idle arm into a chest with a filter row", () => {
                const config = beltFed({ type: "infinity-chest", item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] }, { filters: [itemRef("copper-plate")] });
                expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1], message: idlePickup(1, 1, 1, filtersLeaveOut(1), "has filters set") });
            });
        });

        it("lists two arms into an infinity chest that two items reach with one fix for the chest", () => {
            const config = beltFed(empty, { inserters: [armInto(5, 2, 1)], belts: [copper_belt] });
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1, 5], message: "Inserters 1 and 5 take from a belt: "
                + "Inserter 1 takes from Belt 1 and drops into Chest 1, which gets iron plate and copper plate; Inserter 5 takes from Belt 2 and "
                + `drops into Chest 1, which gets iron plate and copper plate. ${moves_one} Let one item reach Chest 1: set the filters of `
                + "Inserters 1 and 5 to that item only, and move or remove those whose belts do not carry it." });
        });

        it("lists an arm of two items beside an infinity chest that removes, each rule and fix once", () => {
            const config = throughChest(steel48, { filters: [itemRef("iron-plate"), itemRef("copper-plate")], inserters: [armInto(5, 1, 4)], chests: [{ id: 4, ...removes }] });
            expect(beltPickupSinkRefusal(config)?.message).toBe("Inserters 1 and 5 take from a belt: Inserter 1 takes from Belt 1 and drops "
                + "into Chest 1, which holds iron plate; Inserter 5 takes from Belt 1 and drops into Chest 4, an infinity chest that removes "
                + "unfiltered items. A belt pickup can drop into an infinity chest only when the chest keeps the items. A belt pickup into a "
                + "chest moves one item. This build cannot be clocked. Turn off \"Remove unfiltered items\" on Chest 4. Set the filters of "
                + "Inserter 1 to iron plate only.");
        });

        it("names the items by their ids where no game data is loaded", () => {
            const previous = setGameWords((): TextWords | undefined => undefined);
            try {
                expect(beltPickupSinkRefusal(throughChest(steel48, { filters: [itemRef("iron-plate"), itemRef("copper-plate")] }))?.message).toBe("Inserter 1 takes "
                    + "from Belt 1 and drops into Chest 1, which holds iron-plate. A belt pickup into a chest moves one item, so this build cannot "
                    + "be clocked. Set the filters of Inserter 1 to iron-plate only.");
            } finally {
                setGameWords(previous);
            }
        });

        it("joins the filter fixes of one item", () => {
            const config = throughChest(steel48, { filters: [itemRef("iron-plate"), itemRef("copper-plate")], inserters: [{ ...armInto(5, 1, 1), filters: [itemRef("copper-plate")] }] });
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1, 5], message: "Inserters 1 and 5 take from a belt: Inserter 1 "
                + "takes from Belt 1 and drops into Chest 1, which holds iron plate; Inserter 5 takes from Belt 1 and drops into Chest 1, which holds "
                + `iron plate. ${moves_one} Set the filters of Inserters 1 and 5 to iron plate only.` });
        });

        it("lists an empty infinity chest whose arm's filters give it no item in short", () => {
            const config = beltFed(empty, { filters: [itemRef("copper-plate"), itemRef("stone")], inserters: [{ ...armInto(5, 1, 4), filters: [itemRef("iron-plate"), itemRef("copper-plate")] }],
                chests: [{ id: 4, ...steel48 }] });
            expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [1, 5], message: "Inserters 1 and 5 take from a belt: Inserter 1 "
                + "takes from Belt 1 and drops into Chest 1, which gets no item; Inserter 5 takes from Belt 1 and drops into Chest 4, which holds "
                + `iron plate. ${moves_one} Set the filters of Inserters 1 and 5 to iron plate only.` });
        });

        it("reads a chest of one item whose item is left out of the rows as written as one with no item set", () => {
            const config = raw({ type: "buffer-chest", storage_size: 48, prototype: "steel-chest" });
            expect(beltPickupSinkRefusal(config)?.message).toBe("Inserter 1 takes from Belt 1 and drops into Chest 1, which has no item set. "
                + `${moves_one} Set the item of Chest 1 to iron plate.`);
        });

        describe("a repair the text asks for clears the refusal", () => {
            const two = [lane, copper];
            const withArm = (config: Config, id: number, change: (arm: Config["inserters"][number]) => object): Config => ({ ...config,
                inserters: config.inserters.map(it => it.id === id ? { ...it, ...change(it) } as typeof it : it) });
            /** The arm's filters set to the items, its mode turned to a whitelist only where the text says so */
            const filtersOf = (config: Config, ids: number[], filters: string[], whitelist = false): Config => ids.reduce((built, id) =>
                withArm(built, id, () => ({ filters: filters.map(name => itemRef(name)), ...(whitelist && { filter_mode: "whitelist" }) })), config);
            const movedTo = (config: Config, id: number, belt: number) => withArm(config, id, it => ({ source: { ...it.source, id: belt } }));
            const removed = (config: Config, id: number): Config => ({ ...config, inserters: config.inserters.filter(it => it.id !== id) });
            const chestItem = (config: Config, item: string): Config => ({ ...config,
                chests: config.chests!.map(it => it.id === 1 ? { ...it, item_filter: itemRef(item) } as typeof it : it) });
            const chestOf = (config: Config, id: number, change: object): Config => ({ ...config,
                chests: config.chests!.map(it => it.id === id ? { ...it, ...change } as typeof it : it) });
            const removalOff = (config: Config, id: number) => chestOf(config, id, { remove_unfiltered_items: false });
            const removalOn = (config: Config, id: number) => chestOf(config, id, { remove_unfiltered_items: true });
            const rowsCleared = (config: Config, id: number) => chestOf(config, id, { item_filter: [] });
            const two_belt = { id: 2, type: "turbo-transport-belt", lanes: [lane, copper] };
            const idle_belt3 = { ...idle_belt, id: 3 };
            const iron_rows = { type: "infinity-chest", item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] };
            /** The item put on the belt: on its first lane, beside what it carries, or on every lane */
            const onBelt = (config: Config, id: number, item: string, every: boolean): Config => ({ ...config,
                belts: config.belts!.map(it => it.id === id
                    ? { ...it, lanes: it.lanes.map((one, index) => every || index === 0 ? { ...one, ingredient: itemRef(item) } : one) } as typeof it : it) });
            /** Each way to put the item on the belt that a "Put" fix allows */
            const putOn = (id: number, item: string, then: (config: Config) => Config = config => config) => ({
                [`${item} added to Belt ${id}`]: (config: Config) => then(onBelt(config, id, item, false)),
                [`Belt ${id} all ${item}`]: (config: Config) => then(onBelt(config, id, item, true)),
            });
            const route = (inserter: number, belt: number, chest: number, appositive: string) =>
                `Inserter ${inserter} takes from Belt ${belt} and drops into Chest ${chest}${appositive}.`;
            const holds_iron = ", which holds iron plate";
            const unset = ", which has no item set";
            const arm5 = (more: object = {}) => ({ inserters: [{ ...armInto(5, 2, 1), ...more }], belts: [copper_belt] });
            const supply5 = (filters: string) => `Put iron plate on Belt 2 or move Inserter 5 to a belt that carries it, and set the filters of `
                + `Inserter 5 to ${filters} only; or remove Inserter 5.`;
            const supply5Repairs = (whitelist: boolean) => ({
                ...putOn(2, "iron-plate", config => filtersOf(config, [5], ["iron-plate"], whitelist)),
                "Inserter 5 moved to Belt 1": (config: Config) => filtersOf(movedTo(config, 5, 1), [5], ["iron-plate"], whitelist),
                "Inserter 5 removed": (config: Config) => removed(config, 5),
            });
            const shared = (lead: string, filters: string) => `${lead}: set the filters of Inserters 1 and 5 to ${filters} only, `
                + "and move or remove those whose belts do not carry it.";
            const list = (appositive: string) => `Inserters 1 and 5 take from a belt: Inserter 1 takes from Belt 1 and drops into Chest 1${appositive}; `
                + `Inserter 5 takes from Belt 2 and drops into Chest 1${appositive}. ${moves_one}`;
            const remove_text = "A belt pickup can drop into an infinity chest only when the chest keeps the items.";
            const rows_text = "A belt pickup can drop into an infinity chest only when the chest has no filters.";
            const turnOff = (chest: number) => `Turn off "Remove unfiltered items" on Chest ${chest}.`;
            /** Arm 1 of two items into chest 1 of iron plate, beside the arms into chest 4 */
            const mixed = (rest: string) => `Inserters ${rest.includes("Inserter 6") ? "1, 5 and 6" : "1 and 5"} take from a belt: Inserter 1 takes `
                + `from Belt 1 and drops into Chest 1, which holds iron plate; ${rest}.`;
            /** Arm 7 whitelisted to copper plate off empty belt 2, beside idle arm 6 off empty belt 3, into chest 4, an empty infinity chest */
            const noItemBeside = (filters: string[], more: object[] = []): Config => throughChest(steel48, { inserters: [{ ...armInto(7, 2, 4), filters: filters.map(name => itemRef(name)) },
                armInto(6, 3, 4), ...more], belts: [idle_belt, idle_belt3], chests: [{ id: 4, ...empty }] });
            const noItem7 = (named: string) => `Inserter 7 takes from Belt 2 and drops into Chest 4, which gets no item: the filters of Inserter 7 name `
                + `${named}, and Belt 2 carries no item.`;
            const remove7 = "or remove Inserters 6 and 7.";
            const rows: { name: string; build: () => Config; says: string; repairs: Record<string, (config: Config) => Config>; checks?: boolean }[] = [
                { name: "a whitelist of two items into a chest of iron plate",
                    build: () => throughChest(steel48, { filters: [itemRef("iron-plate"), itemRef("copper-plate")] }), says: filter_fix,
                    repairs: { "a whitelist of iron plate": config => filtersOf(config, [1], ["iron-plate"]) } },
                { name: "a blacklist into a chest of iron plate",
                    build: () => offFilterMode(throughChest(steel48, { lanes: two, filters: [itemRef("stone")] }), "blacklist"),
                    says: `${route(1, 1, 1, holds_iron)} ${moves_one} Set the filters of Inserter 1 to a whitelist of iron plate only.`,
                    repairs: { "a whitelist of iron plate": config => filtersOf(config, [1], ["iron-plate"], true) } },
                { name: "an unfiltered arm off a belt of copper plate into a chest of iron plate",
                    build: () => throughChest(steel48, arm5()), says: supply_fix, repairs: supply5Repairs(false) },
                { name: "a whitelist of copper plate off a belt of copper plate into a chest of iron plate",
                    build: () => throughChest(steel48, arm5({ filters: [itemRef("copper-plate")] })), says: supply_fix, repairs: supply5Repairs(false) },
                { name: "a blacklist off a belt of copper plate into a chest of iron plate",
                    build: () => throughChest(steel48, arm5({ filters: [{ name: "stone", quality: "normal" }], filter_mode: "blacklist" })),
                    says: `${route(5, 2, 1, holds_iron)} ${moves_one} ${supply5("a whitelist of iron plate")}`, repairs: supply5Repairs(true) },
                { name: "two wrong arms into two chests of iron plate",
                    build: () => throughChest(steel48, { filters: [itemRef("copper-plate")], inserters: [armInto(5, 2, 4)], belts: [copper_belt],
                        chests: [{ id: 4, ...steel48 }] }),
                    says: `Inserters 1 and 5 take from a belt: Inserter 1 takes from Belt 1 and drops into Chest 1, which holds iron plate; Inserter 5 `
                        + `takes from Belt 2 and drops into Chest 4, which holds iron plate. ${moves_one} Set the filters of Inserter 1 to iron plate only. `
                        + supply5("iron plate"),
                    repairs: Object.fromEntries(Object.entries(supply5Repairs(false))
                        .map(([name, repair]) => [name, (config: Config) => repair(filtersOf(config, [1], ["iron-plate"]))])) },
                { name: "an unfiltered arm off a belt of two items into an infinity chest",
                    build: () => beltFed(empty, { lanes: two, filters: null }),
                    says: `${route(1, 1, 1, ", which gets iron plate and copper plate")} ${moves_one} Set the filters of Inserter 1 to one of iron `
                        + "plate and copper plate.",
                    repairs: { "iron plate": config => filtersOf(config, [1], ["iron-plate"]), "copper plate": config => filtersOf(config, [1], ["copper-plate"]) } },
                { name: "two arms of two items into an infinity chest",
                    build: () => beltFed(empty, arm5()),
                    says: `${list(", which gets iron plate and copper plate")} ${shared("Let one item reach Chest 1", "that item")}`,
                    repairs: {
                        "both iron plate": config => filtersOf(config, [1, 5], ["iron-plate"]),
                        "both copper plate": config => filtersOf(config, [1, 5], ["copper-plate"]),
                        "both iron plate, Inserter 5 moved to Belt 1": config => movedTo(filtersOf(config, [1, 5], ["iron-plate"]), 5, 1),
                        "both iron plate, Inserter 5 removed": config => removed(filtersOf(config, [1, 5], ["iron-plate"]), 5),
                        "both copper plate, Inserter 1 moved to Belt 2": config => movedTo(filtersOf(config, [1, 5], ["copper-plate"]), 1, 2),
                        "both copper plate, Inserter 1 removed": config => removed(filtersOf(config, [1, 5], ["copper-plate"]), 1),
                    } },
                { name: "a blacklist off a belt of two items into an infinity chest",
                    build: () => offFilterMode(beltFed(empty, { lanes: two, filters: [itemRef("stone")] }), "blacklist"),
                    says: `${route(1, 1, 1, ", which gets iron plate and copper plate")} ${moves_one} Set the filters of Inserter 1 to a whitelist of `
                        + "one of iron plate and copper plate.",
                    repairs: { "iron plate": config => filtersOf(config, [1], ["iron-plate"], true),
                        "copper plate": config => filtersOf(config, [1], ["copper-plate"], true) } },
                { name: "a blacklist beside an arm of copper plate into an infinity chest",
                    build: () => offFilterMode(beltFed(empty, { lanes: two, filters: [itemRef("stone")], ...arm5() }), "blacklist"),
                    says: `${list(", which gets iron plate and copper plate")} ${shared("Let one item reach Chest 1", "a whitelist of that item")}`,
                    repairs: {
                        "both iron plate": config => filtersOf(config, [1, 5], ["iron-plate"], true),
                        "both copper plate": config => filtersOf(config, [1, 5], ["copper-plate"], true),
                        "both iron plate, Inserter 5 moved to Belt 1": config => movedTo(filtersOf(config, [1, 5], ["iron-plate"], true), 5, 1),
                        "both iron plate, Inserter 5 removed": config => removed(filtersOf(config, [1, 5], ["iron-plate"], true), 5),
                    } },
                { name: "an arm of iron plate into a chest with no item set",
                    build: () => raw(blank), says: `${route(1, 1, 1, unset)} ${moves_one} Set the item of Chest 1 to iron plate.`,
                    repairs: { "chest of iron plate": config => chestItem(config, "iron-plate") } },
                { name: "a whitelist of copper plate off a belt of iron plate into a chest with no item set",
                    build: () => raw(blank, { filters: [itemRef("copper-plate")] }),
                    says: `${route(1, 1, 1, unset)} ${moves_one} Set the item of Chest 1 to iron plate, and the filters of Inserter 1 to iron plate only.`,
                    repairs: { "chest and filters of iron plate": config => filtersOf(chestItem(config, "iron-plate"), [1], ["iron-plate"]) } },
                { name: "a blacklist off a belt of iron plate into a chest with no item set",
                    build: () => offFilterMode(raw(blank, { filters: [itemRef("stone")] }), "blacklist"),
                    says: `${route(1, 1, 1, unset)} ${moves_one} Set the item of Chest 1 to iron plate, and the filters of Inserter 1 to a whitelist of `
                        + "iron plate only.",
                    repairs: { "chest and whitelist of iron plate": config => filtersOf(chestItem(config, "iron-plate"), [1], ["iron-plate"], true) } },
                { name: "an unfiltered arm off a belt of two items into a chest with no item set",
                    build: () => raw(blank, { lanes: two, filters: null }),
                    says: `${route(1, 1, 1, unset)} ${moves_one} Set the item of Chest 1 to one of iron plate and copper plate, and the filters of `
                        + "Inserter 1 to that item.",
                    repairs: {
                        "iron plate": config => filtersOf(chestItem(config, "iron-plate"), [1], ["iron-plate"]),
                        "copper plate": config => filtersOf(chestItem(config, "copper-plate"), [1], ["copper-plate"]),
                    } },
                { name: "a blacklist off a belt of two items into a chest with no item set",
                    build: () => offFilterMode(raw(blank, { lanes: two, filters: [itemRef("stone")] }), "blacklist"),
                    says: `${route(1, 1, 1, unset)} ${moves_one} Set the item of Chest 1 to one of iron plate and copper plate, and the filters of `
                        + "Inserter 1 to a whitelist of that item.",
                    repairs: { "iron plate": config => filtersOf(chestItem(config, "iron-plate"), [1], ["iron-plate"], true) } },
                { name: "a whitelist of copper plate off an empty belt into a chest with no item set",
                    build: () => offBelt2(raw(blank, { filters: [itemRef("copper-plate")], belts: [idle_belt] })),
                    says: `${route(1, 2, 1, unset)} ${moves_one} Put copper plate on Belt 2, and set the item of Chest 1 to copper plate; or remove Inserter 1.`,
                    repairs: { ...putOn(2, "copper-plate", config => chestItem(config, "copper-plate")), "Inserter 1 removed": config => removed(config, 1) } },
                { name: "a whitelist of copper plate and stone off an empty belt into a chest with no item set",
                    build: () => offBelt2(raw(blank, { filters: [itemRef("copper-plate"), itemRef("stone")], belts: [idle_belt] })),
                    says: `${route(1, 2, 1, unset)} ${moves_one} Put one of copper plate and stone on Belt 2, set the item of Chest 1 to that item, `
                        + "and set the filters of Inserter 1 to that item only; or remove Inserter 1.",
                    repairs: { ...putOn(2, "copper-plate", config => filtersOf(chestItem(config, "copper-plate"), [1], ["copper-plate"])),
                        "Inserter 1 removed": config => removed(config, 1) } },
                { name: "two arms of two items into a chest with no item set",
                    build: () => raw(blank, arm5()),
                    says: `${list(unset)} ${shared("Set the item of Chest 1, and let only that item reach it", "that item")}`,
                    repairs: {
                        "iron plate": config => filtersOf(chestItem(config, "iron-plate"), [1, 5], ["iron-plate"]),
                        "copper plate": config => filtersOf(chestItem(config, "copper-plate"), [1, 5], ["copper-plate"]),
                        "iron plate, Inserter 5 moved to Belt 1": config => movedTo(filtersOf(chestItem(config, "iron-plate"), [1, 5], ["iron-plate"]), 5, 1),
                        "iron plate, Inserter 5 removed": config => removed(filtersOf(chestItem(config, "iron-plate"), [1, 5], ["iron-plate"]), 5),
                    } },
                { name: "a blacklist off a belt of two items beside an arm of copper plate into a chest with no item set",
                    build: () => offFilterMode(raw(blank, { lanes: two, filters: [itemRef("stone")], ...arm5() }), "blacklist"),
                    says: `${list(unset)} ${shared("Set the item of Chest 1, and let only that item reach it", "a whitelist of that item")}`,
                    repairs: {
                        "iron plate": config => filtersOf(chestItem(config, "iron-plate"), [1, 5], ["iron-plate"], true),
                        "copper plate": config => filtersOf(chestItem(config, "copper-plate"), [1, 5], ["copper-plate"], true),
                        "iron plate, Inserter 5 moved to Belt 1": config => movedTo(filtersOf(chestItem(config, "iron-plate"), [1, 5], ["iron-plate"], true), 5, 1),
                        "iron plate, Inserter 5 removed": config => removed(filtersOf(chestItem(config, "iron-plate"), [1, 5], ["iron-plate"], true), 5),
                    } },
                { name: "a whitelist of copper plate and stone off a belt of iron plate into an empty infinity chest",
                    build: () => beltFed(empty, { filters: [itemRef("copper-plate"), itemRef("stone")] }),
                    says: `${route(1, 1, 1, ", which gets no item: the filters of Inserter 1 name copper plate and stone, and Belt 1 carries iron plate")} `
                        + `${moves_one} Set the filters of Inserter 1 to iron plate only.`,
                    repairs: { "iron plate": config => filtersOf(config, [1], ["iron-plate"]) } },
                { name: "a whitelist of stone off a belt of two items into an empty infinity chest",
                    build: () => beltFed(empty, { lanes: two, filters: [itemRef("stone")] }),
                    says: `${route(1, 1, 1, ", which gets no item: the filters of Inserter 1 name stone, and Belt 1 carries iron plate and copper plate")} `
                        + `${moves_one} Set the filters of Inserter 1 to one of iron plate and copper plate.`,
                    repairs: { "iron plate": config => filtersOf(config, [1], ["iron-plate"]), "copper plate": config => filtersOf(config, [1], ["copper-plate"]) } },
                { name: "a whitelist of copper plate off an empty belt into an empty infinity chest",
                    build: () => offBelt2(beltFed(empty, { belts: [idle_belt], filters: [itemRef("copper-plate")] })),
                    says: `${route(1, 2, 1, ", which gets no item: the filters of Inserter 1 name copper plate, and Belt 2 carries no item")} `
                        + `${moves_one} Put copper plate on Belt 2, or remove Inserter 1.`,
                    repairs: { ...putOn(2, "copper-plate"), "Inserter 1 removed": config => removed(config, 1) } },
                { name: "a whitelist of copper plate and stone off an empty belt into an empty infinity chest",
                    build: () => offBelt2(beltFed(empty, { belts: [idle_belt], filters: [itemRef("copper-plate"), itemRef("stone")] })),
                    says: `${route(1, 2, 1, ", which gets no item: the filters of Inserter 1 name copper plate and stone, and Belt 2 carries no item")} `
                        + `${moves_one} Put one of copper plate and stone on Belt 2, and set the filters of Inserter 1 to that item only; or remove Inserter 1.`,
                    repairs: { ...putOn(2, "copper-plate", config => filtersOf(config, [1], ["copper-plate"])), "Inserter 1 removed": config => removed(config, 1) } },
                { name: "two arms whose filters give an empty infinity chest no item",
                    build: () => beltFed(empty, { filters: [itemRef("copper-plate")], ...arm5({ filters: [itemRef("stone")] }) }),
                    says: `${list(", which gets no item")} ${shared("Let one item reach Chest 1", "that item")}`,
                    repairs: {
                        "both iron plate": config => filtersOf(config, [1, 5], ["iron-plate"]),
                        "both copper plate": config => filtersOf(config, [1, 5], ["copper-plate"]),
                        "both iron plate, Inserter 5 moved to Belt 1": config => movedTo(filtersOf(config, [1, 5], ["iron-plate"]), 5, 1),
                        "both iron plate, Inserter 5 removed": config => removed(filtersOf(config, [1, 5], ["iron-plate"]), 5),
                        "both copper plate, Inserter 1 moved to Belt 2": config => movedTo(filtersOf(config, [1, 5], ["copper-plate"]), 1, 2),
                        "both copper plate, Inserter 1 removed": config => removed(filtersOf(config, [1, 5], ["copper-plate"]), 1),
                    } },
                // round 3, finding 1: a blacklist with no filters moves what an arm without filters moves, and its fix is a whitelist
                { name: "an empty blacklist off a belt of iron and copper plate into a chest of iron plate",
                    build: () => offFilterMode(throughChest(steel48, { lanes: two, filters: [] }), "blacklist"),
                    says: `${route(1, 1, 1, holds_iron)} ${moves_one} Set the filters of Inserter 1 to a whitelist of iron plate only.`,
                    repairs: { "a whitelist of iron plate": config => filtersOf(config, [1], ["iron-plate"], true) }, checks: true },
                { name: "an empty blacklist off a belt of two items into an infinity chest",
                    build: () => offFilterMode(beltFed(empty, { lanes: two, filters: [] }), "blacklist"),
                    says: `${route(1, 1, 1, ", which gets iron plate and copper plate")} ${moves_one} Set the filters of Inserter 1 to a whitelist of `
                        + "one of iron plate and copper plate.",
                    repairs: { "iron plate": config => filtersOf(config, [1], ["iron-plate"], true),
                        "copper plate": config => filtersOf(config, [1], ["copper-plate"], true) } },
                { name: "an empty blacklist off a belt of two items beside an arm of copper plate into a chest with no item set",
                    build: () => offFilterMode(raw(blank, { lanes: two, filters: [], ...arm5() }), "blacklist"),
                    says: `${list(unset)} ${shared("Set the item of Chest 1, and let only that item reach it", "a whitelist of that item")}`,
                    repairs: {
                        "iron plate, Inserter 5 moved to Belt 1": config => movedTo(filtersOf(chestItem(config, "iron-plate"), [1, 5], ["iron-plate"], true), 5, 1),
                        "iron plate, Inserter 5 removed": config => removed(filtersOf(chestItem(config, "iron-plate"), [1, 5], ["iron-plate"], true), 5),
                        "copper plate": config => filtersOf(chestItem(config, "copper-plate"), [1, 5], ["copper-plate"], true),
                    } },
                // round 3, finding 2: the text covers every arm into the chest, so its removal path leaves no chest the parse asks removal for
                { name: "a whitelist of copper plate off an empty belt beside an idle arm into an empty infinity chest",
                    build: () => noItemBeside(["copper-plate"]),
                    says: `${noItem7("copper plate")} ${moves_one} Put copper plate on Belt 2, ${remove7}`,
                    repairs: { ...putOn(2, "copper-plate"), "Inserters 6 and 7 removed": config => removed(removed(config, 7), 6) }, checks: true },
                { name: "a whitelist of copper plate and stone off an empty belt beside an idle arm into an empty infinity chest",
                    build: () => noItemBeside(["copper-plate", "stone"]),
                    says: `${noItem7("copper plate and stone")} ${moves_one} Put one of copper plate and stone on Belt 2, and set the filters of Inserter 7 `
                        + `to that item only; ${remove7}`,
                    repairs: { ...putOn(2, "copper-plate", config => filtersOf(config, [7], ["copper-plate"])),
                        "Inserters 6 and 7 removed": config => removed(removed(config, 7), 6) }, checks: true },
                { name: "a whitelist of copper plate off an empty belt beside an idle arm and a machine's output into an empty infinity chest that feeds nothing",
                    build: () => withArm(noItemBeside(["copper-plate"]), 4, () => ({ sink: { type: "chest", id: 4 } })),
                    says: `${noItem7("copper plate")} ${moves_one} Put copper plate on Belt 2, or remove Inserters 6 and 7, and turn on "Remove unfiltered `
                        + 'items" on Chest 4.',
                    repairs: { "Inserters 6 and 7 removed, removal on": config => removalOn(removed(removed(config, 7), 6), 4) },
                    checks: true },
                { name: "a whitelist of copper plate off an empty belt beside a machine's output into an empty infinity chest",
                    build: () => withArm(offBelt2(beltFed(empty, { belts: [idle_belt], filters: [itemRef("copper-plate")] })), 4, () => ({ sink: { type: "chest", id: 1 } })),
                    says: `${route(1, 2, 1, ", which gets no item: the filters of Inserter 1 name copper plate, and Belt 2 carries no item")} ${moves_one} `
                        + 'Put copper plate on Belt 2, or remove Inserter 1 and turn on "Remove unfiltered items" on Chest 1.',
                    repairs: { ...putOn(2, "copper-plate"), "Inserter 1 removed, removal on": config => removalOn(removed(config, 1), 1) } },
                { name: "a whitelist of copper plate off an empty belt beside an idle arm and a machine's output into an empty infinity chest",
                    build: () => withArm(offBelt2(beltFed(empty, { belts: [idle_belt, idle_belt3], filters: [itemRef("copper-plate")], inserters: [armInto(6, 3, 1)] })),
                        4, () => ({ sink: { type: "chest", id: 1 } })),
                    says: `${route(1, 2, 1, ", which gets no item: the filters of Inserter 1 name copper plate, and Belt 2 carries no item")} ${moves_one} `
                        + 'Put copper plate on Belt 2, or remove Inserters 1 and 6, and turn on "Remove unfiltered items" on Chest 1.',
                    repairs: { ...putOn(2, "copper-plate"), "Inserters 1 and 6 removed, removal on": config => removalOn(removed(removed(config, 1), 6), 1) } },
                { name: "two arms whose filters give an empty infinity chest no item, beside an idle arm",
                    build: () => beltFed(empty, { filters: [itemRef("copper-plate")], inserters: [{ ...armInto(5, 2, 1), filters: [itemRef("stone")] }, armInto(6, 3, 1)],
                        belts: [copper_belt, idle_belt3] }),
                    says: `${list(", which gets no item")} ${shared("Let one item reach Chest 1", "that item")}`,
                    repairs: {
                        "both iron plate, Inserter 5 moved to Belt 1": config => movedTo(filtersOf(config, [1, 5], ["iron-plate"]), 5, 1),
                        "both iron plate, Inserter 5 removed": config => removed(filtersOf(config, [1, 5], ["iron-plate"]), 5),
                        "both copper plate, Inserter 1 moved to Belt 2": config => movedTo(filtersOf(config, [1, 5], ["copper-plate"]), 1, 2),
                        "both copper plate, Inserter 1 removed": config => removed(filtersOf(config, [1, 5], ["copper-plate"]), 1),
                    } },
                // round 3, finding 3: the chest is judged as the text leaves it, so an arm of two items gets its filter fix in the same message
                { name: "an arm of two items beside an arm off its own belt of two items into an infinity chest that removes",
                    build: () => throughChest(steel48, { filters: [itemRef("iron-plate"), itemRef("copper-plate")], inserters: [armInto(5, 2, 4)], belts: [two_belt],
                        chests: [{ id: 4, ...removes }] }),
                    says: `${mixed("Inserter 5 takes from Belt 2 and drops into Chest 4, an infinity chest that removes unfiltered items")} ${remove_text} `
                        + `A belt pickup into a chest moves one item. This build cannot be clocked. ${turnOff(4)} Set the filters of Inserter 1 to iron `
                        + "plate only. Set the filters of Inserter 5 to one of iron plate and copper plate.",
                    repairs: {
                        "iron plate": config => filtersOf(removalOff(config, 4), [1, 5], ["iron-plate"]),
                        "copper plate at Inserter 5": config => filtersOf(filtersOf(removalOff(config, 4), [1], ["iron-plate"]), [5], ["copper-plate"]),
                    }, checks: true },
                { name: "an arm of two items beside an arm of two items into an infinity chest with filters",
                    build: () => throughChest(steel48, { filters: [itemRef("iron-plate"), itemRef("copper-plate")], inserters: [armInto(5, 2, 4)], belts: [two_belt],
                        chests: [{ id: 4, ...iron_rows }] }),
                    says: `${mixed("Inserter 5 takes from Belt 2 and drops into Chest 4, an infinity chest with filters")} ${rows_text} `
                        + "A belt pickup into a chest moves one item. This build cannot be clocked. Clear the filters of Chest 4. Set the filters of "
                        + "Inserter 1 to iron plate only. Set the filters of Inserter 5 to one of iron plate and copper plate.",
                    repairs: {
                        "iron plate": config => filtersOf(rowsCleared(config, 4), [1, 5], ["iron-plate"]),
                        "copper plate at Inserter 5": config => filtersOf(filtersOf(rowsCleared(config, 4), [1], ["iron-plate"]), [5], ["copper-plate"]),
                    }, checks: true },
                { name: "an arm of two items beside two arms of one item each into an infinity chest with filters",
                    build: () => throughChest(steel48, { filters: [itemRef("iron-plate"), itemRef("copper-plate")], inserters: [armInto(5, 1, 4), armInto(6, 2, 4)],
                        belts: [copper_belt], chests: [{ id: 4, ...iron_rows }] }),
                    says: `${mixed("Inserter 5 takes from Belt 1 and drops into Chest 4, an infinity chest with filters; Inserter 6 takes from Belt 2 and "
                        + "drops into Chest 4, an infinity chest with filters")} ${rows_text} A belt pickup into a chest moves one item. This build cannot be `
                        + "clocked. Clear the filters of Chest 4. Set the filters of Inserter 1 to iron plate only. Let one item reach Chest 4: set the "
                        + "filters of Inserters 5 and 6 to that item only, and move or remove those whose belts do not carry it.",
                    repairs: {
                        "iron plate, Inserter 6 moved to Belt 1": config => movedTo(filtersOf(filtersOf(rowsCleared(config, 4), [1], ["iron-plate"]), [5, 6], ["iron-plate"]), 6, 1),
                        "iron plate, Inserter 6 removed": config => removed(filtersOf(filtersOf(rowsCleared(config, 4), [1], ["iron-plate"]), [5, 6], ["iron-plate"]), 6),
                        "copper plate, Inserter 5 moved to Belt 2": config => movedTo(filtersOf(filtersOf(rowsCleared(config, 4), [1], ["iron-plate"]), [5, 6], ["copper-plate"]), 5, 2),
                        "copper plate, Inserter 5 removed": config => removed(filtersOf(filtersOf(rowsCleared(config, 4), [1], ["iron-plate"]), [5, 6], ["copper-plate"]), 5),
                    }, checks: true },
                { name: "an unfiltered arm off a belt of two items into an infinity chest that removes",
                    build: () => throughChest(removes, { lanes: two, filters: null }),
                    says: `${route(1, 1, 1, ", an infinity chest that removes unfiltered items")} ${remove_text} A belt pickup into a chest moves one item. `
                        + `This build cannot be clocked. ${turnOff(1)} Set the filters of Inserter 1 to iron plate only.`,
                    // the machine takes iron plate from the chest (review round 4, finding 2): copper plate would leave it unfed
                    repairs: { "iron plate": config => filtersOf(removalOff(config, 1), [1], ["iron-plate"]) }, checks: true },
                { name: "an unfiltered arm off a belt of two items into an infinity chest with filters",
                    build: () => beltFed(iron_rows, { lanes: two, filters: null }),
                    says: `${route(1, 1, 1, ", an infinity chest with filters")} ${rows_text} A belt pickup into a chest moves one item. This build cannot be `
                        + "clocked. Clear the filters of Chest 1. Set the filters of Inserter 1 to iron plate only.",
                    repairs: { "iron plate": config => filtersOf(rowsCleared(config, 1), [1], ["iron-plate"]) }, checks: true },
                { name: "an arm into an infinity chest that removes unfiltered items and has filters",
                    build: () => throughChest({ ...removes, item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 10 }] }),
                    says: `${route(1, 1, 1, ", an infinity chest that removes unfiltered items and has filters")} ${remove_text} ${rows_text} This build `
                        + `cannot be clocked. ${turnOff(1)} Clear the filters of Chest 1.`,
                    repairs: { "removal off, filters cleared": config => rowsCleared(removalOff(config, 1), 1) }, checks: true },
            ];

            it.each(rows)("$name", ({ build, says, repairs, checks }) => {
                const config = build();
                expect(beltPickupSinkRefusal(config)?.message).toBe(says);
                for (const [repair, apply] of Object.entries(repairs)) {
                    const repaired = apply(config);
                    expectNoScopeRefusal(repaired, repair);
                    const parsed = ConfigSchema.safeParse(repaired);
                    const chest_problems = parsed.success ? [] : parsed.error.issues.filter(issue => issue.path[0] === "chests");
                    // Removing an idle arm can leave the editable chest's item unset. The strict config still requires it.
                    const chest = repaired.chests?.find(chest => chest.id === 1);
                    const unset = chest?.type === "buffer-chest" && chest.item_filter === null;
                    expect(chest_problems.map(issue => [issue.path, issue.code]), repair)
                        .toEqual(unset ? [[["chests", 0, "item_filter"], "invalid_type"]] : []);
                    // Check passes where the build feeds its machine whatever the repair
                    if (checks) expect(() => validateConfig(ConfigSchema.parse(repaired)), repair).not.toThrow();
                }
            });

            it("names an unfiltered arm on the same belt in a second step, with a text of its own that clears it", () => {
                const config = throughChest(steel48, { inserters: [armInto(5, 2, 1), armInto(6, 2, 5)], belts: [copper_belt],
                    chests: [{ id: 5, ...steel48, item_filter: itemRef("copper-plate") }] });
                expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [5], message: supply_fix });
                const step = filtersOf(onBelt(config, 2, "iron-plate", false), [5], ["iron-plate"]);
                expect(beltPickupSinkRefusal(step)).toMatchObject({ inserter_ids: [6], message: "Inserter 6 takes from Belt 2 and drops into Chest 5, "
                    + `which holds copper plate. ${moves_one} Set the filters of Inserter 6 to copper plate only.` });
                const repaired = filtersOf(step, [6], ["copper-plate"]);
                expectNoScopeRefusal(repaired);
            });

            it("names an arm that moved nothing into a chest that removes in a second step, with a text of its own that clears it", () => {
                const config = throughChest(steel48, { inserters: [armInto(5, 1, 4), { ...armInto(8, 1, 4), filters: [itemRef("copper-plate")] }],
                    chests: [{ id: 4, ...removes }] });
                expect(beltPickupSinkRefusal(config)).toMatchObject({ inserter_ids: [5], message: textA(5, 4) });
                const step = removalOff(config, 4);
                expect(beltPickupSinkRefusal(step)).toMatchObject({ inserter_ids: [8], message: "Inserter 8 takes from Belt 1 and drops into "
                    + `Chest 4, which holds iron plate. ${moves_one} Set the filters of Inserter 8 to iron plate only.` });
                const repaired = filtersOf(step, [8], ["iron-plate"]);
                expectNoScopeRefusal(repaired);
            });

            it("leaves the coverage refusal of a machine's output into the chest once copper plate is put on the belt", () => {
                // a belt pickup beside a machine's output into one chest: the coverage check refuses the machine's output, as before
                const put = onBelt(withArm(noItemBeside(["copper-plate"]), 4, () => ({ sink: { type: "chest", id: 4 } })), 2, "copper-plate", true);
                expect(beltPickupSinkRefusal(put)).toBeNull();
                expect(() => validateConfig(ConfigSchema.parse(put))).toThrow(/missing output inserter for 'electronic-circuit'/);
            });

            /** Each repair applied: no refusal, nothing for the panel's coverage, and Check passes */
            const clears = (config: Config, repairs: Record<string, (config: Config) => Config>) => {
                for (const [repair, apply] of Object.entries(repairs)) {
                    const repaired = ConfigSchema.parse(apply(config));
                    expectNoScopeRefusal(repaired, repair);
                    expect(validateInserterCoverage(repaired), repair).toEqual([]);
                    expect(() => validateConfig(repaired), repair).not.toThrow();
                }
            };
            const move_or_remove5 = "Move Inserter 5 to a belt that carries iron plate, and set the filters of Inserter 5 to iron plate only; or "
                + "remove Inserter 5.";

            describe("a supply fix beside another named arm on the same belt (review round 4, finding 1)", () => {
                // Inserter 5 off the copper belt into Chest 4 of iron plate; Inserter 6 off the same belt into Chest 5
                const sharedBelt = (chest5: object) => raw(steel48, { inserters: [armInto(5, 2, 4), armInto(6, 2, 5)], belts: [copper_belt],
                    chests: [{ id: 4, ...steel48 }, { id: 5, ...chest5 }] });
                const removes_says = "Inserters 5 and 6 take from a belt: Inserter 5 takes from Belt 2 and drops into Chest 4, which holds iron plate; "
                    + "Inserter 6 takes from Belt 2 and drops into Chest 5, an infinity chest that removes unfiltered items. "
                    + `${remove_text} A belt pickup into a chest moves one item. This build cannot be clocked. ${turnOff(5)} ${move_or_remove5}`;
                const unset_says = "Inserters 5 and 6 take from a belt: Inserter 5 takes from Belt 2 and drops into Chest 4, which holds iron plate; "
                    + `Inserter 6 takes from Belt 2 and drops into Chest 5, which has no item set. ${moves_one} ${move_or_remove5} Set the item of `
                    + "Chest 5 to copper plate.";
                const moved = (config: Config) => filtersOf(movedTo(config, 5, 1), [5], ["iron-plate"]);

                it("does not offer iron plate on the belt of an arm into a chest that removes, whose fix keeps it unfiltered", () => {
                    refusedWith(sharedBelt(removes), removes_says, [5, 6]);
                    expect(() => validateConfig(sharedBelt(removes))).toThrow(removes_says);
                });

                it("clears Check and the panel on the move and the removal path, with removal turned off", () => {
                    clears(sharedBelt(removes), { "Inserter 5 moved to Belt 1": config => moved(removalOff(config, 5)),
                        "Inserter 5 removed": config => removed(removalOff(config, 5), 5) });
                });

                it("does not offer iron plate on the belt of an arm into a chest with no item set, whose fix keeps it unfiltered", () => {
                    refusedWith(sharedBelt(blank), unset_says, [5, 6]);
                });

                it("clears Check and the panel on the move and the removal path, with the chest's item set", () => {
                    const copperChest = (config: Config) => chestOf(config, 5, { item_filter: itemRef("copper-plate") });
                    clears(sharedBelt(blank), { "Inserter 5 moved to Belt 1": config => moved(copperChest(config)),
                        "Inserter 5 removed": config => removed(copperChest(config), 5) });
                });

                it("does not offer iron plate on the belt of an arm refused for its sink, whose fix keeps its filters", () => {
                    refusedWith(sharedBelt({ type: "car" }), "Inserters 5 and 6 take from a belt: Inserter 5 takes from Belt 2 and drops into Chest 4, "
                        + "which holds iron plate; Inserter 6 takes from Belt 2 and drops into Car 5. A belt pickup can drop into a machine or into a "
                        + "plain chest. A belt pickup into a chest moves one item. This build cannot be clocked. Make Inserter 6 drop into a machine or "
                        + `into a plain chest. ${move_or_remove5}`, [5, 6]);
                });

                it("still offers iron plate on the belt beside an arm into a chest of copper plate, whose fix sets its filters", () => {
                    // Inserter 6 named beside Inserter 5 by a whitelist of two: its own fix sets its filters, so the put stays
                    const named = filtersOf(sharedBelt({ ...steel48, item_filter: itemRef("copper-plate") }), [6], ["copper-plate", "iron-plate"]);
                    expect(beltPickupSinkRefusal(named)?.message).toContain("Put iron plate on Belt 2 or move Inserter 5 to a belt that carries it");
                });
            });

            describe("a follow-on filter fix names the item the chest's consumers need (review round 4, finding 2)", () => {
                const gearLane = (name: string) => ({ ingredient: itemRef(name), stack_size: 4, lane_end: { kind: "dead_end" } });
                /** Chest 1 fed unfiltered from a belt of iron and copper plate, feeding iron plate to a gear assembler */
                const gears = (chest: object): Config => ConfigSchema.parse({
                    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
                    machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
                    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [gearLane("iron-plate"), gearLane("copper-plate")] }],
                    chests: [{ id: 1, type: "infinity-chest", ...chest }, { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
                    inserters: [armInto(1, 1, 1),
                        { id: 2, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "stack-inserter", quality: "legendary", stack_size: 16 },
                        { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "stack-inserter", quality: "legendary",
                            stack_size: 16, filters: [{ name: "iron-gear-wheel", quality: "normal" }] }],
                });
                const fixed = (config: Config) => filtersOf(rowsCleared(removalOff(config, 1), 1), [1], ["iron-plate"]);

                it.each([
                    { name: "removes", chest: { item_filter: [], remove_unfiltered_items: true }, appositive: ", an infinity chest that removes unfiltered items",
                        rule: remove_text, fix: turnOff(1) },
                    { name: "has filters", chest: { item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 192 }], remove_unfiltered_items: false },
                        appositive: ", an infinity chest with filters", rule: rows_text, fix: "Clear the filters of Chest 1." },
                ])("names iron plate only when the chest $name", ({ chest, appositive, rule, fix }) => {
                    const says = `${route(1, 1, 1, appositive)} ${rule} A belt pickup into a chest moves one item. This build cannot be clocked. ${fix} `
                        + "Set the filters of Inserter 1 to iron plate only.";
                    refusedWith(gears(chest), says, [1]);
                    clears(gears(chest), { "the chest fixed, iron plate": fixed });
                });

                it("names iron plate in the one fix of a chest that removes, which arms off two belts reach", () => {
                    const config = ConfigSchema.parse({ ...gears({ item_filter: [], remove_unfiltered_items: true }),
                        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [gearLane("iron-plate"), gearLane("iron-plate")] }, copper_belt],
                        inserters: [...gears({}).inserters, armInto(5, 2, 1)] });
                    const says = "Inserters 1 and 5 take from a belt and drop into something a belt pickup cannot drop into: Inserter 1 takes from Belt 1 "
                        + "and drops into Chest 1, an infinity chest that removes "
                        + "unfiltered items; Inserter 5 takes from Belt 2 and drops into Chest 1, an infinity chest that removes unfiltered items. "
                        + `${remove_text} A belt pickup into a chest moves one item. This build cannot be clocked. ${turnOff(1)} Let only iron plate reach `
                        + "Chest 1: set the filters of Inserters 1 and 5 to iron plate only, and move or remove those whose belts do not carry it.";
                    refusedWith(config, says, [1, 5]);
                    const ironOnly = (built: Config) => filtersOf(removalOff(built, 1), [1, 5], ["iron-plate"]);
                    clears(config, { "Inserter 5 moved to Belt 1": built => movedTo(ironOnly(built), 5, 1),
                        "Inserter 5 removed": built => removed(ironOnly(built), 5) });
                });
            });

            it("asks for removal in the parse when the base text's removal is followed beside an idle arm", () => {
                const parsed = ConfigSchema.safeParse(removed(noItemBeside(["copper-plate"]), 7));
                expect(parsed.success ? [] : parsed.error.issues.map(issue => issue.message))
                    .toEqual(["Chest 4: enable Remove unfiltered items to use an empty infinity chest as an output, or configure a filter."]);
            });

            it.each([
                { name: "a whitelist of copper plate and stone kept, once copper plate is on the empty belt",
                    left: () => onBelt(offBelt2(beltFed(empty, { belts: [idle_belt], filters: [itemRef("copper-plate"), itemRef("stone")] })), 2, "copper-plate", true) },
                { name: "an unfiltered arm kept, once iron plate is added beside copper plate",
                    left: () => onBelt(throughChest(steel48, arm5()), 2, "iron-plate", false) },
                { name: "a whitelist of copper plate kept, once its arm is moved to a belt of iron plate",
                    left: () => movedTo(throughChest(steel48, arm5({ filters: [itemRef("copper-plate")] })), 5, 1) },
                { name: "a blacklist kept as a blacklist of the chest's item",
                    left: () => offFilterMode(filtersOf(chestItem(raw(blank, { lanes: two, filters: [itemRef("stone")] }), "iron-plate"), [1], ["iron-plate"]),
                        "blacklist") },
                { name: "an empty blacklist given filters of the chest's item, its mode kept",
                    left: () => filtersOf(offFilterMode(throughChest(steel48, { lanes: two, filters: [] }), "blacklist"), [1], ["iron-plate"]) },
                { name: "Inserter 5 off its own belt of two items, once removal is off on Chest 4 and Inserter 1 is filtered",
                    left: () => filtersOf(removalOff(throughChest(steel48, { filters: [itemRef("iron-plate"), itemRef("copper-plate")], inserters: [armInto(5, 2, 4)],
                        belts: [two_belt], chests: [{ id: 4, ...removes }] }), 4), [1], ["iron-plate"]) },
                { name: "Inserter 5 off its own belt of two items, once the filters of Chest 4 are cleared and Inserter 1 is filtered",
                    left: () => filtersOf(rowsCleared(throughChest(steel48, { filters: [itemRef("iron-plate"), itemRef("copper-plate")], inserters: [armInto(5, 2, 4)],
                        belts: [two_belt], chests: [{ id: 4, ...iron_rows }] }), 4), [1], ["iron-plate"]) },
                { name: "a chest that removes and has filters, once removal is off",
                    left: () => removalOff(throughChest({ ...removes, item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 10 }] }), 1) },
                { name: "a chest with no item set, once the empty belt carries the arm's item",
                    left: () => onBelt(offBelt2(raw(blank, { filters: [itemRef("copper-plate")], belts: [idle_belt] })), 2, "copper-plate", true) },
            ])("keeps the refusal for half a repair: $name", ({ left }) => {
                expect(beltPickupSinkRefusal(left())).not.toBeNull();
            });
        });

        it("leaves an empty blacklist off a belt of the chest's item alone", () => {
            expectNoScopeRefusal(offFilterMode(throughChest(steel48, { filters: [] }), "blacklist"));
        });

        it("leaves a whitelist of the chest's item on a belt of two items alone", () => {
            expectNoScopeRefusal(throughChest(steel48, { lanes: [lane, copper], filters: [itemRef("iron-plate")] }));
        });

        it("leaves the belt-fed chest sample alone", async () => {
            const sample = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_BELT_CHEST);
            expect(beltPickupSinkRefusal(sample)).toBeNull();
        });

        it.each([
            { name: "no filters on a belt of iron and copper plate", extra: { lanes: [lane, copper], filters: null } as Extra, ids: [1] },
            { name: "a second arm with no filters off a belt of copper plate", extra: { inserters: [armInto(5, 2, 1)], belts: [copper_belt] } as Extra, ids: [5] },
        ])("stops before any simulation a build that was clocked: $name", ({ extra, ids }) => {
            expectRefusedAcrossPipeline(throughChest(steel48, extra), { inserter_ids: ids, message: ids[0] === 1 ? filter_fix : supply_fix });
        });
    });

    describe("keeps a belt onto a belt refused", () => {
        const belt = (id: number) => ({ id, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] });
        const ontoBelt = (id: number, from: number, to: number) => ({ id, source: { type: "belt", id: from }, sink: { type: "belt", id: to }, stack_size: 16 });
        const steel = steel48;

        it("one inserter", () => {
            const config = throughChest(steel, { belts: [belt(2), belt(3)], inserters: [ontoBelt(5, 2, 3)] });
            expect(beltPickupSinkRefusal(config)).toMatchObject({
                inserter_ids: [5],
                message: "Inserter 5 takes from Belt 2 and drops onto Belt 3. Taking from a belt onto a belt is not supported, so this "
                    + "build cannot be clocked. Make that inserter drop into a machine or into a plain chest.",
            });
            expect(() => validateConfig(config)).toThrow(BeltPickupSinkError);
        });

        it("two inserters", () => {
            const config = throughChest(steel, { belts: [belt(2), belt(3), belt(5)], inserters: [ontoBelt(5, 2, 3), ontoBelt(6, 3, 5)] });
            expect(beltPickupSinkRefusal(config)?.message).toBe("Inserters 5 and 6 take from a belt and drop onto a belt: "
                + "Inserter 5 takes from Belt 2 and drops onto Belt 3; Inserter 6 takes from Belt 3 and drops onto Belt 5. "
                + "Taking from a belt onto a belt is not supported, so this build cannot be clocked. "
                + "Make each of them drop into a machine or into a plain chest.");
        });

        it("with a chest a belt pickup cannot drop into", () => {
            const config = throughChest(steel, {
                belts: [belt(2), belt(3)],
                inserters: [ontoBelt(5, 2, 3), { id: 6, source: { type: "belt", id: 3 }, sink: { type: "chest", id: 4 }, stack_size: 16 }],
                chests: [{ id: 4, type: "buffer-chest", storage_size: 16, item_filter: { name: "iron-plate", quality: "normal" }, prototype: "linked-chest" }],
            });
            expect(beltPickupSinkRefusal(config)?.message).toBe("Inserters 5 and 6 take from a belt and drop into something a belt "
                + "pickup cannot drop into: Inserter 5 takes from Belt 2 and drops onto Belt 3; Inserter 6 takes from Belt 3 and drops "
                + "into Chest 4. A belt pickup can drop into a machine or into a plain chest, and nowhere else, so this "
                + "build cannot be clocked. Make each of them drop into a machine or into a plain chest.");
        });
    });
});

describe("a belt pickup into rocket cargo", () => {
    const silo = (quality: "normal" | "uncommon" | "rare", items: ItemRef[], filters?: ItemRef[], pickup_layout = "side-straight") => ConfigSchema.parse({
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [...items.map(item => lane(item.name, 4, "dead_end", item.quality)), ...(items.length < 2 ? [lane("", 4, null)] : [])] }],
        chests: [{ id: 3, type: "rocket-silo", recipe_quality: quality }],
        inserters: [{ id: 7, source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout },
            sink: { type: "chest", id: 3 }, filters, prototype: "stack-inserter", quality: "legendary", stack_size: 16 }],
    });

    it.each([
        { quality: "normal" as const, items: [itemRef("iron-plate")] },
        { quality: "rare" as const, items: [itemRef("rocket-fuel")] },
        { quality: "normal" as const, items: [itemRef("iron-plate"), itemRef("rocket-fuel")], filters: [itemRef("iron-plate")] },
        { quality: "normal" as const, items: [itemRef("rocket-fuel")], filters: [itemRef("iron-plate")] },
    ])("accepts cargo or an idle arm with $items and $quality recipe", ({ quality, items, filters }) => {
        expect(insertersScopeProblem(silo(quality, items, filters))).toBeNull();
    });

    it.each(["rocket-fuel", "low-density-structure", "processing-unit"])("names the arm carrying matched %s", item => {
        const config = silo("normal", [itemRef("iron-plate"), itemRef(item)]);
        expect(beltPickupSinkRefusal(config)).toMatchObject({
            inserter_ids: [7], inserters: [expect.objectContaining({ reason: "silo-recipe" })],
            message: expect.stringContaining("This inserter feeds the rocket silo's recipe. Only cargo loading from a belt is clocked."),
        });
        expect(insertersScopeProblem(silo("rare", [itemRef(item)]))).toBeNull();
    });

    it.each([
        { second: "iron-plate", filters: [itemRef("iron-plate")] },
        { second: "rocket-fuel", filters: [itemRef("iron-plate"), itemRef("rocket-fuel")] },
        { second: "rocket-fuel", filters: [itemRef("iron-plate")] },
    ])("refuses cargo on both lanes with $second on the second lane and whitelist $filters", ({ second, filters }) => {
        expect(beltPickupSinkRefusal(silo("rare", [itemRef("iron-plate"), itemRef(second)], filters))).toMatchObject({
            inserter_ids: [7], inserters: [expect.objectContaining({ reason: "silo-cargo-unproven" })],
            message: expect.stringContaining("This belt pickup into rocket cargo is not supported."),
        });
    });

    it("keeps an unrecorded cargo approach separate from a recipe feed", () => {
        expect(beltPickupSinkRefusal(silo("normal", [itemRef("iron-plate")], undefined, "bend-right-upstream"))).toMatchObject({
            inserter_ids: [7], inserters: [expect.objectContaining({ reason: "silo-cargo-unproven" })],
        });
    });

    it("admits recorded uncommon rocket cargo and keeps its item key", () => {
        const config = silo("normal", [itemRef("iron-plate", "uncommon")], [itemRef("iron-plate", "uncommon")]);
        expect(beltPickupItemsOf(config, config.inserters[0])).toEqual([{ name: "iron-plate", quality: "uncommon" }]);
        expect(insertersScopeProblem(config)).toBeNull();
        expect(toPlannerFacts(config).edges).toMatchObject([{ item: { name: "iron-plate", quality: "uncommon" }, lands_in: "storage", hand: { by_item: 16 } }]);
    });

    it("refuses an uncommon belt item that matches the silo recipe", () => {
        const config = silo("uncommon", [itemRef("low-density-structure", "uncommon")]);
        expect(beltPickupSinkRefusal(config)).toMatchObject({
            inserter_ids: [7], inserters: [expect.objectContaining({ reason: "silo-recipe" })],
            message: expect.stringContaining("This inserter feeds the rocket silo's recipe. Only cargo loading from a belt is clocked."),
        });
    });

    it("refuses uncommon cargo on an unrecorded approach", () => {
        const config = silo("normal", [itemRef("iron-plate", "uncommon")], [itemRef("iron-plate", "uncommon")], "bend-right-upstream");
        expect(beltPickupSinkRefusal(config)).toMatchObject({
            inserters: [expect.objectContaining({ reason: "silo-cargo-unproven" })],
        });
    });

    it("leaves the cargo arm idle when its normal filter cannot take the uncommon plate", () => {
        const config = silo("normal", [itemRef("iron-plate", "uncommon")], [itemRef("iron-plate")]);
        expect(beltPickupItemsOf(config, config.inserters[0])).toEqual([]);
        expect(insertersScopeProblem(config)).toBeNull();
    });

    const plateOnly = () => silo("normal", [itemRef("iron-plate")], [itemRef("rocket-fuel"), itemRef("iron-plate")]);
    it("infers only the reachable items that enter cargo", () => {
        expect(itemsPutInto(plateOnly(), 3, { machineOutputs: () => [], beltItems: () => [{ name: "iron-plate", quality: "normal" }] })).toEqual([{ name: "iron-plate", quality: "normal" }]);
    });

    it("plans only the plate edge and its hand", () => {
        const facts = toPlannerFacts(plateOnly());
        expect(facts.edges).toMatchObject([{ entity: "inserter:7", item: { name: "iron-plate", quality: "normal" }, to: "chest:3",
            lands_in: "storage", hand: { by_item: 16 } }]);
        expect(facts.capacity_groups).toMatchObject([{ edges: [{ item: { name: "iron-plate", quality: "normal" }, hand: 16 }] }]);
    });

    it("builds silo and inserter entities with only the carried plate", () => {
        let registry;
        expect(() => { registry = createEntityRegistryFromConfig(plateOnly()); }).not.toThrow();
        expect(registry!.getEntityById(EntityId.forInserter(7))).toMatchObject({
            filtered_items: new ItemSet([itemRef("iron-plate")]), hand_sizes: new ItemMap([[itemRef("iron-plate"), 16]]),
        });
        expect(registry!.getEntityById(EntityId.forChest(3))).toMatchObject({ items_put_in: [itemRef("iron-plate")] });
    });
});

describe("inserters loading a rocket silo from a machine or chest", () => {
    const gear = (qualified: boolean, from_chest: boolean) => {
        const plate = itemRef("iron-plate", qualified ? "uncommon" : "normal");
        const item = itemRef("iron-gear-wheel", qualified ? "uncommon" : "normal");
        return ConfigSchema.parse({
            setpoint: { item, items_per_second: 0.05, copies: 1 },
            belts: [],
            machines: [{ ...base().machines[0], recipe: { name: "iron-gear-wheel", quality: qualified ? "uncommon" : "normal" } }],
            chests: [
                { id: 1, type: "infinity-chest", item_filter: [{ item_name: plate, request_count: 100 }] },
                { id: 2, type: "rocket-silo" },
                ...(from_chest ? [{ id: 3, type: "buffer-chest", item_filter: item, storage_size: 1 }] : []),
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", stack_size: 1 },
                { id: 2, source: from_chest ? { type: "chest", id: 3 } : { type: "machine", id: 1 },
                    sink: { type: "chest", id: 2 }, prototype: "fast-inserter", stack_size: 1 },
                ...(from_chest ? [{ id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 },
                    prototype: "fast-inserter", stack_size: 1 }] : []),
            ],
        });
    };

    it.each([false, true])("clocks uncommon gear cargo like normal gear (from chest: %s)", from_chest => {
        // the selected clock alone: the alternatives of the chest-fed build take minutes on CI
        const normal = generateClockForConfig(gear(false, from_chest), { logger: quiet });
        const uncommon = generateClockForConfig(gear(true, from_chest), { logger: quiet });
        expect(normal.stability_check.expected_output_items).toBeGreaterThan(0);
        expect(uncommon.stability_check.expected_output_items).toBe(normal.stability_check.expected_output_items);
        expect(toPlannerFacts(gear(true, from_chest)).edges).toContainEqual(expect.objectContaining({
            entity: "inserter:2", item: { name: "iron-gear-wheel", quality: "uncommon" }, lands_in: "storage",
        }));
    });

    it.each(["normal", "uncommon"] as const)("refuses %s low density structure in the silo recipe's input slots", quality => {
        const qualified = quality === "uncommon";
        const item = itemRef("low-density-structure", quality);
        const inputs = ["copper-plate", "steel-plate", "plastic-bar"].map(name => itemRef(name, quality));
        const gears = gear(qualified, false);
        const config = ConfigSchema.parse({
            ...gears,
            setpoint: { item, items_per_second: 0.05, copies: 1 },
            machines: [{ ...gears.machines[0], recipe: { name: "low-density-structure", quality } }],
            chests: [
                { id: 1, type: "infinity-chest", item_filter: inputs.map(item_name => ({ item_name, request_count: 100 })) },
                { id: 2, type: "rocket-silo", recipe_quality: quality },
            ],
            inserters: [
                ...inputs.map((name, index) => ({ id: index + 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 },
                    prototype: "fast-inserter", stack_size: 1, filters: [name] })),
                { id: 4, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter", stack_size: 1 },
            ],
        });
        expect(() => generateQuietClockAlternatives(config)).toThrow(`Rocket silo 2: Item "Low density structure" (${quality} quality) into a rocket silo's input slots (not ported)`);
    });
});

describe("the schema for a recycler placing results into a silo", () => {
    const recycler = (silo_quality: "normal" | "uncommon") => ConfigSchema.safeParse({
        setpoint: { item: { name: "scrap", quality: "uncommon" }, items_per_second: 0.1, copies: 1, counts: "destroyed" },
        belts: [],
        machines: [{ id: 1, recipe: { name: "scrap-recycling", quality: "uncommon" }, prototype: "recycler", crafting_speed: 1, productivity: 0,
              result_target: { type: "chest", id: 2 } }],
        chests: [
            { id: 1, type: "infinity-chest", item_filter: [{ item_name: { name: "scrap", quality: "uncommon" }, request_count: 100 }] },
            { id: 2, type: "rocket-silo", recipe_quality: silo_quality },
            { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [
            { source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
            { source: { type: "chest", id: 2 }, sink: { type: "chest", id: 3 } },
        ],
    });

    it.each(["normal", "uncommon"] as const)("leaves the recycler to the check after it with the %s recipe, which refuses it in one sentence", quality => {
        const parsed = recycler(quality);
        expect(parsed.success).toBe(true);
        expect(() => validateConfig(parsed.data as Config)).toThrow(new Error("Machine 1 drops straight into rocket silo 2. The clock generator cannot clock that yet."));
    });
});
