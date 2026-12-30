/**
 * A pickup in front of the last tile of a straight belt, in a paste. Each blueprint is the one of the sample with this
 * pickup, or that blueprint with other entities at the start of its belt. Entity 13 is the inserter at the end.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { pasteRefusals } from "../config/paste-refusals";
import { insertersScopeProblem } from "../config/inserter-scope";
import { ConfigSchema } from "../config/schema";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const textOf = (file: string) => fs.readFileSync(path.join(ENGINE, file), "utf8").trim();
const DATA = JSON.parse(textOf("resources/data-filtered.json")) as FactorioData;
const RESEARCH = JSON.parse(textOf("src/import/fixtures/parts/all-research.json")) as ImportInputs["research"];
const SAMPLE = "resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end";
const sample = JSON.parse(textOf(`${SAMPLE}.json`));

type Entity = { entity_number: number; name: string; position: { x: number; y: number } } & Record<string, unknown>;
const { entities: ENTITIES } = (decodeBlueprintFileBrowser(textOf(`${SAMPLE}.scaffold`)) as unknown as { blueprint: { entities: Entity[] } }).blueprint;
const at = (entity_number: number, name: string, x: number, y: number, more: object = {}): Entity => ({ entity_number, name, position: { x, y }, ...more });
/** The sample's entities without those of `left_out`, with these fields of some of them changed, and others beside them */
const build = ({ left_out = [], changes = {}, more = [] }: { left_out?: number[]; changes?: Record<number, object>; more?: Entity[] }) =>
    [...ENTITIES.filter(it => !left_out.includes(it.entity_number)).map(it => ({ ...it, ...changes[it.entity_number] })), ...more];

const PLATE = itemRef("iron-plate");
const CIRCUIT = itemRef("electronic-circuit");
function paste(entities: Entity[], inputs: Partial<ImportInputs> = {}): ImportBuild {
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562949954076673, entities } } as unknown as { blueprint: FactorioBlueprint });
    const answers = { "lane-item:1:1": PLATE, "lane-item:1:2": PLATE, "drill-ore:20": itemRef("iron-ore") };
    const pasted = importBlueprint(text, { research: RESEARCH, answers, setpoint: { item: CIRCUIT, copies: 1 }, ...inputs }, DATA);
    if (pasted.kind !== "build") throw new Error(pasted.problem);
    return pasted;
}
/** The row of the inserter at the end of the belt */
function rowOf(pasted: ImportBuild) {
    const row = pasted.entities.find(it => it.entity_number === 13)?.row;
    return pasted.inserters.find(it => it.id === row?.id)!;
}
const notesAt = (pasted: ImportBuild) => pasted.notes.filter(it => it.entity_number === 13).map(it => it.code);
const SUPPLY_NOTE = "default:front-end-supply";

describe("the row of a pasted pickup in front of the last tile of a straight belt", () => {
    it("is the row that the form writes, with how and where the import read the pickup", () => {
        const pasted = paste(ENTITIES);
        const row = rowOf(pasted);
        expect(row.id).toBe(3);
        expect(sample.inserters[0].source).toEqual({ type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "front-straight-end", front_end_supply: "kept_fed" });
        const { pickup_capture, path_position, ...source } = row.source as Record<string, unknown>;
        expect(source).toEqual(sample.inserters[0].source);
        expect(pickup_capture).toEqual({ status: "supported", model: "belt", model_version: 2, entity_type: "transport-belt", entity_name: "turbo-transport-belt" });
        expect(path_position).toEqual({ 1: 7.5, 2: 7.5 });
        expect(notesAt(pasted)).toEqual([SUPPLY_NOTE]);
        expect(pasted.notes.find(it => it.code === SUPPLY_NOTE)?.please_check).toBe(true);
    });

    it("has lane 2 for a mirrored inserter", () => {
        expect(rowOf(paste(build({ changes: { 13: { mirror: true } } }))).source).toMatchObject({ near_lane: 2, pickup_layout: "front-straight-end", front_end_supply: "kept_fed" });
    });

    it("has no supply where the belt goes on and the pickup is refused", () => {
        const pasted = paste(build({ changes: { 13: { name: "long-handed-inserter", position: { x: 9.5, y: 0.5 } }, 14: { position: { x: 12.5, y: 0.5 } } }, left_out: [15, 16, 17, 18],
            more: [at(20, "turbo-transport-belt", 8.5, 0.5, { direction: 8 })] }));
        expect(rowOf(pasted).source).toMatchObject({ pickup_capture: { status: "unsupported", reason: "inline" } });
        expect(rowOf(pasted).source).not.toHaveProperty("front_end_supply");
        expect(notesAt(pasted)).toEqual(["pickup:inline"]);
    });
});

