/**
 * Blocked vehicle inventory slots (`no-item` and `deconstruction-planner`) mark slots that take no item.
 * Importing item flows must ignore those markers while preserving genuine slot filters and the cargo wagon red bar.
 *
 * Known interim outcome kept outside this focused fix until downstream inference changes:
 * - A blocked slot beside a genuine filter for another item and free slots loses its clock when supplied with a
 *   different item, because the marker no longer hides the genuine filter from downstream inference.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import { ConfigSchema } from "../config/schema";
import { BLOCKED_SLOT_MARKERS } from "../config/slot-markers";
import { assertBuildChecks } from "../crafting/plan/unclocked-run-build";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const DATA = JSON.parse(readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const VERSION = 562954249961473;
const GEAR_SETPOINT = { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 };

type Raw = Record<string, unknown>;
type VehicleName = "car" | "tank" | "cargo-wagon";

const pack = (entities: Raw[]): string =>
    "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify({ blueprint: { item: "blueprint", version: VERSION, entities } })))).toString("base64");

const slotFilter = (index: number, name: string): Raw => ({ index, name, quality: "normal", comparator: "=" });

const infinityChest = (entity_number: number, x: number, y: number, item: string): Raw => ({
    entity_number,
    name: "infinity-chest",
    position: { x, y },
    infinity_settings: { remove_unfiltered_items: true, filters: [{ name: item, count: 100, mode: "exactly", index: 1 }] },
});

const bulkInserter = (entity_number: number, x: number, y: number, direction = 12): Raw => ({
    entity_number,
    name: "bulk-inserter",
    position: { x, y },
    direction,
});

const vehicleEntity = (entity_number: number, name: VehicleName, filters: Raw[], bar?: number): Raw => {
    const inventory: Raw = { ...(filters.length > 0 && { filters }), ...(bar !== undefined && { bar }) };
    if (name === "cargo-wagon") {
        return { entity_number, name, position: { x: 4, y: 0 }, orientation: 0, enable_logistics_while_moving: false, inventory };
    }
    return { entity_number, name, position: { x: 4, y: 0 }, orientation: 0, trunk_inventory: inventory };
};

/**
 * Source -> bulk inserter -> vehicle -> bulk inserter -> transport belt -> bulk inserter -> iron-gear-wheel machine -> steel chest.
 * In Factorio blueprints, inserter direction is the pickup side (12 = west, dropping east).
 */
function plateVehicleToGear(vehicle: VehicleName, filters: Raw[], bar?: number): Raw[] {
    return [
        infinityChest(1, 1.5, 0.5, "iron-plate"),
        bulkInserter(2, 2.5, 0.5, 12),
        vehicleEntity(3, vehicle, filters, bar),
        bulkInserter(4, 5.5, 0.5, 12),
        { entity_number: 5, name: "transport-belt", position: { x: 6.5, y: 0.5 }, direction: 4 },
        { entity_number: 6, name: "transport-belt", position: { x: 7.5, y: 0.5 }, direction: 4 },
        bulkInserter(7, 6.5, 1.5, 0),
        { entity_number: 8, name: "assembling-machine-2", position: { x: 6.5, y: 3.5 }, recipe: "iron-gear-wheel" },
        bulkInserter(9, 6.5, 5.5, 0),
        { entity_number: 10, name: "steel-chest", position: { x: 6.5, y: 6.5 } },
    ];
}

function drillIntoCar(filters: Raw[]): Raw[] {
    return [
        { entity_number: 1, name: "electric-mining-drill", position: { x: 1.5, y: 0.5 }, direction: 4 },
        vehicleEntity(3, "car", filters),
        bulkInserter(4, 5.5, 0.5, 12),
        { entity_number: 5, name: "transport-belt", position: { x: 6.5, y: 0.5 }, direction: 4 },
        { entity_number: 6, name: "steel-chest", position: { x: 7.5, y: 0.5 } },
    ];
}

function furnaceIntoCar(filters: Raw[]): Raw[] {
    return [
        infinityChest(1, 0.5, 0.5, "iron-ore"),
        bulkInserter(2, 1.5, 0.5, 12),
        { entity_number: 11, name: "electric-furnace", position: { x: 3.5, y: 0.5 }, recipe: "iron-plate" },
        bulkInserter(12, 5.5, 0.5, 12),
        { entity_number: 3, name: "car", position: { x: 7, y: 0 }, orientation: 0, trunk_inventory: { filters } },
        bulkInserter(4, 8.5, 0.5, 12),
        { entity_number: 5, name: "transport-belt", position: { x: 9.5, y: 0.5 }, direction: 4 },
        { entity_number: 6, name: "transport-belt", position: { x: 10.5, y: 0.5 }, direction: 4 },
        bulkInserter(7, 9.5, 1.5, 0),
        { entity_number: 8, name: "assembling-machine-2", position: { x: 9.5, y: 3.5 }, recipe: "iron-gear-wheel" },
        bulkInserter(9, 9.5, 5.5, 0),
        { entity_number: 10, name: "steel-chest", position: { x: 9.5, y: 6.5 } },
    ];
}

