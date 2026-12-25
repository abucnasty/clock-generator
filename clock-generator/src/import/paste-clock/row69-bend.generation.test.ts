import { readFileSync } from "node:fs";
import path from "node:path";
import * as pako from "pako";
import { expect, it } from "vitest";
import { askCorePart, type PartHand, type PartStep } from "../../../tests/core/core-part";
import { ConfigSchema } from "../../config/schema";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { validateConfig } from "../../crafting/plan/validate-config";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import type { FactorioData } from "../../data/factorio-data-types";
import { itemRef } from "../../data/item-ref";
import { importBlueprint, type ImportInputs } from "../index";

const plate = "iron-plate";
const gears = "iron-gear-wheel";
const turbo = "turbo-transport-belt";

function gearBlueprint() {
    const tile = (entity_number: number, name: string, x: number, y: number, direction = 0, fields = {}) => ({
        entity_number, name, position: { x: x + 0.5, y: y + 0.5 }, direction, ...fields,
    });
    const legendary = { quality: "legendary" };
    const entities = [
        tile(1, turbo, 0, 0, 8), tile(2, turbo, 1, 0, 12), tile(3, turbo, 2, 0, 12),
        tile(4, turbo, 0, 1, 8), tile(5, turbo, 0, 2, 8),
        tile(6, "stack-inserter", -1, 0, 4, legendary),
        tile(7, "assembling-machine-3", -3, 0, 0, { ...legendary, recipe: gears }),
        tile(8, "stack-inserter", -5, 0, 4, legendary),
        tile(9, "steel-chest", -6, 0),
        tile(10, "stack-inserter", 2, 1, 8, legendary),
        tile(11, "infinity-chest", 2, 2, 0, {
            infinity_settings: { filters: [{ index: 1, name: plate, count: 100, mode: "at-least" }] },
        }),
    ];
    return "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: {
        item: "blueprint", version: 562949954076673, entities,
    } }))).toString("base64");
}

it("checks and clocks a pasted bend feeding an iron gear assembler", () => {
    const data = JSON.parse(readFileSync(path.resolve(__dirname, "../../../resources/data-filtered.json"), "utf8")) as FactorioData;
    const research = JSON.parse(readFileSync(path.resolve(__dirname, "../fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
    const build = importBlueprint(gearBlueprint(), { research, answers: {}, setpoint: { item: itemRef(gears), copies: 1 } }, data);
    if (build.kind !== "build") throw new Error(`Expected the gear build, got ${build.problem}`);
    const id = build.entities.find(entity => entity.entity_number === 6)?.row?.id;
    const config = ConfigSchema.parse({
        setpoint: { item: itemRef(gears), items_per_second: 4, copies: 1 },
        machines: build.machines, belts: build.belts, inserters: build.inserters, chests: build.chests,
    });
    const config_text = JSON.stringify(config);
    const reopened = ConfigSchema.parse(JSON.parse(config_text));
    expect(() => validateConfig(reopened, { logger: quiet })).not.toThrow();
    const arm = reopened.inserters.find(arm => arm.id === id);
    expect(arm?.source).toMatchObject({ pickup_layout: "bend-left-open-side", pickup_lane_lines: [1, 2] });
    expect(arm?.sink.type).toBe("machine");

    const clock = generateClockForConfig(reopened, { logger: quiet, verify_as_built: true });
    expect(clock.stability_check.actual_output_items).toBeGreaterThan(0);
    expect(clock.clock_windows[`inserter:${id}`]).toEqual(expect.arrayContaining([expect.objectContaining({
        start: expect.any(Number), end: expect.any(Number),
    })]));

    const cycle = clock.simulation_duration.ticks;
    const controlled = ConfigSchema.parse({ ...reopened, inserters: reopened.inserters.map(arm => {
        const ranges = clock.clock_windows[`inserter:${arm.id}`];
        const enable_control = ranges ? { mode: "CLOCKED", ranges, window_cycle_ticks: cycle } : { mode: "ALWAYS" };
        return { ...arm, overrides: { enable_control } };
    }) });
    const steps: PartStep[] = Array.from({ length: Math.min(cycle * 2, 1200) }, () => ({ tick: {} }));
    steps.push({ hand: { inserter: `inserter:${id}` } });
    const { answers } = askCorePart(controlled, steps, { configured_controls: true });
    const hand = answers.at(-1) as PartHand;
    expect(hand.dropped).toBeGreaterThan(0);
});
