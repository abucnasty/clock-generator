import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { pasteConfigOf } from "../../../tests/import/paste-clock/paste-clock-helpers";
import { ConfigSchema } from "../../config/schema";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { validateConfig } from "../../crafting/plan/validate-config";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { clockInsights } from "../../crafting/explain/insights";
import type { FactorioData } from "../../data/factorio-data-types";
import { itemRef } from "../../data/item-ref";
import { importBlueprint, type ImportInputs } from "../index";

const data: FactorioData = JSON.parse(readFileSync(resolve(__dirname, "../../../resources/data-filtered.json"), "utf8"));
const research: ImportInputs["research"] = JSON.parse(readFileSync(resolve(__dirname, "../fixtures/parts/all-research.json"), "utf8"));
const setpoint = { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 };
const unchecked_splitter = /The simulator does not move items through the splitter: it fills the belts after it from outside/;
const at = (name: string, x: number, y: number, direction = 0, extra = {}) => ({ name, position: { x, y }, direction, ...extra });
const belt = (x: number, y: number, direction: number) => at("turbo-transport-belt", x, y, direction);
const arm = (x: number, y: number, direction: number) => at("stack-inserter", x, y, direction, { quality: "legendary" });
const ore = (x: number, y: number) => at("infinity-chest", x, y, 0, {
    infinity_settings: { filters: [{ index: 1, name: "iron-ore", count: 100, mode: "at-least" }] },
});
const furnace = (x: number, y: number) => at("electric-furnace", x, y, 0, { recipe: "iron-plate" });

function configOf({ disconnected = false, splitter_settings = {} }: {
    disconnected?: boolean;
    splitter_settings?: { input_priority?: string; output_priority?: string; filter?: { name: string } };
} = {}) {
    // The east-facing splitter's left and the west-facing splitter's right feed the northbound belt.
    // The other pair feed the southbound belt. Each consumer can take the same item from both supplies.
    const entities = [
        ore(-4.5, -2.5), arm(-3.5, -2.5, 12), furnace(-1.5, -2.5), arm(-1.5, -0.5, 0),
        belt(-1.5, 0.5, 4), belt(-0.5, 0.5, 4),
        ore(15.5, 4.5), arm(14.5, 4.5, 4), furnace(12.5, 4.5), arm(12.5, 2.5, 8),
        ...[12.5, 11.5, 10.5, 9.5, 8.5, 7.5].map(x => belt(x, 1.5, 12)),
        at("turbo-splitter", 0.5, 1, 4, splitter_settings),
        ...(!disconnected ? [at("turbo-splitter", 6.5, 1, 12)] : []),
        ...[0.5, 1.5].flatMap(y => [belt(1.5, y, 4), belt(2.5, y, 4), belt(4.5, y, 12), belt(5.5, y, 12)]),
        ...[0.5, -0.5, -1.5, -2.5, -3.5].map(y => belt(3.5, y, 0)),
        ...[1.5, 2.5, 3.5, 4.5, 5.5].map(y => belt(3.5, y, 8)),
        ...[-2.5, 4.5].flatMap(y => [
            arm(4.5, y, 12), at("assembling-machine-3", 6.5, y, 0, { recipe: setpoint.item.name }),
            arm(8.5, y, 12), at("infinity-chest", 9.5, y, 0, { infinity_settings: { remove_unfiltered_items: true } }),
        ]),
    ].map((entity, index) => ({ ...entity, entity_number: index + 1 }));
    const text = "0" + deflateSync(JSON.stringify({ blueprint: { entities } })).toString("base64");
    const build = importBlueprint(text, { research, answers: {}, setpoint }, data);
    if (build.kind !== "build") throw new Error(build.problem);
    expect(build.questions).toEqual([]);
    return ConfigSchema.parse(pasteConfigOf(build, setpoint));
}

it.each([
    ["Build Check", (config: ReturnType<typeof configOf>) => {
        const check = validateConfig(config, { logger: quiet });
        expect(check.splitter_route_note).toMatch(unchecked_splitter);
        return check.transfer_plan;
    }],
    ["clock generation", (config: ReturnType<typeof configOf>) => {
        const clock = generateClockForConfig(config, { logger: quiet });
        expect(clock.splitter_route_note).toMatch(unchecked_splitter);
        expect(clockInsights(clock, clock.stability_check.holds, config.machines)).toContainEqual(expect.objectContaining({
            id: "splitter-route-unchecked",
            what: expect.stringMatching(unchecked_splitter),
        }));
        return clock.serializable_transfer_plan;
    }],
] as const)("%s plans the upstream fillers without combining the belts", (_, plan) => {
    const config = configOf();
    const producers = config.inserters.filter(inserter => inserter.sink.type === "belt");
    const takers = config.inserters.filter(inserter => inserter.source.type === "belt");
    expect(producers).toHaveLength(2);
    expect(takers).toHaveLength(2);
    expect(new Set([...producers.map(arm => arm.sink.id), ...takers.map(arm => arm.source.id)]).size).toBe(4);
    const planned = plan(config);
    for (const taker of takers) {
        if (taker.source.type !== "belt") throw new Error("Expected a belt pickup");
        expect(new Set(taker.source.splitter_feeds?.map(feed => feed.inserter))).toEqual(new Set(producers.map(arm => arm.id)));
    }
    for (const producer of producers) {
        expect(planned.entities).toContainEqual(expect.objectContaining({
            entity_number: producer.id,
            item_transfers: [{ item_name: itemRef("iron-plate"), numerator: 2, denominator: 1 }],
        }));
    }
});

it("refuses a same-item feeder disconnected from the takers", () => {
    const config = configOf({ disconnected: true });
    expect(() => validateConfig(config, { logger: quiet })).toThrow(/puts iron-plate onto belt .*nothing in the configuration takes it off/);
    expect(() => generateClockForConfig(config, { logger: quiet })).toThrow(/puts .* onto belt.*nothing in the configuration takes it off/);
});

it.each([
    ["input priority", { input_priority: "left" }],
    ["output priority", { output_priority: "right" }],
    ["a filter", { filter: { name: "copper-plate" } }],
] as const)("refuses a feeder whose splitter has %s", (_, splitter_settings) => {
    const config = configOf({ splitter_settings });
    expect(() => validateConfig(config, { logger: quiet })).toThrow(/puts iron-plate onto belt 1,/);
    expect(() => generateClockForConfig(config, { logger: quiet })).toThrow(/puts .* onto belt:?\s*1,.*nothing in the configuration takes it off/);
});
