import { itemRef as fixtureItem, sameItem } from "../data/item-ref";
import { describe, expect, it } from "vitest";
import { ChestConfig, Config, ConfigSchema } from "./schema";
import { createInserterCoverageValidator, validateInserterCoverage } from "./inserter-coverage-validator";
import { deriveOutputTransfers } from "./output-transfer";
import { findRepeatedUnits, validateCopies } from "./copies-validator";
import { planRepeatedUnitConversion } from "./repeated-unit-conversion";
import { machineFuelOf } from "./supplied-fuel";
import { uncalibratedBeltPickups } from "./pickup-calibration";
import { withoutOutsideSupply } from "./outside-supply";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import { copyNumberOf } from "../crafting/sequence/build-copies";
import { chestFeedWindowsOf } from "../crafting/candidates/time-study-derive";
import { validateConfig } from "../crafting/plan/validate-config";
import { Chest, Entity, EntityId } from "../entities";
import { itemsPutInto } from "../entities/chest/items-put-into";
import { buildTraits, carriedItemsOf, laneFactsOfConfig, type ChestTraits, type InserterTraits } from "../entities/traits/build-traits";
import { laneFactsOf } from "../entities/traits/lane-facts";
import { laneRolesOf } from "../entities/traits/lane-role";
import { FactorioDataService } from "../data/factorio-data-service";
import { OpenRange } from "../data-types/open-range";
import { beltBufferChestIdsOf, beltBufferItemsOf, infinityBeltVerdict, type BeltBufferConfig, isBeltBuffer } from "./belt-buffer";
import { entityNamesInSentence } from "../crafting/names/build-names";
import { chestAsModelled, withBeltBuffers } from "./modelled-chest";
import { configForSimulator } from "../crafting/plan/core-config";
import { loadConfigFromFile } from "./loader";
import { config_paths } from "./config-paths";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const lane = (item: string, stack_size = 4) => ({ ingredient: item ? fixtureItem(item) : null, stack_size, lane_end: { kind: "dead_end" } });
const legendary = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
const beltArm = (id: number, belt: number, chest: number, more: object = {}) => ({ id, source: { type: "belt", id: belt, near_lane: 1,
    pickup_length: 1, pickup_layout: "side-straight" }, sink: { type: "chest", id: chest }, ...legendary, ...more });
const arm = (id: number, from: [string, number], to: [string, number], more: object = {}) =>
    ({ id, source: { type: from[0], id: from[1] }, sink: { type: to[0], id: to[1] }, ...legendary, ...more });
const buffer = (id: number, item: string) => ({ type: "buffer-chest", id, storage_size: 48, item_filter: fixtureItem(item), prototype: "steel-chest" });
const removal = (id: number) => ({ type: "infinity-chest", id, item_filter: [], remove_unfiltered_items: true });
const supply = (id: number, item: string, request_count = 100) => ({ type: "infinity-chest", id, item_filter: [{ item_name: fixtureItem(item), request_count }] });
const stack = (item: string) => FactorioDataService.findItemOrThrow(fixtureItem(item)).stack_size;

/**
 * The build parsed with a plain chest at each of `buffered`, then an empty infinity chest put in its place: such a chest fed by
 * a belt pickup does not pass the parse of an older build, so its readers are reached only this way there
 */
function beltBuffered(raw: object, buffered: number[] = [1]): Config {
    const parsed = ConfigSchema.parse(raw);
    return { ...parsed, chests: parsed.chests!.map(chest => buffered.includes(chest.id)
        ? { type: "infinity-chest", id: chest.id, item_filter: [] } as ChestConfig : chest) };
}