const furnace = at(9, "electric-furnace", 0.5, -2.5, { recipe: "iron-plate" });
const stock = (entity_number: number, x: number, y: number, filter: object = {}) => at(entity_number, "infinity-chest", x, y,
    { infinity_settings: { filters: [{ index: 1, name: "iron-plate", count: 100, mode: "at-least", ...filter }] } });
const tunnel = [at(3, "turbo-underground-belt", 2.5, 0.5, { direction: 4, type: "input" }), at(6, "turbo-underground-belt", 5.5, 0.5, { direction: 4, type: "output" })];
const loader = at(20, "loader-1x1", -0.5, 0.5, { direction: 4, type: "output" });
/** A splitter at the third tile, with a belt from its other output back to its other input */
const ring = [
    at(3, "turbo-splitter", 2.5, 1, { direction: 4 }), at(21, "turbo-transport-belt", 3.5, 1.5, { direction: 8 }), at(22, "turbo-transport-belt", 3.5, 2.5, { direction: 12 }),
    at(23, "turbo-transport-belt", 2.5, 2.5, { direction: 12 }), at(24, "turbo-transport-belt", 1.5, 2.5, { direction: 0 }), at(25, "turbo-transport-belt", 1.5, 1.5, { direction: 4 }),
];

describe("the supply of a pasted pickup in front of the last tile of a straight belt", () => {
    it.each<[string, Entity[]]>([
        ["infinity chests fill the belt", ENTITIES],
        ["infinity chests fill it through an underground belt", build({ left_out: [3, 4, 5, 6], more: tunnel })],
        ["infinity chests fill it through a splitter that also sends items round to itself", build({ left_out: [3], more: ring })],
        ["a loader fills it from an infinity chest", build({ left_out: [9, 10, 11, 12], more: [stock(9, -1.5, 0.5), loader] })],
        ["the belt comes from outside the blueprint", build({ left_out: [9, 10, 11, 12] })],
    ])("is taken as kept fed, with a note, where %s", (_, entities) => {
        const pasted = paste(entities);
        expect(rowOf(pasted).source).toMatchObject({ pickup_layout: "front-straight-end", front_end_supply: "kept_fed" });
        expect(notesAt(pasted)).toEqual([SUPPLY_NOTE]);
    });

    it.each<[string, Entity[]]>([
        ["a machine's inserter", build({ left_out: [9], more: [furnace] })],
        ["a machine's inserter before an underground belt", build({ left_out: [3, 4, 5, 6, 9], more: [furnace, ...tunnel] })],
        ["a machine's inserter before a splitter", build({ left_out: [3, 9], more: [furnace, ...ring] })],
        ["an inserter from a buffer chest", build({ left_out: [9], more: [at(9, "steel-chest", 0.5, -1.5)] })],
        ["an inserter from a requester chest", build({ left_out: [9], more: [at(9, "requester-chest", 0.5, -1.5)] })],
        ["an inserter from a cargo wagon", build({ left_out: [9], more: [at(9, "cargo-wagon", 0.5, -3.5, { orientation: 0 })] })],
        ["an inserter from another belt", build({ left_out: [9], more: [at(9, "turbo-transport-belt", 0.5, -1.5, { direction: 4 })] })],
        ["an inserter from an infinity chest that stocks nothing", build({ left_out: [9], more: [stock(9, 0.5, -1.5, { count: 0 })] })],
        ["an inserter from an infinity chest that only removes items", build({ left_out: [9], more: [stock(9, 0.5, -1.5, { mode: "at-most" })] })],
        ["a loader from a buffer chest", build({ left_out: [9, 10, 11, 12], more: [at(9, "steel-chest", -1.5, 0.5), loader] })],
        ["a mining drill", build({ more: [at(20, "electric-mining-drill", 3.5, -1.5, { direction: 8 })] })],
        ["a recycler", build({ more: [at(20, "recycler", 4, -2, { direction: 8 })] })],
    ])("is left open, without a note, where %s fills the belt", (_, entities) => {
        const pasted = paste(entities);
        expect(rowOf(pasted).source).toMatchObject({ pickup_layout: "front-straight-end", pickup_capture: { status: "supported" } });
        expect(rowOf(pasted).source).not.toHaveProperty("front_end_supply");
        expect(pasted.notes.map(it => it.code)).not.toContain(SUPPLY_NOTE);
    });

    it("is left open in a section without the machine that fills the belt", () => {
        const cut = paste(build({ left_out: [9], more: [furnace] }), { selection: [14] });
        expect(cut.removed_entities).toEqual([9, 10]);
        expect(rowOf(cut).source).toMatchObject({ pickup_layout: "front-straight-end" });
        expect(rowOf(cut).source).not.toHaveProperty("front_end_supply");
    });

    it("stays kept fed in a section of a belt that infinity chests fill", () => {
        const cut = paste(build({ more: [at(20, "assembling-machine-3", 30.5, 0.5, { recipe: "iron-gear-wheel" }), at(21, "fast-inserter", 30.5, -1.5), stock(22, 30.5, -2.5)] }), { selection: [14] });
        expect(cut.removed_entities).toContain(20);
        expect(rowOf(cut).source).toMatchObject({ front_end_supply: "kept_fed" });
    });
});

