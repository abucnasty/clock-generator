/**
 * Recipe inference and one-item belt drops must not commit from a growing set while another item can still arrive,
 * regardless of entity numbering order.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { ConfigSchema } from "../config/schema";
import { assertBuildChecks } from "../crafting/plan/unclocked-run-build";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef, type ItemRef } from "../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const VERSION = 562954248388608;

const EAST = { direction: 12, quality: "legendary" };
const WEST = { direction: 4, quality: "legendary" };
const NORTH = { direction: 8, quality: "legendary" };
const SOUTH = { direction: 0, quality: "legendary" };

type RawEntity = Record<string, unknown>;

const at = (entity_number: number, name: string, x: number, y: number, extra: RawEntity = {}): RawEntity =>
    ({ entity_number, name, position: { x, y }, ...extra });

const slotFilter = (index: number, name: string): RawEntity => ({ index, name, quality: "normal", comparator: "=" });

const whitelist = (...names: string[]): RawEntity => ({
    use_filters: true,
    filter_mode: "whitelist",
    filters: names.map((name, i) => slotFilter(i + 1, name)),
});

const blacklist = (...names: string[]): RawEntity => ({
    use_filters: true,
    filter_mode: "blacklist",
    filters: names.map((name, i) => slotFilter(i + 1, name)),
});

const infChest = (entity_number: number, x: number, y: number, items: string[], remove_unfiltered_items = false): RawEntity =>
    at(entity_number, "infinity-chest", x, y, {
        infinity_settings: {
            remove_unfiltered_items,
            filters: items.map((name, i) => ({ index: i + 1, name, quality: "normal", count: 100, mode: "at-least" })),
        },
    });

function encode(entities: RawEntity[]): string {
    return encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: VERSION, entities } as unknown as FactorioBlueprint });
}

function permute(values: readonly number[]): number[][] {
    if (values.length <= 1) return [[...values]];
    const out: number[][] = [];
    for (let i = 0; i < values.length; i++) {
        const rest = [...values.slice(0, i), ...values.slice(i + 1)];
        for (const p of permute(rest)) out.push([values[i], ...p]);
    }
    return out;
}

function importOf(entities: RawEntity[], extra: Partial<ImportInputs> = {}): ImportBuild {
    const outcome = importBlueprint(encode(entities), { research: RESEARCH, answers: {}, ...extra }, DATA);
    if (outcome.kind !== "build") throw new Error(`unexpected problem: ${outcome.problem}`);
    const ground_arms = outcome.notes.filter(n => n.code.startsWith("inserter-left-out:ground-"));
    expect(ground_arms, "test build must not have ground-drop or ground-pickup inserters").toEqual([]);
    return outcome;
}

function recipesOf(build: ImportBuild): string[] {
    return build.machines.map(m => m.recipe.name).sort();
}

function beltLanesOf(build: ImportBuild): string[][] {
    return build.belts.map(b => b.lanes.map(l => l.ingredient?.name ?? "empty"));
}

function checkPasses(build: ImportBuild, item: string, items_per_second = 0.5): void {
    const config = ConfigSchema.parse(pasteConfigOf(build, { item: itemRef(item), items_per_second, copies: 1 }));
    assertBuildChecks(config);
}

type ContainerKind = "steel-chest" | "unfiltered-car";

function makeContainer(kind: ContainerKind, entity_number: number): {
    entity: RawEntity;
    out_x: number;
    top_x: number;
    top_ins_y: number;
    top_src_y: number;
} {
    if (kind === "steel-chest") {
        return { entity: at(entity_number, "steel-chest", 2.5, 1.5), out_x: 3.5, top_x: 2.5, top_ins_y: 0.5, top_src_y: -0.5 };
    }
    return {
        entity: at(entity_number, "car", 3.5, 1.5, { orientation: 0 }),
        out_x: 5.5,
        top_x: 3.5,
        top_ins_y: -0.5,
        top_src_y: -1.5,
    };
}

/** Two furnaces in a row over a steel chest or unfiltered car, with a second furnace also fed copper ore. */
function twoFurnacesInRow(
    container_kind: ContainerKind,
    first_stated: boolean,
    ids: readonly number[],
    first_input = "iron-ore",
    first_recipe = "iron-plate",
): RawEntity[] {
    const [f1_in, f1_out, c_out, cu_in] = ids;
    const is_car = container_kind === "unfiltered-car";
    const c_x = is_car ? 7.5 : 6.5;
    const c_out_x = is_car ? 9.5 : 7.5;
    const f2_x = is_car ? 11.5 : 9.5;
    const container = is_car
        ? at(3, "car", c_x, 1.5, { orientation: 0 })
        : at(3, "steel-chest", c_x, 1.5);
    return [
        infChest(1, 0.5, 1.5, [first_input]),
        at(f1_in, "stack-inserter", 1.5, 1.5, EAST),
        at(20, "electric-furnace", 3.5, 1.5, first_stated ? { recipe: first_recipe } : {}),
        at(f1_out, "stack-inserter", 5.5, 1.5, EAST),
        container,
        at(c_out, "stack-inserter", c_out_x, 1.5, EAST),
        at(30, "electric-furnace", f2_x, 1.5),
        infChest(40, f2_x, -1.5, ["copper-ore"]),
        at(cu_in, "stack-inserter", f2_x, -0.5, SOUTH),
        at(50, "stack-inserter", f2_x + 2, 1.5, EAST),
        infChest(51, f2_x + 3, 1.5, [], true),
    ];
}

/** Two ores into one container -> belt -> furnace (direct copper, or delayed by one extra steel chest). */
function twoOresIntoBelt(container_kind: ContainerKind, delayed_copper: boolean, ids: readonly number[]): RawEntity[] {
    if (delayed_copper) {
        const [fe_arm, unloader, cu_mid, cu_hop] = ids;
        return [
            infChest(1, 0.5, 1.5, ["iron-ore"]),
            at(fe_arm, "stack-inserter", 1.5, 1.5, EAST),
            at(3, "steel-chest", 2.5, 1.5),
            infChest(20, 2.5, -2.5, ["copper-ore"]),
            at(cu_mid, "stack-inserter", 2.5, -1.5, SOUTH),
            at(21, "steel-chest", 2.5, -0.5),
            at(cu_hop, "stack-inserter", 2.5, 0.5, SOUTH),
            at(unloader, "stack-inserter", 3.5, 1.5, EAST),
            at(5, "transport-belt", 4.5, 1.5, { direction: 4 }),
            at(6, "transport-belt", 5.5, 1.5, { direction: 4 }),
            at(7, "stack-inserter", 5.5, 2.5, SOUTH),
            at(8, "electric-furnace", 5.5, 4.5),
            at(9, "stack-inserter", 7.5, 4.5, EAST),
            at(10, "steel-chest", 8.5, 4.5),
        ];
    }
    const [fe_arm, unloader, cu_arm] = ids;
    const c = makeContainer(container_kind, 3);
    const bx = c.out_x + 1;
    return [
        infChest(1, 0.5, 1.5, ["iron-ore"]),
        at(fe_arm, "stack-inserter", 1.5, 1.5, EAST),
        c.entity,
        infChest(20, c.top_x, c.top_src_y, ["copper-ore"]),
        at(cu_arm, "stack-inserter", c.top_x, c.top_ins_y, SOUTH),
        at(unloader, "stack-inserter", c.out_x, 1.5, EAST),
        at(5, "transport-belt", bx, 1.5, { direction: 4 }),
        at(6, "transport-belt", bx + 1, 1.5, { direction: 4 }),
        at(7, "stack-inserter", bx + 1, 2.5, SOUTH),
        at(8, "electric-furnace", bx + 1, 4.5),
        at(9, "stack-inserter", bx + 3, 4.5, EAST),
        at(10, "steel-chest", bx + 4, 4.5),
    ];
}

/** Whitelist pickup on an iron-only belt into a steel chest -> furnace, or directly into a furnace. */
function whitelistOnIronBelt(via_chest: boolean, ids: readonly number[]): RawEntity[] {
    const [feeder, unloader, pickup, chest_arm] = ids;
    const base = [
        infChest(1, 0.5, 1.5, ["iron-ore"]),
        at(feeder, "stack-inserter", 1.5, 1.5, EAST),
        at(3, "steel-chest", 2.5, 1.5),
        at(unloader, "stack-inserter", 3.5, 1.5, EAST),
        at(5, "transport-belt", 4.5, 1.5, { direction: 4 }),
        at(6, "transport-belt", 5.5, 1.5, { direction: 4 }),
    ];
    if (via_chest) {
        return [
            ...base,
            at(pickup, "bulk-inserter", 5.5, 2.5, { direction: 0, ...whitelist("iron-ore", "copper-ore") }),
            at(8, "steel-chest", 5.5, 3.5),
            at(chest_arm, "stack-inserter", 6.5, 3.5, EAST),
            at(10, "electric-furnace", 8.5, 3.5),
            at(11, "stack-inserter", 10.5, 3.5, EAST),
            infChest(12, 11.5, 3.5, [], true),
        ];
    }
    return [
        ...base,
        at(pickup, "bulk-inserter", 5.5, 2.5, { direction: 0, ...whitelist("copper-ore") }),
        at(10, "electric-furnace", 5.5, 4.5),
        at(11, "stack-inserter", 7.5, 4.5, EAST),
        infChest(12, 8.5, 4.5, [], true),
    ];
}

/** Two furnaces exchanging plates through unfiltered inserters, each with its own ore source. */
function mutualFurnaces(ore_1: string, ore_2: string, ids: readonly number[]): RawEntity[] {
    const [in_1, f1_to_f2, in_2, f2_to_f1] = ids;
    return [
        infChest(1, 0.5, 1.5, [ore_1]),
        at(in_1, "stack-inserter", 1.5, 1.5, EAST),
        at(20, "electric-furnace", 3.5, 1.5),
        at(f1_to_f2, "stack-inserter", 5.5, 0.5, EAST),
        at(f2_to_f1, "stack-inserter", 5.5, 2.5, WEST),
        at(30, "electric-furnace", 7.5, 1.5),
        infChest(40, 10.5, 1.5, [ore_2]),
        at(in_2, "stack-inserter", 9.5, 1.5, WEST),
        at(50, "stack-inserter", 3.5, 3.5, SOUTH),
        infChest(51, 3.5, 4.5, [], true),
        at(52, "stack-inserter", 7.5, 3.5, SOUTH),
        infChest(53, 7.5, 4.5, [], true),
    ];
}