/** A gear machine fed from a belt of iron plate through chest 1; its gears go into a chest that removes them */
const gears = (more: { machines?: object[]; inserters?: object[]; chests?: object[]; lanes?: object[]; without?: number[] } = {}) => ({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }, ...(more.machines ?? [])],
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: more.lanes ?? [lane("iron-plate"), lane("iron-plate")] }],
    inserters: [beltArm(1, 1, 1), arm(2, ["chest", 1], ["machine", 1]), arm(3, ["machine", 1], ["chest", 2]), ...(more.inserters ?? [])]
        .filter(inserter => !(more.without ?? []).includes((inserter as { id: number }).id)),
    chests: [buffer(1, "iron-plate"), removal(2), ...(more.chests ?? [])],
});
const furnace = (id: number, recipe = "iron-plate", prototype = "electric-furnace") => ({ id, recipe: { name: recipe, quality: 'normal' as const }, prototype, crafting_speed: 2, productivity: 0 });

describe("an empty infinity chest a belt pickup fills is read as a chest of the belt's item", () => {
    it("requires the infinity chest prototype when explicit game data is supplied", () => {
        const config = beltBuffered(gears());
        expect(() => chestAsModelled(config, config.chests![0], { chest: {} }))
            .toThrow("the game data has no infinity-chest");
    });

    it("supplies the machine it feeds", () => {
        expect(validateInserterCoverage(beltBuffered(gears()))).toEqual([]);
    });

    it("is offered for a missing input of its item", () => {
        const issues = validateInserterCoverage(beltBuffered(gears({ without: [2] })));
        const missing = issues.find(issue => issue.kind === "missing_input_inserter" && sameItem(issue.item_name, fixtureItem("iron-plate")));
        expect(missing?.fix_options).toContainEqual({ type: "existing_connection", endpoint_type: "chest", endpoint_id: 1, item_name: { name: "iron-plate", quality: "normal" } });
    });

    it("is offered for a missing output of its item", () => {
        const issues = validateInserterCoverage(beltBuffered(gears({ machines: [furnace(2)] })));
        const missing = issues.find(issue => issue.kind === "missing_output_inserter" && issue.machine_id === 2 && sameItem(issue.item_name, fixtureItem("iron-plate")));
        expect(missing?.fix_options).toContainEqual({ type: "existing_connection", endpoint_type: "chest", endpoint_id: 1, item_name: { name: "iron-plate", quality: "normal" } });
    });

    it("takes its item from a machine's output inserter", () => {
        const config = beltBuffered(gears({ machines: [furnace(2)], inserters: [arm(4, ["machine", 2], ["chest", 1]), arm(5, ["chest", 3], ["machine", 2])],
            chests: [supply(3, "iron-ore")] }));
        const result = deriveOutputTransfers(config).find(summary => summary.source.id === 2)!.results.find(it => sameItem(it.item_name, fixtureItem("iron-plate")));
        expect(result).toMatchObject({ coverage: "covered", inserters: [{ inserter_id: 4, target: { type: "chest", id: 1 } }] });
    });

    it("takes its item from a machine that places its results into it", () => {
        const config = beltBuffered(gears({ machines: [{ id: 2, recipe: { name: "iron-gear-wheel-recycling", quality: 'normal' as const }, prototype: "recycler", crafting_speed: 0.5,
            productivity: 0, result_target: { type: "chest", id: 1 } }] }));
        const result = deriveOutputTransfers(config).find(summary => summary.source.id === 2)!.results.find(it => sameItem(it.item_name, fixtureItem("iron-plate")));
        expect(result?.direct).toBe("accepted");
    });

    it("covers the output of a recycler that places its results into it", () => {
        const config = beltBuffered({
            setpoint: { item: { name: "iron-ore", quality: "normal" }, items_per_second: 1, copies: 1, counts: "destroyed" },
            machines: [{ id: 1, recipe: { name: "iron-ore-recycling", quality: 'normal' as const }, prototype: "recycler", crafting_speed: 0.5, productivity: 0, result_target: { type: "chest", id: 1 } }],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("iron-ore"), lane("iron-ore")] }],
            inserters: [beltArm(1, 1, 1), arm(2, ["chest", 1], ["machine", 1])],
            chests: [buffer(1, "iron-ore")],
        });
        expect(validateInserterCoverage(config).filter(issue => issue.kind === "missing_output_inserter" && sameItem(issue.item_name, fixtureItem("iron-ore")))).toEqual([]);
    });

    it("is a chest of 48 slots of the item in the registry", () => {
        const chest = createEntityRegistryFromConfig(beltBuffered(gears())).getEntityByIdOrThrow(EntityId.forChest(1));
        expect(Entity.isChest(chest) && Chest.isBufferChest(chest)).toBe(true);
        if (Entity.isChest(chest) && Chest.isBufferChest(chest)) expect(chest.getCapacity()).toBe(48 * stack("iron-plate"));
    });

    it("is such a chest in every later copy of the registry", () => {
        const registry = createEntityRegistryFromConfig(beltBuffered(gears()), { later: ["whole"] });
        const chest = registry.getEntityByIdOrThrow(EntityId.forChest(copyNumberOf(1, 1)));
        expect(Entity.isChest(chest) && Chest.isBufferChest(chest)).toBe(true);
        if (Entity.isChest(chest) && Chest.isBufferChest(chest)) {
            expect(Chest.isFinite(chest)).toBe(true);
            expect(chest.getCapacity()).toBe(48 * stack("iron-plate"));
        }
    });

    describe("joins the machines around it into one unit", () => {
        /** Copy n: a furnace and a belt fill chest 3n-2, which feeds a gear machine */
        const copy = (n: number) => ({
            machines: [furnace(2 * n - 1), { id: 2 * n, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
            belts: [{ id: n, type: "turbo-transport-belt", lanes: [lane("iron-plate"), lane("iron-plate")] }],
            inserters: [beltArm(5 * n - 4, n, 3 * n - 2), arm(5 * n - 3, ["machine", 2 * n - 1], ["chest", 3 * n - 2]),
                arm(5 * n - 2, ["chest", 3 * n - 2], ["machine", 2 * n]), arm(5 * n - 1, ["chest", 3 * n - 1], ["machine", 2 * n - 1]),
                arm(5 * n, ["machine", 2 * n], ["chest", 3 * n])],
            chests: [buffer(3 * n - 2, "iron-plate"), supply(3 * n - 1, "iron-ore"), removal(3 * n)],
        });
        const two = () => {
            const copies = [copy(1), copy(2)];
            return beltBuffered({
                setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 2, copies: 1 },
                machines: copies.flatMap(it => it.machines), belts: copies.flatMap(it => it.belts),
                inserters: copies.flatMap(it => it.inserters), chests: copies.flatMap(it => it.chests),
            }, [1, 4]);
        };

        it("in the copies check", () => {
            const found = findRepeatedUnits(two());
            expect(found.units.map(unit => unit.machine_ids)).toEqual([[1, 2], [3, 4]]);
            expect(found.units[0].signature).toBe(found.units[1].signature);
            expect(found.gcd).toBe(2);
            expect(() => validateCopies(two())).not.toThrow();
        });

        it("in the conversion to one unit, which keeps the infinity chest", () => {
            const plan = planRepeatedUnitConversion(two());
            expect(plan).toMatchObject({ kind: "available", multiplicity: 2 });
            if (plan.kind !== "available") return;
            expect(plan.units.map(unit => [unit.machines, unit.chests.includes(unit.machines[0] === 1 ? 1 : 4)])).toEqual([[[1, 2], true], [[3, 4], true]]);
            expect(plan.candidate.chests!.some(chest => chest.type === "infinity-chest" && chest.item_filter.length === 0
                && chest.remove_unfiltered_items !== true)).toBe(true);
        });
    });

    it("brings the fuel a belt puts into it to a furnace", () => {
        const config = beltBuffered({
            setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 0.5, copies: 1 },
            machines: [furnace(1, "iron-plate", "stone-furnace")],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("coal"), lane("coal")] }],
            inserters: [beltArm(1, 1, 1), arm(2, ["chest", 1], ["machine", 1]), arm(3, ["chest", 2], ["machine", 1]), arm(4, ["machine", 1], ["chest", 3])],
            chests: [buffer(1, "coal"), supply(2, "iron-ore"), removal(3)],
        });
        expect(machineFuelOf(config.machines[0], config)).toEqual({ name: "coal", quality: "normal" });
    });

    it("gives its item to a container a taker fills from it", () => {
        const config = beltBuffered(gears({ inserters: [arm(4, ["chest", 1], ["chest", 4])], chests: [{ type: "car", id: 4 }] }));
        expect(itemsPutInto(config, 4, { machineOutputs: () => [], beltItems: () => [] })).toEqual([{ name: "iron-plate", quality: "normal" }]);
    });

    it("keeps the planned windows of a taker out of it", () => {
        const id = EntityId.forInserter(2).id;
        const windows = chestFeedWindowsOf(beltBuffered(gears()), new Map([[id, [OpenRange.from(10, 100)]]]), 240, quiet);
        expect([...windows.keys()]).toEqual([id]);
        expect(windows.get(id)).toEqual([OpenRange.from(10, 100)]);
    });

    it("is a sink whose belt pickup the calibration check reads", () => {
        // two lanes of different belt stacks: no recording holds them
        const config = beltBuffered(gears({ lanes: [lane("iron-plate", 2), lane("iron-plate", 4)] }));
        expect(uncalibratedBeltPickups(config)).toContainEqual(expect.objectContaining({ inserter_id: 1, item: { name: "iron-plate", quality: "normal" }, lane_stack_sizes: [2] }));
    });

    it("has the traits of a chest of the item", () => {
        const traits = buildTraits(beltBuffered(gears()));
        expect((traits["inserter:1"] as InserterTraits).hand.items).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect((traits["chest:1"] as ChestTraits).storage.capacity_by_item).toContainEqual({ item: { name: "iron-plate", quality: "normal" }, capacity: 48 * stack("iron-plate") });
    });

    it("ends with the error of a plain chest when the belt arm whitelists more than its item", () => {
        const given = gears();
        const wide = { ...given, inserters: given.inserters.map(it => (it as { id: number }).id === 1 ? beltArm(1, 1, 1, { filters: [fixtureItem("iron-plate"), fixtureItem("copper-plate")] }) : it) };
        const errorOf = (config: Config) => {
            try { validateConfig(config); return null; } catch (error) { return error instanceof Error ? error.message : String(error); }
        };
        const plain = errorOf(ConfigSchema.parse(wide));
        expect(plain).not.toBeNull();
        expect(errorOf(beltBuffered(wide))).toBe(plain);
        expect(plain).toBe("Inserter 1 takes from Belt 1 and drops into Chest 1, which holds iron plate. A belt pickup into a chest moves one "
            + "item, so this build cannot be clocked. Set the filters of Inserter 1 to iron plate only.");
    });
});

