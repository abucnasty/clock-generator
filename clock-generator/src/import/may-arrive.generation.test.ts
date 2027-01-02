/**
 * Two furnaces exchanging plates through unfiltered inserters make no automatic recipe guess;
 * stating both recipes restores the exact clock as before. So does an answer for a belt that two ores may come to.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pasteConfigOf, summaryOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { ConfigSchema } from "../config/schema";
import { generateClockAlternatives } from "../crafting/alternatives/alternatives";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const VERSION = 562954248388608;
const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

const EAST = { direction: 12, quality: "legendary" };
const WEST = { direction: 4, quality: "legendary" };
const SOUTH = { direction: 0, quality: "legendary" };
type RawEntity = Record<string, unknown>;
const at = (entity_number: number, name: string, x: number, y: number, extra: RawEntity = {}): RawEntity =>
    ({ entity_number, name, position: { x, y }, ...extra });
const infChest = (entity_number: number, x: number, y: number, items: string[], remove_unfiltered_items = false): RawEntity =>
    at(entity_number, "infinity-chest", x, y, {
        infinity_settings: {
            remove_unfiltered_items,
            filters: items.map((name, i) => ({ index: i + 1, name, quality: "normal", count: 100, mode: "at-least" })),
        },
    });

function mutualStatedBuild(kind: "iron-copper" | "iron-iron"): RawEntity[] {
    const base = [
        infChest(1, 0.5, 1.5, ["iron-ore"]),
        at(2, "stack-inserter", 1.5, 1.5, EAST),
        at(20, "electric-furnace", 3.5, 1.5, { recipe: "iron-plate" }),
        at(4, "stack-inserter", 5.5, 0.5, EAST),
        at(14, "stack-inserter", 5.5, 2.5, WEST),
        at(30, "electric-furnace", 7.5, 1.5, { recipe: kind === "iron-copper" ? "copper-plate" : "iron-plate" }),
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

describe("mutual furnaces with stated recipes keep their clock", () => {
    it.each([
        ["iron-copper", "electronic-circuit", 0.2, {
            id: "backward_scheduling",
            verdict: "stable",
            rate: 0.2,
            window_cycle_ticks: 9600,
            wake_ups: 1.125,
            clock_sha256: "16dbdceb528db1f79fcfe5a44e718d1d8388a692402786148df44185facb4e62",
        }],
        ["iron-iron", "iron-gear-wheel", 0.5, {
            id: "backward_scheduling_2",
            verdict: "stable",
            rate: 0.5,
            window_cycle_ticks: 1920,
            wake_ups: 0,
            clock_sha256: "bdc50e0382789fbbee93968588d05cd3e9528f5dacc07fd124d9bd09e843a9bb",
        }],
    ] as const)("%s generates the exact base clock when both furnace recipes are stated", (kind, item, items_per_second, expected) => {
        const text = encodeBlueprintFileBrowser({
            blueprint: { item: "blueprint", version: VERSION, entities: mutualStatedBuild(kind) } as unknown as FactorioBlueprint,
        });
        const setpoint = { item: itemRef(item), items_per_second, copies: 1 };
        const build = importBlueprint(text, { research: RESEARCH, answers: {}, setpoint }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        const config = ConfigSchema.parse(pasteConfigOf(build, setpoint));
        expect(summaryOf(generateClockAlternatives(config, { logger: quiet }))).toMatchObject(expected);
    });
});

describe("a belt that two ores may come to, with an answer", () => {
    it("keeps its clock, whatever the numbers of the inserters", () => {
        const answers = { "lane-item:50:1": itemRef("iron-ore"), "lane-item:50:2": itemRef("iron-ore") };
        const setpoint = { item: itemRef("iron-plate"), items_per_second: 0.5, copies: 1 };
        for (const [iron_in, copper_in, chest_out] of [[12, 14, 16], [16, 14, 12], [14, 12, 16]]) {
            const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: VERSION, entities: [
                infChest(1, 1.5, 1.5, ["iron-ore"]),
                at(iron_in, "stack-inserter", 2.5, 1.5, EAST),
                infChest(2, 3.5, -0.5, ["copper-ore"]),
                at(copper_in, "stack-inserter", 3.5, 0.5, SOUTH),
                at(3, "steel-chest", 3.5, 1.5),
                at(chest_out, "stack-inserter", 4.5, 1.5, EAST),
                at(50, "transport-belt", 5.5, 1.5, { direction: 4 }),
                at(51, "transport-belt", 6.5, 1.5, { direction: 4 }),
                at(60, "stack-inserter", 6.5, 2.5, SOUTH),
                at(61, "electric-furnace", 6.5, 4.5),
                at(62, "stack-inserter", 6.5, 6.5, SOUTH),
                infChest(63, 6.5, 7.5, [], true),
            ] } as unknown as FactorioBlueprint });
            const build = importBlueprint(text, { research: RESEARCH, answers, setpoint }, DATA);
            if (build.kind !== "build") throw new Error(build.problem);
            const config = ConfigSchema.parse(pasteConfigOf(build, setpoint));
            expect(summaryOf(generateClockAlternatives(config, { logger: quiet })), `chest inserter ${chest_out}`).toMatchObject({
                id: "takt_batches_observed",
                verdict: "stable",
                rate: 0.5,
                window_cycle_ticks: 11520,
                wake_ups: 0,
                clock_sha256: "c7b192e1c3b5bfff436ee578c47edb2229690956c225f848e3f6ef0df2ea81fc",
            });
        }
    });
});
