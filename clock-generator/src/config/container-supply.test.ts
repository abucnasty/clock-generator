import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { at, blueprintOf, encode, importOf, readStored, saved, type Raw, type RawEntity } from "../../tests/import/layout-builds";
import { decodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { FactorioDataService } from "../data/factorio-data-service";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { storedBlueprint } from "../import/stored-blueprint";
import { storedBuildOfPaste } from "../stored-build/of-paste";
import { readStoredBuild } from "../stored-build/read";
import { assertBuildChecks } from "../crafting/plan/unclocked-run-build";
import { validateConfig } from "../crafting/plan/validate-config";
import { ConfigSchema, type Config } from "./schema";
import { containerSupplyMessage } from "./chest-filters";
import { infinitySupply, supplyOfChest, unsourcedContainers, unsourcedContainersProblem } from "./container-supply";
import { assertInsertersInScope } from "./inserter-scope";

const DATA = JSON.parse(readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(readFileSync(path.resolve(__dirname, "../import/fixtures/parts/all-research.json"), "utf8"));
FactorioDataService.initialize(DATA);

const PLATE = itemRef("iron-plate");
const COPPER = itemRef("copper-plate");
const GEAR = itemRef("iron-gear-wheel");
const COAL = itemRef("coal");

const EAST = { direction: 12, quality: "legendary" };
const WEST = { direction: 4, quality: "legendary" };
const stock = (n: number, x: number, y: number, name: string, count = 100, mode = "at-least") =>
    at(n, "infinity-chest", x, y, { infinity_settings: { filters: [{ index: 1, name, quality: "normal", count, mode }], remove_unfiltered_items: false } });
const north = (first: number, x: number) => Array.from({ length: 5 }, (_, i) => at(first + i, "turbo-transport-belt", x, 3.5 - i, { direction: 0 }));
const arm = (n: number, x: number, y = 1.5, more: Raw = {}) => at(n, "stack-inserter", x, y, { ...EAST, ...more });
const gearsMachine = (x: number, n = 1) => at(n, "assembling-machine-3", x, 1.5, { recipe: "iron-gear-wheel" });
const voidSink = (n: number, x: number) => at(n, "infinity-chest", x, 1.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } });

function gearsConfig(overrides: {
    chests: Config["chests"];
    inserters: Config["inserters"];
    belts?: Config["belts"];
}): Config {
    return ConfigSchema.parse({
        setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: GEAR, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
        belts: overrides.belts ?? [],
        chests: overrides.chests,
        inserters: overrides.inserters,
    });
}

function readBlueprint(entities: RawEntity[], chest_overrides?: Record<number, { contents: unknown[] }>) {
    const text = encode(blueprintOf(entities));
    const inputs = {
        research: RESEARCH,
        answers: {},
        setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
        ...(chest_overrides && { chest_overrides: chest_overrides as never }),
    };
    const build = importOf(text, inputs as never);
    const stored = saved(text, inputs as never, build, { items_per_second: 1 });
    if (chest_overrides) {
        stored.additions ??= {};
        stored.additions.entities = { ...stored.additions.entities, ...chest_overrides } as typeof stored.additions.entities;
    }
    return { build, read: readStored(stored) };
}