describe("the live coverage check of an infinity chest", () => {
    it("is worked out again when the belt arm's filters change what it fills the chest with", () => {
        const live = createInserterCoverageValidator();
        const config = beltBuffered(gears());
        const copper = { ...config, inserters: config.inserters.map(it => it.id === 1 ? { ...it, filters: [fixtureItem("copper-plate")] } : it) };
        expect(live(config)).toEqual([]);
        expect(live(copper)).toContainEqual(expect.objectContaining({ kind: "missing_input_inserter", machine_id: 1, item_name: { name: "iron-plate", quality: "normal" } }));
        expect(live(config)).toEqual([]);
    });

    it("is worked out again when a filter row's stock goes to zero", () => {
        const live = createInserterCoverageValidator();
        const stocked = ConfigSchema.parse(gears({ without: [1] }));
        const supplied = { ...stocked, chests: stocked.chests!.map(it => it.id === 1 ? supply(1, "iron-plate", 10) as ChestConfig : it) };
        const emptied = { ...stocked, chests: stocked.chests!.map(it => it.id === 1 ? supply(1, "iron-plate", 0) as ChestConfig : it) };
        expect(live(supplied)).toEqual([]);
        expect(live(emptied)).toEqual(validateInserterCoverage(emptied));
        expect(live(emptied)).toContainEqual(expect.objectContaining({ kind: "missing_input_inserter", machine_id: 1, item_name: { name: "iron-plate", quality: "normal" } }));
    });
});