/** Two furnaces exchanging plates and feeding downstream assemblers so a stated build can be checked or clocked. */
function mutualClockableBuild(kind: "iron-copper" | "iron-iron", stated: boolean): RawEntity[] {
    const base = [
        infChest(1, 0.5, 1.5, ["iron-ore"]),
        at(2, "stack-inserter", 1.5, 1.5, EAST),
        at(20, "electric-furnace", 3.5, 1.5, stated ? { recipe: "iron-plate" } : {}),
        at(4, "stack-inserter", 5.5, 0.5, EAST),
        at(14, "stack-inserter", 5.5, 2.5, WEST),
        at(30, "electric-furnace", 7.5, 1.5, stated ? { recipe: kind === "iron-copper" ? "copper-plate" : "iron-plate" } : {}),
        infChest(40, 10.5, 1.5, [kind === "iron-copper" ? "copper-ore" : "iron-ore"]),
        at(6, "stack-inserter", 9.5, 1.5, WEST),
    ];
    if (kind === "iron-copper") {
        return [
            ...base,
            at(52, "stack-inserter", 7.5, 3.5, SOUTH),
            at(53, "assembling-machine-3", 7.5, 5.5, { recipe: "copper-cable" }),
            at(54, "stack-inserter", 5.5, 5.5, WEST),
            at(55, "assembling-machine-3", 3.5, 5.5, { recipe: "electronic-circuit" }),
            at(50, "stack-inserter", 3.5, 3.5, SOUTH),
            at(56, "stack-inserter", 1.5, 5.5, WEST),
            infChest(57, 0.5, 5.5, [], true),
        ];
    }
    return [
        ...base,
        at(50, "stack-inserter", 4.5, 3.5, SOUTH),
        at(52, "stack-inserter", 6.5, 3.5, SOUTH),
        at(55, "assembling-machine-3", 5.5, 5.5, { recipe: "iron-gear-wheel" }),
        at(56, "stack-inserter", 5.5, 7.5, SOUTH),
        infChest(57, 5.5, 8.5, [], true),
    ];
}

/** Furnace loop: iron ore into a furnace whose own output feeds an unfiltered car that loops back into the same furnace. */
function furnaceSelfLoop(ids: readonly number[]): RawEntity[] {
    const [ore_in, out_arm, loop_back] = ids;
    return [
        infChest(1, 0.5, 1.5, ["iron-ore"]),
        at(ore_in, "stack-inserter", 1.5, 1.5, EAST),
        at(20, "electric-furnace", 3.5, 1.5),
        at(out_arm, "stack-inserter", 5.5, 0.5, EAST),
        at(30, "car", 7.5, 1.5, { orientation: 0 }),
        at(loop_back, "stack-inserter", 5.5, 2.5, WEST),
        at(50, "stack-inserter", 9.5, 1.5, EAST),
        infChest(51, 10.5, 1.5, [], true),
    ];
}

/** Closed-mouth belt -> wl(iron-ore) -> F1 -> F2 <- copper-ore (optionally via an unfiltered arm and chest before wl). */
function closedMouthWhitelistChain(via_unfiltered_chest: boolean, ids: readonly number[]): RawEntity[] {
    if (via_unfiltered_chest) {
        const [unfiltered_arm, iron_wl_arm, bridge_arm, copper_arm] = ids;
        return [
            at(1, "steel-chest", 3.5, 1.5),
            at(2, "turbo-transport-belt", 4.5, 1.5, { direction: 4 }),
            at(3, "turbo-transport-belt", 5.5, 1.5, { direction: 4 }),
            at(unfiltered_arm, "stack-inserter", 5.5, 2.5, SOUTH),
            at(15, "steel-chest", 5.5, 3.5),
            at(iron_wl_arm, "stack-inserter", 6.5, 3.5, { ...EAST, ...whitelist("iron-ore") }),
            at(20, "electric-furnace", 8.5, 3.5),
            at(bridge_arm, "stack-inserter", 10.5, 3.5, EAST),
            at(30, "electric-furnace", 12.5, 3.5),
            infChest(40, 12.5, 0.5, ["copper-ore"]),
            at(copper_arm, "stack-inserter", 12.5, 1.5, SOUTH),
            at(50, "stack-inserter", 14.5, 3.5, EAST),
            infChest(51, 15.5, 3.5, [], true),
        ];
    }
    const [iron_wl_arm, bridge_arm, copper_arm] = ids;
    return [
        at(1, "steel-chest", 3.5, 1.5),
        at(2, "turbo-transport-belt", 4.5, 1.5, { direction: 4 }),
        at(3, "turbo-transport-belt", 5.5, 1.5, { direction: 4 }),
        at(iron_wl_arm, "stack-inserter", 5.5, 2.5, { ...SOUTH, ...whitelist("iron-ore") }),
        at(20, "electric-furnace", 5.5, 4.5),
        at(bridge_arm, "stack-inserter", 7.5, 4.5, EAST),
        at(30, "electric-furnace", 9.5, 4.5),
        infChest(40, 9.5, 1.5, ["copper-ore"]),
        at(copper_arm, "stack-inserter", 9.5, 2.5, SOUTH),
        at(50, "stack-inserter", 11.5, 4.5, EAST),
        infChest(51, 12.5, 4.5, [], true),
    ];
}

/** Closed-mouth belt -> wl(iron-ore) -> belt 2 -> arm 2 (either wl(copper-ore) or unfiltered beside copper-ore). */
function closedMouthTwoHopBelt(mode: "conflicting-wl" | "beside-copper", ids: readonly number[]): RawEntity[] {
    if (mode === "conflicting-wl") {
        const [first_wl, second_wl] = ids;
        return [
            at(1, "steel-chest", 3.5, 1.5),
            at(2, "turbo-transport-belt", 4.5, 1.5, { direction: 4 }),
            at(3, "turbo-transport-belt", 5.5, 1.5, { direction: 4 }),
            at(first_wl, "stack-inserter", 5.5, 2.5, { ...SOUTH, ...whitelist("iron-ore") }),
            at(10, "steel-chest", 4.5, 3.5),
            at(11, "turbo-transport-belt", 5.5, 3.5, { direction: 4 }),
            at(12, "turbo-transport-belt", 6.5, 3.5, { direction: 4 }),
            at(second_wl, "stack-inserter", 6.5, 4.5, { ...SOUTH, ...whitelist("copper-ore") }),
            at(20, "electric-furnace", 6.5, 6.5),
            at(21, "stack-inserter", 8.5, 6.5, EAST),
            infChest(22, 9.5, 6.5, [], true),
        ];
    }
    const [first_wl, belt_pickup, copper_arm] = ids;
    return [
        at(1, "steel-chest", 3.5, 1.5),
        at(2, "turbo-transport-belt", 4.5, 1.5, { direction: 4 }),
        at(3, "turbo-transport-belt", 5.5, 1.5, { direction: 4 }),
        at(first_wl, "stack-inserter", 5.5, 2.5, { ...SOUTH, ...whitelist("iron-ore") }),
        at(10, "steel-chest", 4.5, 3.5),
        at(11, "turbo-transport-belt", 5.5, 3.5, { direction: 4 }),
        at(12, "turbo-transport-belt", 6.5, 3.5, { direction: 4 }),
        at(belt_pickup, "stack-inserter", 6.5, 4.5, SOUTH),
        at(20, "electric-furnace", 6.5, 6.5),
        infChest(40, 3.5, 6.5, ["copper-ore"]),
        at(copper_arm, "stack-inserter", 4.5, 6.5, EAST),
        at(21, "stack-inserter", 8.5, 6.5, EAST),
        infChest(22, 9.5, 6.5, [], true),
    ];
}

/** Three-container ring fed iron ore -> belt -> furnace. */
function containerRing(ids: readonly number[]): RawEntity[] {
    const [feed, c1_to_2, c2_to_3, c3_to_1, take] = ids;
    return [
        infChest(1, 0.5, 1.5, ["iron-ore"]),
        at(feed, "stack-inserter", 1.5, 1.5, EAST),
        at(31, "car", 3.5, 1.5, { orientation: 0 }),
        at(c1_to_2, "stack-inserter", 5.5, 0.5, EAST),
        at(32, "steel-chest", 6.5, 0.5),
        at(c2_to_3, "stack-inserter", 6.5, 1.5, SOUTH),
        at(33, "steel-chest", 6.5, 2.5),
        at(c3_to_1, "stack-inserter", 5.5, 2.5, WEST),
        at(take, "stack-inserter", 7.5, 2.5, EAST),
        at(40, "transport-belt", 8.5, 2.5, { direction: 4 }),
        at(41, "transport-belt", 9.5, 2.5, { direction: 4 }),
        at(42, "stack-inserter", 9.5, 3.5, SOUTH),
        at(43, "electric-furnace", 9.5, 5.5),
        at(44, "stack-inserter", 11.5, 5.5, EAST),
        infChest(45, 12.5, 5.5, [], true),
    ];
}

/** Two-lane mixed belt (iron ore + copper ore) -> filtered arm -> furnace. */
function mixedBeltFiltered(mode: "whitelist" | "blacklist", ids: readonly number[]): RawEntity[] {
    const [fe_drop, cu_drop, pickup] = ids;
    const filter = mode === "whitelist" ? whitelist("iron-ore") : blacklist("copper-ore");
    return [
        infChest(1, 4.5, -0.5, ["iron-ore"]),
        at(fe_drop, "stack-inserter", 4.5, 0.5, SOUTH),
        infChest(20, 4.5, 3.5, ["copper-ore"]),
        at(cu_drop, "stack-inserter", 4.5, 2.5, NORTH),
        at(3, "steel-chest", 3.5, 1.5),
        at(50, "transport-belt", 4.5, 1.5, { direction: 4 }),
        at(51, "transport-belt", 5.5, 1.5, { direction: 4 }),
        at(52, "transport-belt", 6.5, 1.5, { direction: 4 }),
        at(pickup, "bulk-inserter", 6.5, 2.5, { direction: 0, ...filter }),
        at(8, "electric-furnace", 6.5, 4.5),
        at(9, "stack-inserter", 8.5, 4.5, EAST),
        infChest(10, 9.5, 4.5, [], true),
    ];
}

