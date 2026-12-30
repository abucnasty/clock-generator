import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pickupLaneEnds } from "./pickup-capture";
import { ConfigSchema } from "./schema";

const config = () => JSON.parse(readFileSync("resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json", "utf8"));

const refusals: [string, string, unknown, RegExp][] = [
    ["electric drill", "drills.configs.0.type", "electric-mining-drill", /electric-mining-drill.*big-mining-drill/],
    ["burner drill", "drills.configs.0.type", "burner-mining-drill", /burner-mining-drill.*big-mining-drill/],
    ["unknown drill", "drills.configs.0.type", "other-drill", /big-mining-drill/],
    ["mined item", "drills.configs.0.mined_item_name", { name: "iron-ore", quality: "normal" }, /stone/],
    ["speed bonus", "drills.configs.0.speed_bonus", 5, /zero|0/],
    ["productivity", "drills.configs.0.productivity", 10, /zero|0/],
    ["missing drill position", "drills.configs.0.position", undefined, /position/],
    ["offset drill position", "drills.configs.0.position", { x: 1.5, y: 0.5 }, /tile|position/],
    ["missing drill direction", "drills.configs.0.direction", undefined, /north/],
    ["drill direction", "drills.configs.0.direction", 4, /north/],
    ["belt tier", "belts.0.type", "express-transport-belt", /turbo/],
    ["missing belt direction", "belts.0.flow_direction", undefined, /east/],
    ["belt direction", "belts.0.flow_direction", 8, /east/],
    ["missing belt", "drills.configs.0.target.id", 2, /belt/],
    ["missing drop", "drills.configs.0.target.drop", undefined, /object|drop/],
    ["drop kind", "drills.configs.0.target.drop.kind", "front-straight", /side-straight/],
    ["drop lane", "drills.configs.0.target.drop.lane", 1, /2|right/],
    ["drop tile", "drills.configs.0.target.drop.tile", 7, /tile|2/],
    ["missing terminal boundary", "drills.configs.0.target.drop.front_end_position", undefined, /6|boundary/],
    ["invalid terminal boundary", "drills.configs.0.target.drop.front_end_position", 7, /6|boundary/],
    ["left ingredient", "belts.0.lanes.0.ingredient", { name: "stone", quality: "normal" }, /empty/],
    ["right ingredient", "belts.0.lanes.1.ingredient", { name: "iron-ore", quality: "normal" }, /stone/],
    ["stack size", "belts.0.lanes.1.stack_size", 1, /four|4/],
    ["open lane end", "belts.0.lanes.1.lane_end", { kind: "infinite" }, /dead.end/],
    ["open left lane end", "belts.0.lanes.0.lane_end", { kind: "infinite" }, /dead.end/],
    ["unknown lane end", "belts.0.lanes.1.lane_end", { kind: "unknown" }, /dead.end/],
    ["stated stone supply", "belts.0.lanes.1.supply_rate", 10, /supply_rate/],
    ["underground", "belts.0.lanes.1.underground_entrances", [-2], /underground/],
    ["front pickup", "inserters.0.source.pickup_layout", "front-straight-end", /side-straight/],
    ["bent pickup", "inserters.0.source.pickup_layout", "bend-right-upstream", /side-straight/],
    ["short pickup", "inserters.0.source.pickup_length", 0.5, /1|one/],
    ["far pickup", "inserters.0.source.near_lane", 1, /2|right/],
    ["offset pickup", "inserters.0.position", { x: 3.5, y: -1.5 }, /position|tile/],
    ["pickup direction", "inserters.0.direction", 8, /north/],
    ["copies", "setpoint.copies", 2, /1|one/],
    ["drill override", "drills.configs.0.overrides", { enable_control: { mode: "AUTO" } }, /Always on/],
    ["second drill", "drills.configs.1.target", { type: "belt", id: 1, drop: { kind: "side-straight", lane: 2, tile: 2, front_end_position: 6 } }, /one drill|second drill/],
    ["inserter feed", "inserters.1.sink", { type: "belt", id: 1 }, /drill|stone lane/],
    ["recycler", "machines.0.result_target.type", "belt", /recycler.*belt/i],
];

describe("the drill-fed belt configuration", () => {
    it("keeps the side drop and leaves outside supply unset", () => {
        const input = config();
        const actual = ConfigSchema.parse(input);
        expect(actual.drills?.configs[0].target).toEqual(input.drills.configs[0].target);
        expect(actual.belts[0].lanes[1]).toMatchObject({ingredient: { name: "stone", quality: "normal" }});
        expect(actual.belts[0].lanes[1]?.supply_rate).toBeUndefined();
    });

    it.each([
        ["left", [0]],
        ["right", [1]],
        ["both", [0, 1]],
    ])("accepts an omitted lane end on the %s lane as a dead end, as stated", (_name, lanes) => {
        const input = config();
        for (const lane of lanes) delete input.belts[0].lanes[lane].lane_end;
        const actual = ConfigSchema.safeParse(input);
        expect(actual.error?.issues).toBeUndefined();
        expect(actual.success).toBe(true);
        expect(pickupLaneEnds(actual.data!.belts[0].lanes)).toEqual(["dead_end", "dead_end"]);
    });

    it("accepts the capture of a pickup that the import supports", () => {
        const input = config();
        input.inserters[0].source.pickup_capture = { status: "supported", model: "belt", model_version: 2, entity_type: "transport-belt", entity_name: "turbo-transport-belt" };
        expect(ConfigSchema.safeParse(input).error?.issues).toBeUndefined();
    });

    it.each(["unsupported", "unclassified"])("refuses a pickup that the capture gives as %s", (status) => {
        const input = config();
        input.inserters[0].source.pickup_capture = { status, reason: "inline" };
        expect(ConfigSchema.safeParse(input).error?.issues).toContainEqual(
            expect.objectContaining({ path: ["inserters", 0, "source", "pickup_layout"], message: expect.stringMatching(/side-straight/) }));
    });

    it("refuses a consumed drill lane without a stated end", () => {
        const input = config();
        input.belts[0].strategy = "export";
        delete input.belts[0].lanes[1].lane_end;
        input.belts[0].lanes[1].consumption_per_second = 1;
        const actual = ConfigSchema.safeParse(input);
        expect(actual.success).toBe(false);
        expect(actual.error?.issues).toContainEqual(expect.objectContaining({ path: ["belts", 0, "lanes", 1, "lane_end"], message: expect.stringMatching(/dead.end/) }));
    });

    it.each(refusals)("refuses %s by field", (name, field, value, message) => {
        const input = config();
        if (name === "second drill") input.drills.configs.push({ ...input.drills.configs[0], id: 2 });
        if (name === "recycler") {
            input.machines[0].prototype = "recycler";
            input.machines[0].result_target = { id: 1 };
        }
        const path = field.split(".").map(it => /^\d+$/.test(it) ? Number(it) : it);
        const target = path.slice(0, -1).reduce((object, member) => object[member], input);
        target[path.at(-1)!] = value;
        const actual = ConfigSchema.safeParse(input);
        expect(actual.success).toBe(false);
        expect(actual.error?.issues).toContainEqual(expect.objectContaining({ path, message: expect.stringMatching(message) }));
    });
});