describe("the engine's limits for a pasted pickup in front of the last tile of a straight belt", () => {
    const refusalsOf = (entities: Entity[], inputs: Partial<ImportInputs> = {}) =>
        pasteRefusals(ConfigSchema.parse(pasteConfigOf(paste(entities, inputs), { item: CIRCUIT, copies: 1, items_per_second: 1 })));
    const express = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map(n => [n, { name: "express-transport-belt" }]));
    const less_stacked = { ...RESEARCH, bonuses: { ...RESEARCH.bonuses, belt_stack_size_bonus: 2 } } as ImportInputs["research"];

    it("refuse nothing of the sample's blueprint", () => {
        expect(refusalsOf(ENTITIES)).toEqual([]);
    });

    it.each<[string, Entity[], string, Partial<ImportInputs>?]>([
        ["a slower belt", build({ changes: express }), "This front pickup requires a turbo belt."],
        ["a slower last tile", build({ changes: { 8: { name: "express-transport-belt" } } }), "This front pickup requires a turbo belt."],
        ["a slower tile that has the lowest number", build({ changes: { 1: { name: "fast-transport-belt" } } }), "This front pickup requires a turbo belt."],
        ["a slower tile in the middle", build({ changes: { 5: { name: "transport-belt" } } }), "This front pickup requires a turbo belt."],
        ["a slower underground belt", build({ left_out: [3, 4, 5, 6], more: tunnel.map(it => ({ ...it, name: "express-underground-belt" })) }), "This front pickup requires a turbo belt."],
        ["belt stacks of three", ENTITIES, "This front pickup requires stacks of four on both belt lanes.", { research: less_stacked }],
        ["a smaller hand of the stack inserter", build({ changes: { 13: { override_stack_size: 8 } } }), "This front pickup requires a hand of 16."],
        ["a smaller hand of a bulk inserter", build({ changes: { 13: { name: "bulk-inserter", override_stack_size: 10 } } }), "This front pickup requires a hand of 12."],
        ["a belt that a machine of the build fills", build({ left_out: [9], more: [furnace] }), "Choose kept-fed supply for this front pickup."],
    ])("refuse %s with the engine's words", (_, entities, words, inputs) => {
        expect(refusalsOf(entities, inputs)).toEqual([{ inserter_ids: [expect.any(Number)], text: expect.stringMatching(/^Inserter \d+, Belt 1\. /), kind: "scope" }]);
        expect(refusalsOf(entities, inputs)[0].text.replace(/^Inserter \d+, Belt 1\. /, "")).toBe(words);
    });

    it("leave the type of a mixed belt as it is where the inserter takes from its side", () => {
        const beside = paste(build({ changes: { 8: { name: "express-transport-belt" }, 13: { position: { x: 7.5, y: -0.5 }, direction: 8 } }, more: [at(20, "steel-chest", 7.5, -1.5)] }));
        expect(rowOf(beside).source).toMatchObject({ pickup_layout: "side-straight" });
        expect(beside.belts[0].type).toBe("turbo-transport-belt");
    });

    it.each([undefined, "moving", "drained"] as const)("name a last tile that another belt side-loads, and not its supply (%s)", front_end_supply => {
        const pasted = paste(build({ more: [at(20, "turbo-transport-belt", 7.5, -0.5, { direction: 8 })] }));
        const inserters = pasted.inserters.map(it => it === rowOf(pasted) ? { ...it, source: { ...it.source, ...(front_end_supply && { front_end_supply }) } } as typeof it : it);
        const config = ConfigSchema.parse(pasteConfigOf({ ...pasted, inserters }, { item: CIRCUIT, copies: 1, items_per_second: 1 }));
        expect(insertersScopeProblem(config)).toMatch(/Pickup captured as unsupported \(.*side-loaded\)/);
    });
});
