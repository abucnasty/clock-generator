import { Entity } from "../entities";
import {expect, test} from "vitest";
import {ConfigSchema} from "./schema";
import {withEveryLaneEnd} from "../entities/traits/lane-ends";
import {BELT_PICKUP_LAYOUTS, isBendPickup, pickupLengthForLayout} from "../common/belt-pickup-layout";
import {createEntityRegistryFromConfig} from "../crafting/sequence/config-registry";
import { isDeadEnd } from "../entities/traits/lane-facts";

function config(source: object) {
    return {
        setpoint: {item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1},
        machines: [{id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0}],
        inserters: [{id: 1, source: {type: "belt", id: 1, ...source}, sink: {type: "machine", id: 1}}],
        belts: [{id: 1, type: "turbo-transport-belt", lanes: [{ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: {kind: "infinite"}}, {ingredient: null, stack_size: 4}]}],
    };
}

for (const layout of BELT_PICKUP_LAYOUTS.filter(layout => layout !== "front-straight-end")) test(`explicit ${layout} layout supplies reach independently of supply motion`, () => {
    for (const backed of layout.endsWith("-terminal") ? [true] : [false, true]) {
        const parsed = withEveryLaneEnd(ConfigSchema.parse(config({pickup_layout: layout, near_lane: 1, ...(isBendPickup(layout) && {pickup_lane_lines: [1, 2]})})), backed ? "dead_end" : "infinite");
        expect(parsed.inserters[0].source).toMatchObject({pickup_layout: layout, pickup_length: pickupLengthForLayout(layout)});
        const input = createEntityRegistryFromConfig(parsed).getAll().filter(Entity.isInserter)[0];
        expect(input.pickup_layout).toBe(layout);
        expect(input.pickup_length).toBe(pickupLengthForLayout(layout));
        expect(input.belt_lane_facts!.every(isDeadEnd)).toBe(backed);
    }
});

test("manual half-tile geometry needs a layout choice, including direct engine inputs", () => {
    expect(() => ConfigSchema.parse(config({pickup_length: 0.5}))).toThrow("Choose the underground pickup layout");
    const parsed = ConfigSchema.parse(config({pickup_layout: "side-entrance"}));
    const source = parsed.inserters[0].source;
    if (source.type !== "belt") throw Error("Expected belt");
    delete source.pickup_layout;
    expect(() => createEntityRegistryFromConfig(parsed)).toThrow("Choose the underground pickup layout");
    expect(ConfigSchema.safeParse(config({pickup_layout: "side-entrance", pickup_length: 1})).success).toBe(false);
    expect(ConfigSchema.safeParse(config({pickup_layout: "unknown"})).success).toBe(false);
});

test("older positive underground captures require recapture", () => {
    expect(() => ConfigSchema.parse(config({pickup_length: 0.5, near_lane: 1, pickup_capture: {
        status: "supported", model: "belt", model_version: 1, entity_type: "underground-belt",
    }}))).toThrow("Paste the blueprint of the build again");
});

test("capture model 2 needs explicit layout and consistent geometry", () => {
    const capture = {status: "supported", model: "belt", model_version: 2, entity_type: "underground-belt"};
    expect(ConfigSchema.safeParse(config({pickup_length: 0.5, near_lane: 1, pickup_capture: capture})).success).toBe(false);
    const parsed = ConfigSchema.parse(config({pickup_layout: "front-entrance", near_lane: 1, pickup_capture: capture}));
    expect(parsed.inserters[0].source).toMatchObject({pickup_layout: "front-entrance", pickup_length: 0.5, pickup_capture: capture});
    expect(() => createEntityRegistryFromConfig(parsed)).not.toThrow();
});


test("a bend capture requires its layout, its physical lines and its own capture version", () => {
    const capture = {status: "supported", model: "belt", model_version: 4, entity_type: "transport-belt"};
    const source = {pickup_layout: "bend-right-upstream", pickup_lane_lines: [1, 2], near_lane: 1, pickup_capture: capture};
    expect(() => createEntityRegistryFromConfig(ConfigSchema.parse(config(source)))).not.toThrow();
    expect(ConfigSchema.safeParse(config({...source, near_lane: 2})).success).toBe(false);
    expect(ConfigSchema.safeParse(config({...source, pickup_capture: {...capture, model_version: 2}})).success).toBe(false);
    expect(ConfigSchema.safeParse(config({...source, pickup_layout: "side-straight"})).success).toBe(false);
    expect(ConfigSchema.safeParse(config({...source, pickup_capture: {...capture, entity_type: "underground-belt"}})).success).toBe(false);
});


test("a manual right-bend layout refuses belt tiers outside its measured timing", () => {
    const parsed = ConfigSchema.parse(config({pickup_layout: "bend-right-upstream", pickup_lane_lines: [1, 2], near_lane: 1}));
    parsed.belts[0].type = "express-transport-belt";
    expect(() => createEntityRegistryFromConfig(parsed)).toThrow("This bend pickup requires a turbo belt.");
});

const left_open = {
    pickup_layout: "bend-left-open-side",
    pickup_lane_lines: [2, 1],
    near_lane: 2,
    pickup_capture: { status: "supported", model: "belt", model_version: 4, entity_type: "transport-belt" },
};

test("a saved left open-side bend keeps physical line 2 as config lane 1", () => {
    const saved: unknown = config(left_open);
    const result = ConfigSchema.safeParse(saved);
    expect(result).toMatchObject({ success: true });
    if (!result.success) return;
    expect(result.data.inserters[0].source).toMatchObject(left_open);
    const arm = createEntityRegistryFromConfig(result.data).getAll().find(Entity.isInserter);
    expect(arm).toMatchObject({ pickup_layout: left_open.pickup_layout, pickup_lane_lines: [2, 1], near_lane: 2 });
});

test.each([[1, 1], [2], [3], []])("rejects malformed bend line mapping %j", (...lines) => {
    expect(ConfigSchema.safeParse(config({ ...left_open, pickup_lane_lines: lines })).success).toBe(false);
});

test("a terminal bend needs a lane that ends at the pickup", () => {
    const parsed = ConfigSchema.parse(config({ pickup_layout: "bend-left-terminal", pickup_lane_lines: [1, 2], near_lane: 1 }));
    expect(() => createEntityRegistryFromConfig(parsed)).toThrow("A terminal bend needs a dead end on each pickup lane.");
});
