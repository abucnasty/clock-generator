import { describe, expect, it } from "vitest";
import { ConfigSchema, InserterConfigSchema } from "./schema";
import { Config } from "./index";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import { validateConfig } from "../crafting/plan/validate-config";
import { generateClockAlternatives } from "../crafting/generate-blueprint";
import { computeMachineTargetRates } from "../crafting/machine-target-rates";
import { Entity } from "../entities/entity";
import { beltPickupSinkRefusal, insertersScopeProblem } from "./inserter-scope";
import { BeltPickupSinkError } from "./errors";
import { createInserterCoverageValidator, validateInserterCoverage } from "./inserter-coverage-validator";

const base = () => ({
    setpoint: { item: "iron-gear-wheel", items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: "iron-gear-wheel", crafting_speed: 1, productivity: 0 }],
    inserters: [
        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16 },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16 },
    ],
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: "iron-plate", stack_size: 4, lane_end: { kind: "infinite" } }] }],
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
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: "iron-gear-wheel", stack_size: 4 }] }],
    chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: "iron-plate", request_count: 100 }] }],
});
const quiet = { log() {}, warn() {}, error() {}, debug() {} };

describe("a belt pickup by an inserter other than the legendary stack inserter", () => {
    it.each([
        { fields: { prototype: "fast-inserter", quality: "normal" }, kind: "a normal fast-inserter" },
        { fields: { prototype: "long-handed-inserter" }, kind: "a legendary long-handed-inserter" },
        { fields: { prototype: "bulk-inserter", quality: "legendary" }, kind: "a legendary bulk-inserter" },
        { fields: { prototype: "stack-inserter", quality: "rare" }, kind: "a rare stack-inserter" },
        { fields: { quality: "epic" }, kind: "an epic stack-inserter" },
        { fields: { prototype: "inserter", quality: "uncommon" }, kind: "an uncommon inserter" },
    ])("is refused with the reason before any check or simulation ($kind)", ({ fields, kind }) => {
        const config = withInserter(1, fields);
        const says = `Inserter 1: picking up from a belt with ${kind} is not supported yet: belt pickup timing is calibrated `
            + "on the legendary stack inserter only. Other kinds and qualities work on chests and machines";
        expect(() => validateConfig(config)).toThrow(says);
        expect(() => generateClockAlternatives(config, { logger: quiet })).toThrow(says);
        expect(() => computeMachineTargetRates(config)).toThrow(says);
        expect(() => createEntityRegistryFromConfig(config)).toThrow(says);
    });

    it("names what still works and what to build instead", () => {
        expect(() => validateConfig(withInserter(1, { prototype: "fast-inserter" }))).toThrow(
            /Other kinds and qualities work on chests and machines; take from this belt with a legendary stack inserter$/);
    });

    it("is refused in a Sidecar capture, across save and reload", () => {
        let config = ConfigSchema.parse({ ...withInserter(1, { prototype: "long-handed-inserter", quality: "normal" }) });
        for (let reload = 0; reload < 3; reload++) {
            config = ConfigSchema.parse(JSON.parse(JSON.stringify(config)));
            expect(config.inserters[0]).toMatchObject({ prototype: "long-handed-inserter", quality: "normal" });
            expect(() => validateConfig(config)).toThrow("Inserter 1: picking up from a belt with a normal long-handed-inserter is not supported yet");
        }
    });

    it("is refused for the burner inserter and an unknown name for what they are, not for the belt", () => {
        expect(() => validateConfig(withInserter(1, { prototype: "burner-inserter" }))).toThrow("burner inserter needs fuel");
        expect(() => validateConfig(withInserter(1, { prototype: "assembling-machine-3" }))).toThrow("not an inserter of the game data");
    });

    it("is not refused for the legendary stack inserter, named or not", () => {
        for (const fields of [{}, { prototype: "stack-inserter" }, { quality: "legendary" }, { prototype: "stack-inserter", quality: "legendary" }]) {
            expect(() => validateConfig(withInserter(1, fields))).not.toThrow();
        }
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
        const inserter = { source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, filters: ["iron-gear-wheel"], filter_mode: "blacklist" };
        expect(InserterConfigSchema.parse(inserter)).toMatchObject({ filter_mode: "blacklist", filters: ["iron-gear-wheel"] });
        expect(() => InserterConfigSchema.parse({ ...inserter, filter_mode: "greylist" })).toThrow();
    });

    it("are refused with the reason, on a belt pickup and anywhere else", () => {
        const says = (id: number) => `Inserter ${id}: \`filter_mode\` "blacklist" is refused: filters that are a blacklist, naming the items an inserter leaves, are out of scope`;
        const onBelt = withInserter(1, { filters: ["copper-plate"], filter_mode: "blacklist" });
        expect(() => validateConfig(onBelt)).toThrow(says(1));
        expect(() => createEntityRegistryFromConfig(onBelt)).toThrow(says(1));
        const fromMachine = withInserter(2, { filters: ["iron-plate"], filter_mode: "blacklist" });
        expect(() => validateConfig(fromMachine)).toThrow(says(2));
        expect(() => generateClockAlternatives(fromMachine, { logger: quiet })).toThrow(says(2));
        expect(() => createEntityRegistryFromConfig(fromMachine)).toThrow(says(2));
    });

    it("are refused across save and reload of a Sidecar capture", () => {
        let config = ConfigSchema.parse({ ...withInserter(2, { filters: ["iron-plate"], filter_mode: "blacklist" }) });
        for (let reload = 0; reload < 3; reload++) {
            config = ConfigSchema.parse(JSON.parse(JSON.stringify(config)));
            expect(() => validateConfig(config)).toThrow(/Inserter 2: `filter_mode` "blacklist" is refused/);
        }
    });

    it("are not refused when they name nothing, nor is a whitelist", () => {
        expect(() => validateConfig(withInserter(2, { filter_mode: "blacklist" }))).not.toThrow();
        expect(() => validateConfig(withInserter(2, { filter_mode: "blacklist", filters: [] }))).not.toThrow();
        expect(() => validateConfig(withInserter(2, { filter_mode: "whitelist", filters: ["iron-gear-wheel"] }))).not.toThrow();
    });
});