describe("the lane roles of a build with a belt-fed infinity chest", () => {
    it("are worked out again when only an arm's filter mode changes", () => {
        const both = [lane("iron-plate"), lane("copper-plate")];
        const build = (filter_mode: string) => beltBuffered({
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: both }, { id: 2, type: "turbo-transport-belt", lanes: both }],
            inserters: [beltArm(1, 1, 1, { filters: [{ name: "copper-plate", quality: "normal" }], filter_mode }), arm(2, ["chest", 1], ["belt", 2]),
                arm(3, ["belt", 2], ["machine", 1]), arm(4, ["machine", 1], ["chest", 2])],
            chests: [buffer(1, "iron-plate"), removal(2)],
        });
        const roles = (facts: ReturnType<typeof laneFactsOfConfig>) => facts.lanesOf(2).map(it => it.role);
        const fresh = (config: Config) => {
            const clocked = withoutOutsideSupply(config);
            return laneFactsOf(config, laneRolesOf(clocked, carriedItemsOf(clocked)));
        };
        const first = roles(laneFactsOfConfig(build("blacklist")));
        const second = build("whitelist");
        expect(roles(laneFactsOfConfig(second))).toEqual(roles(fresh(second)));
        expect(roles(laneFactsOfConfig(second))).not.toEqual(first);
    });
});

