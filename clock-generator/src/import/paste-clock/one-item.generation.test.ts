import { expect, it } from "vitest";
import { pastedOneItem, TAKER } from "../../../tests/import/paste-clock/one-item";
import { ConfigSchema } from "../../config/schema";
import { insertersScopeProblem } from "../../config/inserter-scope";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { itemRef } from "../../data/item-ref";

type Paste = Parameters<typeof pastedOneItem>[0];

/** The clock of the pasted build with the rate, checked as it is built: it holds and gives every gear of the rate */
function expectClock(paste: Paste, items_per_second: number) {
    const build = pastedOneItem(paste);
    const id = build.entities.find(entity => entity.entity_number === TAKER)?.row?.id;
    const config = ConfigSchema.parse({
        setpoint: { item: itemRef("iron-gear-wheel"), items_per_second, copies: 1 },
        machines: build.machines, belts: build.belts, inserters: build.inserters, chests: build.chests,
    });
    expect(insertersScopeProblem(config)).toBeNull();
    const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
    expect(clock.stability_check).toMatchObject({ holds: true, as_built: { holds: true } });
    expect(clock.stability_check.actual_output_items).toBe(items_per_second * clock.simulation_duration.seconds);
    expect(clock.clock_windows[`inserter:${id}`]?.length).toBeGreaterThan(0);
}

// The last number is the output hand: 12 gears take more plates than the hands of the other kinds bring for one cycle,
// at a bend as beside a straight belt
it.each([
    ["inserter", "legendary", "bend-left-terminal", "both", false, 8], ["inserter", "normal", "bend-right-open-side", "both", true, 6],
    ["long-handed-inserter", "legendary", "bend-right-upstream", "both", false, 8], ["long-handed-inserter", "rare", "bend-left-open-side", "far", true, 8],
    ["fast-inserter", "legendary", "bend-left-upstream", "near", false, 6], ["fast-inserter", "epic", "bend-right-terminal", "both", true, 6],
    ["bulk-inserter", "legendary", "bend-right-open-side", "both", false, 12], ["bulk-inserter", "normal", "bend-right-upstream", "near", true, 12],
    ["stack-inserter", "rare", "bend-left-terminal", "far", false, 8], ["stack-inserter", "normal", "bend-right-upstream", "both", false, 8],
    ["stack-inserter", "legendary", "bend-left-open-side", "both", true, 8],
] as const)("clocks a pasted %s of quality %s that takes plates at %s, %s", (prototype, quality, place, lanes, mirrored, output_hand) => {
    expectClock({ prototype, quality, place, lanes, mirrored, output_hand }, 1);
});

it.each([
    ["legendary", "entrance", "near"], ["legendary", "entrance", "far"], ["legendary", "exit", "near"], ["legendary", "exit", "far"],
    ["rare", "straight", "near"], ["rare", "straight", "far"], ["rare", "entrance", "both"], ["rare", "exit", "both"],
    ["rare", "front-entrance", "both"], ["rare", "front-exit", "both", true], ["rare", "over-hood-exit", "far", true],
] as const)("clocks a pasted %s bulk inserter that takes plates: %s, %s", (quality, place, lanes, mirrored?: true) => {
    expectClock({ prototype: "bulk-inserter", quality, place, lanes, mirrored }, 2);
});