/** Two-item steel chest -> belt -> whitelisted arm -> furnace. */
function twoItemChestBeltFiltered(ids: readonly number[]): RawEntity[] {
    const [fe_arm, unloader, cu_arm, pickup] = ids;
    return [
        infChest(1, 0.5, 1.5, ["iron-ore"]),
        at(fe_arm, "stack-inserter", 1.5, 1.5, EAST),
        at(3, "steel-chest", 2.5, 1.5),
        infChest(20, 2.5, -0.5, ["copper-ore"]),
        at(cu_arm, "stack-inserter", 2.5, 0.5, SOUTH),
        at(unloader, "stack-inserter", 3.5, 1.5, EAST),
        at(5, "transport-belt", 4.5, 1.5, { direction: 4 }),
        at(6, "transport-belt", 5.5, 1.5, { direction: 4 }),
        at(pickup, "bulk-inserter", 5.5, 2.5, { direction: 0, ...whitelist("iron-ore") }),
        at(8, "electric-furnace", 5.5, 4.5),
        at(9, "stack-inserter", 7.5, 4.5, EAST),
        infChest(10, 8.5, 4.5, [], true),
    ];
}

/** Undecided upstream furnace (fed iron + copper ore, or unfed) -> belt -> wl(iron-plate) -> furnace. */
function undecidedFurnaceToWhitelistBelt(fed_two_ores: boolean, ids: readonly number[]): RawEntity[] {
    const [unloader, pickup, out_arm] = ids;
    return [
        ...(fed_two_ores ? [
            infChest(1, 0.5, 1.5, ["iron-ore"]),
            at(2, "stack-inserter", 1.5, 1.5, EAST),
            infChest(11, 3.5, -1.5, ["copper-ore"]),
            at(12, "stack-inserter", 3.5, -0.5, SOUTH),
        ] : []),
        at(20, "electric-furnace", 3.5, 1.5),
        at(unloader, "stack-inserter", 5.5, 1.5, EAST),
        at(41, "transport-belt", 6.5, 1.5, { direction: 4 }),
        at(42, "transport-belt", 7.5, 1.5, { direction: 4 }),
        at(pickup, "bulk-inserter", 7.5, 2.5, { direction: 0, ...whitelist("iron-plate") }),
        at(32, "electric-furnace", 7.5, 4.5),
        at(out_arm, "stack-inserter", 9.5, 4.5, EAST),
        infChest(34, 10.5, 4.5, [], true),
    ];
}

/** Undecided F1 -> copper-plate-only arm onto open belt -> iron-ore-only arm -> (direct | belt | chest) -> F2 <- copper-ore. */
function undecidedOntoOpenBeltWhitelist(via: "direct" | "belt" | "chest", ids: readonly number[]): RawEntity[] {
    const [fe_in, cu_in] = ids;
    const base: RawEntity[] = [
        infChest(1, 0.5, 1.5, ["iron-ore"]),
        at(fe_in, "stack-inserter", 1.5, 1.5, EAST),
        at(20, "electric-furnace", 3.5, 1.5),
        at(21, "stack-inserter", 5.5, 1.5, { ...EAST, ...whitelist("copper-plate") }),
        at(22, "turbo-transport-belt", 6.5, 0.5, { direction: 8 }),
        at(23, "turbo-transport-belt", 6.5, 1.5, { direction: 8 }),
        at(24, "turbo-transport-belt", 6.5, 2.5, { direction: 8 }),
        at(25, "stack-inserter", 7.5, 2.5, { ...EAST, ...whitelist("iron-ore") }),
    ];
    if (via === "direct") {
        return [
            ...base,
            at(30, "electric-furnace", 9.5, 2.5),
            infChest(40, 9.5, -0.5, ["copper-ore"]),
            at(cu_in, "stack-inserter", 9.5, 0.5, SOUTH),
            at(50, "stack-inserter", 11.5, 2.5, EAST),
            infChest(51, 12.5, 2.5, [], true),
        ];
    }
    if (via === "chest") {
        return [
            ...base,
            at(26, "steel-chest", 8.5, 2.5),
            at(27, "stack-inserter", 9.5, 2.5, EAST),
            at(30, "electric-furnace", 11.5, 2.5),
            infChest(40, 11.5, -0.5, ["copper-ore"]),
            at(cu_in, "stack-inserter", 11.5, 0.5, SOUTH),
            at(50, "stack-inserter", 13.5, 2.5, EAST),
            infChest(51, 14.5, 2.5, [], true),
        ];
    }
    return [
        ...base,
        at(26, "steel-chest", 8.5, 1.5),
        at(27, "turbo-transport-belt", 8.5, 2.5, { direction: 8 }),
        at(28, "turbo-transport-belt", 8.5, 3.5, { direction: 8 }),
        at(29, "stack-inserter", 9.5, 3.5, EAST),
        at(30, "electric-furnace", 11.5, 3.5),
        infChest(40, 11.5, 0.5, ["copper-ore"]),
        at(cu_in, "stack-inserter", 11.5, 1.5, SOUTH),
        at(50, "stack-inserter", 13.5, 3.5, EAST),
        infChest(51, 14.5, 3.5, [], true),
    ];
}

/** Two parallel open belts (top westbound, bottom eastbound) with mutually reachable conflicting whitelist arms. */
function mutuallyReachableOpenBeltHints(ids: readonly number[]): RawEntity[] {
    const [south_iron, north_copper] = ids;
    return [
        at(1, "turbo-transport-belt", 4.5, 0.5, { direction: 12 }),
        at(2, "turbo-transport-belt", 5.5, 0.5, { direction: 12 }),
        at(3, "turbo-transport-belt", 6.5, 0.5, { direction: 12 }),
        at(4, "turbo-transport-belt", 4.5, 2.5, { direction: 4 }),
        at(5, "turbo-transport-belt", 5.5, 2.5, { direction: 4 }),
        at(6, "turbo-transport-belt", 6.5, 2.5, { direction: 4 }),
        at(south_iron, "stack-inserter", 4.5, 1.5, { ...SOUTH, ...whitelist("iron-ore") }),
        at(north_copper, "stack-inserter", 6.5, 1.5, { ...NORTH, ...whitelist("copper-ore") }),
        at(9, "stack-inserter", 7.5, 2.5, EAST),
        at(20, "electric-furnace", 9.5, 2.5),
        at(21, "stack-inserter", 11.5, 2.5, EAST),
        infChest(22, 12.5, 2.5, [], true),
    ];
}

/** An open three-piece belt fed iron ore at its middle -> filtered arm -> furnace, which may get iron ore another way too. */
function openIronBeltFiltered(filter: readonly string[], ids: readonly number[], beside?: "chest" | "drill"): RawEntity[] {
    const [feeder, pickup, direct] = ids;
    return [
        at(1, "transport-belt", 3.5, 1.5, { direction: 4 }),
        at(12, "transport-belt", 4.5, 1.5, { direction: 4 }),
        at(13, "transport-belt", 5.5, 1.5, { direction: 4 }),
        infChest(20, 4.5, -0.5, ["iron-ore"]),
        at(feeder, "stack-inserter", 4.5, 0.5, SOUTH),
        at(pickup, "bulk-inserter", 5.5, 2.5, { direction: 0, ...whitelist(...filter) }),
        at(10, "electric-furnace", 5.5, 4.5),
        at(21, "stack-inserter", 7.5, 4.5, EAST),
        infChest(22, 8.5, 4.5, [], true),
        ...(beside === "chest" ? [infChest(23, 2.5, 4.5, ["iron-ore"]), at(direct, "stack-inserter", 3.5, 4.5, EAST)] : []),
        ...(beside === "drill" ? [at(30, "electric-mining-drill", 5.5, 7.5, { direction: 0 })] : []),
    ];
}

/** Iron ore -> F1 -> closed-mouth belt (and a steel chest) -> copper ore only -> F2: the filter refuses what arrives. */
function platesPastOreFilter(via_chest: boolean, first_recipe: string | undefined, ids: readonly number[]): RawEntity[] {
    const [ore_in, plates_out, pickup, second_in] = ids;
    return [
        infChest(1, 0.5, 1.5, ["iron-ore"]),
        at(ore_in, "stack-inserter", 1.5, 1.5, EAST),
        at(20, "electric-furnace", 3.5, 1.5, first_recipe === undefined ? {} : { recipe: first_recipe }),
        at(plates_out, "stack-inserter", 5.5, 1.5, EAST),
        at(40, "steel-chest", 6.5, -0.5),
        ...[0.5, 1.5, 2.5].map((y, i) => at(41 + i, "transport-belt", 6.5, y, { direction: 8 })),
        at(pickup, "stack-inserter", 7.5, 2.5, { ...EAST, ...whitelist("copper-ore") }),
        ...(via_chest ? [at(44, "steel-chest", 8.5, 2.5), at(second_in, "stack-inserter", 9.5, 2.5, EAST)] : []),
        at(30, "electric-furnace", via_chest ? 11.5 : 9.5, 2.5),
        at(31, "stack-inserter", via_chest ? 13.5 : 11.5, 2.5, EAST),
        infChest(32, via_chest ? 14.5 : 12.5, 2.5, [], true),
    ];
}