describe("the verdict on an infinity chest a belt pickup drops into", () => {
    const config = beltBuffered(gears());
    const infinity = (fields: object) => ({ type: "infinity-chest", id: 1, ...fields });

    it("is a buffer of the belt's item for one that keeps its items, a missing or blank filter list included", () => {
        for (const chest of [infinity({ item_filter: [] }), infinity({}), infinity({ item_filter: [{ item_name: null, request_count: 1 }], remove_unfiltered_items: false })]) {
            expect(infinityBeltVerdict(config, chest)).toEqual({ kind: "buffer", item: { name: "iron-plate", quality: "normal" } });
            expect(isBeltBuffer(config, chest)).toBe(true);
        }
        expect(beltBufferItemsOf(config, 1)).toEqual([{ name: "iron-plate", quality: "normal" }]);
    });

    it("names what refuses one: removal first, then any filter row, then two items", () => {
        expect(infinityBeltVerdict(config, infinity({ item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 0 }], remove_unfiltered_items: true }))).toEqual({ kind: "removes" });
        expect(infinityBeltVerdict(config, infinity({ item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 0 }] }))).toEqual({ kind: "filters" });
        const both = beltBuffered(gears({ lanes: [lane("iron-plate"), lane("copper-plate")] }));
        expect(infinityBeltVerdict(both, infinity({ item_filter: [] }))).toEqual({ kind: "several", items: [{ name: "iron-plate", quality: "normal" }, { name: "copper-plate", quality: "normal" }] });
    });

    it("is none for a chest no belt pickup moves an item into, and for any other chest", () => {
        const idle = { ...config, inserters: config.inserters.map(it => it.id === 1 ? { ...it, filters: [fixtureItem("copper-plate")] } : it) };
        expect(infinityBeltVerdict(idle, infinity({ item_filter: [] }))).toBeNull();
        expect(infinityBeltVerdict(config, { type: "buffer-chest", id: 1 })).toBeNull();
        expect(isBeltBuffer(config, config.chests![1])).toBe(false);
    });

    it("models the chest as a chest of 48 slots of the item, keeping where it stands", () => {
        const placed = { type: "infinity-chest", id: 1, item_filter: [], position: { x: 1.5, y: 2.5 } } as ChestConfig;
        expect(chestAsModelled(config, placed)).toEqual({ type: "buffer-chest", id: 1, storage_size: 48, item_filter: { name: "iron-plate", quality: "normal" },
            prototype: "infinity-chest", position: { x: 1.5, y: 2.5 } });
        expect(chestAsModelled(config, config.chests![1])).toBe(config.chests![1]);
        expect(withBeltBuffers(config).chests![0]).toMatchObject({ type: "buffer-chest", storage_size: 48 });
        const plain = ConfigSchema.parse(gears());
        expect(withBeltBuffers(plain)).toBe(plain);
    });

    it("hands the core the sample's infinity chest as a chest of 48 slots", async () => {
        const sample = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_BELT_CHEST);
        const config = ConfigSchema.parse({ ...sample, chests: sample.chests!.map(chest => chest.id === 1
            ? { type: "infinity-chest", id: 1, item_filter: [], remove_unfiltered_items: false } : chest) });
        expect(config.chests!.find(chest => chest.id === 1)?.type).toBe("infinity-chest");
        expect(configForSimulator(config).chests!.find(chest => chest.id === 1)).toMatchObject({ type: "buffer-chest", storage_size: 48, prototype: "infinity-chest" });
    });
});