describe("container supply kinds", () => {
    it("classifies infinity chests by positive rows, missing count, and removal", () => {
        const stocked = infinitySupply([{ item: PLATE, count: 100 }], false);
        expect(stocked.kind).toBe("itself");
        if (stocked.kind === "itself") expect([...stocked.gives]).toEqual([PLATE]);

        // Omitted count defaults to 0 and "at-most" supplies nothing.
        expect(infinitySupply([{ item: PLATE }], false).kind).toBe("nothing");
        expect(infinitySupply([{ item: PLATE, count: 0 }], false).kind).toBe("nothing");
        expect(infinitySupply([{ item: PLATE, count: 100, mode: "at-most" }], false).kind).toBe("nothing");
        expect(infinitySupply([], true).kind).toBe("nothing");

        // Beside an "at-least" or "exactly" row, only the supplying row's item is supplied.
        const mixed = infinitySupply([
            { item: COPPER, count: 100, mode: "at-most" },
            { item: PLATE, count: 100, mode: "at-least" },
        ], false);
        expect(mixed.kind).toBe("itself");
        if (mixed.kind === "itself") expect([...mixed.gives]).toEqual([PLATE]);

        // No rows and removal off keeps what a belt pickup brings (`belt-buffer.ts`).
        expect(infinitySupply([], false).kind).toBe("sourced");
    });

    it("delegates mayEnter to chestAcceptsItem for vehicles and buffer chests", () => {
        const all_blocked = supplyOfChest({
            id: 1,
            type: "car",
            slot_filters: Array.from({ length: 80 }, (_, index) => ({ slot: index + 1, blocked: true as const })),
        });
        expect(all_blocked.kind).toBe("sourced");
        if (all_blocked.kind === "sourced") expect(all_blocked.mayEnter(PLATE)).toBe(false);

        const copper_only = supplyOfChest({
            id: 2,
            type: "car",
            slot_filters: Array.from({ length: 80 }, (_, index) => ({ slot: index + 1, item: COPPER })),
        });
        expect(copper_only.kind).toBe("sourced");
        if (copper_only.kind === "sourced") {
            expect(copper_only.mayEnter(PLATE)).toBe(false);
            expect(copper_only.mayEnter(COPPER)).toBe(true);
        }

        const buffer = supplyOfChest({ id: 3, type: "buffer-chest", storage_size: 48, item_filter: PLATE });
        expect(buffer.kind).toBe("sourced");
        if (buffer.kind === "sourced") {
            expect(buffer.mayEnter(PLATE)).toBe(true);
            expect(buffer.mayEnter(COPPER)).toBe(false);
        }

        expect(supplyOfChest({ id: 4, type: "rocket-silo", remove_cargo: true }).kind).toBe("nothing");
    });

    it("keeps only the first container in a chain and every member of a ring", () => {
        const containers = new Map([
            [1, { supply: supplyOfChest({ id: 1, type: "car" }) }],
            [2, { supply: supplyOfChest({ id: 2, type: "car" }) }],
            [3, { supply: supplyOfChest({ id: 3, type: "car" }) }],
            [4, { supply: supplyOfChest({ id: 4, type: "car" }) }],
        ]);
        // Chain 1 -> 2 -> machine, beside ring 3 <-> 4 -> machine.
        expect(unsourcedContainers(containers, [
            { from: 1, to: 2 },
            { from: 2, to: null },
            { from: 3, to: 4 },
            { from: 4, to: 3 },
            { from: 4, to: null },
        ])).toEqual([
            { id: 1, kind: "sourced" },
            { id: 3, kind: "sourced" },
            { id: 4, kind: "sourced" },
        ]);
    });
});