describe("the live check of what is out of scope", () => {
    it("names the first inserter that is out of scope, or none", () => {
        expect(insertersScopeProblem(withInserter(2, { filters: ["iron-plate"], filter_mode: "blacklist" })))
            .toMatch(/^Inserter 2: `filter_mode` "blacklist" is refused/);
        expect(insertersScopeProblem(withInserter(1, { prototype: "fast-inserter" })))
            .toMatch(/^Inserter 1: picking up from a belt with a legendary fast-inserter is not supported yet/);
        expect(insertersScopeProblem(withInserter(1, { prototype: "assembling-machine-3" }))).toMatch(/^Inserter 1: .*not an inserter of the game data/);
        expect(insertersScopeProblem(withInserter(2, { prototype: "fast-inserter", filters: ["iron-gear-wheel"] }))).toBeNull();
        expect(insertersScopeProblem(base() as unknown as Config)).toBeNull();
    });

    it("is what Check refuses with, word for word", () => {
        const config = withInserter(2, { filters: ["iron-plate"], filter_mode: "blacklist" });
        expect(() => validateConfig(config)).toThrow(insertersScopeProblem(config)!);
    });
});

describe("coverage of an inserter whose filters are a blacklist", () => {
    // the build a blacklist capture gives: the output inserter leaves iron plates, so it still takes the gears out
    const blacklisting = (items: string[]) => withInserter(2, { filters: items, filter_mode: "blacklist" });

    it("reads the filters as the items it leaves, never as the items it moves", () => {
        expect(validateInserterCoverage(blacklisting(["iron-plate"]))).toEqual([]);
        expect(createInserterCoverageValidator()(blacklisting(["iron-plate"]))).toEqual([]);
        // read as a whitelist, the same filters would leave the gears without an output inserter
        expect(validateInserterCoverage(withInserter(2, { filters: ["iron-plate"] }))).toMatchObject([{ kind: "missing_output_inserter", item_name: "iron-gear-wheel" }]);
    });

    it("misses the item it names, with its filters to review", () => {
        expect(validateInserterCoverage(blacklisting(["iron-gear-wheel"]))).toMatchObject([{
            kind: "missing_output_inserter", item_name: "iron-gear-wheel",
            fix_options: expect.arrayContaining([{ type: "review_filters", inserter_id: 2, item_name: "iron-gear-wheel" }]),
        }]);
    });

    it("is checked again in the live editor when only the filter mode changes", () => {
        const live = createInserterCoverageValidator();
        expect(live(withInserter(2, { filters: ["iron-plate"] }))).toHaveLength(1);
        expect(live(blacklisting(["iron-plate"]))).toEqual([]);
    });
});