describe("what the texts say of a chest a belt pickup fills", () => {
    it("names the chest as holding the belt's item", () => {
        expect(entityNamesInSentence(beltBuffered(gears()))["chest:1"]).toBe("infinity chest that holds iron plate");
        // a buffer chest of the item, as before
        expect(entityNamesInSentence(ConfigSchema.parse(gears()))["chest:1"]).toBe("buffer chest that holds iron plate");
    });

    it("lists the infinity chests that are buffers of one item, and no plain chest a belt pickup fills", () => {
        expect(beltBufferChestIdsOf(beltBuffered(gears()))).toEqual([1]);
        expect(beltBufferChestIdsOf(ConfigSchema.parse(gears()))).toEqual([]);
        const both = beltBuffered(gears({ lanes: [lane("iron-plate"), lane("copper-plate")] }));
        expect(beltBufferChestIdsOf(both)).toEqual([]);
    });
});

describe("an infinity chest of a config that is not parsed, with no item_filter member", () => {
    /** Chest `id` of the config without its item_filter member, as a config written by hand may leave it out */
    const withoutFilter = (config: Config, id: number, more: object = {}): Config => ({ ...config, chests: config.chests!.map(chest => chest.id === id
        ? { type: "infinity-chest", id, ...more } as unknown as ChestConfig : chest) });

    it("is a belt buffer that the checks and the texts read as one", () => {
        const config = withoutFilter(beltBuffered(gears()), 1);
        expect(() => validateConfig(config)).not.toThrow();
        expect(entityNamesInSentence(config)["chest:1"]).toBe("infinity chest that holds iron plate");
        const check = createInserterCoverageValidator();
        const expected = validateInserterCoverage(config);
        expect(check(config)).toEqual(expected);
        expect(check(config)).toEqual(expected);
    });

    it("is read as having no filter rows where it removes unfiltered items", () => {
        const config = withoutFilter(beltBuffered(gears()), 2, { remove_unfiltered_items: true });
        expect(() => createEntityRegistryFromConfig(config)).not.toThrow();
        expect(() => validateConfig(config)).not.toThrow();
        expect(deriveOutputTransfers(config)).toEqual(deriveOutputTransfers(beltBuffered(gears())));
        expect(configForSimulator(config).chests!.find(chest => chest.id === 2)).toEqual({ type: "infinity-chest", id: 2, remove_unfiltered_items: true, item_filter: [] });
    });

    it("leaves a parsed config to the core as before", () => {
        const parsed = beltBuffered(gears());
        expect(configForSimulator(parsed).chests!.find(chest => chest.id === 2)).toBe(parsed.chests!.find(chest => chest.id === 2));
    });
});

it("uses the one item carried by both feeds and ignores a blank filter row", () => {
    const item = { name: "iron-plate", quality: "uncommon" };
    const config = {
        belts: [1, 2].map(id => ({ id, lanes: [{ ingredient: { ...item } }, { ingredient: null }] })),
        inserters: [1, 2].map(id => ({ source: { type: "belt", id }, sink: { type: "chest", id: 1 } })),
    } as unknown as BeltBufferConfig;
    const chest = { type: "infinity-chest", id: 1, item_filter: [{ item_name: null, request_count: 0 }] };
    expect(infinityBeltVerdict(config, chest)).toEqual({ kind: "buffer", item });
});