describe("configuration check refusals for unsourced and removing containers", () => {
    it("refuses a wagon unloading onto a belt with no filter anywhere with the clear message instead of an empty-item belt error", () => {
        const config = gearsConfig({
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: PLATE, stack_size: 4 }, { ingredient: PLATE, stack_size: 4 }] }],
            chests: [
                { id: 1, type: "cargo-wagon" },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "belt", id: 1 } },
                { id: 2, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } },
                { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 } },
            ],
        });
        const expected = containerSupplyMessage("Cargo wagon 1", "sourced");
        expect(unsourcedContainersProblem(config)).toBe(expected);
        expect(() => assertInsertersInScope(config)).toThrow(expected);
        expect(() => assertBuildChecks(config)).toThrow(expected);
    });

    it("refuses an empty chest or wagon feeding a machine directly instead of hitting the 1,000,000-tick limit", () => {
        for (const [chest, name] of [
            [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: PLATE }, "Chest 1"],
            [{ id: 1, type: "cargo-wagon" }, "Cargo wagon 1"],
        ] as const) {
            const config = gearsConfig({
                chests: [chest, { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
                inserters: [
                    { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
                    { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 } },
                ],
            });
            const expected = containerSupplyMessage(name, "sourced");
            expect(() => validateConfig(config)).toThrow(expected);
        }
    });

    it("names only the first unsourced container in a chain and every member of a ring", () => {
        const chain = gearsConfig({
            chests: [
                { id: 1, type: "car" },
                { id: 2, type: "car" },
                { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "chest", id: 2 } },
                { id: 2, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 } },
                { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 } },
            ],
        });
        expect(unsourcedContainersProblem(chain)).toBe(containerSupplyMessage("Car 1", "sourced"));

        const ring = gearsConfig({
            chests: [
                { id: 1, type: "car" },
                { id: 2, type: "car" },
                { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "chest", id: 2 } },
                { id: 2, source: { type: "chest", id: 2 }, sink: { type: "chest", id: 1 } },
                { id: 3, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 } },
                { id: 4, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 } },
            ],
        });
        expect(unsourcedContainersProblem(ring)).toBe(
            `${containerSupplyMessage("Car 1", "sourced")} ${containerSupplyMessage("Car 2", "sourced")}`,
        );
    });

    it("refuses stated contents alone, and keeps them as starting stock beside a real source", () => {
        const alone = gearsConfig({
            chests: [
                { id: 1, type: "car", contents: [{ slot: 1, item: PLATE, count: 100 }] },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 } },
            ],
        });
        expect(unsourcedContainersProblem(alone)).toBe(containerSupplyMessage("Car 1", "sourced"));

        const supplied = gearsConfig({
            chests: [
                { id: 10, type: "infinity-chest", item_filter: [{ item_name: PLATE, request_count: 100 }] },
                { id: 1, type: "car", contents: [{ slot: 1, item: PLATE, count: 100 }] },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 10, source: { type: "chest", id: 10 }, sink: { type: "chest", id: 1 } },
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 } },
            ],
        });
        expect(unsourcedContainersProblem(supplied)).toBeNull();
        expect(() => assertBuildChecks(supplied)).not.toThrow();
    });

    it("refuses a wagon with red bar 0 and a car with every slot blocked even when an inserter fills them", () => {
        const wagon_bar_0 = gearsConfig({
            chests: [
                { id: 10, type: "infinity-chest", item_filter: [{ item_name: PLATE, request_count: 100 }] },
                { id: 1, type: "cargo-wagon", slot_filters: Array.from({ length: 40 }, (_, i) => ({ slot: i + 1, blocked: true as const })) },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 10, source: { type: "chest", id: 10 }, sink: { type: "chest", id: 1 } },
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 } },
            ],
        });
        expect(unsourcedContainersProblem(wagon_bar_0)).toBe(containerSupplyMessage("Cargo wagon 1", "sourced"));

        const car_blocked = gearsConfig({
            chests: [
                { id: 10, type: "infinity-chest", item_filter: [{ item_name: PLATE, request_count: 100 }] },
                { id: 1, type: "car", slot_filters: Array.from({ length: 80 }, (_, i) => ({ slot: i + 1, blocked: true as const })) },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 10, source: { type: "chest", id: 10 }, sink: { type: "chest", id: 1 } },
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 } },
            ],
        });
        expect(unsourcedContainersProblem(car_blocked)).toBe(containerSupplyMessage("Car 1", "sourced"));
    });

    it("refuses a fed infinity chest whose settings supply nothing, naming only that chest behind a car", () => {
        const config = gearsConfig({
            chests: [
                { id: 10, type: "infinity-chest", item_filter: [{ item_name: PLATE, request_count: 100 }] },
                { id: 1, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
                { id: 2, type: "car" },
                { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 10, source: { type: "chest", id: 10 }, sink: { type: "chest", id: 1 } },
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "chest", id: 2 } },
                { id: 2, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 } },
                { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 } },
            ],
        });
        expect(unsourcedContainersProblem(config)).toBe(containerSupplyMessage("Infinity chest 1", "nothing"));
    });
});

