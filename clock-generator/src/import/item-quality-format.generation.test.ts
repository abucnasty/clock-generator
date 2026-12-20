import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { encodeBlueprintFile } from "../blueprints/serde";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { itemRef, sameItem, type ItemQuality } from "../data/item-ref";
import { ConfigSchema } from "../config/schema";
import { validateConfig } from "../crafting/plan/validate-config";
import { runBuild } from "../crafting/plan/unclocked-run-build";
import { generateClockAlternatives } from "../index";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportInputs } from "./index";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";

const data: FactorioData = JSON.parse(readFileSync(resolve(__dirname, "../../resources/data-filtered.json"), "utf8"));
const research: ImportInputs["research"] = JSON.parse(readFileSync(resolve(__dirname, "fixtures/parts/all-research.json"), "utf8"));
const plate = { name: "iron-plate", quality: "uncommon" } as const;
const gear = { name: "iron-gear-wheel", quality: "uncommon" } as const;
const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({
    entity_number, name, position: { x, y }, ...fields,
});

function importedGearBuild(quality: ItemQuality = "uncommon") {
    const filter = itemRef(plate.name, quality);
    const entities = [
        at(1, "infinity-chest", 0.5, -0.5, { infinity_settings: { filters: [{ ...filter, index: 1, count: 100, mode: "at-least" }] } }),
        at(2, "stack-inserter", 0.5, 0.5, { direction: 0, quality: "legendary" }),
        at(3, "turbo-transport-belt", 0.5, 1.5, { direction: 4 }),
        at(4, "turbo-transport-belt", 1.5, 1.5, { direction: 4 }),
        at(5, "stack-inserter", 1.5, 2.5, { direction: 0, quality: "legendary", use_filters: true,
            filters: [{ ...filter, index: 1, comparator: "=" }] }),
        at(6, "assembling-machine-3", 1.5, 4.5, { recipe: gear.name, recipe_quality: quality }),
        at(7, "stack-inserter", 1.5, 6.5, { direction: 0, quality: "legendary" }),
        at(8, "rocket-silo", 1.5, 11.5, { recipe: "rocket-part" }),
        at(9, "stack-inserter", 1.5, 16.5, { direction: 0, quality: "legendary" }),
        at(10, "turbo-transport-belt", 1.5, 17.5, { direction: 4 }),
    ] as FactorioBlueprint["entities"];
    const text = encodeBlueprintFile({ blueprint: {
        item: "blueprint", label: "Qualified gear route", entities, icons: [], wires: [], version: 562954248388608,
    } });
    const build = importBlueprint(text, { research, answers: {} }, data);
    if (build.kind !== "build") throw new Error(JSON.stringify(build));
    return build;
}

it("imports a qualified belt-to-silo build, checks it and exports its clock", () => {
    const build = importedGearBuild();
    const imported = pasteConfigOf(build, { item: gear, copies: 1, items_per_second: 2 });
    expect(imported).toMatchObject({ format: 2, setpoint: { item: gear } });
    expect(build.belts.some(belt => belt.lanes.length === 2
        && belt.lanes.some(lane => lane.ingredient === null))).toBe(true);
    expect(build.inserters.some(arm => arm.filters?.some(item => sameItem(item, plate)))).toBe(true);
    expect(JSON.stringify(imported)).not.toContain("/");
    const config = ConfigSchema.parse(imported);
    expect(() => validateConfig(config)).not.toThrow();
    const clocks = generateClockAlternatives(config);
    const selected = clocks.selected_index === null ? undefined : clocks.alternatives[clocks.selected_index];
    expect(selected).toBeDefined();
    const blueprint = JSON.stringify(selected?.result.blueprint);
    expect(blueprint).toContain('[item=iron-gear-wheel,quality=uncommon]');
    expect(blueprint).toContain('"quality":"uncommon"');
    const normal_build = importedGearBuild("normal");
    const normal_config = ConfigSchema.parse(pasteConfigOf(normal_build, { item: itemRef(gear.name), copies: 1, items_per_second: 2 }));
    const normal_clocks = generateClockAlternatives(normal_config);
    const normal_clock = normal_clocks.selected_index === null ? undefined : normal_clocks.alternatives[normal_clocks.selected_index];
    expect(normal_clock).toBeDefined();
    const normal_blueprint = JSON.stringify(normal_clock?.result.blueprint);
    expect(normal_blueprint).toContain('"signal":{"name":"iron-gear-wheel","type":"item"}');
    expect(normal_blueprint).toContain("[item=iron-gear-wheel]");

    const invalid = ConfigSchema.parse(imported);
    invalid.belts[0].lanes[0].ingredient = { name: "nonexistent-mod-item", quality: "uncommon" };
    expect(() => validateConfig(ConfigSchema.parse(invalid))).toThrow(/nonexistent-mod-item.*uncommon/);
});

it("records two qualities separately and reads the item in the opening hand", () => {
    const build = importedGearBuild();
    const imported = pasteConfigOf(build, { item: gear, copies: 1, items_per_second: 2 });
    const config = ConfigSchema.parse(imported);
    const normal = itemRef(plate.name);
    const chest = config.chests?.find(it => it.type === "infinity-chest");
    if (chest?.type !== "infinity-chest") throw new Error("Expected the two-quality source chest");
    chest.item_filter.push({ item_name: normal, request_count: 100 });
    const taker = config.inserters.find(arm => arm.filters?.length);
    if (taker?.id === undefined) throw new Error("Expected the plate taker");
    const id = `inserter:${taker.id}`;
    const run = runBuild(config, {
        warmup_window_cycles: 0,
        timeline_recording: { window_cycle_ticks: 120, max_ticks: 120 },
        start_hands: { [id]: { item: plate, quantity: 4 } },
    });
    const timeline = run.timeline_recording;
    const stock = timeline?.entities.find(row => row.id === `chest:${chest.id}`)
        ?.signals.filter(signal => /^stock:\d+$/.test(signal.id));
    expect(stock?.map(signal => ({ index: Number(signal.id.slice("stock:".length)), item: signal.item }))
        .sort((a, b) => a.index - b.index).map(signal => signal.item)).toEqual([normal, plate]);
    const hand = timeline?.entities.find(row => row.id === id)?.signals.find(signal => signal.id === "hand-item");
    expect(hand?.values[0]).toEqual(plate);
});
