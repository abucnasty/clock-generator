import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { encodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import type { Config } from "../../config/schema";
import type { FactorioData } from "../../data/factorio-data-types";
import { itemRef } from "../../data/item-ref";
import { importBlueprint, type ImportInputs } from "../../import";
import { researchTemplateOf, setBeltAdditions } from "../../light";
import { editDataOf } from "../../stored-build/edit-data";
import { storedBuildOfPaste } from "../../stored-build/of-paste";
import { readStoredBuild } from "../../stored-build/read";
import { computeBeltTargetRates, type BeltTargetRate } from "./belt-target-rates";

const ALL_FINITE = researchTemplateOf("all-finite-research")!;
const RESEARCH = { profile: ALL_FINITE.name, template: "all-finite-research" as const, bonuses: ALL_FINITE.bonuses };
const SAMPLES_DIR = path.resolve(__dirname, "../../../resources/config-samples");
const CHEM_FULL_BP = path.resolve(__dirname, "../../../tests/game/builds/chemical-science-240-shared-foundry-full-build.blueprint");

const DATA_PATH = path.resolve(__dirname, "../../../resources/data-filtered.json");
const FACTORIO_DATA = JSON.parse(fs.readFileSync(DATA_PATH, "utf8")) as FactorioData;

function readPasteConfig(text: string, inputs: ImportInputs, items_per_second: Config["setpoint"]["items_per_second"]): Config {
    const pasted = importBlueprint(text.trim(), inputs, FACTORIO_DATA);
    if (pasted.kind !== "build") throw new Error(`importBlueprint failed: ${pasted.problem}`);
    const stored = storedBuildOfPaste(text.trim(), inputs, pasted, FACTORIO_DATA, { items_per_second });
    if ("kind" in stored) throw new Error(`storedBuildOfPaste failed: ${stored.problem}`);
    if (inputs.setpoint?.item !== undefined) stored.setpoint.item = inputs.setpoint.item;
    const read = readStoredBuild(stored, FACTORIO_DATA);
    if (read.kind !== "read" || read.status !== "ready") {
        throw new Error(`readStoredBuild not ready: ${read.kind}`);
    }
    return read.config;
}

function readExampleConfig(relative_sample: string): Config {
    const bp_text = fs.readFileSync(path.join(SAMPLES_DIR, relative_sample.replace(/\.json$/, "-build.blueprint")), "utf8");
    const answers = JSON.parse(fs.readFileSync(path.join(SAMPLES_DIR, relative_sample.replace(/\.json$/, "-build.answers")), "utf8")) as ImportInputs & {
        setpoint: { items_per_second: Config["setpoint"]["items_per_second"] };
    };
    return readPasteConfig(bp_text, answers, answers.setpoint.items_per_second);
}

function byBelt(rates: readonly BeltTargetRate[]): Map<number, BeltTargetRate> {
    return new Map(rates.map(rate => [rate.belt_id, rate]));
}

describe("computeBeltTargetRates", () => {
    it("matches every belt lane of the full 831-entity chemical science build at 240/s", () => {
        const bp_text = fs.readFileSync(CHEM_FULL_BP, "utf8");
        const config = readPasteConfig(
            bp_text,
            { research: RESEARCH, answers: {}, setpoint: { item: itemRef("chemical-science-pack"), copies: 1 } },
            240,
        );
        const rates = byBelt(computeBeltTargetRates(config));
        expect(rates.size).toBe(6);

        expect(rates.get(1)!.lanes[0]).toBeCloseTo(90, 9);
        expect(rates.get(1)!.lanes[1]).toBeCloseTo(30, 9);
        expect(rates.get(1)!.total).toBeNull();

        expect(rates.get(2)!.lanes[0]).toBeCloseTo(30, 9);
        expect(rates.get(2)!.lanes[1]).toBeCloseTo(90, 9);
        expect(rates.get(2)!.total).toBeNull();

        expect(rates.get(3)!.lanes[0]).toBeCloseTo(60, 9);
        expect(rates.get(3)!.lanes[1]).toBeCloseTo(60, 9);
        expect(rates.get(3)!.total).toBeNull();

        expect(rates.get(4)!.lanes[0]).toBeCloseTo(30, 9);
        expect(rates.get(4)!.lanes[1]).toBeCloseTo(30, 9);
        expect(rates.get(4)!.total).toBeNull();

        expect(rates.get(5)!.lanes[0]).toBeCloseTo(30, 9);
        expect(rates.get(5)!.lanes[1]).toBeCloseTo(30, 9);
        expect(rates.get(5)!.total).toBeNull();

        expect(rates.get(6)!.lanes[0]).toBeCloseTo(120, 9);
        expect(rates.get(6)!.lanes[1]).toBeCloseTo(120, 9);
        expect(rates.get(6)!.total).toBeNull();
    });

    it("counts a machine once when two output arms drop onto the same belt (same lane and opposite lanes)", () => {
        // Infinity chest drops iron-plate onto B1 lane 1 (south arm dir=8 -> drops north onto lane 1 of east belt).
        // Machine 3 makes iron-gear-wheel at 10/s (needs 20 iron-plate/s); two arms north of B2 drop onto B2 lane 2.
        const same_lane_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: -1.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: "turbo-transport-belt", position: { x: -0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 3, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 4, name: "infinity-chest", position: { x: -1.5, y: 2.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 5, name: "bulk-inserter", position: { x: -1.5, y: 1.5 }, direction: 8 },
                    { entity_number: 6, name: "bulk-inserter", position: { x: 0.5, y: 1.5 }, direction: 0 },
                    { entity_number: 7, name: "assembling-machine-3", position: { x: 0.5, y: 3.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 8, name: "bulk-inserter", position: { x: -0.5, y: 5.5 }, direction: 0 },
                    { entity_number: 9, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 0 },
                    { entity_number: 10, name: "turbo-transport-belt", position: { x: -0.5, y: 6.5 }, direction: 4 },
                    { entity_number: 11, name: "turbo-transport-belt", position: { x: 0.5, y: 6.5 }, direction: 4 },
                ],
            },
        } as never);
        const same_lane = readPasteConfig(
            same_lane_bp,
            {
                research: RESEARCH,
                answers: {},
                setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 },
            },
            10,
        );
        const same_rates = byBelt(computeBeltTargetRates(same_lane));
        expect(same_rates.get(1)!.lanes[0]).toBeCloseTo(20, 9);
        expect(same_rates.get(1)!.lanes[1]).toBeNull();
        expect(same_rates.get(2)!.lanes[0]).toBeNull();
        expect(same_rates.get(2)!.lanes[1]).toBeCloseTo(10, 9);
        expect(same_rates.get(2)!.total).toBeNull();

        // With the two output arms dropping onto opposite lanes of B2, each lane carries half (5/s each, 10/s total).
        const b2_arms = same_lane.inserters.filter(ins => ins.sink.type === "belt" && ins.sink.id === 2);
        expect(b2_arms).toHaveLength(2);
        const second_arm_id = b2_arms[1].id;
        const opposite_lane: Config = {
            ...same_lane,
            belts: same_lane.belts.map(belt => belt.id === 2
                ? { ...belt, lanes: [{ ingredient: itemRef("iron-gear-wheel"), stack_size: 4 }, { ingredient: itemRef("iron-gear-wheel"), stack_size: 4 }] }
                : belt),
            inserters: same_lane.inserters.map(ins => ins.id === second_arm_id
                ? { ...ins, direction: 8 }
                : ins),
        };
        const opp_rates = byBelt(computeBeltTargetRates(opposite_lane));
        expect(opp_rates.get(2)!.lanes[0]).toBeCloseTo(5, 9);
        expect(opp_rates.get(2)!.lanes[1]).toBeCloseTo(5, 9);
        expect(opp_rates.get(2)!.total).toBeNull();
    });

    it("reports a belt total when the split between lanes is undecided (same-item input and splitter-merged output)", () => {
        const metallurgic = readExampleConfig("science/metallurgic/metallurgic-45.json");
        const met_rates = byBelt(computeBeltTargetRates(metallurgic));
        // B1 carries tungsten-ore on both lanes; B2 carries coal on both lanes
        expect(met_rates.get(1)!.lanes).toEqual([null, null]);
        expect(met_rates.get(1)!.total).toBeCloseTo(111.6, 9);
        expect(met_rates.get(2)!.lanes).toEqual([null, null]);
        expect(met_rates.get(2)!.total).toBeCloseTo(18, 9);

        // logistic-science B2 has 10 direct drops plus 1 drop from B3 routed through a splitter onto B2 L1+L2 -> total 240/s
        const logistic = readExampleConfig("science/logistic/logistic-240.json");
        const log_rates = byBelt(computeBeltTargetRates(logistic));
        expect(log_rates.get(1)!.lanes[0]).toBeCloseTo(120, 9);
        expect(log_rates.get(1)!.lanes[1]).toBeCloseTo(120, 9);
        expect(log_rates.get(2)!.lanes).toEqual([null, null]);
        expect(log_rates.get(2)!.total).toBeCloseTo(240, 9);
        expect(log_rates.get(3)!.lanes[0]).toBeNull();
        expect(log_rates.get(3)!.lanes[1]).toBeCloseTo(240 / 11, 9);
    });

    it("scales shared belts by copies and keeps per-copy belts at one copy for two copies", () => {
        // Two-item automation-science build so B1 lanes are distinct (L1: copper-plate, L2: iron-gear-wheel) and B2 is output.
        const bp_text = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: "bulk-inserter", position: { x: 0.5, y: 1.5 }, direction: 0 },
                    { entity_number: 3, name: "assembling-machine-3", position: { x: 0.5, y: 3.5 }, recipe: "automation-science-pack" },
                    { entity_number: 4, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 0 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: 0.5, y: 6.5 }, direction: 4 },
                ],
            },
        } as never);
        const two_copies = readPasteConfig(
            bp_text,
            {
                research: RESEARCH,
                answers: {
                    "lane-item:1:1": itemRef("copper-plate"),
                    "lane-item:1:2": itemRef("iron-gear-wheel"),
                    "lane-sharing:1": "shared",
                    "lane-sharing:5": "per_copy",
                },
                setpoint: { item: itemRef("automation-science-pack"), copies: 2 },
            },
            20,
        );
        const rates = byBelt(computeBeltTargetRates(two_copies));
        // Target 20 packs/s across 2 copies = 10/s per copy -> 10 copper-plate/s and 10 iron-gear-wheel/s per copy.
        // B1 is shared -> whole belt carries 20/s on each lane; B2 is per_copy -> each copy's belt carries 10/s.
        expect(rates.get(1)!.lanes[0]).toBeCloseTo(20, 9);
        expect(rates.get(1)!.lanes[1]).toBeCloseTo(20, 9);
        expect(rates.get(1)!.scope).toBe("whole");
        expect(rates.get(2)!.lanes[1]).toBeCloseTo(10, 9);
        expect(rates.get(2)!.scope).toBe("per_copy");
    });

    it("reports the larger rate when drops exceed internal takes (export belt)", () => {
        // Machine 3 makes iron-gear-wheel onto B2 lane 2; infinity chest drops copper-plate onto B2 lane 1.
        // Machine 7 makes 4 automation-science-pack/s (takes 4 copper/s and 4 gears/s from B2), while B2 lane 2
        // also exports 10 gears/s -> B2 lane 2 drops = 14/s > takes = 4/s -> reports 14/s.
        const gear_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: "bulk-inserter", position: { x: 0.5, y: 1.5 }, direction: 0 },
                    { entity_number: 3, name: "assembling-machine-3", position: { x: 0.5, y: 3.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 4, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 0 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: -0.5, y: 6.5 }, direction: 4 },
                    { entity_number: 6, name: "turbo-transport-belt", position: { x: 0.5, y: 6.5 }, direction: 4 },
                    { entity_number: 7, name: "infinity-chest", position: { x: -0.5, y: 8.5 }, infinity_settings: { filters: [{ name: "copper-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 8, name: "bulk-inserter", position: { x: -0.5, y: 7.5 }, direction: 8 },
                    { entity_number: 9, name: "stack-inserter", quality: "legendary", position: { x: 0.5, y: 7.5 }, direction: 0 },
                    { entity_number: 10, name: "assembling-machine-3", position: { x: 0.5, y: 9.5 }, recipe: "automation-science-pack" },
                    { entity_number: 11, name: "bulk-inserter", position: { x: 0.5, y: 11.5 }, direction: 0 },
                    { entity_number: 12, name: "turbo-transport-belt", position: { x: 0.5, y: 12.5 }, direction: 4 },
                ],
            },
        } as never);
        const inputs: ImportInputs = {
            research: RESEARCH,
            answers: {},
            setpoint: { item: itemRef("automation-science-pack"), copies: 1 },
        };
        const pasted = importBlueprint(gear_bp, inputs, FACTORIO_DATA);
        if (pasted.kind !== "build") throw new Error(pasted.problem);
        const stored = storedBuildOfPaste(gear_bp, inputs, pasted, FACTORIO_DATA, { items_per_second: 4 });
        if ("kind" in stored) throw new Error(stored.problem);
        const edited = setBeltAdditions(5, { lane_2: { export_rate: 10 } })(stored, editDataOf(FACTORIO_DATA));
        if (edited.kind !== "edited") throw new Error(JSON.stringify(edited));
        const read = readStoredBuild(edited.build, FACTORIO_DATA);
        if (read.kind !== "read" || read.status !== "ready") throw new Error(read.kind);
        const config = read.config;
        const lane2 = config.belts.find(belt => belt.id === 2)!.lanes[1];
        expect("consumption_per_second" in lane2 ? lane2.consumption_per_second : undefined).toBe(10);
        const rates = byBelt(computeBeltTargetRates(config));
        expect(rates.get(2)!.lanes[0]).toBeCloseTo(4, 9);
        expect(rates.get(2)!.lanes[1]).toBeCloseTo(14, 9);
    });
});