/** An open belt whose ore a filtered arm takes into a furnace that puts its plates on the same belt, before that arm. */
function platesBeforeOwnPickup(ids: readonly number[]): RawEntity[] {
    const [pickup, output] = ids;
    return [
        ...[3.5, 4.5, 5.5, 6.5, 7.5, 8.5].map((x, i) => at(i + 11, "transport-belt", x, 1.5, { direction: 4 })),
        at(output, "stack-inserter", 5.5, 2.5, NORTH),
        at(pickup, "stack-inserter", 7.5, 2.5, { ...SOUTH, ...whitelist("iron-ore") }),
        at(20, "electric-furnace", 6.5, 4.5),
    ];
}

/** Two furnaces on one open belt, one fed from a chest: both put their plates on the belt, and the second takes ore from it past a filter. */
function furnacesOnOneBelt(ids: readonly number[], second_across: boolean): RawEntity[] {
    const [first_in, first_out, second_in, second_out] = ids;
    return [
        ...Array.from({ length: 11 }, (_, i) => at(i + 11, "transport-belt", 3.5 + i, 1.5, { direction: 4 })),
        infChest(30, 5.5, 7.5, ["iron-ore"]),
        at(first_in, "stack-inserter", 5.5, 6.5, NORTH),
        at(31, "electric-furnace", 5.5, 4.5),
        at(first_out, "stack-inserter", 6.5, 2.5, NORTH),
        ...(second_across ? [
            at(second_in, "stack-inserter", 9.5, 0.5, { ...NORTH, ...whitelist("iron-ore") }),
            at(32, "electric-furnace", 10.5, -1.5),
            at(second_out, "stack-inserter", 11.5, 0.5, SOUTH),
        ] : [
            at(second_in, "stack-inserter", 9.5, 2.5, { ...SOUTH, ...whitelist("iron-ore") }),
            at(32, "electric-furnace", 10.5, 4.5),
            at(second_out, "stack-inserter", 11.5, 2.5, NORTH),
        ]),
    ];
}

/** A first furnace (iron ore beside a second feed) -> copper plates only -> open belt -> iron ore only -> furnace beside copper ore. */
function filterBehindFirstFurnace(second_feed: "open-belt" | "copper-ore", ids: readonly number[]): RawEntity[] {
    return [
        ...undecidedOntoOpenBeltWhitelist("direct", ids),
        at(60, "stack-inserter", 3.5, -0.5, SOUTH),
        ...(second_feed === "copper-ore" ? [infChest(61, 3.5, -1.5, ["copper-ore"])] : [
            at(61, "transport-belt", 2.5, -1.5, { direction: 4 }),
            at(62, "transport-belt", 3.5, -1.5, { direction: 4 }),
        ]),
    ];
}

/**
 * Two filters in a row behind a furnace that takes from an open belt. The first lets only iron plates into a chest, whose
 * arm puts them on an open belt. The second takes iron plates and copper ore from that belt, for a furnace or for one more belt.
 */
function twoFiltersInRow(ids: readonly number[], second_to: "furnace" | "belt"): RawEntity[] {
    const [f1_in, f1_out, first, chest_out, second] = ids;
    const [x, y] = second_to === "furnace" ? [8.5, 8.5] : [12.5, 10.5];
    const belt = (first_id: number, x_from: number, count: number, belt_y: number): RawEntity[] =>
        Array.from({ length: count }, (_, i) => at(first_id + i, "transport-belt", x_from + i, belt_y, { direction: 4 }));
    return [
        ...belt(71, 0.5, 4, -1.5),
        at(f1_in, "stack-inserter", 3.5, -0.5, SOUTH),
        at(20, "electric-furnace", 3.5, 1.5),
        at(f1_out, "stack-inserter", 5.5, 1.5, EAST),
        ...belt(41, 6.5, 2, 1.5),
        at(first, "stack-inserter", 7.5, 2.5, { ...SOUTH, ...whitelist("iron-plate") }),
        at(21, "steel-chest", 7.5, 3.5),
        at(chest_out, "stack-inserter", 7.5, 4.5, SOUTH),
        ...belt(45, 6.5, 3, 5.5),
        at(second, "stack-inserter", 8.5, 6.5, { ...SOUTH, ...whitelist("iron-plate", "copper-ore") }),
        ...(second_to === "furnace" ? [] : [
            at(22, "steel-chest", 8.5, 7.5),
            at(12, "stack-inserter", 9.5, 7.5, EAST),
            ...belt(60, 10.5, 3, 7.5),
            at(13, "stack-inserter", 12.5, 8.5, SOUTH),
        ]),
        at(30, "electric-furnace", x, y),
        at(14, "stack-inserter", x + 2, y, EAST),
        at(31, "steel-chest", x + 3, y),
    ];
}

/**
 * Ore and iron plates on one belt, then a splitter that may send the plates away, and its other output to two furnaces.
 * The plates are those of the two furnaces, over a belt back to the start, or come over a chest.
 */
function oreBranchPastSplitter(plates: "furnaces" | "chest", filtered: boolean, ids: readonly number[]): RawEntity[] {
    const [ore_in, first_in, first_out, second_in] = ids;
    const row = (first: number, xs: readonly number[], y: number, direction: number) => xs.map((x, i) => at(first + i, "turbo-transport-belt", x, y, { direction }));
    return [
        ...row(20, [0.5, 1.5, 2.5, 3.5, 4.5], 1.5, 4),
        at(30, "turbo-splitter", 5.5, 2, { direction: 4, ...(filtered && { filter: { name: "iron-plate", quality: "normal", comparator: "=" }, output_priority: "left" }) }),
        ...row(31, [6.5, 7.5, 8.5], 1.5, 4),
        at(34, "stack-inserter", 7.5, 0.5, NORTH),
        infChest(35, 7.5, -0.5, [], true),
        ...row(40, [6.5, 7.5, 8.5, 9.5, 10.5, 11.5, 12.5, 13.5], 2.5, 4),
        infChest(1, 1.5, -0.5, ["iron-ore"]),
        at(ore_in, "stack-inserter", 1.5, 0.5, SOUTH),
        ...[[60, first_in, first_out, 8.5], [70, second_in, 71, 12.5]].flatMap(([furnace, takes, gives, x]) => [
            at(takes, "stack-inserter", x, 3.5, SOUTH),
            at(furnace, "electric-furnace", x, 5.5),
            at(gives, "stack-inserter", x, 7.5, SOUTH),
            ...(plates === "chest" ? [infChest(furnace + 5, x, 8.5, [], true)] : []),
        ]),
        ...(plates === "chest" ? [
            at(80, "steel-chest", -0.5, 1.5),
            infChest(81, 3.5, -2.5, ["iron-plate"]),
            at(82, "stack-inserter", 3.5, -1.5, SOUTH),
            at(83, "steel-chest", 3.5, -0.5),
            at(84, "stack-inserter", 3.5, 0.5, SOUTH),
        ] : [
            ...row(80, Array.from({ length: 14 }, (_, i) => 12.5 - i), 8.5, 12),
            ...[8.5, 7.5, 6.5, 5.5, 4.5, 3.5, 2.5].map((y, i) => at(100 + i, "turbo-transport-belt", -1.5, y, { direction: 0 })),
            ...row(110, [-1.5, -0.5], 1.5, 4),
        ]),
    ];
}

/** Copper plates on a belt, and beside them on the same lane what a steel chest gives: iron ore and what a furnace makes of iron ore and a second ore. */
function heldBackBesideKnownDrop(second_ore: string, ids: readonly number[]): RawEntity[] {
    const [plates_in, chest_out, ore_in, furnace_out] = ids;
    return [
        at(20, "steel-chest", -0.5, 1.5),
        ...[0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5].map((x, i) => at(21 + i, "turbo-transport-belt", x, 1.5, { direction: 4 })),
        infChest(1, 1.5, -0.5, ["copper-plate"]),
        at(plates_in, "stack-inserter", 1.5, 0.5, SOUTH),
        at(3, "steel-chest", 4.5, -0.5),
        at(chest_out, "stack-inserter", 4.5, 0.5, SOUTH),
        infChest(5, 6.5, -0.5, ["iron-ore"]),
        at(ore_in, "stack-inserter", 5.5, -0.5, WEST),
        at(furnace_out, "stack-inserter", 4.5, -1.5, SOUTH),
        at(40, "electric-furnace", 4.5, -3.5),
        infChest(41, 1.5, -3.5, ["iron-ore"]),
        at(42, "stack-inserter", 2.5, -3.5, EAST),
        infChest(43, 7.5, -3.5, [second_ore]),
        at(44, "stack-inserter", 6.5, -3.5, WEST),
        at(45, "stack-inserter", 7.5, 2.5, SOUTH),
        infChest(46, 7.5, 3.5, [], true),
    ];
}

/** A burner furnace on a belt with iron ore on one lane and coal on the other, put there directly or over a steel chest. */
function burnerFurnaceOnBelt(furnace: string, ore: boolean, coal: "directly" | "over a chest" | "none", ids: readonly number[]): RawEntity[] {
    const [takes, ore_in, coal_in, chest_in] = ids;
    return [
        ...[0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5].map((x, i) => at(20 + i, "turbo-transport-belt", x, 1.5, { direction: 4 })),
        ...(ore ? [infChest(1, 1.5, -0.5, ["iron-ore"]), at(ore_in, "stack-inserter", 1.5, 0.5, SOUTH)] : []),
        ...(coal === "none" ? [] : [at(coal_in, "stack-inserter", 3.5, 2.5, NORTH)]),
        ...(coal === "directly" ? [infChest(3, 3.5, 3.5, ["coal"])] : []),
        ...(coal === "over a chest" ? [
            at(3, "steel-chest", 3.5, 3.5),
            at(chest_in, "stack-inserter", 3.5, 4.5, NORTH),
            infChest(5, 3.5, 5.5, ["coal"]),
        ] : []),
        at(takes, "stack-inserter", 6.5, 2.5, SOUTH),
        at(40, furnace, 7, 4),
        at(41, "stack-inserter", 6.5, 5.5, SOUTH),
        infChest(42, 6.5, 6.5, [], true),
    ];
}

/** What a belt is fed from: a steel chest that two ores come to, or a furnace that the two ores come to */
type OpenFeed = "chest" | "furnace";