describe("a belt pickup that drops where a belt pickup cannot", () => {
    /** The shape of the build in #650: belts fill two chests by inserter, and a machine takes from one of them */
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
                { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: "steel-plate", stack_size: 4 }] },
                { id: 3, type: "turbo-transport-belt", lanes: [{ ingredient: "stone", stack_size: 4 }] },
            ],
            chests: [
                ...config.chests,
                { id: 2, type: "buffer-chest", storage_size: 1, item_filter: "steel-plate", prototype: "infinity-chest" },
                { id: 3, type: "buffer-chest", storage_size: 1, item_filter: "stone", prototype: "infinity-chest" },
            ],
        });
    };
    const both = "Inserters 3 and 5 take from a belt and drop into something a belt pickup cannot drop into: "
        + "Inserter 3 takes from Belt 2 and drops into Chest 2; Inserter 5 takes from Belt 3 and drops into Chest 3. "
        + "A belt pickup can drop into a machine or into a plain chest, and nowhere else, so this build cannot be clocked. "
        + "Make each of them drop into a machine or into a plain chest.";

    it("is refused before any simulation, naming every such inserter by its id", () => {
        const config = beltIntoChests();
        for (const run of [
            () => validateConfig(config),
            () => generateClockAlternatives(config, { logger: quiet }),
            () => computeMachineTargetRates(config),
        ]) {
            let thrown: unknown;
            try { run(); } catch (error) { thrown = error; }
            expect(thrown).toBeInstanceOf(BeltPickupSinkError);
            expect(thrown).toMatchObject({
                name: "BeltPickupSinkError",
                inserter_ids: [3, 5],
                inserters: [
                    { inserter_id: 3, belt_id: 2, sink: { type: "chest", id: 2 } },
                    { inserter_id: 5, belt_id: 3, sink: { type: "chest", id: 3 } },
                ],
                message: both,
            });
        }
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
                ? { ...inserter, prototype: "long-handed-inserter", filters: ["iron-plate"], filter_mode: "blacklist" }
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
        const none = ConfigSchema.parse({ ...config, belts: config.belts.map(belt => belt.id === 2 ? { ...belt, lanes: [{ ingredient: "copper-plate", stack_size: 4 }] } : belt) });
        expect(insertersScopeProblem(none)).toMatch(/^Inserter 5 takes from Belt 3 /);
        const filtered = ConfigSchema.parse({ ...config, inserters: config.inserters.map(inserter => inserter.id === 5 ? { ...inserter, filters: ["iron-plate"] } : inserter) });
        expect(insertersScopeProblem(filtered)).toMatch(/^Inserter 3 takes from Belt 2 /);
        expect(beltPickupSinkRefusal({ ...config, chests: [config.chests![0]], belts: [] })).toBeNull();
    });

    it("leaves a belt that feeds a machine, and a machine into a chest, alone", () => {
        expect(() => validateConfig(withInserter(1, {}))).not.toThrow();
        expect(insertersScopeProblem(withInserter(2, {}))).toBeNull();
    });
});