function imported(entities: Raw[], answers: ImportInputs["answers"] = {}): ImportBuild {
    const outcome = importBlueprint(pack(entities), { research: RESEARCH, answers }, DATA);
    if (outcome.kind !== "build") throw new Error(`unexpected outcome ${outcome.kind}: ${JSON.stringify(outcome)}`);
    return outcome;
}

function beltItemsOf(build: ImportBuild): string[] {
    const items = build.belts.flatMap((belt) => belt.lanes.flatMap((lane) => lane.ingredient ? [lane.ingredient.name] : []));
    return [...new Set(items)].sort();
}

function checkOf(build: ImportBuild): string | null {
    const config = ConfigSchema.parse(pasteConfigOf(build, GEAR_SETPOINT));
    try {
        assertBuildChecks(config);
        return null;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

describe("blocked vehicle slots during item-flow import", () => {
    describe.each(BLOCKED_SLOT_MARKERS)("marker %s", (marker) => {
        it.each([
            ["car", undefined],
            ["tank", undefined],
            ["cargo-wagon", 2],
        ] as const)("ignores a blocked slot on a %s supplied with iron plates", (vehicle, bar) => {
            const build = imported(plateVehicleToGear(vehicle, [slotFilter(1, marker)], bar));
            expect(beltItemsOf(build)).toEqual(["iron-plate"]);
            expect(build.chests.find((chest) => chest.type === vehicle)).toMatchObject({
                slot_filters: expect.arrayContaining([{ slot: 1, blocked: true }]),
            });
            expect(checkOf(build)).toBeNull();
        });

        it("keeps ore from a drill through a car with a blocked slot", () => {
            const build = imported(drillIntoCar([slotFilter(1, marker)]), { "drill-ore:1": itemRef("iron-ore") });
            expect(beltItemsOf(build)).toEqual(["iron-ore"]);
        });

        it("keeps plates from a furnace through a car with a blocked slot", () => {
            const build = imported(furnaceIntoCar([slotFilter(1, marker)]));
            expect(beltItemsOf(build)).toEqual(["iron-plate"]);
            expect(checkOf(build)).toBeNull();
        });

        it("preserves a genuine iron-plate filter beside a blocked slot", () => {
            const build = imported(plateVehicleToGear("car", [slotFilter(1, marker), slotFilter(2, "iron-plate")]));
            expect(beltItemsOf(build)).toEqual(["iron-plate"]);
            expect(build.chests.find((chest) => chest.type === "car")).toMatchObject({
                slot_filters: [{ slot: 1, blocked: true }, { slot: 2, item: itemRef("iron-plate") }],
            });
            expect(checkOf(build)).toBeNull();
        });

        it("lets a genuine copper-plate filter hide iron-plate supply once the marker is ignored (accepted interim outcome)", () => {
            const build = imported(plateVehicleToGear("car", [slotFilter(1, marker), slotFilter(2, "copper-plate")]));
            expect(beltItemsOf(build)).toEqual(["copper-plate"]);
            expect(checkOf(build)).toContain("missing input inserter for 'iron-plate'");
        });

        it("refuses a car whose 80 slots are all blocked even when supplied with iron plates", () => {
            const all_blocked = Array.from({ length: 80 }, (_, index) => slotFilter(index + 1, marker));
            const build = imported(plateVehicleToGear("car", all_blocked));
            expect(build.unsourced_chests).toEqual([{ entity_number: 3, kind: "sourced" }]);
            expect(checkOf(build)).toBe(
                "Car 2 is emptied, and nothing in the build puts items into it. Add an inserter, a drill or a recycler that fills it, or use an infinity chest that supplies its item.",
            );
        });
    });

    describe("cargo wagon red bar boundary", () => {
        it.each([
            ["marker behind bar", [slotFilter(3, "no-item")], 2],
            ["deconstruction-planner behind bar", [slotFilter(3, "deconstruction-planner")], 2],
            ["iron-plate filter before bar", [slotFilter(1, "iron-plate")], 2],
            ["copper-plate filter behind bar", [slotFilter(3, "copper-plate")], 2],
        ] as const)("keeps %s unchanged", (_label, filters, bar) => {
            const build = imported(plateVehicleToGear("cargo-wagon", [...filters], bar));
            expect(beltItemsOf(build)).toEqual(["iron-plate"]);
            expect(checkOf(build)).toBeNull();
        });

        it("refuses red bar at 0 even when supplied with iron plates", () => {
            const build = imported(plateVehicleToGear("cargo-wagon", [], 0));
            expect(build.unsourced_chests).toEqual([{ entity_number: 3, kind: "sourced" }]);
            expect(checkOf(build)).toBe(
                "Cargo wagon 2 is emptied, and nothing in the build puts items into it. Add an inserter, a drill or a recycler that fills it, or use an infinity chest that supplies its item.",
            );
        });
    });
});