/**
 * An open feed puts something on a belt (piece 50), from there over nothing, a splitter or the side of a second belt
 * (piece 60, and 70 at the splitter's other output) to a furnace.
 */
function openFeedToFurnace(feed: OpenFeed, way: "straight" | "splitter" | "side load", ids: readonly number[]): RawEntity[] {
    const [iron_in, copper_in, feed_out] = ids;
    const row = (first: number, xs: readonly number[], y: number): RawEntity[] => xs.map((x, i) => at(first + i, "transport-belt", x, y, { direction: 4 }));
    const furnaceAt = (x: number, y: number, arm: RawEntity[]): RawEntity[] => [...arm, at(40, "electric-furnace", x, y)];
    const wide = feed === "furnace" ? 1 : 0;
    return [
        infChest(1, 1.5 - wide, 1.5, ["iron-ore"]),
        at(iron_in, "stack-inserter", 2.5 - wide, 1.5, EAST),
        infChest(2, 3.5, -0.5 - wide, ["copper-ore"]),
        at(copper_in, "stack-inserter", 3.5, 0.5 - wide, SOUTH),
        at(3, feed === "chest" ? "steel-chest" : "electric-furnace", 3.5, 1.5),
        at(feed_out, "stack-inserter", 4.5 + wide, 1.5, EAST),
        ...row(50, [5.5 + wide, 6.5 + wide], 1.5),
        ...(way === "straight" ? [
            ...furnaceAt(6.5 + wide, 4.5, [at(41, "stack-inserter", 6.5 + wide, 2.5, SOUTH)]),
            at(42, "stack-inserter", 6.5 + wide, 6.5, SOUTH),
            infChest(43, 6.5 + wide, 7.5, [], true),
        ] : way === "splitter" ? [
            at(55, "splitter", 7.5 + wide, 2, { direction: 4 }),
            ...row(60, [8.5, 9.5, 10.5].map(x => x + wide), 1.5),
            ...row(70, [8.5, 9.5, 10.5].map(x => x + wide), 2.5),
            ...furnaceAt(10.5 + wide, -1.5, [at(41, "stack-inserter", 10.5 + wide, 0.5, NORTH)]),
            at(42, "stack-inserter", 10.5 + wide, -3.5, NORTH),
            infChest(43, 10.5 + wide, -4.5, [], true),
        ] : [
            ...[0.5, 1.5, 2.5, 3.5].map((y, i) => at(60 + i, "transport-belt", 7.5 + wide, y, { direction: 8 })),
            ...furnaceAt(10.5 + wide, 3.5, [at(41, "stack-inserter", 8.5 + wide, 3.5, EAST)]),
            at(42, "stack-inserter", 12.5 + wide, 3.5, EAST),
            infChest(43, 13.5 + wide, 3.5, [], true),
        ]),
    ];
}

/** Iron ore and copper plates, each from its own chest, on one lane of a belt, and an unfiltered inserter that takes both on to a second belt (piece 60) with a furnace. */
function twoKnownItemsOnward(ids: readonly number[]): RawEntity[] {
    const [ore_in, plates_in, onward] = ids;
    return [
        at(20, "steel-chest", -0.5, 1.5),
        ...[0.5, 1.5, 2.5, 3.5, 4.5].map((x, i) => at(50 + i, "transport-belt", x, 1.5, { direction: 4 })),
        infChest(1, 1.5, -0.5, ["iron-ore"]),
        at(ore_in, "stack-inserter", 1.5, 0.5, SOUTH),
        infChest(2, 2.5, -0.5, ["copper-plate"]),
        at(plates_in, "stack-inserter", 2.5, 0.5, SOUTH),
        at(onward, "stack-inserter", 4.5, 2.5, SOUTH),
        ...[4.5, 5.5, 6.5].map((x, i) => at(60 + i, "transport-belt", x, 3.5, { direction: 4 })),
        at(41, "stack-inserter", 6.5, 4.5, SOUTH),
        at(40, "electric-furnace", 6.5, 6.5),
        at(42, "stack-inserter", 6.5, 8.5, SOUTH),
        infChest(43, 6.5, 9.5, [], true),
    ];
}

