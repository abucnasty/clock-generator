import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { encodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import { beltRateHintsOf, preSideFeedPiecesOf } from "../../common/belt-stretch";
import type { Config } from "../../config/schema";
import type { FactorioData } from "../../data/factorio-data-types";
import { itemRef } from "../../data/item-ref";
import { Entity, handSizeFor } from "../../entities";
import { importBlueprint, type ImportBuild, type ImportInputs } from "../../import";
import { researchTemplateOf, setBeltAdditions } from "../../light";
import { editDataOf } from "../../stored-build/edit-data";
import { storedBuildOfPaste } from "../../stored-build/of-paste";
import { readStoredBuild } from "../../stored-build/read";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { computeBeltTargetRates, type BeltTargetRate } from "./belt-target-rates";
import { TargetProductionRate } from "./target-production-rate";

const ALL_FINITE = researchTemplateOf("all-finite-research")!;
const RESEARCH = { profile: ALL_FINITE.name, template: "all-finite-research" as const, bonuses: ALL_FINITE.bonuses };
const SAMPLES_DIR = path.resolve(__dirname, "../../../resources/config-samples");
const CHEM_FULL_BP = path.resolve(__dirname, "../../../tests/game/builds/chemical-science-240-shared-foundry-full-build.blueprint");
const GRENADE_FULL_BP = path.resolve(SAMPLES_DIR, "intermediates/grenade/grenade-240-fills-belt-exactly-full-build.blueprint");
const GRENADE_ANSWERS = path.resolve(SAMPLES_DIR, "intermediates/grenade/grenade-240-fills-belt-exactly-build.answers");
const DATA_PATH = path.resolve(__dirname, "../../../resources/data-filtered.json");
const FACTORIO_DATA = JSON.parse(fs.readFileSync(DATA_PATH, "utf8")) as FactorioData;

const NINE_EXAMPLES = [
    "science/logistic/logistic-240.json",
    "science/automation/automation-240.json",
    "science/utility/utility-120.json",
    "science/chemical/chemical-240-shared-foundry.json",
    "science/electromagnetic/electromagnetic-330.json",
    "science/military/military-240.json",
    "science/production/production-120-two-belts.json",
    "science/metallurgic/metallurgic-45.json",
    "science/agricultural/agricultural-250.json",
] as const;

interface RealRead {
    readonly config: Config;
    readonly build: ImportBuild;
}

function readPaste(
    text: string,
    inputs: ImportInputs,
    items_per_second: Config["setpoint"]["items_per_second"],
): RealRead {
    const pasted = importBlueprint(text.trim(), inputs, FACTORIO_DATA);
    if (pasted.kind !== "build") throw new Error(`importBlueprint failed: ${pasted.problem}`);
    const stored = storedBuildOfPaste(text.trim(), inputs, pasted, FACTORIO_DATA, { items_per_second });
    if ("kind" in stored) throw new Error(`storedBuildOfPaste failed: ${stored.problem}`);
    if (inputs.setpoint?.item !== undefined) stored.setpoint.item = inputs.setpoint.item;
    const read = readStoredBuild(stored, FACTORIO_DATA);
    if (read.kind !== "read" || read.status !== "ready") {
        throw new Error(`readStoredBuild not ready: ${read.kind}`);
    }
    return { config: read.config, build: read.build };
}

function readExample(relative_sample: string): RealRead {
    const bp_text = fs.readFileSync(path.join(SAMPLES_DIR, relative_sample.replace(/\.json$/, "-build.blueprint")), "utf8");
    const answers = JSON.parse(fs.readFileSync(path.join(SAMPLES_DIR, relative_sample.replace(/\.json$/, "-build.answers")), "utf8")) as ImportInputs & {
        setpoint: { items_per_second: Config["setpoint"]["items_per_second"] };
    };
    return readPaste(bp_text, answers, answers.setpoint.items_per_second);
}

function byBelt(rates: readonly BeltTargetRate[]): Map<number, BeltTargetRate> {
    return new Map(rates.map(rate => [rate.belt_id, rate]));
}

describe("computeBeltTargetRates", () => {
    it("matches every belt lane of the full 831-entity chemical science build at 240/s", () => {
        const bp_text = fs.readFileSync(CHEM_FULL_BP, "utf8");
        const read = readPaste(
            bp_text,
            { research: RESEARCH, answers: {}, setpoint: { item: itemRef("chemical-science-pack"), copies: 1 } },
            240,
        );
        const hints = beltRateHintsOf(read.build);
        const rates = byBelt(computeBeltTargetRates(read.config, hints));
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

    it("counts a machine once when two output arms drop onto one belt (same lane and opposite lanes on unmodified real reads)", () => {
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
        const same_lane = readPaste(
            same_lane_bp,
            { research: RESEARCH, answers: {}, setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } },
            10,
        );
        const same_rates = byBelt(computeBeltTargetRates(same_lane.config, beltRateHintsOf(same_lane.build)));
        expect(same_rates.get(1)!.lanes[0]).toBeCloseTo(20, 9);
        expect(same_rates.get(1)!.lanes[1]).toBeNull();
        expect(same_rates.get(2)!.lanes[0]).toBeNull();
        expect(same_rates.get(2)!.lanes[1]).toBeCloseTo(10, 9);
        expect(same_rates.get(2)!.total).toBeNull();

        // Unmodified real read: two bulk output arms of one machine drop onto opposite lanes of one bent belt
        // (arm at (2,0) facing west drops inline onto L2; arm at (0,2) facing north drops from side onto L1).
        const opposite_lane_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "assembling-machine-3", position: { x: 0.5, y: 0.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 2, name: "infinity-chest", position: { x: 0.5, y: -2.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 3, name: "bulk-inserter", position: { x: 0.5, y: -1.5 }, direction: 0 },
                    { entity_number: 4, name: "bulk-inserter", position: { x: 2.5, y: 0.5 }, direction: 12 },
                    { entity_number: 5, name: "bulk-inserter", position: { x: 0.5, y: 2.5 }, direction: 0 },
                    { entity_number: 6, name: "turbo-transport-belt", position: { x: 3.5, y: 0.5 }, direction: 4 },
                    { entity_number: 7, name: "turbo-transport-belt", position: { x: 4.5, y: 0.5 }, direction: 8 },
                    { entity_number: 8, name: "turbo-transport-belt", position: { x: 4.5, y: 1.5 }, direction: 8 },
                    { entity_number: 9, name: "turbo-transport-belt", position: { x: 4.5, y: 2.5 }, direction: 8 },
                    { entity_number: 10, name: "turbo-transport-belt", position: { x: 4.5, y: 3.5 }, direction: 12 },
                    { entity_number: 11, name: "turbo-transport-belt", position: { x: 3.5, y: 3.5 }, direction: 12 },
                    { entity_number: 12, name: "turbo-transport-belt", position: { x: 2.5, y: 3.5 }, direction: 12 },
                    { entity_number: 13, name: "turbo-transport-belt", position: { x: 1.5, y: 3.5 }, direction: 12 },
                    { entity_number: 14, name: "turbo-transport-belt", position: { x: 0.5, y: 3.5 }, direction: 12 },
                ],
            },
        } as never);
        const opposite_lane = readPaste(
            opposite_lane_bp,
            { research: RESEARCH, answers: {}, setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } },
            2,
        );
        expect(opposite_lane.build.layout.drop_lanes.map(d => d.line).sort()).toEqual([1, 2]);
        const opp_hints = beltRateHintsOf(opposite_lane.build);
        expect(opp_hints.drop_landings.map(l => l.lane).sort()).toEqual([1, 2]);
        const without_drop_landings = byBelt(computeBeltTargetRates(opposite_lane.config, { ...opp_hints, drop_landings: [] }));
        expect(without_drop_landings.get(1)!.lanes).toEqual([null, null]);
        expect(without_drop_landings.get(1)!.total).toBeCloseTo(2, 9);
        const with_hints = byBelt(computeBeltTargetRates(opposite_lane.config, opp_hints));
        expect(with_hints.get(1)!.lanes[0]).toBeCloseTo(1, 9);
        expect(with_hints.get(1)!.lanes[1]).toBeCloseTo(1, 9);
        expect(with_hints.get(1)!.total).toBeNull();
    });

    it("returns a dash on belts whose entry and exit are both incomplete across a splitter", () => {
        // Case 1A: outside belt B1 passes an arm taking 10/s, then enters a splitter feeding B2 whose arms take 20/s.
        // B1 carries 30/s (neither entry nor exit is complete -> dash), while B2's exit is complete (total 20/s).
        const split_consumers_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: "turbo-transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
                    { entity_number: 3, name: "turbo-transport-belt", position: { x: 2.5, y: 0.5 }, direction: 4 },
                    { entity_number: 4, name: "turbo-splitter", position: { x: 3.5, y: 1.0 }, direction: 4 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: 4.5, y: 0.5 }, direction: 4 },
                    { entity_number: 6, name: "turbo-transport-belt", position: { x: 5.5, y: 0.5 }, direction: 4 },
                    { entity_number: 7, name: "turbo-transport-belt", position: { x: 6.5, y: 0.5 }, direction: 4 },
                    { entity_number: 8, name: "turbo-transport-belt", position: { x: 7.5, y: 0.5 }, direction: 4 },
                    { entity_number: 9, name: "turbo-transport-belt", position: { x: 8.5, y: 0.5 }, direction: 4 },
                    { entity_number: 10, name: "bulk-inserter", position: { x: 1.5, y: -0.5 }, direction: 8 },
                    { entity_number: 11, name: "assembling-machine-3", position: { x: 1.5, y: -2.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 12, name: "bulk-inserter", position: { x: 1.5, y: -4.5 }, direction: 8 },
                    { entity_number: 20, name: "bulk-inserter", position: { x: 5.5, y: -0.5 }, direction: 8 },
                    { entity_number: 21, name: "assembling-machine-3", position: { x: 5.5, y: -2.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 22, name: "bulk-inserter", position: { x: 5.5, y: -4.5 }, direction: 8 },
                    { entity_number: 30, name: "bulk-inserter", position: { x: 8.5, y: -0.5 }, direction: 8 },
                    { entity_number: 31, name: "assembling-machine-3", position: { x: 8.5, y: -2.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 32, name: "bulk-inserter", position: { x: 8.5, y: -4.5 }, direction: 8 },
                    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((x, i) => ({ entity_number: 40 + i, name: "turbo-transport-belt", position: { x: x + 0.5, y: -5.5 }, direction: 4 })),
                ],
            },
        } as never);
        const split_consumers = readPaste(
            split_consumers_bp,
            { research: RESEARCH, answers: {}, setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } },
            15,
        );
        const sc_rates = byBelt(computeBeltTargetRates(split_consumers.config, beltRateHintsOf(split_consumers.build)));
        expect(sc_rates.get(1)!.lanes).toEqual([null, null]);
        expect(sc_rates.get(1)!.total).toBeNull();
        expect(sc_rates.get(2)!.lanes).toEqual([null, null]);
        expect(sc_rates.get(2)!.total).toBeCloseTo(20, 9);
        expect(sc_rates.get(3)!.lanes[0]).toBeCloseTo(15, 9);

        // Case 1B: outside belt enters a splitter feeding B1 which also receives 10/s drops of its own and leaves the build.
        // Neither entry (outside stream via splitter) nor exit (leaves build) is complete -> dash.
        const split_drop_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: "turbo-transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
                    { entity_number: 3, name: "turbo-splitter", position: { x: 2.5, y: 1.0 }, direction: 4 },
                    { entity_number: 4, name: "turbo-transport-belt", position: { x: 3.5, y: 0.5 }, direction: 4 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: 4.5, y: 0.5 }, direction: 4 },
                    { entity_number: 6, name: "turbo-transport-belt", position: { x: 5.5, y: 0.5 }, direction: 4 },
                    { entity_number: 10, name: "infinity-chest", position: { x: 4.5, y: -5.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 11, name: "bulk-inserter", position: { x: 4.5, y: -4.5 }, direction: 0 },
                    { entity_number: 12, name: "assembling-machine-3", position: { x: 4.5, y: -2.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 13, name: "bulk-inserter", position: { x: 4.5, y: -0.5 }, direction: 0 },
                ],
            },
        } as never);
        const split_drop = readPaste(
            split_drop_bp,
            { research: RESEARCH, answers: {}, setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } },
            10,
        );
        const sd_rates = byBelt(computeBeltTargetRates(split_drop.config, beltRateHintsOf(split_drop.build)));
        expect(sd_rates.get(1)!.lanes).toEqual([null, null]);
        expect(sd_rates.get(1)!.total).toBeNull();
    });

    it("never uses config drop side on pre-side-feed stubs at a T-merge without routed output lines", () => {
        // Two stubs feed an eastbound belt from north (2 machines -> 2/s into L1) and south (1 machine -> 1/s into L2),
        // with nothing behind the T-merge and no routed output line. Dropping from the east gives opposite stub sides
        // (dropSideLane=2 on north stub, 1 on south stub), which would falsely swap the lanes to [1, 2].
        const t_merge_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 2.5, y: 2.5 }, direction: 4 },
                    { entity_number: 2, name: "turbo-transport-belt", position: { x: 3.5, y: 2.5 }, direction: 4 },
                    { entity_number: 3, name: "turbo-transport-belt", position: { x: 2.5, y: -3.5 }, direction: 8 },
                    { entity_number: 4, name: "turbo-transport-belt", position: { x: 2.5, y: -2.5 }, direction: 8 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: 2.5, y: -1.5 }, direction: 8 },
                    { entity_number: 6, name: "turbo-transport-belt", position: { x: 2.5, y: -0.5 }, direction: 8 },
                    { entity_number: 7, name: "turbo-transport-belt", position: { x: 2.5, y: 0.5 }, direction: 8 },
                    { entity_number: 8, name: "turbo-transport-belt", position: { x: 2.5, y: 1.5 }, direction: 8 },
                    { entity_number: 9, name: "turbo-transport-belt", position: { x: 2.5, y: 3.5 }, direction: 0 },
                    { entity_number: 10, name: "turbo-transport-belt", position: { x: 2.5, y: 4.5 }, direction: 0 },
                    { entity_number: 11, name: "bulk-inserter", position: { x: 3.5, y: -3.5 }, direction: 4 },
                    { entity_number: 12, name: "assembling-machine-3", position: { x: 5.5, y: -3.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 13, name: "bulk-inserter", position: { x: 7.5, y: -3.5 }, direction: 4 },
                    { entity_number: 14, name: "infinity-chest", position: { x: 8.5, y: -3.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 21, name: "bulk-inserter", position: { x: 3.5, y: -0.5 }, direction: 4 },
                    { entity_number: 22, name: "assembling-machine-3", position: { x: 5.5, y: -0.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 23, name: "bulk-inserter", position: { x: 7.5, y: -0.5 }, direction: 4 },
                    { entity_number: 24, name: "infinity-chest", position: { x: 8.5, y: -0.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 31, name: "bulk-inserter", position: { x: 3.5, y: 4.5 }, direction: 4 },
                    { entity_number: 32, name: "assembling-machine-3", position: { x: 5.5, y: 4.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 33, name: "bulk-inserter", position: { x: 7.5, y: 4.5 }, direction: 4 },
                    { entity_number: 34, name: "infinity-chest", position: { x: 8.5, y: 4.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    ...[4, 5, 6, 7, 8, 9, 10, 11, 12].map((x, i) => ({ entity_number: 40 + i, name: "turbo-transport-belt", position: { x: x + 0.5, y: 2.5 }, direction: 4 })),
                    { entity_number: 50, name: "bulk-inserter", position: { x: 12.5, y: 3.5 }, direction: 0 },
                    { entity_number: 51, name: "assembling-machine-3", position: { x: 12.5, y: 5.5 }, recipe: "automation-science-pack" },
                    { entity_number: 52, name: "bulk-inserter", position: { x: 14.5, y: 5.5 }, direction: 4 },
                    { entity_number: 53, name: "infinity-chest", position: { x: 15.5, y: 5.5 }, infinity_settings: { filters: [{ name: "copper-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 54, name: "bulk-inserter", position: { x: 12.5, y: 7.5 }, direction: 0 },
                    { entity_number: 55, name: "turbo-transport-belt", position: { x: 12.5, y: 8.5 }, direction: 4 },
                ],
            },
        } as never);
        const t_merge = readPaste(
            t_merge_bp,
            { research: RESEARCH, answers: {}, setpoint: { item: itemRef("automation-science-pack"), copies: 1 } },
            3,
        );
        expect(t_merge.config.output_lines).toBeUndefined();
        const hints = beltRateHintsOf(t_merge.build);
        expect(hints.pre_side_feed_inserters).toHaveLength(3);
        const rates = byBelt(computeBeltTargetRates(t_merge.config, hints));
        expect(rates.get(1)!.lanes).toEqual([null, null]);
        expect(rates.get(1)!.total).toBeCloseTo(3, 9);
        expect(rates.get(2)!.lanes[1]).toBeCloseTo(3, 9);
    });

    it("reports a belt total when the split between lanes is undecided (same-item input and splitter-merged output)", () => {
        const metallurgic = readExample("science/metallurgic/metallurgic-45.json");
        const met_rates = byBelt(computeBeltTargetRates(metallurgic.config, beltRateHintsOf(metallurgic.build)));
        expect(met_rates.get(1)!.lanes).toEqual([null, null]);
        expect(met_rates.get(1)!.total).toBeCloseTo(111.6, 9);
        expect(met_rates.get(2)!.lanes).toEqual([null, null]);
        expect(met_rates.get(2)!.total).toBeCloseTo(18, 9);

        const logistic = readExample("science/logistic/logistic-240.json");
        const log_hints = beltRateHintsOf(logistic.build);
        const log_rates = byBelt(computeBeltTargetRates(logistic.config, log_hints));
        expect(log_rates.get(1)!.lanes[0]).toBeCloseTo(120, 9);
        expect(log_rates.get(1)!.lanes[1]).toBeCloseTo(120, 9);
        expect(log_rates.get(2)!.lanes).toEqual([null, null]);
        expect(log_rates.get(2)!.total).toBeCloseTo(240, 9);
        expect(log_rates.get(3)!.lanes[0]).toBeNull();
        expect(log_rates.get(3)!.lanes[1]).toBeCloseTo(240 / 11, 9);

        // When output_lines is absent on logistic B2 (as when fallback_belts drops output routing for B2),
        // B2 still has an incoming splitter line so it becomes a dash rather than showing only its partial direct drops.
        const { output_lines: _ol, ...no_ol_config } = logistic.config;
        void _ol;
        const fallback_rates = byBelt(computeBeltTargetRates(no_ol_config, log_hints));
        expect(fallback_rates.get(2)!.lanes).toEqual([null, null]);
        expect(fallback_rates.get(2)!.total).toBeNull();
    });

    it("scales shared belts by copies, keeps per-copy belts at one copy, and matches arms across a repeated-section cut", () => {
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
        const two_copies = readPaste(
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
        const rates = byBelt(computeBeltTargetRates(two_copies.config, beltRateHintsOf(two_copies.build)));
        expect(rates.get(1)!.lanes[0]).toBeCloseTo(20, 9);
        expect(rates.get(1)!.lanes[1]).toBeCloseTo(20, 9);
        expect(rates.get(1)!.scope).toBe("whole");
        expect(rates.get(2)!.lanes[1]).toBeCloseTo(10, 9);
        expect(rates.get(2)!.scope).toBe("per_copy");

        // Changing the same output belt B2 from per_copy to shared at copies=2 collapses its drops to one belt total (20/s),
        // while input-only shared belt B1 keeps per-lane numbers by item (20/s each).
        const two_copies_shared = readPaste(
            bp_text,
            {
                research: RESEARCH,
                answers: {
                    "lane-item:1:1": itemRef("copper-plate"),
                    "lane-item:1:2": itemRef("iron-gear-wheel"),
                    "lane-sharing:1": "shared",
                    "lane-sharing:5": "shared",
                },
                setpoint: { item: itemRef("automation-science-pack"), copies: 2 },
            },
            20,
        );
        const shared_rates = byBelt(computeBeltTargetRates(two_copies_shared.config, beltRateHintsOf(two_copies_shared.build)));
        expect(shared_rates.get(1)!.lanes[0]).toBeCloseTo(20, 9);
        expect(shared_rates.get(1)!.lanes[1]).toBeCloseTo(20, 9);
        expect(shared_rates.get(2)!.lanes).toEqual([null, null]);
        expect(shared_rates.get(2)!.total).toBeCloseTo(20, 9);
        expect(shared_rates.get(2)!.scope).toBe("whole");

        // Two mirrored copies on one shared belt (north drops on L2, south drops on L1, plus a separate section):
        // both chosen at copies=1 -> [1, 1]; north alone at copies=2 -> total 2; south alone at copies=2 -> total 2.
        const mirrored_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    // North gear unit (drops south onto belt 1 L2)
                    { entity_number: 2, name: "infinity-chest", position: { x: 0.5, y: -5.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 3, name: "bulk-inserter", position: { x: 0.5, y: -4.5 }, direction: 0 },
                    { entity_number: 4, name: "assembling-machine-3", position: { x: 0.5, y: -2.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 5, name: "bulk-inserter", position: { x: 0.5, y: -0.5 }, direction: 0 },
                    // South gear unit (drops north onto belt 1 L1)
                    { entity_number: 6, name: "infinity-chest", position: { x: 0.5, y: 6.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 7, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 8 },
                    { entity_number: 8, name: "assembling-machine-3", position: { x: 0.5, y: 3.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 9, name: "bulk-inserter", position: { x: 0.5, y: 1.5 }, direction: 8 },
                    // Separate copper-cable section so section cutting is offered
                    { entity_number: 10, name: "infinity-chest", position: { x: 9.5, y: 7.5 }, infinity_settings: { filters: [{ name: "copper-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 11, name: "bulk-inserter", position: { x: 9.5, y: 8.5 }, direction: 0 },
                    { entity_number: 12, name: "assembling-machine-3", position: { x: 9.5, y: 10.5 }, recipe: "copper-cable" },
                    { entity_number: 13, name: "bulk-inserter", position: { x: 9.5, y: 12.5 }, direction: 0 },
                    { entity_number: 14, name: "turbo-transport-belt", position: { x: 9.5, y: 13.5 }, direction: 4 },
                ],
            },
        } as never);
        const mirrored_whole = importBlueprint(mirrored_bp, { research: RESEARCH, answers: {} }, FACTORIO_DATA);
        if (mirrored_whole.kind !== "build") throw new Error(mirrored_whole.problem);
        const north_unit = mirrored_whole.units.find(u => u.machines.includes(4))!;
        const south_unit = mirrored_whole.units.find(u => u.machines.includes(8))!;
        const both_mirrored = readPaste(
            mirrored_bp,
            {
                research: RESEARCH,
                answers: {},
                selection: [...north_unit.machines, ...north_unit.inserters, ...south_unit.machines, ...south_unit.inserters],
                setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 },
            },
            2,
        );
        const both_mirrored_rates = byBelt(computeBeltTargetRates(both_mirrored.config, beltRateHintsOf(both_mirrored.build)));
        expect(both_mirrored_rates.get(1)!.lanes[0]).toBeCloseTo(1, 9);
        expect(both_mirrored_rates.get(1)!.lanes[1]).toBeCloseTo(1, 9);
        expect(both_mirrored_rates.get(1)!.total).toBeNull();

        for (const unit of [north_unit, south_unit]) {
            const one_side = readPaste(
                mirrored_bp,
                {
                    research: RESEARCH,
                    answers: { "lane-sharing:1": "shared" },
                    selection: [...unit.machines, ...unit.inserters],
                    setpoint: { item: itemRef("iron-gear-wheel"), copies: 2 },
                },
                2,
            );
            const one_side_rates = byBelt(computeBeltTargetRates(one_side.config, beltRateHintsOf(one_side.build)));
            expect(one_side_rates.get(1)!.lanes).toEqual([null, null]);
            expect(one_side_rates.get(1)!.total).toBeCloseTo(2, 9);
            expect(one_side_rates.get(1)!.scope).toBe("whole");

            // Wrong copy count (1 or 3 when picture has 2 equal copies) or per-copy sharing on a belt physically shared
            // by the sibling copy must all show dashes.
            const one_side_hints = beltRateHintsOf(one_side.build);
            for (const bad_copies of [1, 3]) {
                const bad = byBelt(computeBeltTargetRates(
                    { ...one_side.config, setpoint: { ...one_side.config.setpoint, copies: bad_copies } },
                    one_side_hints,
                ));
                expect(bad.get(1)!.lanes).toEqual([null, null]);
                expect(bad.get(1)!.total).toBeNull();
            }
            const per_copy_mismatch = readPaste(
                mirrored_bp,
                {
                    research: RESEARCH,
                    answers: { "lane-sharing:1": "per_copy" },
                    selection: [...unit.machines, ...unit.inserters],
                    setpoint: { item: itemRef("iron-gear-wheel"), copies: 2 },
                },
                2,
            );
            const mismatch_rates = byBelt(computeBeltTargetRates(per_copy_mismatch.config, beltRateHintsOf(per_copy_mismatch.build)));
            expect(mismatch_rates.get(1)!.lanes).toEqual([null, null]);
            expect(mismatch_rates.get(1)!.total).toBeNull();
        }

        // Two equal repeated copies sharing both a two-item input belt (B1) and an output belt (B2), with one copy
        // chosen at copies=2: input-only B1 keeps per-lane numbers ([2, 2]), output B2 collapses to belt total 2/s.
        const equal_pair_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: "turbo-transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
                    { entity_number: 3, name: "turbo-transport-belt", position: { x: 2.5, y: 0.5 }, direction: 4 },
                    { entity_number: 4, name: "turbo-transport-belt", position: { x: 3.5, y: 0.5 }, direction: 4 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: 4.5, y: 0.5 }, direction: 4 },
                    { entity_number: 6, name: "bulk-inserter", position: { x: 0.5, y: 1.5 }, direction: 0 },
                    { entity_number: 7, name: "assembling-machine-3", position: { x: 0.5, y: 3.5 }, recipe: "automation-science-pack" },
                    { entity_number: 8, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 0 },
                    { entity_number: 9, name: "bulk-inserter", position: { x: 4.5, y: 1.5 }, direction: 0 },
                    { entity_number: 10, name: "assembling-machine-3", position: { x: 4.5, y: 3.5 }, recipe: "automation-science-pack" },
                    { entity_number: 11, name: "bulk-inserter", position: { x: 4.5, y: 5.5 }, direction: 0 },
                    { entity_number: 12, name: "turbo-transport-belt", position: { x: 0.5, y: 6.5 }, direction: 4 },
                    { entity_number: 13, name: "turbo-transport-belt", position: { x: 1.5, y: 6.5 }, direction: 4 },
                    { entity_number: 14, name: "turbo-transport-belt", position: { x: 2.5, y: 6.5 }, direction: 4 },
                    { entity_number: 15, name: "turbo-transport-belt", position: { x: 3.5, y: 6.5 }, direction: 4 },
                    { entity_number: 16, name: "turbo-transport-belt", position: { x: 4.5, y: 6.5 }, direction: 4 },
                    // Separate unit so section cutting is offered
                    { entity_number: 17, name: "infinity-chest", position: { x: 12.5, y: 0.5 }, infinity_settings: { filters: [{ name: "copper-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 18, name: "bulk-inserter", position: { x: 12.5, y: 1.5 }, direction: 0 },
                    { entity_number: 19, name: "assembling-machine-3", position: { x: 12.5, y: 3.5 }, recipe: "copper-cable" },
                    { entity_number: 20, name: "bulk-inserter", position: { x: 12.5, y: 5.5 }, direction: 0 },
                    { entity_number: 21, name: "turbo-transport-belt", position: { x: 12.5, y: 6.5 }, direction: 4 },
                ],
            },
        } as never);
        const pair_whole = importBlueprint(equal_pair_bp, { research: RESEARCH, answers: {} }, FACTORIO_DATA);
        if (pair_whole.kind !== "build") throw new Error(pair_whole.problem);
        const pair_unit = pair_whole.units.find(u => u.machines.includes(7))!;
        const pair_cut = readPaste(
            equal_pair_bp,
            {
                research: RESEARCH,
                answers: {
                    "lane-item:1:1": itemRef("copper-plate"),
                    "lane-item:1:2": itemRef("iron-gear-wheel"),
                    "lane-sharing:1": "shared",
                    "lane-sharing:12": "shared",
                },
                selection: [...pair_unit.machines, ...pair_unit.inserters],
                setpoint: { item: itemRef("automation-science-pack"), copies: 2 },
            },
            2,
        );
        const pair_rates = byBelt(computeBeltTargetRates(pair_cut.config, beltRateHintsOf(pair_cut.build)));
        expect(pair_rates.get(1)!.lanes[0]).toBeCloseTo(2, 9);
        expect(pair_rates.get(1)!.lanes[1]).toBeCloseTo(2, 9);
        expect(pair_rates.get(1)!.total).toBeNull();
        expect(pair_rates.get(2)!.lanes).toEqual([null, null]);
        expect(pair_rates.get(2)!.total).toBeCloseTo(2, 9);
        expect(pair_rates.get(2)!.scope).toBe("whole");

        // A shared multi-copy drop belt holding two different items collapses to one combined belt total (never lane numbers).
        // Repro 6A: full chemical science at 240/s, copies=2, shared lines 3, 8, 40, 56, 58, 77 -> B3 carries 30 gears/s +
        // 30 steel/s per copy = total 120/s (B1/B2/B4/B5 input-only belts keep per-lane numbers; B6 collapses to total 240/s).
        const chem_2_copies = readPaste(
            fs.readFileSync(CHEM_FULL_BP, "utf8").trim(),
            {
                research: RESEARCH,
                answers: {
                    "lane-sharing:3": "shared",
                    "lane-sharing:8": "shared",
                    "lane-sharing:40": "shared",
                    "lane-sharing:56": "shared",
                    "lane-sharing:58": "shared",
                    "lane-sharing:77": "shared",
                },
                setpoint: { item: itemRef("chemical-science-pack"), copies: 2 },
            },
            240,
        );
        const chem_2_rates = byBelt(computeBeltTargetRates(chem_2_copies.config, beltRateHintsOf(chem_2_copies.build)));
        expect(chem_2_rates.get(3)!.lanes).toEqual([null, null]);
        expect(chem_2_rates.get(3)!.total).toBeCloseTo(120, 9);
        expect(chem_2_rates.get(3)!.scope).toBe("whole");
        expect(chem_2_rates.get(6)!.lanes).toEqual([null, null]);
        expect(chem_2_rates.get(6)!.total).toBeCloseTo(240, 9);
        // B1 and B2 are buffer belts (dropped onto and taken from) -> collapsed to total 120/s each
        expect(chem_2_rates.get(1)!.lanes).toEqual([null, null]);
        expect(chem_2_rates.get(1)!.total).toBeCloseTo(120, 9);
        expect(chem_2_rates.get(2)!.lanes).toEqual([null, null]);
        expect(chem_2_rates.get(2)!.total).toBeCloseTo(120, 9);
        // Input-only shared belts (B4, B5) keep per-lane numbers by item
        expect(chem_2_rates.get(4)!.lanes[0]).toBeCloseTo(30, 9);
        expect(chem_2_rates.get(4)!.lanes[1]).toBeCloseTo(30, 9);
        expect(chem_2_rates.get(5)!.lanes[0]).toBeCloseTo(30, 9);
        expect(chem_2_rates.get(5)!.lanes[1]).toBeCloseTo(30, 9);

        // Repro 6B: two-item shared buffer belt at copies=2 (north drops iron-gear-wheel, south drops copper-plate,
        // eastbound belt extends to x=4 feeding an automation-science-pack assembler -> B1 receives and supplies 1/s of
        // each per copy = total 4/s, never lane numbers via takes; B2 drops total 2/s).
        const mixed_buffer_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: "turbo-transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
                    { entity_number: 3, name: "turbo-transport-belt", position: { x: 2.5, y: 0.5 }, direction: 4 },
                    { entity_number: 4, name: "turbo-transport-belt", position: { x: 3.5, y: 0.5 }, direction: 4 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: 4.5, y: 0.5 }, direction: 4 },
                    // North: iron-plate infinity chest -> gear assembler -> drops onto B1
                    { entity_number: 6, name: "infinity-chest", position: { x: 0.5, y: -5.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 7, name: "bulk-inserter", position: { x: 0.5, y: -4.5 }, direction: 0 },
                    { entity_number: 8, name: "assembling-machine-3", position: { x: 0.5, y: -2.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 9, name: "bulk-inserter", position: { x: 0.5, y: -0.5 }, direction: 0 },
                    // South: copper-ore infinity chest -> electric furnace -> drops copper-plate onto B1
                    { entity_number: 10, name: "infinity-chest", position: { x: 0.5, y: 6.5 }, infinity_settings: { filters: [{ name: "copper-ore", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 11, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 8 },
                    { entity_number: 12, name: "electric-furnace", position: { x: 0.5, y: 3.5 } },
                    { entity_number: 13, name: "bulk-inserter", position: { x: 0.5, y: 1.5 }, direction: 8 },
                    // Downstream consumer at x=4: picks both items from B1 -> automation-science-pack -> B2
                    { entity_number: 14, name: "bulk-inserter", position: { x: 4.5, y: 1.5 }, direction: 0 },
                    { entity_number: 15, name: "assembling-machine-3", position: { x: 4.5, y: 3.5 }, recipe: "automation-science-pack" },
                    { entity_number: 16, name: "bulk-inserter", position: { x: 4.5, y: 5.5 }, direction: 0 },
                    { entity_number: 17, name: "turbo-transport-belt", position: { x: 4.5, y: 6.5 }, direction: 4 },
                ],
            },
        } as never);
        const mixed_buffer = readPaste(
            mixed_buffer_bp,
            {
                research: RESEARCH,
                answers: {
                    "lane-sharing:1": "shared",
                    "lane-sharing:17": "shared",
                },
                setpoint: { item: itemRef("automation-science-pack"), copies: 2 },
            },
            2,
        );
        const mixed_buf_hints = beltRateHintsOf(mixed_buffer.build);
        const mixed_buf_rates = byBelt(computeBeltTargetRates(mixed_buffer.config, mixed_buf_hints));
        expect(mixed_buf_rates.get(1)!.lanes).toEqual([null, null]);
        expect(mixed_buf_rates.get(1)!.total).toBeCloseTo(4, 9);
        expect(mixed_buf_rates.get(1)!.scope).toBe("whole");
        expect(mixed_buf_rates.get(2)!.lanes).toEqual([null, null]);
        expect(mixed_buf_rates.get(2)!.total).toBeCloseTo(2, 9);

        // When entry is incomplete on the collapsed shared buffer belt (stated supply on L1) and both exits are dead-end,
        // the complete exit total (4/s) is reported (never lane numbers); when exit is also incomplete (infinite), dash.
        const buf_b1_supply: Config = {
            ...mixed_buffer.config,
            belts: mixed_buffer.config.belts.map(b => b.id === 1
                ? { ...b, lanes: [{ ...b.lanes[0], supply_rate: 10 }, b.lanes[1]] } as typeof b
                : b),
        };
        const buf_exit_only = byBelt(computeBeltTargetRates(buf_b1_supply, mixed_buf_hints));
        expect(buf_exit_only.get(1)!.lanes).toEqual([null, null]);
        expect(buf_exit_only.get(1)!.total).toBeCloseTo(4, 9);

        const buf_neither_complete: Config = {
            ...buf_b1_supply,
            belts: buf_b1_supply.belts.map(b => b.id === 1
                ? {
                    ...b,
                    lanes: [
                        { ...b.lanes[0], lane_end: { kind: "infinite" as const } },
                        { ...b.lanes[1], lane_end: { kind: "infinite" as const } },
                    ],
                } as typeof b
                : b),
        };
        const buf_dash = byBelt(computeBeltTargetRates(buf_neither_complete, mixed_buf_hints));
        expect(buf_dash.get(1)!.lanes).toEqual([null, null]);
        expect(buf_dash.get(1)!.total).toBeNull();

        // Cutting 1 of 6 unequal units from the 831-entity chemical science blueprint (five 9-machine units + one
        // 5-machine unit, so `part.copies` is undefined) at copies=2 leaves uncounted units on shared belts -> dashes.
        const chem_bp = fs.readFileSync(CHEM_FULL_BP, "utf8").trim();
        const whole_import = importBlueprint(chem_bp, { research: RESEARCH, answers: {} }, FACTORIO_DATA);
        if (whole_import.kind !== "build") throw new Error(whole_import.problem);
        const science_unit = whole_import.units.find(unit => whole_import.parts[1].units.includes(unit.key))!;
        const selection = [...science_unit.machines, ...science_unit.drills, ...science_unit.chests, ...science_unit.inserters];
        const cut_inputs: ImportInputs = {
            research: RESEARCH,
            answers: {
                "lane-sharing:3": "shared",
                "lane-sharing:8": "shared",
                "lane-sharing:56": "shared",
                "lane-sharing:58": "shared",
                "lane-sharing:77": "shared",
            },
            selection,
            setpoint: { item: itemRef("chemical-science-pack"), copies: 2 },
        };
        const cut_import = importBlueprint(chem_bp, cut_inputs, FACTORIO_DATA);
        if (cut_import.kind !== "build") throw new Error(cut_import.problem);
        const cut_stored = storedBuildOfPaste(chem_bp, cut_inputs, cut_import, FACTORIO_DATA, { items_per_second: 80 });
        if ("kind" in cut_stored) throw new Error(cut_stored.problem);
        const cut_read = readStoredBuild(cut_stored, FACTORIO_DATA);
        if (cut_read.kind !== "read" || cut_read.status !== "ready") {
            throw new Error(`cut read not ready: ${cut_read.kind}`);
        }
        expect(cut_read.config.setpoint.copies).toBe(2);
        expect(cut_read.build.whole).toBeTruthy();
        const cut_hints = beltRateHintsOf(cut_read.build);
        expect(cut_hints.pre_side_feed_inserters).toHaveLength(4);
        const cut_rates = byBelt(computeBeltTargetRates(cut_read.config, cut_hints));
        for (const belt_id of [1, 2, 4, 5, 6]) {
            expect(cut_rates.get(belt_id)!.lanes).toEqual([null, null]);
            expect(cut_rates.get(belt_id)!.total).toBeNull();
        }
    });

    it("reports the larger rate when drops exceed internal takes (export belt)", () => {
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
        const rates = byBelt(computeBeltTargetRates(config, beltRateHintsOf(read.build)));
        expect(rates.get(2)!.lanes[0]).toBeCloseTo(4, 9);
        expect(rates.get(2)!.lanes[1]).toBeCloseTo(14, 9);
    });

    it("shows a dash instead of pickup demand when an input belt's effective lane end is infinite or unknown (real reader)", () => {
        const fiveEntities = (pickup_name: string, pickup_quality?: string, recipe = "automation-science-pack") => encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: pickup_name, ...(pickup_quality ? { quality: pickup_quality } : {}), position: { x: 0.5, y: 1.5 }, direction: 0 },
                    { entity_number: 3, name: "assembling-machine-3", position: { x: 0.5, y: 3.5 }, recipe },
                    { entity_number: 4, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 0 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: 0.5, y: 6.5 }, direction: 4 },
                ],
            },
        } as never);

        const readWithAdditions = (
            bp_text: string,
            inputs: ImportInputs,
            ips: number,
            additions: Parameters<typeof setBeltAdditions>[1],
        ) => {
            const pasted = importBlueprint(bp_text, inputs, FACTORIO_DATA);
            if (pasted.kind !== "build") throw new Error(pasted.problem);
            const stored = storedBuildOfPaste(bp_text, inputs, pasted, FACTORIO_DATA, { items_per_second: ips });
            if ("kind" in stored) throw new Error(stored.problem);
            const edited = setBeltAdditions(1, additions)(stored, editDataOf(FACTORIO_DATA));
            if (edited.kind !== "edited") throw new Error(JSON.stringify(edited));
            const read = readStoredBuild(edited.build, FACTORIO_DATA);
            if (read.kind !== "read" || read.status !== "ready") throw new Error(read.kind);
            return read;
        };

        const auto_inputs: ImportInputs = {
            research: RESEARCH,
            answers: { "lane-item:1:1": itemRef("copper-plate"), "lane-item:1:2": itemRef("iron-gear-wheel") },
            setpoint: { item: itemRef("automation-science-pack"), copies: 1 },
        };

        // 1. Both lanes supply 5/s and infinite ends: neither lane may show pickup demand 0.1/s.
        const both_inf = readWithAdditions(fiveEntities("bulk-inserter"), auto_inputs, 0.1, {
            lane_1: { supply_rate: 5, lane_end: "infinite" },
            lane_2: { supply_rate: 5, lane_end: "infinite" },
        });
        expect(both_inf.config.belts[0].lanes[0].supply_rate).toBe(5);
        expect(both_inf.config.belts[0].lanes[0].lane_end).toEqual({ kind: "infinite" });
        const inf_rates = byBelt(computeBeltTargetRates(both_inf.config, beltRateHintsOf(both_inf.build)));
        expect(inf_rates.get(1)!.lanes).toEqual([null, null]);
        expect(inf_rates.get(1)!.total).toBeNull();
        expect(inf_rates.get(2)!.lanes[1]).toBeCloseTo(0.1, 9);

        // 2. Dead-end inputs are preserved even when supply_rate is stated.
        const both_dead = readWithAdditions(fiveEntities("bulk-inserter"), auto_inputs, 0.1, {
            lane_1: { supply_rate: 5, lane_end: "dead_end" },
            lane_2: { supply_rate: 5, lane_end: "dead_end" },
        });
        const dead_rates = byBelt(computeBeltTargetRates(both_dead.config, beltRateHintsOf(both_dead.build)));
        expect(dead_rates.get(1)!.lanes[0]).toBeCloseTo(0.1, 9);
        expect(dead_rates.get(1)!.lanes[1]).toBeCloseTo(0.1, 9);

        // 3. Legendary stack pickup with L1 dead_end and L2 unknown: L1 keeps 0.1/s, L2 becomes a dash.
        const l2_unknown = readWithAdditions(fiveEntities("stack-inserter", "legendary"), auto_inputs, 0.1, {
            lane_1: { supply_rate: 5, lane_end: "dead_end" },
            lane_2: { supply_rate: 5, lane_end: "unknown" },
        });
        const unk_rates = byBelt(computeBeltTargetRates(l2_unknown.config, beltRateHintsOf(l2_unknown.build)));
        expect(unk_rates.get(1)!.lanes[0]).toBeCloseTo(0.1, 9);
        expect(unk_rates.get(1)!.lanes[1]).toBeNull();
        expect(unk_rates.get(1)!.total).toBeNull();

        // 4. Same-item input belt (total): both infinite or mixed dead_end/infinite -> dash; both dead_end -> total 0.2/s.
        const gear_inputs: ImportInputs = {
            research: RESEARCH,
            answers: {},
            setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 },
        };
        const total_inf = readWithAdditions(fiveEntities("bulk-inserter", undefined, "iron-gear-wheel"), gear_inputs, 0.1, {
            lane_1: { lane_end: "infinite" },
            lane_2: { lane_end: "infinite" },
        });
        const total_inf_rates = byBelt(computeBeltTargetRates(total_inf.config, beltRateHintsOf(total_inf.build)));
        expect(total_inf_rates.get(1)!.lanes).toEqual([null, null]);
        expect(total_inf_rates.get(1)!.total).toBeNull();

        const total_mixed = readWithAdditions(fiveEntities("stack-inserter", "legendary", "iron-gear-wheel"), gear_inputs, 0.1, {
            lane_1: { lane_end: "dead_end" },
            lane_2: { lane_end: "infinite" },
        });
        const total_mixed_rates = byBelt(computeBeltTargetRates(total_mixed.config, beltRateHintsOf(total_mixed.build)));
        expect(total_mixed_rates.get(1)!.lanes).toEqual([null, null]);
        expect(total_mixed_rates.get(1)!.total).toBeNull();

        const total_dead = readWithAdditions(fiveEntities("bulk-inserter", undefined, "iron-gear-wheel"), gear_inputs, 0.1, {
            lane_1: { lane_end: "dead_end" },
            lane_2: { lane_end: "dead_end" },
        });
        const total_dead_rates = byBelt(computeBeltTargetRates(total_dead.config, beltRateHintsOf(total_dead.build)));
        expect(total_dead_rates.get(1)!.lanes).toEqual([null, null]);
        expect(total_dead_rates.get(1)!.total).toBeCloseTo(0.2, 9);
    });

    it("returns dashes for left-out inserters, unchosen section parts on a shared belt, belt loops, recyclers onto belts, and missing/incomplete hints (real reader)", () => {
        // Case 1A: dead-end coal/iron-plate belt feeds grenade assembler AND a boiler / no-recipe machine (left-out pickup inserter).
        for (const extra of [
            { entity_number: 10, name: "boiler", position: { x: 3.5, y: 3.0 }, direction: 0 },
            { entity_number: 10, name: "assembling-machine-3", position: { x: 3.5, y: 3.5 } },
        ]) {
            const bp = encodeBlueprintFileBrowser({
                blueprint: {
                    item: "blueprint",
                    version: 562949954076673,
                    entities: [
                        { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                        { entity_number: 2, name: "turbo-transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
                        { entity_number: 3, name: "turbo-transport-belt", position: { x: 2.5, y: 0.5 }, direction: 4 },
                        { entity_number: 4, name: "turbo-transport-belt", position: { x: 3.5, y: 0.5 }, direction: 4 },
                        { entity_number: 5, name: "bulk-inserter", position: { x: 0.5, y: 1.5 }, direction: 0 },
                        { entity_number: 6, name: "assembling-machine-3", position: { x: 0.5, y: 3.5 }, recipe: "grenade" },
                        { entity_number: 7, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 0 },
                        { entity_number: 8, name: "turbo-transport-belt", position: { x: 0.5, y: 6.5 }, direction: 4 },
                        { entity_number: 9, name: "bulk-inserter", position: { x: 3.5, y: 1.5 }, direction: 0 },
                        extra,
                    ],
                },
            } as never);
            const read = readPaste(
                bp,
                {
                    research: RESEARCH,
                    answers: { "lane-item:1:1": itemRef("coal"), "lane-item:1:2": itemRef("iron-plate") },
                    setpoint: { item: itemRef("grenade"), copies: 1 },
                },
                1,
            );
            const rates = byBelt(computeBeltTargetRates(read.config, beltRateHintsOf(read.build)));
            expect(rates.get(1)!.lanes).toEqual([null, null]);
            expect(rates.get(1)!.total).toBeNull();
            expect(rates.get(2)!.lanes[1]).toBeCloseTo(1, 9);
        }

        // Case 1B: left-out drop inserter (no-recipe assembler or ground-pickup inserter dropping onto output belt).
        for (const extra of [
            [{ entity_number: 10, name: "bulk-inserter", position: { x: 3.5, y: 7.5 }, direction: 8, filters: [{ index: 1, name: "iron-gear-wheel" }] }],
            [
                { entity_number: 9, name: "assembling-machine-3", position: { x: 3.5, y: 9.5 } },
                { entity_number: 10, name: "bulk-inserter", position: { x: 3.5, y: 7.5 }, direction: 8 },
            ],
        ]) {
            const bp = encodeBlueprintFileBrowser({
                blueprint: {
                    item: "blueprint",
                    version: 562949954076673,
                    entities: [
                        { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                        { entity_number: 2, name: "bulk-inserter", position: { x: 0.5, y: 1.5 }, direction: 0 },
                        { entity_number: 3, name: "assembling-machine-3", position: { x: 0.5, y: 3.5 }, recipe: "iron-gear-wheel" },
                        { entity_number: 4, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 0 },
                        { entity_number: 5, name: "turbo-transport-belt", position: { x: 0.5, y: 6.5 }, direction: 4 },
                        { entity_number: 6, name: "turbo-transport-belt", position: { x: 1.5, y: 6.5 }, direction: 4 },
                        { entity_number: 7, name: "turbo-transport-belt", position: { x: 2.5, y: 6.5 }, direction: 4 },
                        { entity_number: 8, name: "turbo-transport-belt", position: { x: 3.5, y: 6.5 }, direction: 4 },
                        ...extra,
                    ],
                },
            } as never);
            const read = readPaste(
                bp,
                { research: RESEARCH, answers: {}, setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } },
                1,
            );
            const rates = byBelt(computeBeltTargetRates(read.config, beltRateHintsOf(read.build)));
            expect(rates.get(1)!.total).toBeCloseTo(2, 9);
            expect(rates.get(2)!.lanes).toEqual([null, null]);
            expect(rates.get(2)!.total).toBeNull();
        }

        // Case 2: two different parts (iron-gear-wheel and iron-stick) share one input belt; selecting only one part
        // leaves the other part's pickup uncounted on the shared belt -> dash on B1, while B2 (own output) keeps 1/s.
        const two_parts_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: "turbo-transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
                    { entity_number: 3, name: "turbo-transport-belt", position: { x: 2.5, y: 0.5 }, direction: 4 },
                    { entity_number: 4, name: "turbo-transport-belt", position: { x: 3.5, y: 0.5 }, direction: 4 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: 4.5, y: 0.5 }, direction: 4 },
                    { entity_number: 6, name: "bulk-inserter", position: { x: 0.5, y: 1.5 }, direction: 0 },
                    { entity_number: 7, name: "assembling-machine-3", position: { x: 0.5, y: 3.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 8, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 0 },
                    { entity_number: 9, name: "turbo-transport-belt", position: { x: 0.5, y: 6.5 }, direction: 4 },
                    { entity_number: 10, name: "bulk-inserter", position: { x: 4.5, y: 1.5 }, direction: 0 },
                    { entity_number: 11, name: "assembling-machine-3", position: { x: 4.5, y: 3.5 }, recipe: "iron-stick" },
                    { entity_number: 12, name: "bulk-inserter", position: { x: 4.5, y: 5.5 }, direction: 0 },
                    { entity_number: 13, name: "turbo-transport-belt", position: { x: 4.5, y: 6.5 }, direction: 4 },
                ],
            },
        } as never);
        const whole_two_parts = importBlueprint(two_parts_bp, { research: RESEARCH, answers: {} }, FACTORIO_DATA);
        if (whole_two_parts.kind !== "build") throw new Error(whole_two_parts.problem);
        const gear_unit = whole_two_parts.units[0];
        const chosen_part = readPaste(
            two_parts_bp,
            {
                research: RESEARCH,
                answers: {},
                selection: [...gear_unit.machines, ...gear_unit.inserters],
                setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 },
            },
            1,
        );
        const part_rates = byBelt(computeBeltTargetRates(chosen_part.config, beltRateHintsOf(chosen_part.build)));
        expect(part_rates.get(1)!.lanes).toEqual([null, null]);
        expect(part_rates.get(1)!.total).toBeNull();
        expect(part_rates.get(2)!.lanes[1]).toBeCloseTo(1, 9);

        // Case 3: belt loop (a belt line whose end feeds back into its own start) -> dash on both sides.
        const loop_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "infinity-chest", position: { x: 0.5, y: -0.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 2, name: "bulk-inserter", position: { x: 0.5, y: 0.5 }, direction: 0 },
                    { entity_number: 3, name: "assembling-machine-3", position: { x: 0.5, y: 2.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 4, name: "bulk-inserter", position: { x: 0.5, y: 4.5 }, direction: 0 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: 0.5, y: 5.5 }, direction: 4 },
                    { entity_number: 6, name: "turbo-transport-belt", position: { x: 1.5, y: 5.5 }, direction: 8 },
                    { entity_number: 7, name: "turbo-transport-belt", position: { x: 1.5, y: 6.5 }, direction: 12 },
                    { entity_number: 8, name: "turbo-transport-belt", position: { x: 0.5, y: 6.5 }, direction: 0 },
                ],
            },
        } as never);
        const loop_read = readPaste(
            loop_bp,
            { research: RESEARCH, answers: {}, setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } },
            1,
        );
        const loop_hints = beltRateHintsOf(loop_read.build);
        expect(loop_hints.line_connections[0].has_self_loop).toBe(true);
        const loop_rates = byBelt(computeBeltTargetRates(loop_read.config, loop_hints));
        expect(loop_rates.get(1)!.lanes).toEqual([null, null]);
        expect(loop_rates.get(1)!.total).toBeNull();

        // Case 4: missing hints, missing route_pieces, missing belt_touches, missing belt connection entry,
        // and unknown neighbour pieces all default to dashes.
        const plain_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: "bulk-inserter", position: { x: 0.5, y: 1.5 }, direction: 0 },
                    { entity_number: 3, name: "assembling-machine-3", position: { x: 0.5, y: 3.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 4, name: "bulk-inserter", position: { x: 0.5, y: 5.5 }, direction: 0 },
                    { entity_number: 5, name: "turbo-transport-belt", position: { x: 0.5, y: 6.5 }, direction: 4 },
                ],
            },
        } as never);
        const plain = readPaste(
            plain_bp,
            { research: RESEARCH, answers: {}, setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } },
            1,
        );
        for (const bad_hints of [
            undefined,
            { drop_landings: [], pre_side_feed_inserters: [], line_connections: [] },
            beltRateHintsOf({ ...plain.build, layout: { ...plain.build.layout, route_pieces: undefined } }),
            beltRateHintsOf({ ...plain.build, layout: { ...plain.build.layout, belt_touches: undefined } }),
            beltRateHintsOf({
                ...plain.build,
                layout: {
                    ...plain.build.layout,
                    route_pieces: plain.build.layout.route_pieces!.map(piece => ({ ...piece, inputs: [999], outputs: [998] })),
                },
            }),
        ]) {
            const bad_rates = byBelt(computeBeltTargetRates(plain.config, bad_hints));
            for (const belt_id of [1, 2]) {
                expect(bad_rates.get(belt_id)!.lanes).toEqual([null, null]);
                expect(bad_rates.get(belt_id)!.total).toBeNull();
            }
        }

        // Extra: unclocked recycler whose drop vector lands straight on an output belt makes its entry incomplete -> dash.
        const recycler_bp = encodeBlueprintFileBrowser({
            blueprint: {
                item: "blueprint",
                version: 562949954076673,
                entities: [
                    { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
                    { entity_number: 2, name: "turbo-transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
                    { entity_number: 3, name: "turbo-transport-belt", position: { x: 2.5, y: 0.5 }, direction: 4 },
                    // Recycler at (1.0, 3.0) facing north (dir 0) has vector_to_place_result [-0.35, -2.3] -> drops on belt 1 at (0.65, 0.7).
                    { entity_number: 4, name: "recycler", position: { x: 1.0, y: 3.0 }, direction: 0 },
                    { entity_number: 5, name: "infinity-chest", position: { x: 2.5, y: -5.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, mode: "at-least", index: 1 }] } },
                    { entity_number: 6, name: "bulk-inserter", position: { x: 2.5, y: -4.5 }, direction: 0 },
                    { entity_number: 7, name: "assembling-machine-3", position: { x: 2.5, y: -2.5 }, recipe: "iron-gear-wheel" },
                    { entity_number: 8, name: "bulk-inserter", position: { x: 2.5, y: -0.5 }, direction: 0 },
                ],
            },
        } as never);
        const rec_read = readPaste(
            recycler_bp,
            { research: RESEARCH, answers: {}, setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } },
            1,
        );
        expect(rec_read.build.layout.belt_touches).toContainEqual({ kind: "recycler", entity_number: 4, sink_line: 1 });
        const rec_rates = byBelt(computeBeltTargetRates(rec_read.config, beltRateHintsOf(rec_read.build)));
        expect(rec_rates.get(1)!.lanes).toEqual([null, null]);
        expect(rec_rates.get(1)!.total).toBeNull();
    });

    describe("balance completeness matrix across lane end, role, supply, consumption, and neighbour lines", () => {
        type LaneEndKind = "dead_end" | "infinite" | "unknown";
        type EndOption = LaneEndKind | undefined;
        type RoleKind = "input" | "output" | "buffer" | "unused";
        type ConnOption = "clean" | "missing_hints" | "missing_belt" | "incoming" | "outgoing" | "both" | "unmodeled_entry" | "unmodeled_exit" | "self_loop" | "sibling_entry" | "sibling_exit";

        const baseMachine = (id: number, recipe: string) => ({
            id,
            recipe: itemRef(recipe),
            crafting_speed: 1.25,
            productivity: 0,
        });
        const connOf = (belt_id: number, opt: ConnOption) => {
            if (opt === "missing_hints") return undefined;
            if (opt === "missing_belt") return { drop_landings: [] as const, pre_side_feed_inserters: [] as const, line_connections: [] as const };
            return {
                drop_landings: [] as const,
                pre_side_feed_inserters: [] as const,
                line_connections: [{
                    belt_id,
                    has_incoming_line: opt === "incoming" || opt === "both",
                    has_outgoing_line: opt === "outgoing" || opt === "both",
                    has_outside_incoming_line: false,
                    has_unmodeled_entry: opt === "unmodeled_entry",
                    has_unmodeled_exit: opt === "unmodeled_exit",
                    modeled_entry_units: opt === "sibling_entry" ? 1 : 0,
                    sibling_copy_entry_units: opt === "sibling_entry" ? 1 : 0,
                    modeled_exit_units: opt === "sibling_exit" ? 1 : 0,
                    sibling_copy_exit_units: opt === "sibling_exit" ? 1 : 0,
                    has_self_loop: opt === "self_loop",
                }],
            };
        };

        function buildMatrixConfig(opts: {
            role: RoleKind;
            same_item?: boolean;
            l1_end?: EndOption;
            l2_end?: EndOption;
            l1_supply?: number;
            l2_supply?: number;
            l1_export?: number;
            l2_export?: number;
        }): Config {
            const lane = (ingredient: string | null, end: EndOption, supply?: number, exp?: number) => ({
                ingredient: ingredient === null ? null : itemRef(ingredient),
                stack_size: 1,
                ...(supply !== undefined && { supply_rate: supply }),
                ...(end !== undefined && { lane_end: { kind: end } }),
                ...(exp !== undefined && { consumption_per_second: exp }),
            });
            const is_export = opts.l1_export !== undefined || opts.l2_export !== undefined;
            const beltOf = (id: number, l1: string | null, l2: string | null, use_opts: boolean): Config["belts"][number] => ({
                id,
                type: "turbo-transport-belt",
                ...(use_opts && is_export ? { strategy: "export" as const } : {}),
                lanes: [
                    lane(l1, use_opts ? opts.l1_end : undefined, use_opts ? opts.l1_supply : undefined, use_opts ? opts.l1_export : undefined),
                    lane(l2, use_opts ? opts.l2_end : undefined, use_opts ? opts.l2_supply : undefined, use_opts ? opts.l2_export : undefined),
                ],
            } as Config["belts"][number]);

            if (opts.role === "input") {
                if (opts.same_item) {
                    // B1 carries iron-plate on both lanes -> M1 makes iron-gear-wheel (2 iron-plate/s at 1 gear/s) -> B2
                    return {
                        setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 },
                        machines: [baseMachine(1, "iron-gear-wheel")],
                        belts: [beltOf(1, "iron-plate", "iron-plate", true), beltOf(2, "iron-gear-wheel", null, false)],
                        inserters: [
                            { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } },
                            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 } },
                        ],
                    };
                }
                // B1 carries copper-plate (L1) and iron-gear-wheel (L2) -> M1 makes automation-science-pack (1/s each) -> B2
                return {
                    setpoint: { item: itemRef("automation-science-pack"), items_per_second: 1, copies: 1 },
                    machines: [baseMachine(1, "automation-science-pack")],
                    belts: [beltOf(1, "copper-plate", "iron-gear-wheel", true), beltOf(2, "automation-science-pack", null, false)],
                    inserters: [
                        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } },
                        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 } },
                    ],
                };
            }

            if (opts.role === "output") {
                if (opts.same_item) {
                    // M1 makes iron-gear-wheel (1/s) -> B1 (iron-gear-wheel on both lanes, undecided split -> total 1/s)
                    return {
                        setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 },
                        machines: [baseMachine(1, "iron-gear-wheel")],
                        belts: [beltOf(1, "iron-gear-wheel", "iron-gear-wheel", true), beltOf(2, "iron-plate", null, false)],
                        inserters: [
                            { id: 1, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 1 } },
                            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 } },
                        ],
                    };
                }
                // M1 and M2 make iron-gear-wheel (2/s total) and drop onto B1 L1 and L2 via explicit drop lanes.
                return {
                    setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 2, copies: 1 },
                    machines: [baseMachine(1, "iron-gear-wheel"), baseMachine(2, "iron-gear-wheel")],
                    belts: [beltOf(1, "iron-gear-wheel", "iron-gear-wheel", true), beltOf(2, "iron-plate", null, false)],
                    inserters: [
                        { id: 1, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 1 } },
                        { id: 2, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 2 } },
                        { id: 3, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1, drop: { lane: 1, position: 0 } } },
                        { id: 4, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 1, drop: { lane: 2, position: 1 } } },
                    ],
                };
            }

            if (opts.role === "buffer") {
                if (opts.same_item) {
                    // M1 makes iron-gear-wheel -> B1 (iron-gear-wheel on both lanes, undecided) -> M2 makes automation-science-pack (1/s)
                    return {
                        setpoint: { item: itemRef("automation-science-pack"), items_per_second: 1, copies: 1 },
                        machines: [baseMachine(1, "iron-gear-wheel"), baseMachine(2, "automation-science-pack")],
                        belts: [
                            beltOf(1, "iron-gear-wheel", "iron-gear-wheel", true),
                            beltOf(2, "iron-plate", "copper-plate", false),
                            beltOf(3, "automation-science-pack", null, false),
                        ],
                        inserters: [
                            { id: 1, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 1 }, filters: [itemRef("iron-plate")] },
                            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 } },
                            { id: 3, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 2 } },
                            { id: 4, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 2 }, filters: [itemRef("copper-plate")] },
                            { id: 5, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 3 } },
                        ],
                    };
                }
                // Distinct two-lane buffer on B1: M1 drops copper-cable (6/s) onto L1 for M2, and M2 drops electronic-circuit (2/s) onto L2 for M3.
                return {
                    setpoint: { item: itemRef("fast-inserter"), items_per_second: 1, copies: 1 },
                    machines: [baseMachine(1, "copper-cable"), baseMachine(2, "electronic-circuit"), baseMachine(3, "fast-inserter")],
                    belts: [
                        beltOf(1, "copper-cable", "electronic-circuit", true),
                        beltOf(2, "copper-plate", "iron-plate", false),
                        beltOf(3, "inserter", "fast-inserter", false),
                    ],
                    inserters: [
                        { id: 1, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 1 }, filters: [itemRef("copper-plate")] },
                        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 } },
                        { id: 3, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 2 }, filters: [itemRef("copper-cable")] },
                        { id: 4, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 2 }, filters: [itemRef("iron-plate")] },
                        { id: 5, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 1 } },
                        { id: 6, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 3 }, filters: [itemRef("electronic-circuit")] },
                        { id: 7, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 3 }, filters: [itemRef("iron-plate")] },
                        { id: 8, source: { type: "belt", id: 3 }, sink: { type: "machine", id: 3 }, filters: [itemRef("inserter")] },
                        { id: 9, source: { type: "machine", id: 3 }, sink: { type: "belt", id: 3 }, filters: [itemRef("fast-inserter")] },
                    ],
                };
            }

            // role === "unused": B1 has no inserters touching it (role: null)
            return {
                setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 },
                machines: [baseMachine(1, "iron-gear-wheel")],
                belts: [beltOf(1, "copper-plate", "iron-plate", true), beltOf(2, "iron-plate", "iron-gear-wheel", false)],
                inserters: [
                    { id: 1, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 1 } },
                    { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 } },
                ],
            };
        }

        const cases: {
            label: string;
            role: RoleKind;
            same_item?: boolean;
            l1_end?: EndOption;
            l2_end?: EndOption;
            l1_supply?: number;
            l2_supply?: number;
            l1_export?: number;
            l2_export?: number;
            conn?: ConnOption;
            expected: { lanes: [number | null, number | null]; total: number | null };
        }[] = [
            // --- Role: input (distinct lanes, demand L1=1, L2=1) ---
            { label: "input lanes: default ends -> both dead_end -> [1, 1]", role: "input", expected: { lanes: [1, 1], total: null } },
            { label: "input lanes: both dead_end -> [1, 1]", role: "input", l1_end: "dead_end", l2_end: "dead_end", expected: { lanes: [1, 1], total: null } },
            { label: "input lanes: L1 infinite, L2 dead_end -> [null, 1]", role: "input", l1_end: "infinite", l2_end: "dead_end", expected: { lanes: [null, 1], total: null } },
            { label: "input lanes: L1 dead_end, L2 unknown -> [1, null]", role: "input", l1_end: "dead_end", l2_end: "unknown", expected: { lanes: [1, null], total: null } },
            { label: "input lanes: both infinite -> [null, null]", role: "input", l1_end: "infinite", l2_end: "infinite", expected: { lanes: [null, null], total: null } },
            { label: "input lanes: both unknown -> [null, null]", role: "input", l1_end: "unknown", l2_end: "unknown", expected: { lanes: [null, null], total: null } },
            { label: "input lanes: stated supply + dead_end -> exit complete -> [1, 1]", role: "input", l1_end: "dead_end", l2_end: "dead_end", l1_supply: 10, l2_supply: 10, expected: { lanes: [1, 1], total: null } },
            { label: "input lanes: stated supply + infinite -> neither complete -> [null, null]", role: "input", l1_end: "infinite", l2_end: "infinite", l1_supply: 10, l2_supply: 10, expected: { lanes: [null, null], total: null } },
            { label: "input lanes: export consumption on L1 only -> [null, 1]", role: "input", l1_export: 5, l2_end: "dead_end", expected: { lanes: [null, 1], total: null } },
            { label: "input lanes: outgoing neighbour line -> [null, null]", role: "input", conn: "outgoing", expected: { lanes: [null, null], total: null } },
            { label: "input lanes: incoming neighbour line + dead_end -> exit still complete -> [1, 1]", role: "input", conn: "incoming", expected: { lanes: [1, 1], total: null } },
            { label: "input lanes: in-line input loader (unmodeled exit) -> [null, null]", role: "input", conn: "unmodeled_exit", expected: { lanes: [null, null], total: null } },

            // --- Role: input (same-item total, demand 2/s) ---
            { label: "input total: both dead_end -> total 2", role: "input", same_item: true, l1_end: "dead_end", l2_end: "dead_end", expected: { lanes: [null, null], total: 2 } },
            { label: "input total: L1 dead_end, L2 infinite -> dash", role: "input", same_item: true, l1_end: "dead_end", l2_end: "infinite", expected: { lanes: [null, null], total: null } },
            { label: "input total: L1 dead_end, L2 unknown -> dash", role: "input", same_item: true, l1_end: "dead_end", l2_end: "unknown", expected: { lanes: [null, null], total: null } },
            { label: "input total: both infinite -> dash", role: "input", same_item: true, l1_end: "infinite", l2_end: "infinite", expected: { lanes: [null, null], total: null } },
            { label: "input total: L1 export consumption -> dash", role: "input", same_item: true, l1_export: 5, l2_end: "dead_end", expected: { lanes: [null, null], total: null } },
            { label: "input total: outgoing neighbour line -> dash", role: "input", same_item: true, conn: "outgoing", expected: { lanes: [null, null], total: null } },

            // --- Role: output (distinct lanes, drops L1=1, L2=1) ---
            { label: "output lanes: default infinite ends -> entry complete -> [1, 1]", role: "output", expected: { lanes: [1, 1], total: null } },
            { label: "output lanes: stated supply on L1 only -> [null, 1]", role: "output", l1_supply: 5, expected: { lanes: [null, 1], total: null } },
            { label: "output lanes: incoming neighbour line -> [null, null]", role: "output", conn: "incoming", expected: { lanes: [null, null], total: null } },
            { label: "output lanes: outgoing neighbour line -> entry still complete -> [1, 1]", role: "output", conn: "outgoing", expected: { lanes: [1, 1], total: null } },
            { label: "output lanes: in-line output loader (unmodeled entry) -> [null, null]", role: "output", conn: "unmodeled_entry", expected: { lanes: [null, null], total: null } },
            { label: "output lanes: in-line input loader (unmodeled exit) -> entry still complete -> [1, 1]", role: "output", conn: "unmodeled_exit", expected: { lanes: [1, 1], total: null } },

            // --- Role: output (same-item total, drop 1/s) ---
            { label: "output total: clean entry -> total 1", role: "output", same_item: true, expected: { lanes: [null, null], total: 1 } },
            { label: "output total: stated supply on L2 -> dash", role: "output", same_item: true, l2_supply: 5, expected: { lanes: [null, null], total: null } },
            { label: "output total: incoming neighbour line -> dash", role: "output", same_item: true, conn: "incoming", expected: { lanes: [null, null], total: null } },

            // --- Role: buffer (distinct lanes, L1 copper-cable 6/s, L2 electronic-circuit 2/s) ---
            { label: "buffer lanes: clean dead_end -> both sides complete -> [6, 2]", role: "buffer", expected: { lanes: [6, 2], total: null } },
            { label: "buffer lanes: infinite end -> entry still complete -> [6, 2]", role: "buffer", l1_end: "infinite", l2_end: "unknown", expected: { lanes: [6, 2], total: null } },
            { label: "buffer lanes: stated supply + dead_end -> exit still complete -> [6, 2]", role: "buffer", l1_supply: 10, l2_supply: 10, l1_end: "dead_end", l2_end: "dead_end", expected: { lanes: [6, 2], total: null } },
            { label: "buffer lanes: stated supply + infinite end -> neither side complete -> [null, null]", role: "buffer", l1_supply: 10, l2_supply: 10, l1_end: "infinite", l2_end: "unknown", expected: { lanes: [null, null], total: null } },
            { label: "buffer lanes: incoming + outgoing neighbour lines -> neither complete -> [null, null]", role: "buffer", conn: "both", expected: { lanes: [null, null], total: null } },
            { label: "buffer lanes: incoming line only + dead_end -> exit complete -> [6, 2]", role: "buffer", conn: "incoming", expected: { lanes: [6, 2], total: null } },
            { label: "buffer lanes: outgoing line only + clean entry -> entry complete -> [6, 2]", role: "buffer", conn: "outgoing", expected: { lanes: [6, 2], total: null } },
            { label: "buffer lanes: L1 export consumption (3/s) + clean entry -> entry complete -> [9, 2]", role: "buffer", l1_export: 3, expected: { lanes: [9, 2], total: null } },
            { label: "buffer lanes: L1 export consumption + incoming line -> L1 dash, L2 [2]", role: "buffer", l1_export: 3, conn: "incoming", expected: { lanes: [null, 2], total: null } },

            // --- Role: buffer (same-item total, 1/s) ---
            { label: "buffer total: clean -> total 1", role: "buffer", same_item: true, expected: { lanes: [null, null], total: 1 } },
            { label: "buffer total: L1 supply + L2 infinite -> neither complete -> dash", role: "buffer", same_item: true, l1_supply: 5, l2_end: "infinite", expected: { lanes: [null, null], total: null } },
            { label: "buffer total: both incoming and outgoing lines -> dash", role: "buffer", same_item: true, conn: "both", expected: { lanes: [null, null], total: null } },

            // --- Picture-level boundary omissions & loops ---
            { label: "input lanes: missing hints -> dash", role: "input", conn: "missing_hints", expected: { lanes: [null, null], total: null } },
            { label: "input lanes: belt missing from line_connections -> dash", role: "input", conn: "missing_belt", expected: { lanes: [null, null], total: null } },
            { label: "output lanes: missing hints -> dash", role: "output", conn: "missing_hints", expected: { lanes: [null, null], total: null } },
            { label: "output lanes: self-loop -> dash", role: "output", conn: "self_loop", expected: { lanes: [null, null], total: null } },
            { label: "buffer lanes: self-loop -> dash", role: "buffer", conn: "self_loop", expected: { lanes: [null, null], total: null } },
            { label: "input lanes: sibling copy exit at copies=1 -> dash", role: "input", conn: "sibling_exit", expected: { lanes: [null, null], total: null } },
            { label: "output lanes: sibling copy entry at copies=1 -> dash", role: "output", conn: "sibling_entry", expected: { lanes: [null, null], total: null } },

            // --- Role: null (unused belt) ---
            { label: "unused belt (role null): always dash", role: "unused", expected: { lanes: [null, null], total: null } },
        ];

        it.each(cases)("$label", ({ role, same_item, l1_end, l2_end, l1_supply, l2_supply, l1_export, l2_export, conn, expected }) => {
            const config = buildMatrixConfig({ role, same_item, l1_end, l2_end, l1_supply, l2_supply, l1_export, l2_export });
            const rate = byBelt(computeBeltTargetRates(config, connOf(1, conn ?? "clean"))).get(1)!;
            if (expected.total === null) expect(rate.total).toBeNull();
            else expect(rate.total).toBeCloseTo(expected.total, 9);
            for (const i of [0, 1] as const) {
                if (expected.lanes[i] === null) expect(rate.lanes[i]).toBeNull();
                else expect(rate.lanes[i]).toBeCloseTo(expected.lanes[i]!, 9);
            }
        });

        it("treats outside-supply feeders (infinity chest onto belt) and splitter_feeds as incomplete entry", () => {
            // Buffer lane L2 (iron-gear-wheel) also fed from an infinity chest (outside feeder) with infinite end -> dash;
            // dead_end keeps the take rate 1/s.
            const withFeeder = (l2_end: "infinite" | "dead_end"): Config => ({
                setpoint: { item: itemRef("automation-science-pack"), items_per_second: 1, copies: 1 },
                machines: [baseMachine(1, "iron-gear-wheel"), baseMachine(2, "automation-science-pack")],
                chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: itemRef("iron-gear-wheel"), request_count: 100 }] }],
                belts: [
                    {
                        id: 1,
                        type: "turbo-transport-belt",
                        lanes: [
                            { ingredient: itemRef("copper-plate"), stack_size: 1, lane_end: { kind: "dead_end" } },
                            { ingredient: itemRef("iron-gear-wheel"), stack_size: 1, lane_end: { kind: l2_end } },
                        ],
                    },
                    { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("iron-plate"), stack_size: 1 }, { ingredient: null, stack_size: 1 }] },
                    { id: 3, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("automation-science-pack"), stack_size: 1 }, { ingredient: null, stack_size: 1 }] },
                ],
                inserters: [
                    { id: 1, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 1 } },
                    { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 } },
                    { id: 3, source: { type: "chest", id: 1 }, sink: { type: "belt", id: 1 }, filters: [itemRef("iron-gear-wheel")] },
                    { id: 4, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 2 } },
                    { id: 5, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 3 } },
                ],
            });
            const inf_feeder = byBelt(computeBeltTargetRates(withFeeder("infinite"), connOf(1, "clean"))).get(1)!;
            expect(inf_feeder.lanes[0]).toBeCloseTo(1, 9);
            expect(inf_feeder.lanes[1]).toBeNull();

            const dead_feeder = byBelt(computeBeltTargetRates(withFeeder("dead_end"), connOf(1, "clean"))).get(1)!;
            expect(dead_feeder.lanes[0]).toBeCloseTo(1, 9);
            expect(dead_feeder.lanes[1]).toBeCloseTo(1, 9);

            // Buffer belt with splitter_feeds on a pickup and infinite end -> entry incomplete (splitter_feeds) + exit incomplete (infinite) -> dash.
            const base_buf = buildMatrixConfig({ role: "buffer", l1_end: "infinite", l2_end: "dead_end" });
            const with_sf: Config = {
                ...base_buf,
                inserters: base_buf.inserters.map(ins => ins.id === 3 && ins.source.type === "belt"
                    ? { ...ins, source: { ...ins.source, splitter_feeds: [{ inserter: 2, belt: 2, lane: 1, item: itemRef("copper-cable") }] } }
                    : ins),
            };
            const sf_rate = byBelt(computeBeltTargetRates(with_sf, connOf(1, "clean"))).get(1)!;
            expect(sf_rate.lanes[0]).toBeNull();
            expect(sf_rate.lanes[1]).toBeCloseTo(2, 9);
        });
    });

    it("agrees with drop_lanes on resolved stretches, enforces balance completeness, and conserves belt totals across all 9 examples and both large builds", () => {
        const grenade_answers = JSON.parse(fs.readFileSync(GRENADE_ANSWERS, "utf8")) as ImportInputs & {
            setpoint: { items_per_second: Config["setpoint"]["items_per_second"] };
        };
        const builds: { name: string; read: RealRead }[] = [
            ...NINE_EXAMPLES.map(sample => ({ name: sample, read: readExample(sample) })),
            {
                name: "chemical-science-240-full",
                read: readPaste(
                    fs.readFileSync(CHEM_FULL_BP, "utf8"),
                    { research: RESEARCH, answers: {}, setpoint: { item: itemRef("chemical-science-pack"), copies: 1 } },
                    240,
                ),
            },
            {
                name: "grenade-240-full",
                read: readPaste(
                    fs.readFileSync(GRENADE_FULL_BP, "utf8"),
                    grenade_answers,
                    grenade_answers.setpoint.items_per_second,
                ),
            },
        ];

        for (const { name, read } of builds) {
            const { config, build } = read;
            const hints = beltRateHintsOf(build);
            const landing_by_id = new Map(hints.drop_landings.map(l => [l.inserter_id, l.lane]));
            const rates = byBelt(computeBeltTargetRates(config, hints));
            const baseline = byBelt(computeBeltTargetRates(config, { ...hints, drop_landings: [] }));

            // All 11 reference builds have zero self-loops and zero uncounted arms/drills/recyclers touching any belt.
            const modeled_inserters = new Set(build.layout.inserter_lines.filter(a => !a.held_back).map(a => a.entity_number));
            const modeled_drills = new Set(build.layout.drills.filter(d => d.drill !== null).map(d => d.entity_number));
            const uncounted_touches = (build.layout.belt_touches ?? []).filter(touch =>
                touch.kind === "inserter" ? !modeled_inserters.has(touch.entity_number) || (touch.unknown_lines?.length ?? 0) > 0
                    : touch.kind === "drill" ? !modeled_drills.has(touch.entity_number)
                        : true,
            );
            expect(uncounted_touches, `${name} uncounted belt touches`).toEqual([]);
            expect(hints.line_connections.filter(c => c.has_self_loop), `${name} self-loops`).toEqual([]);

            const registry = createEntityRegistryFromConfig(config);
            const cycle = OutputCyclePlan.forRates(TargetProductionRate.fromConfig(config.setpoint), registry, config);
            const seconds = cycle.total_duration_ticks.divide(60);
            const inserter_rate = new Map<number, number>();
            for (const transfer of cycle.entity_transfer_map.values()) {
                if (!Entity.isInserter(transfer.entity)) continue;
                let total = 0;
                for (const item of transfer.item_transfers) {
                    total += item.transfer_count.multiply(handSizeFor(transfer.entity, item.item_name)).divide(seconds).toDecimal();
                }
                inserter_rate.set(transfer.entity.entity_id.number, total);
            }

            const pieces = build.layout.route_pieces ?? [];
            const pieces_by_line = new Map<number, typeof pieces>();
            const piece_by_number = new Map(pieces.map(piece => [piece.entity_number, piece]));
            for (const piece of pieces) {
                const list = pieces_by_line.get(piece.line);
                if (list === undefined) pieces_by_line.set(piece.line, [piece]);
                else list.push(piece);
            }
            const pre_side_feed = new Set<number>();
            for (const list of pieces_by_line.values()) for (const n of preSideFeedPiecesOf(list)) pre_side_feed.add(n);
            const arm_by_entity = new Map(build.layout.inserter_lines.filter(a => !a.held_back && a.sink_line !== null).map(a => [a.entity_number, a]));
            const line_by_first = new Map(build.layout.lines.map(l => [l.first, l]));
            const expected_drop_on_lane = new Map<string, number>();

            for (const drop of build.layout.drop_lanes) {
                if (drop.line !== 1 && drop.line !== 2) continue;
                const arm = arm_by_entity.get(drop.inserter);
                if (arm === undefined || arm.sink_line === null) continue;
                const piece = piece_by_number.get(drop.piece);
                if (piece === undefined || (piece.kind !== "belt" && piece.kind !== "underground")) continue;
                if (piece.line !== arm.sink_line || pre_side_feed.has(drop.piece)) continue;
                const line = line_by_first.get(arm.sink_line);
                if (line === undefined || line.belt === null || line.lane_lines === null) continue;
                const idx = line.lane_lines.indexOf(drop.line);
                if (idx !== 0 && idx !== 1) continue;
                const expected_lane = (idx + 1) as 1 | 2;
                expect(landing_by_id.get(arm.id), `${name} arm ${arm.id}`).toBe(expected_lane);
                const ins = config.inserters.find((it, i) => (it.id ?? i + 1) === arm.id);
                if (ins?.sink.type === "belt" && ins.sink.id === line.belt) {
                    const rate = inserter_rate.get(arm.id) ?? 0;
                    const mult = config.setpoint.copies > 1 && config.belts.find(b => b.id === line.belt)?.lanes[idx]?.sharing === "per_copy"
                        ? 1 : config.setpoint.copies;
                    const key = `${line.belt}:${idx}`;
                    expected_drop_on_lane.set(key, (expected_drop_on_lane.get(key) ?? 0) + rate * mult);
                }
            }

            for (const [key, dropped] of expected_drop_on_lane) {
                if (!(dropped > 1e-9)) continue;
                const [belt_id, lane_idx] = key.split(":").map(Number);
                const entry = rates.get(belt_id)!;
                if (entry.total === null && entry.lanes[0] === null && entry.lanes[1] === null) continue;
                if (entry.total !== null) {
                    expect(entry.total, `${name} B${belt_id} total >= drop`).toBeGreaterThanOrEqual(dropped - 1e-6);
                } else {
                    expect(entry.lanes[lane_idx], `${name} B${belt_id} lane ${lane_idx + 1}`).not.toBeNull();
                    expect(entry.lanes[lane_idx]!, `${name} B${belt_id} lane ${lane_idx + 1} >= drop`).toBeGreaterThanOrEqual(dropped - 1e-6);
                }
            }

            // For every belt that reports a number or total (not dashed for incomplete balance), lane numbers add up to the belt's total.
            for (const belt of config.belts) {
                const entry = rates.get(belt.id)!;
                const base = baseline.get(belt.id)!;
                if (entry.total === null && entry.lanes[0] === null && entry.lanes[1] === null) continue;
                const sumOf = (r: BeltTargetRate) => r.total !== null ? r.total : (r.lanes[0] ?? 0) + (r.lanes[1] ?? 0);
                expect(sumOf(entry), `${name} B${belt.id} lane sum matches belt total`).toBeCloseTo(sumOf(base), 6);
            }
        }
    });
});
