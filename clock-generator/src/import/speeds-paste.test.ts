import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { Machine } from "../entities/machine/machine";
import { importBlueprint, type ImportInputs } from "./index";

const DATA = JSON.parse(fs.readFileSync(path.join(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

function moduleRequest(name: string, inventory: number, stacks: number[]) {
    return { id: { name, quality: "normal" }, items: { in_inventory: stacks.map(stack => ({ inventory, stack })) } };
}

const CASES = [
    { entityNumber: 10, x: 1.5, ownSlots: [0], energyBonus: -20, rate: 1 / 300 },
    { entityNumber: 30, x: 31.5, ownSlots: [0, 1, 2], energyBonus: -80, rate: 1 / 1200 },
];

const entities = CASES.flatMap(({ entityNumber, x, ownSlots }) => [
    {
        entity_number: entityNumber, name: "biochamber", position: { x, y: 1.5 }, recipe: "bioflux",
        items: [moduleRequest("efficiency-module-3", 4, ownSlots)],
    },
    {
        entity_number: entityNumber + 1, name: "beacon", position: { x: x + 5, y: 1.5 },
        items: [moduleRequest("speed-module-3", 1, [0]), moduleRequest("efficiency-module-3", 1, [1])],
    },
]);

const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562949954076673, entities, wires: [] } as unknown as FactorioBlueprint });

it.each(CASES)("pastes biochamber $entityNumber with its nutrient burn and without consumption cautions", ({ entityNumber, energyBonus, rate }) => {
    const build = importBlueprint(text, { research: RESEARCH, answers: {} }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);

    const row = build.entities.find(entity => entity.entity_number === entityNumber)?.row;
    expect(row?.list).toBe("machines");
    const config = build.machines.find(machine => machine.id === row?.id);
    if (!config) throw new Error(`no machine row for biochamber ${entityNumber}`);

    expect(config.crafting_speed).toBe(3.5);
    expect(config.energy_consumption_bonus).toBe(energyBonus);
    const fuel = Machine.fromConfig(config).fuel_consumption;
    expect(fuel?.item).toEqual({ name: "nutrients", quality: "normal" });
    expect(fuel?.rate_per_tick).toBeCloseTo(rate, 12);

    const notes = build.notes.filter(note => note.entity_number === entityNumber);
    const consumption_codes = notes.filter(note => note.field === "energy_consumption_bonus").map(note => note.code);
    expect(notes.map(note => note.code)).not.toContain("speeds:beacon-mix");
    expect.soft(consumption_codes).not.toContain("speeds:consumption-not-read");
    expect.soft(consumption_codes).not.toContain("speeds:effect-limit");
});
