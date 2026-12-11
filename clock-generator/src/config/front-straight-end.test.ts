import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { validateConfig } from "../crafting/plan/validate-config";
import { ConfigSchema, type Config } from "./schema";

const sample = () => JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json"), "utf8"));

test.each([1, 2])("a manual front pickup at a straight end round-trips with lane %i preferred", near_lane => {
    const input = sample();
    input.inserters[0].source.near_lane = near_lane;
    const parsed = ConfigSchema.parse(input);
    const source = parsed.inserters[0].source;
    expect(source).toMatchObject(input.inserters[0].source);
    expect(ConfigSchema.parse(JSON.parse(JSON.stringify(parsed))).inserters[0].source).toEqual(source);
});

test.each([
    ["moving", "A front pickup from an under-fed belt lane is unsupported."],
    ["drained", "A front pickup from a drained belt lane is unsupported."],
])("Check refuses %s supply at a physical dead end", (supply, message) => {
    const input = sample();
    input.inserters[0].source.front_end_supply = supply;
    expect(() => validateConfig(input as Config)).toThrow(`Inserter 1, Belt 1. ${message}`);
});

test.each([
    ["downstream end", (c: ReturnType<typeof sample>) => { c.belts[0].lanes[1].lane_end.kind = "infinite"; }, "Both lanes must declare a dead end."],
    ["missing supply", c => { delete c.inserters[0].source.front_end_supply; }, "Choose kept-fed supply for this front pickup."],
    ["missing lane", c => { delete c.inserters[0].source.near_lane; }, "Choose lane 1 or 2 for a front pickup at a straight belt end."],
    ["invalid lane", c => { c.inserters[0].source.near_lane = 3; }, "Choose lane 1 or 2 for a front pickup at a straight belt end."],
    ["belt tier", c => { c.belts[0].type = "express-transport-belt"; }, "This front pickup requires a turbo belt."],
    ["belt stack", c => { c.belts[0].lanes[1].stack_size = 2; }, "This front pickup requires stacks of four on both belt lanes."],
    ["inserter kind", c => { c.inserters[0].prototype = "bulk-inserter"; }, "This front pickup requires a legendary stack inserter."],
    ["quality", c => { c.inserters[0].quality = "normal"; }, "This front pickup requires a legendary stack inserter."],
    ["hand size", c => { c.inserters[0].stack_size = 8; }, "This front pickup requires a hand of 16."],
] satisfies [string, (c: ReturnType<typeof sample>) => void, string][])("Check refuses a contradictory %s", (_case, change, message) => {
    const input = sample();
    change(input);
    expect(() => validateConfig(input)).toThrow(`Inserter 1, Belt 1. ${message}`);
});