describe("a belt pickup into a chest", () => {
    const lane = { ingredient: "iron-plate", stack_size: 4, lane_end: { kind: "dead_end" } };
    /** A machine fed from a belt through chest 1, which is `chest` */
    const throughChest = (chest: object, extra: { inserters?: object[]; belts?: object[]; chests?: object[] } = {}): Config => ConfigSchema.parse({
        setpoint: { item: "electronic-circuit", items_per_second: 2, copies: 1 },
        machines: [{ id: 1, recipe: "electronic-circuit", prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane, lane] }, ...(extra.belts ?? [])],
        inserters: [
            { id: 1, source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "side-straight" },
                sink: { type: "chest", id: 1 }, prototype: "stack-inserter", quality: "legendary", stack_size: 16, filters: ["iron-plate"] },
            { id: 2, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "stack-inserter", quality: "legendary", stack_size: 16 },
            { id: 3, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 }, prototype: "stack-inserter", quality: "legendary",
                stack_size: 6, filters: ["copper-cable"] },
            { id: 4, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 }, prototype: "stack-inserter", quality: "legendary",
                stack_size: 16, filters: ["electronic-circuit"] },
            ...(extra.inserters ?? []),
        ],
        chests: [
            { id: 1, ...chest },
            { id: 2, type: "infinity-chest", item_filter: [{ item_name: "copper-cable", request_count: 192 }] },
            { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ...(extra.chests ?? []),
        ],
    });
    const steel48 = { type: "buffer-chest", storage_size: 48, item_filter: "iron-plate", prototype: "steel-chest" };
    const chestText = (into: string) => `Inserter 1 takes from Belt 1 and drops into ${into}. A belt pickup can drop into a machine or `
        + "into a plain chest, and nowhere else, so this build cannot be clocked. "
        + "Make that inserter drop into a machine or into a plain chest.";

    it.each([
        { name: "a wooden chest of 16 slots", chest: { ...steel48, prototype: "wooden-chest", storage_size: 16 } },
        { name: "an iron chest of 32 slots", chest: { ...steel48, prototype: "iron-chest", storage_size: 32 } },
        { name: "a steel chest of 48 slots", chest: steel48 },
        { name: "a chest of 48 slots that names no prototype", chest: { type: "buffer-chest", storage_size: 48, item_filter: "iron-plate" } },
        { name: "a steel chest limited to 10 slots", chest: { ...steel48, storage_size: 10 } },
        { name: "a passive provider chest of 48 slots", chest: { ...steel48, prototype: "passive-provider-chest" } },
        // the prototype sets no upper bound: a chest of better quality has more slots (a legendary steel chest has 120)
        { name: "a wooden chest of 17 slots", chest: { ...steel48, prototype: "wooden-chest", storage_size: 17 } },
        { name: "a steel chest of 120 slots", chest: { ...steel48, storage_size: 120 } },
        { name: "a wooden chest of 48 slots", chest: { ...steel48, prototype: "wooden-chest" } },
        { name: "a steel chest of 49 slots", chest: { ...steel48, storage_size: 49 } },
    ])("is not refused into $name", ({ chest }) => {
        const config = throughChest(chest);
        expect(beltPickupSinkRefusal(config)).toBeNull();
        expect(insertersScopeProblem(config)).toBeNull();
        expect(() => validateConfig(config)).not.toThrow();
    });

    it.each([
        { name: "a chest of 48 slots whose prototype is an infinity chest", chest: { ...steel48, prototype: "infinity-chest" }, into: "Chest 1" },
        { name: "a chest whose prototype is no chest of the game data", chest: { ...steel48, prototype: "no-such-chest", storage_size: 16 }, into: "Chest 1" },
        { name: "a bottomless chest", chest: { ...steel48, prototype: "bottomless-chest", storage_size: 1 }, into: "Chest 1" },
        { name: "an infinity chest", chest: { type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }, into: "Chest 1" },
        { name: "a car", chest: { type: "car" }, into: "Car 1" },
        { name: "a tank", chest: { type: "tank" }, into: "Tank 1" },
        { name: "a cargo wagon", chest: { type: "cargo-wagon" }, into: "Cargo wagon 1" },
        { name: "a rocket silo", chest: { type: "rocket-silo" }, into: "Rocket silo 1" },
    ])("is refused into $name, before any simulation", ({ chest, into }) => {
        const config = throughChest(chest);
        expect(beltPickupSinkRefusal(config)?.message).toBe(chestText(into));
        expect(() => validateConfig(config)).toThrow(BeltPickupSinkError);
        expect(() => validateConfig(config)).toThrow(chestText(into));
    });

    it("leaves an infinity chest that takes none of the belt's items alone, as before", () => {
        const config = throughChest({ type: "infinity-chest", item_filter: [{ item_name: "copper-plate", request_count: 10 }] });
        expect(beltPickupSinkRefusal(config)).toBeNull();
    });

    describe("keeps a belt onto a belt refused", () => {
        const belt = (id: number) => ({ id, type: "turbo-transport-belt", lanes: [{ ingredient: "iron-plate", stack_size: 4 }] });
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
                chests: [{ id: 4, type: "buffer-chest", storage_size: 16, item_filter: "iron-plate", prototype: "infinity-chest" }],
            });
            expect(beltPickupSinkRefusal(config)?.message).toBe("Inserters 5 and 6 take from a belt and drop into something a belt "
                + "pickup cannot drop into: Inserter 5 takes from Belt 2 and drops onto Belt 3; Inserter 6 takes from Belt 3 and drops "
                + "into Chest 4. A belt pickup can drop into a machine or into a plain chest, and nowhere else, so this "
                + "build cannot be clocked. Make each of them drop into a machine or into a plain chest.");
        });
    });
});
