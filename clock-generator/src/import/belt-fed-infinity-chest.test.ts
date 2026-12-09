/**
 * A pasted infinity chest with no filters that a belt pickup fills and a taker empties into a machine. The mock is the
 * blueprint's JSON, encoded to a blueprint string as the game writes one: two units that differ, so that the import keeps
 * them as two parts.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { beltPickupSinkRefusal } from "../config/inserter-scope";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

/** A unit at row y: a belt of two pieces running south, an inserter into an infinity chest, an inserter into a machine */
const unit = (first: number, y: number, recipe: string, infinity_settings: object = {}) => [
    { entity_number: first, name: "turbo-transport-belt", position: { x: 20.5, y: y + 0.5 }, direction: 8 },
    { entity_number: first + 1, name: "turbo-transport-belt", position: { x: 20.5, y: y + 1.5 }, direction: 8 },
    { entity_number: first + 2, name: "stack-inserter", position: { x: 21.5, y: y + 0.5 }, direction: 12 },
    { entity_number: first + 3, name: "infinity-chest", position: { x: 22.5, y: y + 0.5 }, infinity_settings },
    { entity_number: first + 4, name: "stack-inserter", position: { x: 23.5, y: y + 0.5 }, direction: 12 },
    { entity_number: first + 5, name: "assembling-machine-3", position: { x: 25.5, y: y + 0.5 }, recipe },
];
const LANES = { "lane-item:1:1": "iron-plate", "lane-item:1:2": "iron-plate", "lane-item:11:1": "copper-plate", "lane-item:11:2": "copper-plate" };

const run = (second: object = {}): ImportBuild => {
    const entities = [...unit(1, 5, "iron-gear-wheel"), ...unit(11, 15, "copper-cable", second)];
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities } as unknown as FactorioBlueprint });
    const answers: Record<string, string> = { ...LANES };
    for (let round = 0; round < 20; round++) {
        const build = importBlueprint(text, { research: RESEARCH, answers }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        const open = build.questions.filter(q => !(q.key in answers));
        if (open.length === 0) return build;
        for (const q of open) answers[q.key] = q.kind === "lane-export" ? "10" : q.kind === "lane-sharing" ? "per_copy" : q.candidates[0];
    }
    throw new Error("questions did not settle");
};
const chestOf = (build: ImportBuild, n: number) => {
    const row = build.entities.find(e => e.entity_number === n)?.row;
    return row?.list === "chests" ? build.chests.find(c => c.id === row.id) : undefined;
};

describe("a pasted infinity chest that a belt pickup fills", () => {
    const build = run();

    it("keeps each chest an infinity chest with an empty item filter", () => {
        expect(chestOf(build, 4)).toMatchObject({ type: "infinity-chest", item_filter: [], remove_unfiltered_items: false });
        expect(chestOf(build, 14)).toMatchObject({ type: "infinity-chest", item_filter: [], remove_unfiltered_items: false });
    });

    it("puts each chest into its unit, and the two units into two parts", () => {
        expect(build.units.map(u => [u.machines, u.chests])).toEqual([[[6], [4]], [[16], [14]]]);
        expect(build.parts).toEqual([{ key: 6, units: [6] }, { key: 16, units: [16] }]);
    });

    it("keeps a filter row of zero stock, and the build is refused for the chest's filters", () => {
        const zero = run({ filters: [{ index: 1, name: "copper-cable", count: 0, mode: "at-least" }] });
        expect(chestOf(zero, 14)).toMatchObject({ type: "infinity-chest", item_filter: [{ item_name: "copper-cable", request_count: 0 }] });
        expect(beltPickupSinkRefusal(zero)?.message).toMatch(/drops into Chest \d+, an infinity chest with filters\. .* Clear the filters of Chest \d+\.$/);
    });
});
