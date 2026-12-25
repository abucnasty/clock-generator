/**
 * A cargo wagon limited with the red bar keeps its limit when its blueprint is pasted: every slot from the bar on is a
 * blocked slot. The entities and the counts after 4,000 ticks are the game's own (Factorio 2.1.24), without the rails:
 * a legendary stack inserter moves iron plates from an infinity chest into each container.
 */
import fs from "fs";
import path from "path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import { askCorePart, type PartStep } from "../../tests/core/core-part";
import type { ChestConfig } from "../config";
import { itemRef } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, storedBlueprint, type ImportBuild, type ImportInputs } from "./index";

const DATA = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../..", "resources", "data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.resolve(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const VERSION = 562954249961473;

type Raw = Record<string, unknown>;
const pack = (json: unknown): string => "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify(json)))).toString("base64");
const unpack = (text: string) => JSON.parse(new TextDecoder().decode(pako.inflate(Buffer.from(text.slice(1), "base64")))) as { blueprint: { entities: Raw[] } };

/** The infinity chest and the inserter that fill the container to their right */
const feed = (n: number, x: number): Raw[] => [
    {
        entity_number: n, name: "infinity-chest", position: { x, y: 0.5 },
        infinity_settings: { remove_unfiltered_items: true, filters: [{ name: "iron-plate", count: 100, mode: "exactly", index: 1 }] },
    },
    { entity_number: n + 1, name: "stack-inserter", position: { x: x + 1, y: 0.5 }, direction: 12, quality: "legendary" },
];
const wagon = (n: number, x: number, inventory: Raw | null, more: Raw = {}): Raw => ({
    entity_number: n, name: "cargo-wagon", position: { x, y: 0 }, enable_logistics_while_moving: false, orientation: 0, inventory, ...more,
});
const textOf = (entities: Raw[]) => pack({ blueprint: { item: "blueprint", version: VERSION, entities } });

function imported(text: string): ImportBuild {
    const outcome = importBlueprint(text, { research: RESEARCH, answers: {} }, DATA);
    if (outcome.kind !== "build") throw new Error(`the problem ${outcome.problem}`);
    return outcome;
}

const containerAt = (build: ImportBuild, x: number) => build.chests.find(chest => chest.position?.x === x)!;
const blocked = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => ({ slot: from + index, blocked: true }));
/** The slot filters of one wagon, imported beside its feed */
const filtersOf = (inventory: Raw | null, more?: Raw) =>
    (containerAt(imported(textOf([...feed(1, 404.5), wagon(8, 407, inventory, more)])), 407) as { slot_filters?: unknown }).slot_filters;

describe("a pasted cargo wagon limited with the red bar", () => {
    const GAME = textOf([
        ...feed(1, 404.5), wagon(8, 407, { bar: 1 }),
        ...feed(14, 416.5), wagon(21, 419, { bar: 0 }),
        ...feed(27, 428.5), wagon(34, 431, null),
        ...feed(40, 440.5), { entity_number: 42, name: "steel-chest", position: { x: 442.5, y: 0.5 }, bar: 1 },
    ]);

    it("has the slots from the bar on blocked: with one open, with none open, and with no bar", () => {
        const build = imported(GAME);
        expect(containerAt(build, 407)).toMatchObject({ type: "cargo-wagon", slot_filters: blocked(2, 40) });
        expect(containerAt(build, 419)).toMatchObject({ type: "cargo-wagon", slot_filters: blocked(1, 40) });
        expect(containerAt(build, 431)).not.toHaveProperty("slot_filters");
    });

    it("fills in the simulator as in the game", () => {
        const { chests, inserters } = imported(GAME);
        const steps = Array.from({ length: 4000 }, (_, index) => ({ probe_tick: { tick: index + 1 } })) as PartStep[];
        const idAt = (x: number) => `chest:${chests.find(chest => chest.position?.x === x)!.id}`;
        const wagons = [407, 419, 431].map(x => ({ slots: { container: idAt(x) } }) as PartStep);
        const { answers } = askCorePart({
            setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: itemRef("iron-gear-wheel"), crafting_speed: 1, productivity: 0 }], belts: [], chests, inserters,
        }, [...steps, ...wagons, { container: { container: idAt(442.5), item: itemRef("iron-plate") } } as PartStep]);
        const plates = (answers.slice(4000, 4003) as [unknown, number][][]).map(slots => slots.reduce((sum, [, count]) => sum + count, 0));
        expect(plates).toEqual([100, 0, 4000]);
        expect(answers[4003]).toBe(100);
    });

    it("keeps the filters before the bar, and blocks a slot behind it whatever its filter", () => {
        const filter = (index: number, name: string) => ({ index, name, quality: "normal", comparator: "=" });
        const filters = [filter(1, "iron-plate"), filter(2, "deconstruction-planner"), filter(4, "iron-plate"), filter(5, "no-item"), filter(40, "copper-plate")];
        const before = [{ slot: 1, item: itemRef("iron-plate") }, { slot: 2, blocked: true }];
        expect(filtersOf({ bar: 3, filters })).toEqual([...before, ...blocked(4, 40)]);
        expect(filtersOf({ filters })).toEqual([...before, { slot: 4, item: itemRef("iron-plate") }, { slot: 5, blocked: true },
            { slot: 40, item: itemRef("copper-plate") }]);
    });

    it.each([["normal", 40], ["uncommon", 50], ["rare", 60], ["epic", 70], ["legendary", 100]])("blocks a %s wagon to its last slot, %i", (quality, slots) => {
        expect(filtersOf({ bar: 30 }, { quality })).toEqual(blocked(31, slots));
    });

    it("imports a chest with a bar, a car and a tank as before", () => {
        const trunk_inventory = { filters: [{ index: 3, name: "iron-plate", quality: "normal", comparator: "=" }] };
        const vehicle = (n: number, name: string, x: number): Raw => ({ entity_number: n, name, position: { x, y: 0.5 }, orientation: 0, trunk_inventory });
        const build = imported(textOf([
            ...feed(1, 404.5), { entity_number: 3, name: "steel-chest", position: { x: 406.5, y: 0.5 }, bar: 1 },
            ...feed(11, 414.5), vehicle(13, "car", 416.5), ...feed(21, 424.5), vehicle(23, "tank", 426.5),
        ]));
        expect(containerAt(build, 406.5)).toMatchObject({ type: "buffer-chest", storage_size: 1 });
        const slot_filters: Extract<ChestConfig, { type: "car" }>["slot_filters"] = [{ slot: 3, item: itemRef("iron-plate") }];
        expect(containerAt(build, 416.5)).toMatchObject({ type: "car", slot_filters });
        expect(containerAt(build, 426.5)).toMatchObject({ type: "tank", slot_filters });
    });

    it("keeps its bar in the blueprint that the build stores", () => {
        const wagons = unpack(storedBlueprint(GAME, imported(GAME))).blueprint.entities.filter(entity => entity.name === "cargo-wagon");
        expect(wagons.map(entity => entity.inventory)).toEqual([{ bar: 1 }, { bar: 0 }, null]);
    });
});
