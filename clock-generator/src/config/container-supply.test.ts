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
import { infinitySupply, supplyOfChest, unsourcedContainers, unsourcedContainersProblem, type ContainerSupply, type SupplyMove } from "./container-supply";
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

function readBlueprint(
    entities: RawEntity[],
    chest_overrides?: Record<number, { contents?: unknown[]; remove_cargo?: boolean }>,
    lane_values?: Record<string, { item?: unknown }>,
    setpoint_item = GEAR,
) {
    const text = encode(blueprintOf(entities));
    const inputs = {
        research: RESEARCH,
        answers: {},
        setpoint: { item: setpoint_item, items_per_second: 1, copies: 1 },
        ...(chest_overrides && { chest_overrides: chest_overrides as never }),
        ...(lane_values && { lane_values: lane_values as never }),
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
            [1, supplyOfChest({ id: 1, type: "car" })],
            [2, supplyOfChest({ id: 2, type: "car" })],
            [3, supplyOfChest({ id: 3, type: "car" })],
            [4, supplyOfChest({ id: 4, type: "car" })],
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
        expect(unsourcedContainersProblem(wagon_bar_0)).toBe(containerSupplyMessage("Cargo wagon 1", "sourced", "closed-slots"));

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
        expect(unsourcedContainersProblem(car_blocked)).toBe(containerSupplyMessage("Car 1", "sourced", "closed-slots"));

        // A car with all 80 slots filtered to copper-plate fed iron-plate gets the slots-reject reason.
        const car_wrong_filter = gearsConfig({
            chests: [
                { id: 10, type: "infinity-chest", item_filter: [{ item_name: PLATE, request_count: 100 }] },
                { id: 1, type: "car", slot_filters: Array.from({ length: 80 }, (_, i) => ({ slot: i + 1, item: COPPER })) },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 10, source: { type: "chest", id: 10 }, sink: { type: "chest", id: 1 } },
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 } },
            ],
        });
        expect(unsourcedContainersProblem(car_wrong_filter)).toBe(containerSupplyMessage("Car 1", "sourced", "slots-reject"));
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

        // An inserter-fed "at-most" infinity chest is also refused in import (with at-most reason) and in Check.
        const fed_at_most = readBlueprint([
            stock(60, -1.5, 1.5, "iron-plate"),
            arm(9, -0.5, 1.5),
            stock(50, 0.5, 1.5, "iron-plate", 100, "at-most"),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(fed_at_most.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "nothing", reason: "at-most" }]);
        expect(containerSupplyMessage("Infinity chest 1", "nothing", "at-most")).toContain('"at most" filter supplies nothing');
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

        // An "at-most" chest beside a real supplying infinity chest is refused in import (with at-most reason) and in Check.
        const at_most_beside_stocked = readBlueprint([
            stock(50, 0.5, 1.5, "iron-plate", 100, "at-most"),
            arm(10, 1.5, 1.5),
            stock(51, 3.5, -1.5, "iron-plate", 100, "at-least"),
            at(11, "stack-inserter", 3.5, -0.5, { direction: 0, quality: "legendary" }),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(at_most_beside_stocked.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "nothing", reason: "at-most" }]);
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
        expect(loader_belt.build.unsourced_chests).toEqual([{ entity_number: 51, kind: "sourced", reason: "loader" }]);
        expect(loader_belt.read.status).toBe("partial");
        // Without a simulated incoming item, the empty steel chest is unlisted in the config and refused in import.
        expect(loader_belt.build.entities.find(e => e.entity_number === 51)?.row).toBeUndefined();
        expect(loader_belt.build.notes).toContainEqual(expect.objectContaining({ code: "chest:item-unknown", entity_number: 51 }));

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
        expect(loader_machine.build.unsourced_chests).toEqual([{ entity_number: 51, kind: "sourced", reason: "loader" }]);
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
        expect(bar_zero.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced", reason: "closed-slots" }]);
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
                    const expect_listed = bar !== 0 && brought === 1;
                    expect(row.listed, `${spec.label} bar=${bar} brought=${brought} listed`).toBe(expect_listed);
                    expect(row.refused, `${spec.label} bar=${bar} brought=${brought} refused`).toBe(brought === 0 || bar === 0);
                    if (bar === 0) {
                        expect(row.notes, `${spec.label} bar=0 brought=${brought} keeps no-slots`).toContain("chest:no-slots");
                    } else if (brought !== 1) {
                        expect(row.notes, `${spec.label} bar=${bar} brought=${brought} keeps item-unknown`).toContain("chest:item-unknown");
                    }
                }

                // Unlisted 0-brought (blank belt taker) and unlisted 1-brought (mismatched copper->gears) for ordinary/logistic chests.
                if (spec.label !== "infinity-chest (control)" && spec.label !== "requester-chest (active request)" && !spec.vehicle) {
                    const expected_note = bar === 0 ? "chest:no-slots" : "chest:item-unknown";
                    const unlisted_zero = runBlankBeltTaker(spec, bar);
                    expect(unlisted_zero.listed, `${spec.label} unlisted 0-brought bar=${bar}`).toBe(false);
                    expect(unlisted_zero.refused, `${spec.label} unlisted 0-brought bar=${bar}`).toBe(true);
                    expect(unlisted_zero.notes, `${spec.label} unlisted 0-brought bar=${bar}`).toContain(expected_note);

                    // A 1-brought chest with a mismatched machine taker is now listed with its brought item (bar !== 0), because takers no longer add items.
                    const one_mismatched = runMachineTaker(spec, bar, 1, "copper-plate");
                    expect(one_mismatched.listed, `${spec.label} mismatched 1-brought bar=${bar}`).toBe(bar !== 0);
                    expect(one_mismatched.refused, `${spec.label} mismatched 1-brought bar=${bar}`).toBe(bar === 0);
                    if (bar === 0) expect(one_mismatched.notes, `${spec.label} mismatched 1-brought bar=0`).toContain("chest:no-slots");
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

    it("always names or stands behind a named container on made graphs, including missing source containers", () => {
        // Explicit case: a move from container 99 (missing from containers) with empty brings into unsourced container 1 must not hide container 1.
        const missing_from = new Map<number, ContainerSupply>([
            [1, { kind: "sourced", mayEnter: () => true }],
        ]);
        expect(unsourcedContainers(missing_from, [
            { from: 99, to: 1, brings: [] },
            { from: 1, to: null },
        ])).toEqual([{ id: 1, kind: "sourced" }]);

        // Deterministic PRNG over 200 made graphs with random container kinds, moves, and missing source IDs.
        let seed = 0x5eed1000;
        const nextInt = (bound: number) => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed % bound;
        };
        const ITEMS = [PLATE, COPPER, COAL];
        for (let trial = 0; trial < 200; trial += 1) {
            const count = 1 + nextInt(8);
            const containers = new Map<number, ContainerSupply>();
            for (let id = 1; id <= count; id += 1) {
                const kind = nextInt(5);
                if (kind === 0) {
                    containers.set(id, infinitySupply([{ item: ITEMS[nextInt(ITEMS.length)], count: 100 }], false));
                } else if (kind === 1) {
                    containers.set(id, { kind: "nothing" });
                } else if (kind === 2) {
                    containers.set(id, { kind: "sourced", mayEnter: () => false });
                } else if (kind === 3) {
                    const wanted = ITEMS[nextInt(ITEMS.length)];
                    containers.set(id, { kind: "sourced", mayEnter: item => item.name === wanted.name });
                } else {
                    containers.set(id, { kind: "sourced", mayEnter: () => true });
                }
            }
            const moves: SupplyMove[] = [];
            const move_count = 1 + nextInt(count * 3);
            for (let m = 0; m < move_count; m += 1) {
                const from_roll = nextInt(count + 3);
                const from = from_roll === 0 ? null : from_roll > count ? 100 + from_roll : from_roll;
                const to_roll = nextInt(count + 2);
                const to = to_roll === 0 || to_roll > count ? null : to_roll;
                const item_roll = nextInt(4);
                const brings = item_roll === 0 ? undefined : item_roll === 1 ? [] : [ITEMS[nextInt(ITEMS.length)]];
                moves.push({ from, to, ...(brings !== undefined && { brings }) });
            }
            const result = unsourcedContainers(containers, moves, ITEMS);
            const named = new Set(result.map(entry => entry.id));

            // Every named container must exist in containers and have a taker.
            for (const entry of result) {
                expect(containers.has(entry.id), `trial ${trial}: named missing container ${entry.id}`).toBe(true);
                expect(moves.some(move => move.from === entry.id), `trial ${trial}: named untaken container ${entry.id}`).toBe(true);
            }
            // Compute reachability from named over all container-to-container moves and check every unsourced taken container is covered.
            const reachable_from_named = new Set(named);
            const queue = [...named];
            for (let cur = queue.pop(); cur !== undefined; cur = queue.pop()) {
                for (const move of moves) {
                    if (move.from === cur && move.to !== null && !reachable_from_named.has(move.to)) {
                        reachable_from_named.add(move.to);
                        queue.push(move.to);
                    }
                }
            }
            const has_any_source = [...containers.values()].some(c => c.kind === "itself")
                || moves.some(move => (move.from === null || !containers.has(move.from)) && move.to !== null && containers.has(move.to));
            const has_any_taken = [...containers.keys()].some(id => moves.some(move => move.from === id));
            if (!has_any_source && has_any_taken) {
                expect(result.length, `trial ${trial}: unsourced graph named nothing`).toBeGreaterThan(0);
            }
            for (const [id, supply] of containers) {
                if (!moves.some(move => move.from === id)) continue;
                if (supply.kind === "nothing" || (supply.kind === "sourced" && !ITEMS.some(supply.mayEnter) && !supply.mayEnter({ name: "", quality: "normal" }))) {
                    expect(reachable_from_named.has(id), `trial ${trial}: unsourced emptied container ${id} was hidden`).toBe(true);
                }
            }
        }
    });

    it("agrees between import and Check for spoilage, quality-module outputs, burnt fuel, impossible filters, and empty belts", () => {
        const only = (name: string, quality = "normal"): Raw => ({
            use_filters: true,
            filter_mode: "whitelist",
            filters: [{ index: 1, name, quality, comparator: "=" }],
        });
        const runBoth = (
            label: string,
            entities: RawEntity[],
            expected_refused: boolean,
            opts: { lane_values?: Record<string, { item?: unknown }>; setpoint?: typeof GEAR; target_chest?: number } = {},
        ) => {
            const target_entity = opts.target_chest ?? 50;
            const setpoint = opts.setpoint ?? GEAR;
            const { build, read } = readBlueprint(entities, undefined, opts.lane_values, setpoint);
            const import_refused = build.unsourced_chests?.some(c => c.entity_number === target_entity) === true;
            expect(import_refused, `${label}: import`).toBe(expected_refused);
            const cfg = ConfigSchema.parse({
                setpoint: { item: setpoint, items_per_second: 1, copies: 1 },
                machines: build.machines,
                belts: build.belts,
                chests: build.chests,
                inserters: build.inserters,
                ...(build.drills?.length ? { drills: { configs: build.drills } } : {}),
            });
            const check_problem = unsourcedContainersProblem(cfg);
            expect(check_problem !== null, `${label}: check (${check_problem})`).toBe(expected_refused);
            return { build, read, check_problem };
        };

        // Biochamber inserter filtered to spoilage -> chest -> sink (must not refuse).
        runBoth("biochamber spoilage filter", [
            stock(70, -4.5, 1.5, "yumako"),
            arm(71, -3.5, 1.5),
            stock(72, -1.5, -1.5, "nutrients"),
            at(73, "stack-inserter", -1.5, -0.5, { direction: 0, quality: "legendary" }),
            at(2, "biochamber", -1.5, 1.5, { recipe: "yumako-processing" }),
            arm(9, 0.5, 1.5, only("spoilage")),
            at(50, "car", 1.5, 1.5, { orientation: 0 }),
            arm(10, 2.5, 1.5),
            voidSink(52, 3.5),
        ], false, { setpoint: itemRef("yumako-mash") });

        // Electric assembling machine (iron-gear-wheel) -> inserter filtered to uncommon iron-gear-wheel -> car -> sink (must not refuse).
        runBoth("quality-module product filter", [
            stock(70, -4.5, 1.5, "iron-plate"),
            arm(71, -3.5, 1.5),
            at(2, "assembling-machine-3", -1.5, 1.5, { recipe: "iron-gear-wheel" }),
            arm(9, 0.5, 1.5, only("iron-gear-wheel", "uncommon")),
            at(50, "car", 1.5, 1.5, { orientation: 0 }),
            arm(10, 2.5, 1.5),
            voidSink(52, 3.5),
        ], false);

        // Burner stone-furnace -> inserter filtered to burnt fuel -> car -> sink (must not refuse).
        runBoth("burner machine burnt-fuel filter", [
            stock(70, -4.5, 1.5, "iron-ore"),
            arm(71, -3.5, 1.5),
            stock(72, -2, -0.5, "coal"),
            at(73, "stack-inserter", -2, 0.5, { direction: 0, quality: "legendary" }),
            at(2, "stone-furnace", -2, 2),
            arm(9, -0.5, 1.5, only("depleted-uranium-fuel-cell")),
            at(50, "car", 0.5, 1.5, { orientation: 0 }),
            arm(10, 1.5, 1.5),
            voidSink(52, 2.5),
        ], false, { setpoint: PLATE });

        // Belt carrying nutrients -> inserter filtered to spoilage -> car -> sink (must not refuse).
        runBoth("belt carrying nutrients filtered to spoilage", [
            ...north(200, -1.5),
            arm(9, -0.5, 1.5, only("spoilage")),
            at(50, "car", 0.5, 1.5, { orientation: 0 }),
            arm(10, 1.5, 1.5),
            voidSink(52, 2.5),
        ], false, { lane_values: { "200:1": { item: itemRef("nutrients") }, "200:2": { item: null } } });

        // Electric assembling machine (iron-gear-wheel) -> inserter filtered to copper-plate (impossible) -> car -> sink (must refuse).
        runBoth("impossible filter on electric machine", [
            stock(70, -4.5, 1.5, "iron-plate"),
            arm(71, -3.5, 1.5),
            at(2, "assembling-machine-3", -1.5, 1.5, { recipe: "iron-gear-wheel" }),
            arm(9, 0.5, 1.5, only("copper-plate")),
            at(50, "car", 1.5, 1.5, { orientation: 0 }),
            arm(10, 2.5, 1.5),
            voidSink(52, 3.5),
        ], true);

        // Copper infinity chest -> iron whitelist inserter -> car -> gear assembler (must refuse).
        runBoth("copper infinity chest with iron whitelist", [
            stock(60, -1.5, 1.5, "copper-plate"),
            arm(9, -0.5, 1.5, only("iron-plate")),
            at(50, "car", 0.5, 1.5, { orientation: 0 }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ], true);

        // Belt stated as empty on both lanes -> inserter -> car -> gear assembler (must refuse in both import and Check).
        runBoth("belt stated as empty", [
            ...north(200, -1.5),
            arm(9, -0.5, 1.5),
            at(50, "car", 0.5, 1.5, { orientation: 0 }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ], true, { lane_values: { "200:1": { item: null }, "200:2": { item: null } } });

        // In a hand-written Config, a belt row with only blank (null) lanes means unstated items (unknown), so Check does not refuse it.
        const blank_belt_cfg = gearsConfig({
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: null, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
            chests: [
                { id: 1, type: "car" },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 1, source: { type: "belt", id: 1 }, sink: { type: "chest", id: 1 } },
                { id: 2, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
                { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 } },
            ],
        });
        expect(unsourcedContainersProblem(blank_belt_cfg)).toBeNull();
    });

    it("lets the rocket silo continuous-removal message win over unsourced_chests while still refusing an unfilled silo", () => {
        // Fed rocket silo with continuous cargo removal and a taking inserter -> no unsourced_chests, read stays ready, Check gives exact silo text.
        const fed_removed = readBlueprint([
            stock(60, -5.5, 4.5, "iron-plate"),
            arm(9, -4.5, 4.5),
            at(50, "rocket-silo", 0.5, 4.5),
            arm(10, 5.5, 4.5),
            at(1, "assembling-machine-3", 7.5, 4.5, { recipe: "iron-gear-wheel" }),
            arm(12, 9.5, 4.5),
            at(52, "infinity-chest", 10.5, 4.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
        ], { 50: { remove_cargo: true } });
        expect(fed_removed.build.unsourced_chests).toBeUndefined();
        expect(fed_removed.read.status).toBe("ready");
        expect(() => ConfigSchema.parse({
            setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
            machines: fed_removed.build.machines,
            belts: fed_removed.build.belts,
            chests: fed_removed.build.chests,
            inserters: fed_removed.build.inserters,
        })).toThrow(/Turn off continuous cargo removal for this rocket silo\./);

        // Chain behind a continuous-removal silo: downstream car must not be falsely blamed in unsourced_chests.
        const chain_removed = readBlueprint([
            stock(60, -5.5, 4.5, "iron-plate"),
            arm(9, -4.5, 4.5),
            at(50, "rocket-silo", 0.5, 4.5),
            arm(10, 5.5, 4.5),
            at(51, "car", 6.5, 4.5, { orientation: 0 }),
            arm(11, 7.5, 4.5),
            at(1, "assembling-machine-3", 9.5, 4.5, { recipe: "iron-gear-wheel" }),
            arm(12, 11.5, 4.5),
            at(52, "infinity-chest", 12.5, 4.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
        ], { 50: { remove_cargo: true } });
        expect(chain_removed.build.unsourced_chests).toBeUndefined();

        // Direct call to unsourcedContainersProblem on a continuous-removal silo also gives the exact silo text.
        expect(unsourcedContainersProblem({
            chests: [
                { id: 1, type: "rocket-silo", remove_cargo: true },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { source: { type: "chest", id: 1 }, sink: { type: "chest", id: 2 } },
            ],
        })).toBe("An inserter takes items out of rocket silo 1, so nothing else can take its cargo out. Turn off continuous cargo removal for this rocket silo.");

        // Unfilled rocket silo without continuous cargo removal is still refused as unsourced.
        const unfilled_silo = readBlueprint([
            at(50, "rocket-silo", 0.5, 4.5),
            arm(10, 5.5, 4.5),
            at(1, "assembling-machine-3", 7.5, 4.5, { recipe: "iron-gear-wheel" }),
            arm(12, 9.5, 4.5),
            at(52, "infinity-chest", 10.5, 4.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
        ]);
        expect(unfilled_silo.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced", reason: "empty-silo" }]);
        expect(unfilled_silo.read.status).toBe("partial");

        // Empty infinity chest (no rows, removal off) tells the user to set an item with a count above 0, not to use an infinity chest.
        const empty_inf = readBlueprint([
            at(50, "infinity-chest", 0.5, 1.5, { infinity_settings: { remove_unfiltered_items: false, filters: [] } }),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(empty_inf.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced", reason: "empty-infinity" }]);
        const empty_inf_msg = containerSupplyMessage("Infinity chest 1", "sourced", "empty-infinity");
        expect(empty_inf_msg).toContain("Set an item with a count above 0");
        expect(empty_inf_msg).not.toContain("use an infinity chest");
    });

    it("refuses chests filled only by unsimulated or unknown sources in both import and Check, with the real reason", () => {
        const only = (name: string): Raw => ({
            use_filters: true,
            filter_mode: "whitelist",
            filters: [{ index: 1, name, quality: "normal", comparator: "=" }],
        });
        const downstreamBelt = (): RawEntity[] => [
            arm(10, 1.5, 1.5, only("iron-plate")),
            ...north(100, 2.5),
            arm(11, 3.5, 1.5),
            gearsMachine(5.5),
            arm(12, 7.5, 1.5),
            voidSink(52, 8.5),
        ];
        const downstreamMachine = (): RawEntity[] => [
            arm(10, 1.5, 1.5, only("iron-plate")),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ];
        const checkBuild = (entities: RawEntity[]) => {
            const { build, read } = readBlueprint(entities);
            const cfg = ConfigSchema.parse({
                setpoint: { item: GEAR, items_per_second: 1, copies: 1 },
                machines: build.machines,
                belts: build.belts,
                chests: build.chests,
                inserters: build.inserters,
                ...(build.drills?.length ? { drills: { configs: build.drills } } : {}),
            });
            return { build, read, check_problem: unsourcedContainersProblem(cfg) };
        };

        // Agricultural tower, nuclear reactor, and two-item steel chest — each onto a belt and into a machine.
        const cases: {
            label: string;
            source: RawEntity[];
            expected: { reason: "unknown-source" | "unsimulated-source"; source_entity?: number };
            message_re: RegExp;
        }[] = [
            {
                label: "agricultural tower",
                source: [at(60, "agricultural-tower", -2.5, 1.5), arm(9, -0.5, 1.5)],
                expected: { reason: "unknown-source" },
                message_re: /the inserter that should fill it takes from a place where the clock generator knows no source\. Use an infinity chest that supplies its item\./,
            },
            {
                label: "nuclear reactor",
                source: [at(60, "nuclear-reactor", -3.5, 1.5), arm(9, -0.5, 1.5)],
                expected: { reason: "unknown-source" },
                message_re: /the inserter that should fill it takes from a place where the clock generator knows no source\. Use an infinity chest that supplies its item\./,
            },
            {
                label: "two-item steel chest",
                source: [
                    stock(61, -1.5, -0.5, "iron-plate"),
                    at(62, "stack-inserter", -1.5, 0.5, { direction: 0, quality: "legendary" }),
                    stock(63, -1.5, 3.5, "copper-plate"),
                    at(64, "stack-inserter", -1.5, 2.5, { direction: 8, quality: "legendary" }),
                    at(60, "steel-chest", -1.5, 1.5),
                    arm(9, -0.5, 1.5, only("iron-plate")),
                ],
                expected: { reason: "unsimulated-source", source_entity: 60 },
                message_re: /Chest 1 is not simulated\. Use an infinity chest that supplies its item\./,
            },
        ];

        for (const test_case of cases) {
            for (const [sink_label, downstream] of [["belt", downstreamBelt()], ["machine", downstreamMachine()]] as const) {
                const { build, read, check_problem } = checkBuild([
                    ...test_case.source,
                    at(50, "steel-chest", 0.5, 1.5),
                    ...downstream,
                ]);
                expect(build.unsourced_chests, `${test_case.label} -> ${sink_label}`).toEqual([
                    { entity_number: 50, kind: "sourced", ...test_case.expected },
                ]);
                expect(read.status, `${test_case.label} -> ${sink_label} read`).toBe("partial");
                if (test_case.label === "two-item steel chest") {
                    expect(check_problem, `${test_case.label} -> ${sink_label} check`).toMatch(/Chest \d+ is emptied, and nothing in the build puts items into it\./);
                } else {
                    expect(build.entities.find(e => e.entity_number === 50)?.row, `${test_case.label} -> ${sink_label} unlisted`).toBeUndefined();
                }
                const msg = containerSupplyMessage("Chest 2", "sourced", test_case.expected.reason, "Chest 1");
                expect(msg, `${test_case.label} -> ${sink_label} msg`).toMatch(test_case.message_re);
            }
            const car_check = checkBuild([
                ...test_case.source,
                at(50, "car", 1, 1.5, { orientation: 0 }),
                arm(10, 2.5, 1.5, only("iron-plate")),
                gearsMachine(4.5),
                arm(12, 6.5, 1.5),
                voidSink(52, 7.5),
            ]);
            expect(car_check.build.unsourced_chests, `${test_case.label} -> car`).toEqual([
                { entity_number: 50, kind: "sourced", ...test_case.expected },
            ]);
            expect(car_check.check_problem, `${test_case.label} -> car check`).toMatch(/Car \d+ is emptied, and nothing in the build puts items into it\./);
        }

        // A chest that also has a real simulated source stays accepted in both import and Check.
        for (const [label, source] of [
            ["tower + real source", [at(60, "agricultural-tower", -3.5, 1.5), arm(9, -0.5, 1.5)]],
            ["two-item chest + real source", cases[2].source],
        ] as const) {
            const { build, read, check_problem } = checkBuild([
                ...source,
                at(50, "steel-chest", 0.5, 1.5),
                stock(70, 0.5, -0.5, "iron-plate"),
                at(71, "stack-inserter", 0.5, 0.5, { direction: 0, quality: "legendary" }),
                ...downstreamBelt(),
            ]);
            expect(build.unsourced_chests, label).toBeUndefined();
            expect(read.status, `${label} read`).toBe("ready");
            expect(check_problem, `${label} check`).toBeNull();
        }

        // More exact messages still win: closed slots and slot-filter rejection beat unsimulated/unknown source.
        const bar_zero_tower = readBlueprint([
            at(60, "agricultural-tower", -3.5, 1.5),
            arm(9, -0.5, 1.5),
            at(50, "steel-chest", 0.5, 1.5, { bar: 0 }),
            ...downstreamBelt(),
        ]);
        expect(bar_zero_tower.build.unsourced_chests).toEqual([
            { entity_number: 50, kind: "sourced", reason: "closed-slots" },
        ]);

        const slots_reject_two_item = readBlueprint([
            ...cases[2].source,
            at(50, "car", 0.5, 1.5, {
                orientation: 0,
                inventory: {
                    filters: Array.from({ length: 80 }, (_, i) => ({
                        index: i + 1,
                        name: i === 0 ? "copper-plate" : "deconstruction-planner",
                        quality: "normal",
                        comparator: "=",
                    })),
                },
            }),
            ...downstreamBelt(),
        ]);
        expect(slots_reject_two_item.build.unsourced_chests).toEqual([
            { entity_number: 50, kind: "sourced", reason: "slots-reject" },
        ]);

        // An inserter whose filter excludes everything its unsimulated source can hold could not put anything in anyway.
        const filtered_out_two_item = readBlueprint([
            stock(61, -1.5, -0.5, "iron-plate"),
            at(62, "stack-inserter", -1.5, 0.5, { direction: 0, quality: "legendary" }),
            stock(63, -1.5, 3.5, "copper-plate"),
            at(64, "stack-inserter", -1.5, 2.5, { direction: 8, quality: "legendary" }),
            at(60, "steel-chest", -1.5, 1.5),
            arm(9, -0.5, 1.5, only("coal")),
            at(50, "steel-chest", 0.5, 1.5),
            ...downstreamBelt(),
        ]);
        expect(filtered_out_two_item.build.unsourced_chests).toEqual([
            { entity_number: 50, kind: "sourced" },
        ]);
    });

    it("names the belt when a filtered pickup asks for an unsimulated item, and the drill when quality modules produce higher-quality ore", () => {
        const only = (name: string, quality = "normal"): Raw => ({
            use_filters: true, filter_mode: "whitelist",
            filters: [{ index: 1, name, quality, comparator: "=" }],
        });
        const checkOf = (build: ReturnType<typeof readBlueprint>["build"], setpoint: Config["setpoint"]) => {
            const parsed = ConfigSchema.safeParse({
                setpoint,
                machines: build.machines,
                ...(build.drills.length > 0 && { drills: { configs: build.drills } }),
                belts: build.belts,
                chests: build.chests,
                inserters: build.inserters,
            });
            expect(parsed.success).toBe(true);
            return parsed.success ? unsourcedContainersProblem(parsed.data) : null;
        };

        const readAnswered = (entities: RawEntity[], answers: Record<string, unknown>) =>
            importOf(encode(blueprintOf(entities)), { research: RESEARCH, answers } as never);

        // Quality assembler -> belt -> uncommon gear filter -> steel chest -> belt.
        const quality_assembler_belt = [
            stock(1, -2.5, 0.5, "iron-plate"),
            at(2, "bulk-inserter", -1.5, 0.5, { direction: 12 }),
            at(3, "assembling-machine-3", 0.5, 0.5, {
                recipe: "iron-gear-wheel",
                items: [{ id: { name: "quality-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 4 }] } }],
            }),
            at(4, "bulk-inserter", 2.5, 0.5, { direction: 12 }),
            at(200, "turbo-transport-belt", 3.5, 0.5, { direction: 8 }),
            at(201, "turbo-transport-belt", 3.5, 1.5, { direction: 8 }),
            at(202, "turbo-transport-belt", 3.5, 2.5, { direction: 8 }),
            at(5, "bulk-inserter", 4.5, 2.5, { direction: 12, ...only("iron-gear-wheel", "uncommon") }),
        ];
        const quality_to_steel = readAnswered([
            ...quality_assembler_belt,
            at(50, "steel-chest", 5.5, 2.5),
            at(6, "bulk-inserter", 6.5, 2.5, { direction: 12 }),
            at(300, "turbo-transport-belt", 7.5, 2.5, { direction: 8 }),
            at(301, "turbo-transport-belt", 7.5, 3.5, { direction: 8 }),
            at(302, "turbo-transport-belt", 7.5, 4.5, { direction: 8 }),
        ], { "lane-item:300:1": itemRef("iron-gear-wheel", "uncommon"), "lane-item:300:2": null });
        expect(quality_to_steel.unsourced_chests).toEqual([
            { entity_number: 50, kind: "sourced", reason: "unsimulated-belt-item", source_entity: 200 },
        ]);
        expect(containerSupplyMessage("Chest 1", "sourced", "unsimulated-belt-item", "Belt 1")).toBe(
            "Chest 1 is emptied, and an inserter takes an item from Belt 1 that the clock generator does not simulate there. Use an infinity chest that supplies its item.",
        );

        // Quality assembler -> belt -> uncommon gear filter -> car -> belt (inserter is kept in config; import and Check agree).
        const quality_to_car = readAnswered([
            ...quality_assembler_belt,
            at(50, "car", 6, 2.5, { orientation: 0 }),
            at(6, "bulk-inserter", 7.5, 2.5, { direction: 12 }),
            at(300, "turbo-transport-belt", 8.5, 2.5, { direction: 8 }),
            at(301, "turbo-transport-belt", 8.5, 3.5, { direction: 8 }),
        ], { "lane-item:300:1": itemRef("iron-gear-wheel", "uncommon"), "lane-item:300:2": null });
        expect(quality_to_car.unsourced_chests).toEqual([
            { entity_number: 50, kind: "sourced", reason: "unsimulated-belt-item", source_entity: 200 },
        ]);
        expect(checkOf(quality_to_car, { item: GEAR, items_per_second: 1, copies: 1 })).toBe(
            containerSupplyMessage("Car 2", "sourced", "unsimulated-belt-item", "Belt 1"),
        );

        // Second product on an outside belt answered with one item -> steel chest -> copper-cable assembler.
        const second_product = readAnswered([
            at(200, "turbo-transport-belt", 0.5, 0.5, { direction: 8 }),
            at(201, "turbo-transport-belt", 0.5, 1.5, { direction: 8 }),
            at(202, "turbo-transport-belt", 0.5, 2.5, { direction: 8 }),
            at(203, "turbo-transport-belt", 0.5, 3.5, { direction: 8 }),
            at(5, "bulk-inserter", 1.5, 2.5, { direction: 12, ...only("copper-plate") }),
            at(50, "steel-chest", 2.5, 2.5),
            at(6, "bulk-inserter", 3.5, 2.5, { direction: 12 }),
            at(60, "assembling-machine-3", 5.5, 2.5, { recipe: "copper-cable" }),
            at(61, "bulk-inserter", 7.5, 2.5, { direction: 12 }),
            voidSink(62, 8.5),
            at(7, "bulk-inserter", -0.5, 3.5, { direction: 4 }),
            at(8, "assembling-machine-3", -2.5, 3.5, { recipe: "iron-gear-wheel" }),
            at(9, "bulk-inserter", -4.5, 3.5, { direction: 4 }),
            at(10, "infinity-chest", -5.5, 3.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
        ], { "lane-item:200:1": PLATE, "lane-item:200:2": null });
        expect(second_product.unsourced_chests).toEqual([
            { entity_number: 50, kind: "sourced", reason: "unsimulated-belt-item", source_entity: 200 },
        ]);
        expect(second_product.notes).toContainEqual(expect.objectContaining({ code: "chest:item-unknown", entity_number: 50 }));

        // Quality mining drill -> car -> uncommon iron-ore filter -> steel chest -> furnace.
        // Import names the drill (it knows the quality modules); Check keeps the normal wording.
        const quality_drill = readAnswered([
            at(1, "electric-mining-drill", 0.5, 0.5, {
                direction: 8,
                items: [{ id: { name: "quality-module-3" }, items: { in_inventory: [{ inventory: 2, stack: 0, count: 3 }] } }],
            }),
            at(2, "car", 0.5, 2.5, { orientation: 0 }),
            at(3, "bulk-inserter", 2.5, 2.5, { direction: 12, ...only("iron-ore", "uncommon") }),
            at(4, "steel-chest", 3.5, 2.5),
            at(5, "bulk-inserter", 4.5, 2.5, { direction: 12 }),
            at(6, "electric-furnace", 6.5, 2.5),
            at(7, "bulk-inserter", 8.5, 2.5, { direction: 12 }),
            at(8, "infinity-chest", 9.5, 2.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
        ], { "drill-ore:1": itemRef("iron-ore") });
        expect(quality_drill.unsourced_chests).toEqual([
            { entity_number: 4, kind: "sourced", reason: "unsimulated-drill-item", source_entity: 1 },
        ]);
        expect(containerSupplyMessage("Chest 2", "sourced", "unsimulated-drill-item", "Drill 1")).toBe(
            "Chest 2 is emptied, and Drill 1 produces an item that the clock generator does not simulate there. Use an infinity chest that supplies its item.",
        );
        expect(quality_drill.notes).toContainEqual(expect.objectContaining({ code: "chest:item-unknown", entity_number: 4 }));
        const quality_drill_car = readAnswered([
            at(1, "electric-mining-drill", 0.5, 0.5, {
                direction: 8,
                items: [{ id: { name: "quality-module-3" }, items: { in_inventory: [{ inventory: 2, stack: 0, count: 3 }] } }],
            }),
            at(2, "car", 0.5, 2.5, { orientation: 0 }),
            at(3, "bulk-inserter", 2.5, 2.5, { direction: 12, ...only("iron-ore", "uncommon") }),
            at(4, "car", 4, 2.5, { orientation: 0 }),
            at(5, "bulk-inserter", 5.5, 2.5, { direction: 12 }),
            at(8, "infinity-chest", 6.5, 2.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
        ], { "drill-ore:1": itemRef("iron-ore") });
        expect(quality_drill_car.unsourced_chests).toEqual([
            { entity_number: 4, kind: "sourced", reason: "unsimulated-drill-item", source_entity: 1 },
        ]);
        expect(checkOf(quality_drill_car, { item: itemRef("iron-plate", "uncommon"), items_per_second: 1, copies: 1 })).toBe(
            containerSupplyMessage("Car 2", "sourced"),
        );

        // A belt stated empty stays an ordinary empty container, not an unsimulated belt item.
        const stated_empty = readBlueprint([
            ...north(200, -1.5),
            arm(9, -0.5, 1.5, only("copper-plate")),
            at(50, "steel-chest", 0.5, 1.5),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ], undefined, { "200:1": { item: null }, "200:2": { item: null } });
        expect(stated_empty.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced" }]);
    });

    it("does not report a container fed by a machine whose recipe is still missing", () => {
        // Assembler with no recipe -> steel chest -> gears machine: machine:no-recipe stands alone.
        const missing_recipe = readBlueprint([
            at(1, "assembling-machine-3", -2.5, 1.5),
            arm(2, -0.5, 1.5),
            at(50, "steel-chest", 0.5, 1.5),
            arm(3, 1.5, 1.5),
            gearsMachine(3.5, 4),
            arm(5, 5.5, 1.5),
            voidSink(6, 6.5),
        ]);
        expect(missing_recipe.build.notes).toContainEqual(expect.objectContaining({ code: "machine:no-recipe", entity_number: 1 }));
        expect(missing_recipe.build.unsourced_chests).toBeUndefined();

        // Furnace with no product -> steel chest -> gears machine: furnace:no-product stands alone.
        const missing_furnace = readBlueprint([
            at(1, "electric-furnace", -2.5, 1.5),
            arm(2, -0.5, 1.5),
            at(50, "steel-chest", 0.5, 1.5),
            arm(3, 1.5, 1.5),
            gearsMachine(3.5, 4),
            arm(5, 5.5, 1.5),
            voidSink(6, 6.5),
        ]);
        expect(missing_furnace.build.notes).toContainEqual(expect.objectContaining({ code: "furnace:no-product", entity_number: 1 }));
        expect(missing_furnace.build.unsourced_chests).toBeUndefined();
    });

    it("refuses an empty chest whose requests a circuit sets, and leaves a wired requester chest to its own message", () => {
        const WIRED: Raw = { control_behavior: { set_requests: true } };
        const readWired = (chest: RawEntity, more: RawEntity[] = [], wired = true) => {
            const text = encode(blueprintOf(
                [...more, chest, at(90, "constant-combinator", 0.5, 6.5), arm(10, 1.5), gearsMachine(3.5), arm(12, 5.5), voidSink(52, 6.5)],
                wired ? { wires: [[50, 1, 90, 1]] } : {},
            ));
            const inputs = { research: RESEARCH, answers: {}, setpoint: { item: GEAR, items_per_second: 1, copies: 1 } };
            const build = importOf(text, inputs as never);
            return { build, status: readStored(saved(text, inputs as never, build, { items_per_second: 1 })).status };
        };
        const fed = [stock(60, -1.5, 1.5, "iron-plate"), arm(9, -0.5)];
        const other_iron = [stock(70, 3.5, -1.5, "iron-plate"), at(71, "stack-inserter", 3.5, -0.5, { direction: 0, quality: "legendary" })];

        const empty = readWired(at(50, "buffer-chest", 0.5, 1.5, WIRED));
        expect(empty.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced" }]);
        expect(empty.status).toBe("partial");

        const closed = readWired(at(50, "buffer-chest", 0.5, 1.5, { ...WIRED, bar: 0 }), [...fed, ...other_iron]);
        expect(closed.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced", reason: "closed-slots" }]);
        expect(closed.status).toBe("partial");

        const filled = readWired(at(50, "buffer-chest", 0.5, 1.5, WIRED), fed);
        expect(filled.build.unsourced_chests).toBeUndefined();
        expect(filled.status).toBe("ready");

        // Without a wire the circuit sets no requests, so the requester chest is an ordinary empty chest.
        const unwired_requester = readWired(at(50, "requester-chest", 0.5, 1.5, WIRED), [], false);
        expect(unwired_requester.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced" }]);

        const wired_requester = readWired(at(50, "requester-chest", 0.5, 1.5, WIRED));
        expect(wired_requester.build.requester_blockers).toEqual([{ entity_number: 50, reason: "circuit" }]);
        expect(wired_requester.build.unsourced_chests).toBeUndefined();
        expect(wired_requester.status).toBe("partial");
    });

    it("gives one reason for a pickup from bare ground, whatever else stands in the build", () => {
        const bare_ground = [
            arm(9, -0.5, 1.5),
            at(50, "steel-chest", 0.5, 1.5),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ];
        for (const entities of [bare_ground, [...bare_ground, at(99, "nuclear-reactor", 40.5, 30.5)]]) {
            expect(readBlueprint(entities).build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced", reason: "unknown-source" }]);
        }
        expect(containerSupplyMessage("Chest 1", "sourced", "unknown-source")).toBe(
            "Chest 1 is emptied, and the inserter that should fill it takes from a place where the clock generator knows no source. Use an infinity chest that supplies its item.",
        );
    });

    it("lets validateConfig give the simulator message when a recycler places results into a removing infinity chest emptied onto a belt", () => {
        const recycler_to_belt = ConfigSchema.parse({
            setpoint: { item: GEAR, items_per_second: 0.5, copies: 1, counts: "destroyed" },
            machines: [{
                id: 1,
                recipe: { name: "iron-gear-wheel-recycling", quality: "normal" },
                prototype: "recycler",
                crafting_speed: 1,
                productivity: 0,
                result_target: { type: "chest", id: 2 },
            }],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: PLATE, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
            chests: [
                { id: 1, type: "infinity-chest", item_filter: [{ item_name: GEAR, request_count: 100 }] },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "bulk-inserter" },
                { id: 2, source: { type: "chest", id: 2 }, sink: { type: "belt", id: 1 }, prototype: "bulk-inserter" },
            ],
        });
        expect(unsourcedContainersProblem(recycler_to_belt)).toBeNull();
        expect(() => validateConfig(recycler_to_belt)).toThrow(
            "Machine 1 places its results into infinity chest 2. The clock generator cannot clock that yet.",
        );
    });

    it("gives accurate guidance for an ordinary chest whose item setting rejects incoming items and for an unsourced rocket silo", () => {
        const wrong_item_buffer = gearsConfig({
            chests: [
                { id: 1, type: "infinity-chest", item_filter: [{ item_name: COPPER, request_count: 100 }] },
                { id: 2, type: "buffer-chest", storage_size: 48, item_filter: PLATE },
                { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "bulk-inserter" },
                { id: 2, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 }, prototype: "bulk-inserter" },
                { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 }, prototype: "bulk-inserter" },
            ],
        });
        expect(unsourcedContainersProblem(wrong_item_buffer)).toBe(
            "Chest 2 is emptied, and its item setting accepts nothing that is brought. Change its item or what fills it, or remove the inserter that empties it.",
        );

        const empty_silo = gearsConfig({
            chests: [
                { id: 1, type: "rocket-silo", remove_cargo: false },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "bulk-inserter" },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "bulk-inserter" },
            ],
        });
        expect(unsourcedContainersProblem(empty_silo)).toBe(
            "Rocket silo 1 is emptied, and nothing in the build puts items into it. Add an inserter or a drill that fills it, or use an infinity chest that supplies its item.",
        );
    });
});