describe("may-arrive guards on early import decisions", () => {
    interface OrderCase {
        name: string;
        ids: readonly number[];
        build: (ids: readonly number[]) => RawEntity[];
        recipes: readonly string[];
        questions?: readonly string[];
        belts?: readonly (readonly string[])[];
        no_product_entities?: readonly number[];
        inserter_count?: number;
        answers?: Readonly<Record<string, ItemRef>>;
        check?: string;
    }

    const cases: OrderCase[] = [
        // Two furnaces in a row over steel chest / unfiltered car (first inferred or stated)
        {
            name: "two furnaces over steel chest (first inferred)",
            ids: [2, 4, 6, 14],
            build: ids => twoFurnacesInRow("steel-chest", false, ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        {
            name: "two furnaces over steel chest (first stated)",
            ids: [2, 4, 6, 14],
            build: ids => twoFurnacesInRow("steel-chest", true, ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        {
            name: "two furnaces over unfiltered car (first inferred)",
            ids: [2, 4, 6, 14],
            build: ids => twoFurnacesInRow("unfiltered-car", false, ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        {
            name: "two furnaces over unfiltered car (first stated)",
            ids: [2, 4, 6, 14],
            build: ids => twoFurnacesInRow("unfiltered-car", true, ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        // Copper arriving beside iron ore (direct or one chest later) before a belt drop
        {
            name: "two ores in steel chest onto belt",
            ids: [2, 4, 11],
            build: ids => twoOresIntoBelt("steel-chest", false, ids),
            recipes: [],
            questions: ["lane-item:5:1", "lane-item:5:2"],
        },
        {
            name: "two ores in unfiltered car onto belt",
            ids: [2, 4, 11],
            build: ids => twoOresIntoBelt("unfiltered-car", false, ids),
            recipes: [],
            questions: ["lane-item:5:1", "lane-item:5:2"],
        },
        {
            name: "copper arriving one chest later onto belt",
            ids: [2, 4, 11, 22],
            build: ids => twoOresIntoBelt("steel-chest", true, ids),
            recipes: [],
            questions: ["lane-item:5:1", "lane-item:5:2"],
        },
        // Whitelist cases on an iron-only belt and chest
        {
            name: "whitelist (iron, copper) on iron-only belt into chest and furnace",
            ids: [2, 4, 7, 9],
            build: ids => whitelistOnIronBelt(true, ids),
            recipes: ["iron-plate"],
            belts: [["empty", "iron-ore"]],
            questions: [],
        },
        {
            name: "copper-only whitelist on iron-only belt directly into furnace",
            ids: [2, 4, 7],
            build: ids => whitelistOnIronBelt(false, ids),
            recipes: [],
            belts: [["empty", "iron-ore"]],
            no_product_entities: [10],
        },
        {
            name: "iron-only arm from fed chest beside direct copper arm into furnace",
            ids: [2, 4, 14],
            build: ([feeder, iron_arm, copper_arm]) => [
                infChest(1, 0.5, 1.5, ["iron-ore"]),
                at(feeder, "stack-inserter", 1.5, 1.5, EAST),
                at(3, "steel-chest", 2.5, 1.5),
                at(iron_arm, "stack-inserter", 3.5, 1.5, { ...EAST, ...whitelist("iron-ore") }),
                at(7, "electric-furnace", 5.5, 1.5),
                infChest(13, 5.5, -1.5, ["copper-ore"]),
                at(copper_arm, "stack-inserter", 5.5, -0.5, SOUTH),
                at(8, "stack-inserter", 7.5, 1.5, EAST),
                infChest(9, 8.5, 1.5, [], true),
            ],
            recipes: [],
            no_product_entities: [7],
        },
        {
            name: "undecided two-ore furnace onto belt does not let downstream whitelist invent steel-plate",
            ids: [14, 31, 33],
            build: ids => undecidedFurnaceToWhitelistBelt(true, ids),
            recipes: [],
            no_product_entities: [20, 32],
        },
        {
            name: "undecided unfed furnace onto belt does not let downstream whitelist invent steel-plate",
            ids: [14, 31, 33],
            build: ids => undecidedFurnaceToWhitelistBelt(false, ids),
            recipes: [],
            no_product_entities: [20, 32],
        },
        // Two furnaces feeding each other
        {
            name: "two furnaces exchanging plates (iron ore and copper ore)",
            ids: [2, 4, 6, 14],
            build: ids => mutualFurnaces("iron-ore", "copper-ore", ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        {
            name: "two furnaces exchanging plates (iron ore and iron ore)",
            ids: [2, 4, 6, 14],
            build: ids => mutualFurnaces("iron-ore", "iron-ore", ids),
            recipes: [],
            no_product_entities: [20, 30],
        },
        {
            name: "two furnaces exchanging non-smeltable products (copper ore and stone)",
            ids: [2, 4, 6, 14],
            build: ids => mutualFurnaces("copper-ore", "stone", ids),
            recipes: ["copper-plate", "stone-brick"],
            questions: [],
        },
        // Furnace self-loop and container ring
        {
            name: "furnace whose own output loops back still commits its input recipe",
            ids: [2, 4, 6],
            build: ids => furnaceSelfLoop(ids),
            recipes: ["iron-plate"],
            questions: [],
            inserter_count: 4,
        },
        {
            name: "closed-mouth belt whitelist into F1 feeding F2 beside copper ore",
            ids: [4, 6, 8],
            build: ids => closedMouthWhitelistChain(false, ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        {
            name: "closed-mouth belt via unfiltered chest to whitelist F1 feeding F2 beside copper ore",
            ids: [4, 6, 8, 10],
            build: ids => closedMouthWhitelistChain(true, ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        {
            name: "closed-mouth belt whitelist into second belt with conflicting copper whitelist",
            ids: [4, 14],
            build: ids => closedMouthTwoHopBelt("conflicting-wl", ids),
            recipes: [],
            no_product_entities: [20],
        },
        {
            name: "closed-mouth belt whitelist into belt drop with conflicting copper whitelist onto third belt",
            ids: [4, 14],
            build: ([first_wl, second_wl]) => [
                at(1, "steel-chest", 3.5, 1.5),
                at(2, "turbo-transport-belt", 4.5, 1.5, { direction: 4 }),
                at(3, "turbo-transport-belt", 5.5, 1.5, { direction: 4 }),
                at(first_wl, "stack-inserter", 5.5, 2.5, { ...SOUTH, ...whitelist("iron-ore") }),
                at(10, "steel-chest", 4.5, 3.5),
                at(11, "turbo-transport-belt", 5.5, 3.5, { direction: 4 }),
                at(12, "turbo-transport-belt", 6.5, 3.5, { direction: 4 }),
                at(second_wl, "stack-inserter", 6.5, 4.5, { ...SOUTH, ...whitelist("copper-ore") }),
                at(15, "steel-chest", 5.5, 5.5),
                at(16, "turbo-transport-belt", 6.5, 5.5, { direction: 4 }),
                at(17, "turbo-transport-belt", 7.5, 5.5, { direction: 4 }),
                at(18, "stack-inserter", 7.5, 6.5, SOUTH),
                at(20, "electric-furnace", 7.5, 8.5),
                at(21, "stack-inserter", 9.5, 8.5, EAST),
                infChest(22, 10.5, 8.5, [], true),
            ],
            recipes: [],
            no_product_entities: [20],
        },
        {
            name: "closed-mouth belt whitelist into second belt feeding furnace beside copper ore",
            ids: [4, 14, 16],
            build: ids => closedMouthTwoHopBelt("beside-copper", ids),
            recipes: [],
            no_product_entities: [20],
        },
        {
            name: "closed-mouth belt whitelist into furnace whose output loops back through a car",
            ids: [4, 6, 8],
            build: ([ore_in, out_arm, loop_back]) => [
                at(1, "steel-chest", 3.5, 1.5),
                at(2, "turbo-transport-belt", 4.5, 1.5, { direction: 4 }),
                at(3, "turbo-transport-belt", 5.5, 1.5, { direction: 4 }),
                at(ore_in, "stack-inserter", 5.5, 2.5, { ...SOUTH, ...whitelist("iron-ore") }),
                at(20, "electric-furnace", 5.5, 4.5),
                at(out_arm, "stack-inserter", 7.5, 3.5, EAST),
                at(30, "car", 9.5, 4.5, { orientation: 0 }),
                at(loop_back, "stack-inserter", 7.5, 5.5, WEST),
                at(50, "stack-inserter", 11.5, 4.5, EAST),
                infChest(51, 12.5, 4.5, [], true),
            ],
            recipes: ["iron-plate"],
            questions: [],
            inserter_count: 4,
        },
        {
            name: "undecided furnace with non-matching whitelist onto open belt before iron whitelist into F2 (direct)",
            ids: [4, 8],
            build: ids => undecidedOntoOpenBeltWhitelist("direct", ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        {
            name: "undecided furnace with non-matching whitelist onto open belt before iron whitelist into F2 (via chest)",
            ids: [4, 8],
            build: ids => undecidedOntoOpenBeltWhitelist("chest", ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        {
            name: "undecided furnace with non-matching whitelist onto open belt before iron whitelist into F2 (via belt)",
            ids: [4, 8],
            build: ids => undecidedOntoOpenBeltWhitelist("belt", ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        {
            name: "mutually reachable conflicting whitelist arms across two open belts",
            ids: [7, 8],
            build: ids => mutuallyReachableOpenBeltHints(ids),
            recipes: [],
            no_product_entities: [20],
        },
        {
            name: "known drop onto belt beside two-item open-belt whitelist suppresses conflicting downstream belt drop",
            ids: [4, 14, 16],
            build: ([known_drop, wide_wl, copper_drop]) => [
                at(1, "turbo-transport-belt", 4.5, 0.5, { direction: 4 }),
                at(2, "turbo-transport-belt", 5.5, 0.5, { direction: 4 }),
                at(wide_wl, "stack-inserter", 5.5, 1.5, { ...SOUTH, ...whitelist("iron-ore", "copper-ore") }),
                at(10, "steel-chest", 4.5, 2.5),
                at(11, "turbo-transport-belt", 5.5, 2.5, { direction: 4 }),
                at(12, "turbo-transport-belt", 6.5, 2.5, { direction: 4 }),
                infChest(3, 6.5, 0.5, ["iron-ore"]),
                at(known_drop, "stack-inserter", 6.5, 1.5, SOUTH),
                at(copper_drop, "stack-inserter", 6.5, 3.5, { ...SOUTH, ...whitelist("copper-ore") }),
                at(15, "steel-chest", 5.5, 4.5),
                at(160, "turbo-transport-belt", 6.5, 4.5, { direction: 4 }),
                at(161, "turbo-transport-belt", 7.5, 4.5, { direction: 4 }),
                at(18, "stack-inserter", 7.5, 5.5, SOUTH),
                at(20, "electric-furnace", 7.5, 7.5),
                at(21, "stack-inserter", 9.5, 7.5, EAST),
                infChest(22, 10.5, 7.5, [], true),
            ],
            recipes: [],
            no_product_entities: [20],
        },
        {
            name: "three-container ring fed iron ore onto belt and furnace",
            ids: [2, 4, 6, 8, 10],
            build: ids => containerRing(ids),
            recipes: ["iron-plate"],
            belts: [["empty", "iron-ore"]],
            questions: [],
        },
        // Steel beside copper ore (Rule 5: only smeltable items count)
        {
            name: "steel plate beside copper ore (first inferred)",
            ids: [2, 4, 6, 14],
            build: ids => twoFurnacesInRow("steel-chest", false, ids, "iron-plate", "steel-plate"),
            recipes: ["copper-plate", "steel-plate"],
            questions: [],
        },
        {
            name: "steel plate beside copper ore (first stated)",
            ids: [2, 4, 6, 14],
            build: ids => twoFurnacesInRow("steel-chest", true, ids, "iron-plate", "steel-plate"),
            recipes: ["copper-plate", "steel-plate"],
            questions: [],
        },
        // Filtered arm on a mixed belt
        {
            name: "whitelisted arm on two-lane mixed belt",
            ids: [2, 4, 7],
            build: ids => mixedBeltFiltered("whitelist", ids),
            recipes: ["iron-plate"],
            belts: [["copper-ore", "iron-ore"]],
            questions: [],
        },
        {
            name: "blacklisted arm on two-lane mixed belt",
            ids: [2, 4, 7],
            build: ids => mixedBeltFiltered("blacklist", ids),
            recipes: ["iron-plate"],
            belts: [["copper-ore", "iron-ore"]],
            questions: [],
        },
        {
            name: "whitelisted arm on belt fed by two-item steel chest",
            ids: [2, 4, 7, 11],
            build: ids => twoItemChestBeltFiltered(ids),
            recipes: ["iron-plate"],
            questions: [],
        },
        {
            name: "filter for iron and copper ore on an open belt fed iron ore",
            ids: [2, 4],
            build: ids => openIronBeltFiltered(["iron-ore", "copper-ore"], ids),
            recipes: ["iron-plate"],
            belts: [["empty", "iron-ore"]],
            questions: [],
            inserter_count: 3,
            check: "iron-plate",
        },
        {
            name: "filter for copper ore alone on an open belt fed iron ore, beside iron ore from a chest",
            ids: [2, 4, 6],
            build: ids => openIronBeltFiltered(["copper-ore"], ids, "chest"),
            recipes: ["iron-plate"],
            check: "iron-plate",
        },
        {
            name: "filter for copper ore alone on an open belt fed iron ore, beside an iron ore drill",
            ids: [2, 4],
            build: ids => openIronBeltFiltered(["copper-ore"], ids, "drill"),
            recipes: ["iron-plate"],
            answers: { "drill-ore:30": itemRef("iron-ore") },
            check: "iron-plate",
        },
        ...[false, true].flatMap(via_chest => [undefined, "iron-plate"].map(first_recipe => ({
            name: `plates that a copper ore filter refuses (${via_chest ? "via chest" : "direct"}, first ${first_recipe === undefined ? "inferred" : "stated"})`,
            ids: via_chest ? [2, 4, 6, 8] : [2, 4, 6],
            build: (ids: readonly number[]) => platesPastOreFilter(via_chest, first_recipe, ids),
            recipes: ["iron-plate"],
            belts: [["iron-plate", "empty"]],
            no_product_entities: [30],
        }))),
        // The belt is read with the plates alone, and the filter refuses them
        {
            name: "furnace that puts its plates on the belt before its own filtered pickup",
            ids: [2, 4],
            build: ids => platesBeforeOwnPickup(ids),
            recipes: [],
            no_product_entities: [20],
        },
        {
            name: "filtered pickup on a belt after a furnace that puts its plates there",
            ids: [2, 4, 6, 8],
            build: ids => furnacesOnOneBelt(ids, false),
            recipes: ["iron-plate"],
            no_product_entities: [32],
            check: "iron-plate",
        },
        {
            name: "filtered pickup on a belt across from a furnace that puts its plates there",
            ids: [2, 4, 6, 8],
            build: ids => furnacesOnOneBelt(ids, true),
            recipes: ["iron-plate"],
            no_product_entities: [32],
            check: "iron-plate",
        },
        {
            name: "filter behind a first furnace that also takes from an open belt",
            ids: [4, 8],
            build: ids => filterBehindFirstFurnace("open-belt", ids),
            recipes: ["iron-plate"],
            no_product_entities: [30],
        },
        {
            name: "filter behind a first furnace with two ores",
            ids: [4, 8],
            build: ids => filterBehindFirstFurnace("copper-ore", ids),
            recipes: [],
            no_product_entities: [20, 30],
        },
        // The belt between the filters may bring copper ore too, so the second filter says nothing of it before the user does
        {
            name: "second of two filters in a row, into a furnace",
            ids: [2, 4, 6, 8, 10],
            build: ids => twoFiltersInRow(ids, "furnace"),
            recipes: [],
            questions: ["lane-item:45:1", "lane-item:45:2", "lane-item:71:1", "lane-item:71:2"],
            no_product_entities: [20, 30],
        },
        {
            name: "second of two filters in a row, onto a belt",
            ids: [2, 4, 6, 8, 10],
            build: ids => twoFiltersInRow(ids, "belt"),
            recipes: [],
            questions: ["lane-item:45:1", "lane-item:45:2", "lane-item:60:1", "lane-item:60:2", "lane-item:71:1", "lane-item:71:2"],
            no_product_entities: [20, 30],
        },
        ...(["furnace", "belt"] as const).map(second_to => ({
            name: `second of two filters in a row, into a ${second_to}, once both open belts are known`,
            ids: [2, 4, 6, 8, 10],
            build: (ids: readonly number[]) => twoFiltersInRow(ids, second_to),
            recipes: ["iron-plate", "steel-plate"],
            answers: {
                "lane-item:45:1": itemRef("iron-plate"),
                "lane-item:45:2": itemRef("iron-plate"),
                "lane-item:71:1": itemRef("iron-ore"),
                "lane-item:71:2": itemRef("iron-ore"),
            },
            questions: [],
        })),
    ];

    it.each(cases)("$name gives the same result in every inserter order", (tc) => {
        for (const perm of permute(tc.ids)) {
            const build = importOf(tc.build(perm), tc.answers === undefined ? {} : { answers: tc.answers });
            expect(recipesOf(build), `order ${perm.join(",")}`).toEqual([...tc.recipes]);
            if (tc.questions !== undefined) {
                expect(build.questions.map(q => q.key).sort(), `order ${perm.join(",")}`).toEqual([...tc.questions]);
            }
            if (tc.belts !== undefined) {
                expect(beltLanesOf(build), `order ${perm.join(",")}`).toEqual(tc.belts.map(l => [...l]));
            }
            if (tc.no_product_entities !== undefined) {
                const missing = build.notes.filter(n => n.code === "furnace:no-product").map(n => n.entity_number).sort((a, b) => a - b);
                expect(missing, `order ${perm.join(",")}`).toEqual([...tc.no_product_entities]);
            }
            if (tc.inserter_count !== undefined) {
                expect(build.inserters.length, `order ${perm.join(",")}`).toBe(tc.inserter_count);
            }
            if (tc.check !== undefined) checkPasses(build, tc.check, 0.1);
        }
    });

    it("keeps a closed-mouth belt with a whitelisted pickup arm inferring the furnace recipe and passing Check", () => {
        const build = importOf([
            at(1, "steel-chest", 3.5, 1.5),
            at(2, "turbo-transport-belt", 4.5, 1.5, { direction: 4 }),
            at(3, "turbo-transport-belt", 5.5, 1.5, { direction: 4 }),
            at(4, "stack-inserter", 5.5, 2.5, { ...SOUTH, ...whitelist("iron-ore") }),
            at(5, "electric-furnace", 5.5, 4.5),
            at(6, "stack-inserter", 7.5, 4.5, EAST),
            infChest(7, 8.5, 4.5, [], true),
        ]);
        expect(recipesOf(build)).toEqual(["iron-plate"]);
        expect(build.questions).toEqual([]);
        checkPasses(build, "iron-plate");
    });

    it.each([
        { west: "iron-ore", north: "copper-ore", recipes: [] },
        { west: "iron-ore", north: "iron-ore", recipes: ["iron-plate"] },
        { west: "iron-ore", north: "coal", recipes: ["iron-plate"] },
    ])("counts the ores of both drills on one furnace: $west and $north", ({ west, north, recipes }) => {
        for (const [west_drill, north_drill] of [[1, 2], [2, 1]]) {
            const build = importOf([
                at(west_drill, "electric-mining-drill", 1.5, 1.5, { direction: 4 }),
                at(north_drill, "electric-mining-drill", 4.5, -1.5, { direction: 8 }),
                at(3, "electric-furnace", 4.5, 1.5),
                at(4, "stack-inserter", 6.5, 1.5, EAST),
                infChest(5, 7.5, 1.5, [], true),
            ], { answers: { [`drill-ore:${west_drill}`]: itemRef(west), [`drill-ore:${north_drill}`]: itemRef(north) } });
            expect(recipesOf(build), `west drill ${west_drill}`).toEqual(recipes);
        }
    });

    it.each([
        ["furnaces", true, ["iron-plate", "iron-plate"]],
        ["furnaces", false, []],
        ["chest", true, ["iron-plate", "iron-plate"]],
        ["chest", false, []],
    ] as const)("furnaces behind a splitter, plates from the %s, plates sent away: %s", (plates, filtered, recipes) => {
        for (const ids of permute([2, 4, 6, 8])) {
            const build = importOf(oreBranchPastSplitter(plates, filtered, ids));
            expect(recipesOf(build), ids.join()).toEqual(recipes);
            // the lanes to the furnaces hold the ore alone, so they are not asked
            if (filtered) expect(build.questions.filter(q => q.subject.entity_number === 40), ids.join()).toEqual([]);
        }
    });

    it.each(["copper-ore", "iron-ore"])("asks a lane where a held-back item may join a known one (second ore %s)", second_ore => {
        for (const ids of permute([2, 4, 6, 8])) {
            const lanes = importOf(heldBackBesideKnownDrop(second_ore, ids)).questions.filter(q => q.key === "lane-item:21:2");
            expect(lanes.map(q => q.candidates), ids.join()).toEqual([["copper-plate", "iron-ore", "iron-plate"].map(name => itemRef(name))]);
        }
    });

    describe.each(["stone-furnace", "steel-furnace"])("fuel that is not stated, for a %s", furnace => {
        it.each(["directly", "over a chest"] as const)("takes the recipe from the ore beside coal that comes to the belt %s", coal => {
            for (const ids of permute([2, 4, 6, 8])) {
                const build = importOf(burnerFurnaceOnBelt(furnace, true, coal, ids));
                expect(recipesOf(build), ids.join()).toEqual(["iron-plate"]);
                expect(build.questions, ids.join()).toEqual([]);
                checkPasses(build, "iron-plate", 0.1);
            }
        });

        it.each(["directly", "over a chest"] as const)("gives no recipe where only coal comes to the belt %s", coal => {
            for (const ids of permute([2, 4, 6, 8])) expect(recipesOf(importOf(burnerFurnaceOnBelt(furnace, false, coal, ids))), ids.join()).toEqual([]);
        });

        it("leaves it to Check to say that no fuel comes", () => {
            for (const ids of permute([2, 4])) {
                const build = importOf(burnerFurnaceOnBelt(furnace, true, "none", ids));
                expect(recipesOf(build), ids.join()).toEqual(["iron-plate"]);
                expect(() => checkPasses(build, "iron-plate", 0.1), ids.join()).toThrow(/missing input inserter for 'wood'/);
            }
        });
    });

    it("decides furnaces by their output at once, whatever their numbers", () => {
        // one chest that nothing fills beside both furnaces; the first furnace also feeds the second, which feeds an assembler
        for (const [first, second] of [[20, 21], [21, 20]]) {
            const build = importOf([
                at(first, "electric-furnace", 1.5, 1.5),
                at(second, "electric-furnace", 7.5, 1.5),
                at(3, "long-handed-inserter", 4.5, 0.5, EAST),
                at(1, "steel-chest", 4.5, 1.5),
                at(4, "stack-inserter", 3.5, 1.5, WEST),
                at(5, "stack-inserter", 5.5, 1.5, EAST),
                at(6, "stack-inserter", 9.5, 1.5, EAST),
                at(7, "assembling-machine-3", 11.5, 1.5, { recipe: "steel-chest" }),
                at(8, "stack-inserter", 13.5, 1.5, EAST),
                infChest(9, 14.5, 1.5, [], true),
            ]);
            expect(recipesOf(build), `first furnace ${first}`).toEqual(["steel-chest", "steel-plate", "steel-plate"]);
        }
    });

    it("holds back a drill-to-furnace recipe when an inserter also supplies another smeltable ore", () => {
        const sharedFurnace = (with_copper: boolean) => [
            at(1, "electric-mining-drill", 1.5, 1.5, { direction: 4 }),
            at(2, "electric-furnace", 4.5, 1.5),
            ...(with_copper ? [
                infChest(3, 4.5, -1.5, ["copper-ore"]),
                at(4, "stack-inserter", 4.5, -0.5, SOUTH),
            ] : []),
            at(5, "stack-inserter", 6.5, 1.5, EAST),
            infChest(6, 7.5, 1.5, [], true),
        ];
        const answers: Record<string, ItemRef> = { "drill-ore:1": itemRef("iron-ore") };
        expect(recipesOf(importOf(sharedFurnace(false), { answers }))).toEqual(["iron-plate"]);
        const conflict = importOf(sharedFurnace(true), { answers });
        expect(recipesOf(conflict)).toEqual([]);
        expect(conflict.notes.filter(n => n.code === "furnace:no-product").map(n => n.entity_number)).toEqual([2]);
    });

    it("keeps a direct drill recipe on a stone furnace fed unstated coal fuel, and passes Check", () => {
        const burnerBuild = (with_copper: boolean): RawEntity[] => [
            at(1, "electric-mining-drill", 1.5, 1.5, { direction: 4 }),
            at(2, "stone-furnace", 4, 1),
            infChest(3, 4.5, -1.5, ["coal"]),
            at(4, "stack-inserter", 4.5, -0.5, SOUTH),
            ...(with_copper ? [
                infChest(7, 4.5, 3.5, ["copper-ore"]),
                at(8, "stack-inserter", 4.5, 2.5, NORTH),
            ] : []),
            at(5, "stack-inserter", 5.5, 1.5, EAST),
            infChest(6, 6.5, 1.5, [], true),
        ];
        const answers: Record<string, ItemRef> = { "drill-ore:1": itemRef("iron-ore") };
        const valid = importOf(burnerBuild(false), { answers });
        expect(recipesOf(valid)).toEqual(["iron-plate"]);
        expect(valid.drills.length).toBe(1);
        checkPasses(valid, "iron-plate", 0.2);

        const conflict = importOf(burnerBuild(true), { answers });
        expect(recipesOf(conflict)).toEqual([]);
        expect(conflict.notes.filter(n => n.code === "furnace:no-product").map(n => n.entity_number)).toEqual([2]);
    });

    it("commits a direct drill recipe after an interfering belt-fed infinity chest settles itemless", () => {
        const build = importOf([
            at(1, "electric-mining-drill", 1.5, 1.5, { direction: 4 }),
            at(2, "electric-furnace", 4.5, 1.5),
            at(10, "transport-belt", 4.5, -4.5, { direction: 8 }),
            at(11, "transport-belt", 4.5, -3.5, { direction: 8 }),
            at(12, "stack-inserter", 4.5, -2.5, SOUTH),
            at(13, "infinity-chest", 4.5, -1.5, { infinity_settings: { remove_unfiltered_items: false, filters: [] } }),
            at(14, "stack-inserter", 4.5, -0.5, SOUTH),
            at(5, "stack-inserter", 6.5, 1.5, EAST),
            infChest(6, 7.5, 1.5, [], true),
        ], {
            answers: {
                "drill-ore:1": itemRef("iron-ore"),
                "lane-item:10:1": itemRef("copper-ore"),
                "lane-item:10:2": itemRef("stone"),
            },
        });
        expect(recipesOf(build)).toEqual(["iron-plate"]);
        expect(build.questions).toEqual([]);
    });

    it("lets a two-hop belt-fed infinity chest or stated wagon settle before the furnace output rule runs", () => {
        // Answered copper-ore belt -> belt-fed infinity chest -> steel chest -> electric furnace -> gear assembler (iron-plate).
        const via_belt_chest = importOf([
            at(1, "transport-belt", 0.5, 1.5, { direction: 4 }),
            at(2, "transport-belt", 1.5, 1.5, { direction: 4 }),
            at(3, "stack-inserter", 2.5, 1.5, EAST),
            at(4, "infinity-chest", 3.5, 1.5, { infinity_settings: { remove_unfiltered_items: false, filters: [] } }),
            at(5, "stack-inserter", 4.5, 1.5, EAST),
            at(6, "steel-chest", 5.5, 1.5),
            at(7, "stack-inserter", 6.5, 1.5, EAST),
            at(8, "electric-furnace", 8.5, 1.5),
            at(9, "stack-inserter", 10.5, 1.5, EAST),
            at(10, "assembling-machine-3", 12.5, 1.5, { recipe: "iron-gear-wheel" }),
            at(11, "stack-inserter", 14.5, 1.5, EAST),
            infChest(12, 15.5, 1.5, [], true),
        ], { answers: { "lane-item:1:1": itemRef("copper-ore"), "lane-item:1:2": itemRef("copper-ore") } });
        expect(recipesOf(via_belt_chest)).toEqual(["copper-plate", "iron-gear-wheel"]);

        // Copper-ore infinity chest -> stated cargo wagon (contents: []) -> steel chest -> electric furnace -> gear assembler.
        const via_stated_wagon = importOf([
            infChest(1, 0.5, 1.5, ["copper-ore"]),
            at(2, "stack-inserter", 1.5, 1.5, EAST),
            at(3, "cargo-wagon", 3.5, 1.5, { orientation: 0.25 }),
            at(4, "stack-inserter", 6.5, 1.5, EAST),
            at(5, "steel-chest", 7.5, 1.5),
            at(6, "stack-inserter", 8.5, 1.5, EAST),
            at(7, "electric-furnace", 10.5, 1.5),
            at(8, "stack-inserter", 12.5, 1.5, EAST),
            at(9, "assembling-machine-3", 14.5, 1.5, { recipe: "iron-gear-wheel" }),
            at(10, "stack-inserter", 16.5, 1.5, EAST),
            infChest(11, 17.5, 1.5, [], true),
        ], { chest_overrides: { 3: { contents: [] } } });
        expect(recipesOf(via_stated_wagon)).toEqual(["copper-plate", "iron-gear-wheel"]);
    });

    it.each([
        ["iron-copper", "electronic-circuit", 0.2, ["copper-cable", "copper-plate", "electronic-circuit", "iron-plate"], [30]],
        ["iron-iron", "iron-gear-wheel", 0.5, ["iron-gear-wheel", "iron-plate", "iron-plate"], [20, 30]],
    ] as const)("two furnaces exchanging plates (%s) make no guess, and stating both recipes passes Check", (kind, setpoint_item, rate, expected_stated, missing_unstated) => {
        const unstated = importOf(mutualClockableBuild(kind, false));
        expect(unstated.notes.filter(n => n.code === "furnace:no-product").map(n => n.entity_number).sort((a, b) => a - b)).toEqual([...missing_unstated]);

        const stated = importOf(mutualClockableBuild(kind, true));
        expect(recipesOf(stated)).toEqual([...expected_stated]);
        expect(stated.questions).toEqual([]);
        checkPasses(stated, setpoint_item, rate);
    });
});

describe("a lane that has an answer", () => {
    type LaneAnswers = Readonly<Record<string, string | null>>;
    const answersOf = (lanes: LaneAnswers): NonNullable<ImportInputs["answers"]> =>
        Object.fromEntries(Object.entries(lanes).map(([lane, item]) => [`lane-item:${lane}`, item === null ? null : itemRef(item)]));
    const both = (piece: number, item: string): LaneAnswers => ({ [`${piece}:1`]: item, [`${piece}:2`]: item });
    const asked = (build: ImportBuild): string[] => build.questions.map(q => q.key.replace("lane-item:", "")).sort();

    describe.each([["chest", "iron-ore", "copper-ore"], ["furnace", "iron-plate", "iron-ore"]] as const)("behind a %s that could give several items", (feed, one, other) => {
        const product = { "iron-ore": "iron-plate", "copper-ore": "copper-plate", "iron-plate": "steel-plate" } as const;
        it.each<[string, "straight" | "splitter" | "side load", LaneAnswers, typeof one | typeof other, readonly string[]]>([
            ["both lanes", "straight", both(50, one), one, []],
            ["both lanes, the other item", "straight", both(50, other), other, []],
            ["one lane, the other one empty", "straight", { "50:1": one, "50:2": null }, one, []],
            ["the other lane, and this one empty", "straight", { "50:1": null, "50:2": one }, one, []],
            ["the belt before a splitter", "splitter", both(50, one), one, []],
            ["the belt after a splitter", "splitter", both(60, one), one, ["50:1", "50:2"]],
            ["the belts on both sides of a splitter", "splitter", { ...both(50, one), ...both(60, one), ...both(70, one) }, one, []],
            ["the belt before a side load", "side load", both(50, one), one, []],
        ])("holds only its answer: %s", (_, way, lanes, item, questions) => {
            for (const ids of permute([12, 14, 16])) {
                const build = importOf(openFeedToFurnace(feed, way, ids), { answers: answersOf(lanes) });
                expect(recipesOf(build), ids.join()).toEqual([product[item]]);
                expect(asked(build), ids.join()).toEqual(questions);
                checkPasses(build, product[item], 0.05);
            }
        });
    });

    it("leaves the other lane asked while something may still come to it", () => {
        for (const ids of permute([12, 14, 16])) {
            const build = importOf(openFeedToFurnace("chest", "straight", ids), { answers: answersOf({ "50:1": "iron-ore" }) });
            expect(recipesOf(build), ids.join()).toEqual([]);
            expect(asked(build), ids.join()).toEqual(["50:2"]);
        }
    });

    it.each([["copper-ore", "copper-plate"], ["iron-plate", "steel-plate"]])("holds only its answer between two filters in a row: %s", (item, product) => {
        for (const ids of permute([1, 2, 3, 4, 5])) {
            const build = importOf(twoFiltersInRow(ids, "furnace"), { answers: answersOf(both(45, item)) });
            expect(recipesOf(build), ids.join()).toEqual([product]);
            checkPasses(build, product, 0.05);
        }
    });

    it("asks for the next belt where its answer lets a filter further on name more items", () => {
        // without the answer only iron ore could reach the last chest; with it the middle chest gets nothing, and the filter behind it speaks for that chest
        for (const ids of permute([21, 22, 23, 24, 25])) {
            const [onto_first, out_of_first, chest_to_chest, ore_in, onto_second] = ids;
            const build = importOf([
                at(20, "steel-chest", -0.5, 1.5),
                ...[0.5, 1.5, 2.5].map((x, i) => at(1 + i, "transport-belt", x, 1.5, { direction: 4 })),
                infChest(15, 1.5, -0.5, ["copper-plate", "iron-ore"]),
                at(onto_first, "stack-inserter", 1.5, 0.5, SOUTH),
                at(out_of_first, "stack-inserter", 3.5, 1.5, { ...EAST, ...whitelist("stone", "iron-ore") }),
                at(5, "steel-chest", 4.5, 1.5),
                at(chest_to_chest, "stack-inserter", 5.5, 1.5, { ...EAST, ...whitelist("stone", "copper-plate") }),
                at(7, "steel-chest", 6.5, 1.5),
                infChest(17, 6.5, -0.5, ["iron-ore"]),
                at(ore_in, "stack-inserter", 6.5, 0.5, SOUTH),
                at(onto_second, "stack-inserter", 7.5, 1.5, EAST),
                ...[8.5, 9.5, 10.5].map((x, i) => at(9 + i, "transport-belt", x, 1.5, { direction: 4 })),
                at(12, "stack-inserter", 10.5, 2.5, { ...SOUTH, ...whitelist("copper-plate") }),
                infChest(13, 10.5, 3.5, [], true),
            ], { answers: answersOf({ "1:1": null, "1:2": "copper-plate" }) });
            expect(asked(build), ids.join()).toContain("9:2");
        }
    });

    it.each(["iron-ore", "copper-plate"])("still lets on what surely comes to it beside the answer %s", item => {
        for (const ids of permute([12, 14, 16])) {
            const build = importOf(twoKnownItemsOnward(ids), { answers: answersOf({ "50:2": item }) });
            expect(recipesOf(build), ids.join()).toEqual([]);
            expect(asked(build), ids.join()).toEqual(["60:1", "60:2"]);
        }
    });
});