describe("import marks unsourced and removing containers as incomplete", () => {
    it("names an unfilled wagon unloading onto a belt and an unfilled car in a chain or ring", () => {
        const wagon_belt = readBlueprint([
            at(50, "cargo-wagon", 0, 1.5, { orientation: 0 }),
            arm(10, 1.5, 1.5),
            ...north(100, 2.5),
            arm(11, 3.5, 1.5),
            gearsMachine(5.5),
            arm(12, 7.5, 1.5),
            voidSink(52, 8.5),
        ]);
        expect(wagon_belt.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced" }]);
        expect(wagon_belt.read.status).toBe("partial");
        if (wagon_belt.read.status === "partial") {
            expect(wagon_belt.read.missing).toContainEqual({ kind: "unsourced-chest", chest: { entity_number: 50, kind: "sourced" } });
        }

        // Chain: unfilled car 51 -> car 50 -> machine: only car 51 is named.
        const chain = readBlueprint([
            at(51, "car", -1.5, 1.5, { orientation: 0 }),
            arm(9, -0.5, 1.5),
            at(50, "car", 0.5, 1.5, { orientation: 0 }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(chain.build.unsourced_chests).toEqual([{ entity_number: 51, kind: "sourced" }]);
        expect(chain.read.status).toBe("partial");

        // Ring: car 51 <-> car 50 -> machine: both cars are named.
        const ring = readBlueprint([
            at(51, "car", -1.5, 1.5, { orientation: 0 }),
            arm(9, -0.5, 1.5),
            at(8, "stack-inserter", -0.5, 0.5, WEST),
            at(50, "car", 0.5, 1.5, { orientation: 0 }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(ring.build.unsourced_chests).toEqual([
            { entity_number: 50, kind: "sourced" },
            { entity_number: 51, kind: "sourced" },
        ]);
        expect(ring.read.status).toBe("partial");
    });

    it("refuses stated contents alone in the import and accepts them beside a real source", () => {
        const alone = readBlueprint([
            at(50, "car", 0.5, 1.5, { orientation: 0 }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ], { 50: { contents: [{ slot: 1, item: PLATE, count: 100 }] } });
        expect(alone.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced" }]);
        expect(alone.read.status).toBe("partial");

        const fed = readBlueprint([
            stock(60, -1.5, 1.5, "iron-plate"),
            arm(9, -0.5, 1.5),
            at(50, "car", 0.5, 1.5, { orientation: 0 }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ], { 50: { contents: [{ slot: 1, item: COAL, count: 50 }] } });
        expect(fed.build.unsourced_chests).toBeUndefined();
        expect(fed.read.status).toBe("ready");
    });

    it("refuses an infinity chest with an omitted count or at-most row, and keeps at-most 100 in saved and exported blueprints", () => {
        const no_count = readBlueprint([
            at(50, "infinity-chest", 0.5, 1.5, { infinity_settings: { filters: [{ index: 1, name: "iron-plate", quality: "normal" }], remove_unfiltered_items: false } }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(no_count.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "nothing" }]);
        expect(no_count.read.status).toBe("partial");

        // An inserter-fed "at-most" infinity chest is also refused in import and in Check.
        const fed_at_most = readBlueprint([
            stock(60, -1.5, 1.5, "iron-plate"),
            arm(9, -0.5, 1.5),
            stock(50, 0.5, 1.5, "iron-plate", 100, "at-most"),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(fed_at_most.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "nothing" }]);
        expect(fed_at_most.read.status).toBe("partial");
        const fed_at_most_id = fed_at_most.read.numbers.chests[50];
        const fed_at_most_cfg = ConfigSchema.parse({
            setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
            machines: fed_at_most.build.machines,
            belts: fed_at_most.build.belts,
            chests: fed_at_most.build.chests,
            inserters: fed_at_most.build.inserters,
        });
        expect(() => validateConfig(fed_at_most_cfg)).toThrow(containerSupplyMessage(`Infinity chest ${fed_at_most_id}`, "nothing"));

        // An "at-most" chest beside a real supplying infinity chest is refused in import and in Check.
        const at_most_beside_stocked = readBlueprint([
            stock(50, 0.5, 1.5, "iron-plate", 100, "at-most"),
            arm(10, 1.5, 1.5),
            stock(51, 3.5, -1.5, "iron-plate", 100, "at-least"),
            at(11, "stack-inserter", 3.5, -0.5, { direction: 0, quality: "legendary" }),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(at_most_beside_stocked.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "nothing" }]);
        expect(at_most_beside_stocked.read.status).toBe("partial");
        const at_most_chest = at_most_beside_stocked.build.chests.find(c => c.id === at_most_beside_stocked.read.numbers.chests[50]);
        expect(at_most_chest).toMatchObject({ type: "infinity-chest", item_filter: [{ item_name: PLATE, request_count: 0 }] });
        const check_cfg = ConfigSchema.parse({
            setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
            machines: at_most_beside_stocked.build.machines,
            belts: at_most_beside_stocked.build.belts,
            chests: at_most_beside_stocked.build.chests,
            inserters: at_most_beside_stocked.build.inserters,
        });
        expect(() => validateConfig(check_cfg)).toThrow(containerSupplyMessage(`Infinity chest ${at_most_chest!.id}`, "nothing"));

        // One chest with "at-most 100 copper-plate" beside "at-least 100 iron-plate": only iron-plate is supplied in Config,
        // while the saved build (after save/reopen) and stored blueprint keep "at-most 100".
        const mixed_entities = [
            at(50, "infinity-chest", 0.5, 1.5, {
                infinity_settings: {
                    remove_unfiltered_items: false,
                    filters: [
                        { index: 1, name: "copper-plate", quality: "normal", count: 100, mode: "at-most" },
                        { index: 2, name: "iron-plate", quality: "normal", count: 100, mode: "at-least" },
                    ],
                },
            }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ];
        const mixed_text = encode(blueprintOf(mixed_entities));
        const mixed_inputs = { research: RESEARCH, answers: {}, setpoint: { item: GEAR, items_per_second: 1, copies: 1 } };
        const mixed_build = importOf(mixed_text, mixed_inputs as never);
        expect(mixed_build.unsourced_chests).toBeUndefined();
        const mixed_stored = storedBuildOfPaste(mixed_text, mixed_inputs as never, mixed_build, DATA, { items_per_second: 1 });
        if ("kind" in mixed_stored) throw new Error(mixed_stored.problem);
        const serialized = JSON.parse(JSON.stringify(mixed_stored)) as typeof mixed_stored;
        const reopened = readStoredBuild(serialized, DATA);
        if (reopened.kind !== "read") throw new Error("expected read");
        expect(reopened.status).toBe("ready");
        if (reopened.status === "ready") {
            const chest_row = reopened.config.chests!.find(c => c.id === reopened.numbers.chests[50]);
            expect(chest_row).toMatchObject({
                type: "infinity-chest",
                item_filter: [
                    { item_name: COPPER, request_count: 0 },
                    { item_name: PLATE, request_count: 100 },
                ],
            });
            expect(() => validateConfig(reopened.config)).not.toThrow();
        }
        const saved_chest = serialized.entities.find(e => e.entity_number === 50);
        expect(saved_chest?.kind === "chest" ? saved_chest.infinity_settings?.filters : undefined).toEqual([
            { index: 1, name: "copper-plate", quality: "normal", count: 100, mode: "at-most" },
            { index: 2, name: "iron-plate", quality: "normal", count: 100, mode: "at-least" },
        ]);
        const exported = decodeBlueprintFileBrowser(storedBlueprint(mixed_text, mixed_build)).blueprint!;
        const exported_chest = exported.entities.find(e => e.entity_number === 50) as { infinity_settings?: { filters?: unknown[] } };
        expect(exported_chest.infinity_settings?.filters).toEqual([
            { index: 1, name: "copper-plate", quality: "normal", count: 100, mode: "at-most" },
            { index: 2, name: "iron-plate", quality: "normal", count: 100, mode: "at-least" },
        ]);
    });

    it("refuses a chest filled only by a loader (naming the loader in import and normal refusal in Check) and accepts one also filled by an inserter", () => {
        const only = (name: string): Raw => ({
            use_filters: true, filter_mode: "whitelist",
            filters: [{ index: 1, name, quality: "normal", comparator: "=" }],
        });
        const loader_belt = readBlueprint([
            at(100, "turbo-transport-belt", -2.5, 1.5, { direction: 4 }),
            at(101, "turbo-transport-belt", -1.5, 1.5, { direction: 4 }),
            at(50, "turbo-loader", 0, 1.5, { direction: 4, type: "input" }),
            at(51, "steel-chest", 1.5, 1.5),
            arm(10, 2.5, 1.5, only("iron-plate")),
            ...north(110, 3.5),
            arm(11, 4.5, 1.5),
            gearsMachine(6.5),
            arm(12, 8.5, 1.5),
            voidSink(52, 9.5),
        ]);
        expect(loader_belt.build.unsourced_chests).toEqual([{ entity_number: 51, kind: "sourced", loader_fed: true }]);
        expect(loader_belt.read.status).toBe("partial");
        const chest_id = loader_belt.read.numbers.chests[51];
        const loader_belt_cfg = ConfigSchema.parse({
            setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
            machines: loader_belt.build.machines,
            belts: loader_belt.build.belts,
            chests: loader_belt.build.chests,
            inserters: loader_belt.build.inserters,
        });
        expect(() => validateConfig(loader_belt_cfg)).toThrow(containerSupplyMessage(`Chest ${chest_id}`, "sourced"));

        const loader_machine = readBlueprint([
            at(100, "turbo-transport-belt", -2.5, 1.5, { direction: 4 }),
            at(101, "turbo-transport-belt", -1.5, 1.5, { direction: 4 }),
            at(50, "turbo-loader", 0, 1.5, { direction: 4, type: "input" }),
            at(51, "steel-chest", 1.5, 1.5),
            arm(10, 2.5, 1.5),
            gearsMachine(4.5),
            arm(12, 6.5, 1.5),
            voidSink(52, 7.5),
        ]);
        expect(loader_machine.build.unsourced_chests).toEqual([{ entity_number: 51, kind: "sourced", loader_fed: true }]);
        expect(loader_machine.read.status).toBe("partial");

        // A chest filled by both a loader and a real inserter is sourced and not refused.
        const loader_and_inserter = readBlueprint([
            at(100, "turbo-transport-belt", -2.5, 1.5, { direction: 4 }),
            at(101, "turbo-transport-belt", -1.5, 1.5, { direction: 4 }),
            at(50, "turbo-loader", 0, 1.5, { direction: 4, type: "input" }),
            stock(60, 1.5, -0.5, "iron-plate"),
            at(9, "stack-inserter", 1.5, 0.5, { direction: 0, quality: "legendary" }),
            at(51, "steel-chest", 1.5, 1.5),
            arm(10, 2.5, 1.5),
            gearsMachine(4.5),
            arm(12, 6.5, 1.5),
            voidSink(52, 7.5),
        ]);
        expect(loader_and_inserter.build.unsourced_chests).toBeUndefined();
        const ready_read = loader_and_inserter.read;
        expect(ready_read.status).toBe("ready");
        if (ready_read.status === "ready") {
            expect(() => validateConfig(ready_read.config)).not.toThrow();
        }
    });

    it("refuses a container whose feeder whitelist excludes every item from its upstream source", () => {
        const only = (name: string): Raw => ({
            use_filters: true, filter_mode: "whitelist",
            filters: [{ index: 1, name, quality: "normal", comparator: "=" }],
        });
        const filtered_out = readBlueprint([
            stock(60, -1.5, 1.5, "copper-plate"),
            arm(9, -0.5, 1.5, only("iron-plate")),
            at(50, "car", 0.5, 1.5, { orientation: 0 }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(filtered_out.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced" }]);
        expect(filtered_out.read.status).toBe("partial");
        const car_id = filtered_out.read.numbers.chests[50];
        const cfg = ConfigSchema.parse({
            setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
            machines: filtered_out.build.machines,
            belts: filtered_out.build.belts,
            chests: filtered_out.build.chests,
            inserters: filtered_out.build.inserters,
        });
        expect(() => assertBuildChecks(cfg)).toThrow(containerSupplyMessage(`Car ${car_id}`, "sourced"));
    });

    it("refuses an emptied steel chest with bar 0 while keeping its no-slots note", () => {
        const bar_zero = readBlueprint([
            at(50, "steel-chest", 0.5, 1.5, { bar: 0 }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(bar_zero.build.notes).toContainEqual(expect.objectContaining({ code: "chest:no-slots", entity_number: 50 }));
        expect(bar_zero.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced" }]);
        expect(bar_zero.read.status).toBe("partial");
    });

    it("treats an unlisted requester chest with active requests as supplying itself", () => {
        const requester = (n: number, x: number, y: number, items: string[]) => at(n, "requester-chest", x, y, {
            request_filters: {
                sections: [{
                    index: 1,
                    filters: items.map((name, i) => ({ index: i + 1, name, quality: "normal", comparator: "=", count: 100 })),
                }],
            },
        });

        // Active copper requester whose arm into a gear assembler is left out beside a real iron supply.
        const beside_iron = readBlueprint([
            stock(60, 0.5, 1.5, "iron-plate"),
            arm(10, 1.5, 1.5),
            requester(50, 3.5, -1.5, ["copper-plate"]),
            at(11, "stack-inserter", 3.5, -0.5, { direction: 0, quality: "legendary" }),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(beside_iron.build.unsourced_chests).toBeUndefined();
        expect(beside_iron.read.status).toBe("ready");

        // Active iron + copper requester unloading onto a belt.
        const onto_belt = readBlueprint([
            requester(50, 0.5, 1.5, ["iron-plate", "copper-plate"]),
            arm(10, 1.5, 1.5),
            ...north(100, 2.5),
            arm(11, 3.5, 1.5),
            gearsMachine(5.5),
            arm(12, 7.5, 1.5),
            voidSink(52, 8.5),
        ]);
        expect(onto_belt.build.unsourced_chests).toBeUndefined();
    });

    it("enforces physical slot counts and red bars uniformly across every container type, listed or unlisted, with 0, 1, or 2 items brought", () => {
        type BarSetting = "absent" | 0 | 4;
        type BroughtCount = 0 | 1 | 2;
        type ContainerCase = {
            label: string;
            prototype: string;
            wide?: boolean;
            vehicle?: boolean;
            extra?: Raw;
        };

        const active_request: Raw = {
            request_filters: {
                sections: [{
                    index: 1,
                    filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=", count: 100 }],
                }],
            },
        };
        const infinity_control: Raw = {
            infinity_settings: {
                remove_unfiltered_items: false,
                filters: [{ index: 1, name: "iron-plate", quality: "normal", count: 100, mode: "at-least" }],
            },
        };

        const ORDINARY: ContainerCase[] = [
            "wooden-chest", "iron-chest", "steel-chest",
            "buffer-chest", "storage-chest", "passive-provider-chest", "active-provider-chest",
        ].map(prototype => ({ label: prototype, prototype }));
        const ALL_CASES: ContainerCase[] = [
            ...ORDINARY,
            { label: "requester-chest (no request)", prototype: "requester-chest" },
            { label: "requester-chest (active request)", prototype: "requester-chest", extra: active_request },
            { label: "car", prototype: "car", wide: true, vehicle: true, extra: { orientation: 0 } },
            { label: "tank", prototype: "tank", wide: true, vehicle: true, extra: { orientation: 0 } },
            { label: "cargo-wagon", prototype: "cargo-wagon", wide: true, vehicle: true, extra: { orientation: 0 } },
            { label: "infinity-chest (control)", prototype: "infinity-chest", extra: infinity_control },
        ];

        const makeContainer = (spec: ContainerCase, bar: BarSetting): RawEntity => {
            const extra: Raw = { ...(spec.extra ?? {}) };
            if (bar !== "absent") {
                if (spec.vehicle) extra.inventory = { bar };
                else extra.bar = bar;
            }
            return at(50, spec.prototype, spec.wide ? 0 : 0.5, 1.5, extra);
        };

        const feederEntities = (wide: boolean, brought: BroughtCount, single_item = "iron-plate"): RawEntity[] => {
            if (brought === 0) return [];
            const filters = brought === 1
                ? [{ index: 1, name: single_item, quality: "normal", count: 100, mode: "at-least" }]
                : [
                    { index: 1, name: "iron-plate", quality: "normal", count: 100, mode: "at-least" },
                    { index: 2, name: "copper-plate", quality: "normal", count: 100, mode: "at-least" },
                ];
            return [
                at(60, "infinity-chest", wide ? -2.5 : -1.5, 1.5, { infinity_settings: { remove_unfiltered_items: false, filters } }),
                arm(9, wide ? -1.5 : -0.5, 1.5),
            ];
        };

        const runMachineTaker = (spec: ContainerCase, bar: BarSetting, brought: BroughtCount, single_item = "iron-plate") => {
            const result = readBlueprint([
                ...feederEntities(spec.wide === true, brought, single_item),
                makeContainer(spec, bar),
                arm(10, 1.5, 1.5),
                gearsMachine(3.5),
                arm(12, 5.5, 1.5),
                voidSink(52, 6.5),
            ]);
            const listed = result.build.entities.find(e => e.entity_number === 50)?.row?.list === "chests";
            const refused = result.build.unsourced_chests?.some(c => c.entity_number === 50) === true;
            const incoming_requester_blocker = result.build.requester_blockers?.some(b => b.entity_number === 50 && b.reason === "incoming") === true;
            const notes = result.build.notes.filter(n => n.entity_number === 50).map(n => n.code);
            return { listed, refused, incoming_requester_blocker, notes, status: result.read.status };
        };

        const runBlankBeltTaker = (spec: ContainerCase, bar: BarSetting) => {
            const result = readBlueprint([
                makeContainer(spec, bar),
                arm(10, 1.5, 1.5),
                ...north(100, 2.5),
                arm(11, 3.5, 1.5),
                gearsMachine(5.5),
                arm(12, 7.5, 1.5),
                voidSink(52, 8.5),
            ]);
            const listed = result.build.entities.find(e => e.entity_number === 50)?.row?.list === "chests";
            const refused = result.build.unsourced_chests?.some(c => c.entity_number === 50) === true;
            const notes = result.build.notes.filter(n => n.entity_number === 50).map(n => n.code);
            return { listed, refused, notes, status: result.read.status };
        };

        const BARS: readonly BarSetting[] = ["absent", 0, 4];
        const BROUGHT: readonly BroughtCount[] = [0, 1, 2];

        for (const spec of ALL_CASES) {
            for (const bar of BARS) {
                for (const brought of BROUGHT) {
                    const row = runMachineTaker(spec, bar, brought);
                    if (spec.label === "infinity-chest (control)") {
                        expect(row.listed, `${spec.label} bar=${bar} brought=${brought}`).toBe(true);
                        expect(row.refused, `${spec.label} bar=${bar} brought=${brought}`).toBe(false);
                        continue;
                    }
                    if (spec.label === "requester-chest (active request)") {
                        if (brought === 0) {
                            expect(row.listed, `${spec.label} bar=${bar} brought=0`).toBe(true);
                            expect(row.refused, `${spec.label} bar=${bar} brought=0`).toBe(false);
                        } else {
                            expect(row.incoming_requester_blocker, `${spec.label} bar=${bar} brought=${brought}`).toBe(true);
                            expect(row.refused, `${spec.label} bar=${bar} brought=${brought}`).toBe(false);
                        }
                        continue;
                    }
                    if (spec.label === "car" || spec.label === "tank") {
                        expect(row.listed, `${spec.label} bar=${bar} brought=${brought}`).toBe(true);
                        expect(row.refused, `${spec.label} bar=${bar} brought=${brought}`).toBe(brought === 0);
                        continue;
                    }
                    if (spec.label === "cargo-wagon") {
                        expect(row.listed, `${spec.label} bar=${bar} brought=${brought}`).toBe(true);
                        expect(row.refused, `${spec.label} bar=${bar} brought=${brought}`).toBe(brought === 0 || bar === 0);
                        continue;
                    }
                    // Ordinary and logistic chests (including requester-chest without requests).
                    const is_no_req = spec.label === "requester-chest (no request)";
                    const expect_listed = bar !== 0 && brought !== 2 && !(is_no_req && brought === 0);
                    expect(row.listed, `${spec.label} bar=${bar} brought=${brought} listed`).toBe(expect_listed);
                    expect(row.refused, `${spec.label} bar=${bar} brought=${brought} refused`).toBe(brought === 0 || bar === 0);
                    if (brought === 2 || (is_no_req && brought === 0)) {
                        expect(row.notes, `${spec.label} bar=${bar} brought=${brought} keeps item-unknown`).toContain("chest:item-unknown");
                    } else if (bar === 0) {
                        expect(row.notes, `${spec.label} bar=0 brought=${brought} keeps no-slots`).toContain("chest:no-slots");
                    }
                }

                // Unlisted 0-brought (blank belt taker) and unlisted 1-brought (mismatched copper->gears) for ordinary/logistic chests.
                if (spec.label !== "infinity-chest (control)" && spec.label !== "requester-chest (active request)" && !spec.vehicle) {
                    const unlisted_zero = runBlankBeltTaker(spec, bar);
                    expect(unlisted_zero.listed, `${spec.label} unlisted 0-brought bar=${bar}`).toBe(false);
                    expect(unlisted_zero.refused, `${spec.label} unlisted 0-brought bar=${bar}`).toBe(true);
                    expect(unlisted_zero.notes, `${spec.label} unlisted 0-brought bar=${bar}`).toContain("chest:item-unknown");

                    const unlisted_one = runMachineTaker(spec, bar, 1, "copper-plate");
                    expect(unlisted_one.listed, `${spec.label} unlisted 1-brought bar=${bar}`).toBe(false);
                    expect(unlisted_one.refused, `${spec.label} unlisted 1-brought bar=${bar}`).toBe(bar === 0);
                    expect(unlisted_one.notes, `${spec.label} unlisted 1-brought bar=${bar}`).toContain("chest:item-unknown");
                }
            }
        }

        // Unlisted active requester (arm left out beside real iron supply) for bar absent, 0, and 4.
        for (const bar of BARS) {
            const extra: Raw = {
                request_filters: {
                    sections: [{
                        index: 1,
                        filters: [{ index: 1, name: "copper-plate", quality: "normal", comparator: "=", count: 100 }],
                    }],
                },
                ...(bar !== "absent" ? { bar } : {}),
            };
            const res = readBlueprint([
                stock(60, 0.5, 1.5, "iron-plate"),
                arm(10, 1.5, 1.5),
                at(50, "requester-chest", 3.5, -1.5, extra),
                at(11, "stack-inserter", 3.5, -0.5, { direction: 0, quality: "legendary" }),
                gearsMachine(3.5),
                arm(12, 5.5, 1.5),
                voidSink(52, 6.5),
            ]);
            expect(res.build.entities.find(e => e.entity_number === 50)?.row?.list === "chests", `unlisted active requester bar=${bar}`).toBe(false);
            expect(res.build.unsourced_chests, `unlisted active requester bar=${bar}`).toBeUndefined();
            expect(res.read.status, `unlisted active requester bar=${bar}`).toBe("ready");
        }
    });
});
