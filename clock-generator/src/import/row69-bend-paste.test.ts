import { readFileSync } from "node:fs";
import path from "node:path";
import * as pako from "pako";
import { expect, it } from "vitest";
import { coreMissing, openCoreForTests } from "../../tests/core/core-backend";
import { askCorePart } from "../../tests/core/core-part";
import { pasteRefusals } from "../config/paste-refusals";
import { ConfigSchema } from "../config/schema";
import { sharedLaneLayoutOf } from "../crafting/shared-lanes/shared-lane-layout";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportInputs } from "./index";

const data = JSON.parse(readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const research = JSON.parse(readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

/** What the bend's way out holds, on the two tiles after it */
const EXITS: Record<"straight" | "nothing" | "splitter" | "bend" | "underground" | "loader", (belt: string) => [number, string, number, number, number, object?][]> = {
    straight: (belt: string) => [[4, belt, 0, 1, 8], [5, belt, 0, 2, 8]],
    nothing: () => [],
    splitter: () => [[4, "turbo-splitter", 0.5, 1, 8]],
    bend: (belt: string) => [[4, belt, 0, 1, 4], [5, belt, 1, 1, 4]],
    underground: () => [[4, "turbo-underground-belt", 0, 1, 8, { type: "input" }], [5, "turbo-underground-belt", 0, 4, 8, { type: "output" }]],
    loader: () => [[4, "turbo-loader", 0, 1.5, 8, { type: "input" }]],
};

function paste(quarters: number, lanes: readonly (1 | 2)[], belt = "turbo-transport-belt",
    { turn = "left", side = "open", mirror = false, second_feed = false, fed_loader = false, exit = "straight", quality = "legendary", prototype = "stack-inserter" }:
        { turn?: "left" | "right"; side?: "open" | "north" | "terminal"; mirror?: boolean; second_feed?: boolean; fed_loader?: boolean; exit?: keyof typeof EXITS; quality?: string; prototype?: string } = {}) {
    const at = (entity_number: number, name: string, x: number, y: number, direction = 0, fields = {}) => {
        if (turn === "right") {
            x = -x;
            direction = (16 - direction) % 16;
        }
        for (let quarter = 0; quarter < quarters; quarter++) [x, y] = [-y, x];
        return { entity_number, name, position: { x: x + 0.5, y: y + 0.5 }, direction: (direction + 4 * quarters) % 16, ...fields };
    };
    const plates = { infinity_settings: { filters: [{ index: 1, name: "iron-plate", count: 100, mode: "at-least" }] } };
    const supply = (lane: 1 | 2) => {
        // Reflecting the feeder swaps its physical line on the belt.
        const first_line = turn === "right" ? 2 : 1;
        const side = lane === first_line ? -1 : 1;
        return [
            at(10 + lane, "infinity-chest", 2, 2 * side, 0, plates),
            at(20 + lane, "stack-inserter", 2, side, side === -1 ? 0 : 8, { quality: "legendary" }),
        ];
    };
    const pickup = side === "open" ? { x: -1, y: 0, dx: -1, dy: 0, direction: 4 }
        : side === "north" ? { x: 0, y: -1, dx: 0, dy: -1, direction: 8 }
        : { x: 0, y: 1, dx: 0, dy: 1, direction: 0 };
    // the long-handed inserter takes and drops two tiles away
    const reach = prototype === "long-handed-inserter" ? 2 : 1;
    const entities = [
        at(1, belt, 0, 0, 8),
        at(2, belt, 1, 0, 12),
        at(3, belt, 2, 0, 12),
        ...(side !== "terminal" ? EXITS[exit](belt).map(tile => at(...tile)) : []),
        ...(second_feed ? [at(30, belt, 0, -1, 8)] : []),
        ...(fed_loader ? [at(31, "infinity-chest", 2, 2, 0, plates), at(32, "stack-inserter", 1, 2, 4, { quality: "legendary" })] : []),
        at(6, prototype, reach * pickup.x, reach * pickup.y, pickup.direction, { quality, mirror,
            ...(fed_loader && { use_filters: true, filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=" }] }) }),
        at(7, "steel-chest", reach * (pickup.x + pickup.dx), reach * (pickup.y + pickup.dy)),
        at(8, "steel-chest", 3, 0),
        ...lanes.flatMap(supply),
    ];
    const blueprint = { item: "blueprint", version: 562949954076673, entities };
    const encoded = "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint }))).toString("base64");
    const build = importBlueprint(encoded, { research, answers: {} }, data);
    if (build.kind !== "build") throw new Error(`Expected imported rows, got ${build.problem}`);
    const row = build.entities.find(entity => entity.entity_number === 6)?.row;
    const arm = build.inserters.find(inserter => inserter.id === row?.id);
    return { build, arm };
}

it.each([0, 1, 2, 3])("captures the recorded left open-side bend at rotation %i", quarters => {
    const { build, arm } = paste(quarters, [1, 2]);
    expect(arm?.source).toMatchObject({
        pickup_layout: "bend-left-open-side",
        pickup_length: 1,
        pickup_lane_lines: [1, 2],
        near_lane: 1,
        pickup_capture: { status: "supported", model: "belt", model_version: 4, entity_type: "transport-belt" },
    });
    expect(build.notes).not.toContainEqual(expect.objectContaining({ code: "pickup:bend", entity_number: 6 }));
});

it("puts the item of the recorded physical line 2 on config lane 2, beside an empty lane 1", () => {
    const { build, arm } = paste(0, [2]);
    expect(arm?.source).toMatchObject({ pickup_layout: "bend-left-open-side", pickup_lane_lines: [1, 2], near_lane: 1 });
    expect(build.belts.find(belt => belt.id === arm?.source.id)?.lanes.map(lane => lane.ingredient)).toEqual([null, { name: "iron-plate", quality: "normal" }]);
});

it("plans config lane 2 with the physical outer arc and checks its supply minimum", () => {
    const { build, arm } = paste(0, [2]);
    const belt = build.belts.find(belt => belt.id === arm?.source.id);
    if (!belt || !arm) throw new Error("Expected the pasted belt and arm");
    const minimum = 295 / 512;
    const configWithSupply = (supply_tiles: number) => ConfigSchema.safeParse({
        setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 4, copies: 1 },
        machines: [],
        belts: [{ ...belt, lanes: [belt.lanes[0], { ...belt.lanes[1], supply_tiles }] }],
        inserters: [arm],
        chests: build.chests,
    });
    const result = configWithSupply(minimum);
    expect(result).toMatchObject({ success: true });
    if (!result.success) return;
    const { rows } = sharedLaneLayoutOf(result.data, [{ belt_id: belt.id, lane: 2, flow: { x: 0, y: 1 }, shared: false }]);
    expect(rows).toMatchObject([{ lane: 2, takers: [{
        inserter_id: `inserter:${arm.id}`, edge_tiles: 295 / 256, length_tiles: 295 / 256,
    }] }]);
    expect(configWithSupply(minimum - 1 / 256)).toMatchObject({ success: false });
});

it("retains the named bend capture for an unrecorded belt tier", () => {
    const { build, arm } = paste(0, [2], "express-transport-belt");
    expect(arm?.source).toMatchObject({ pickup_capture: { status: "unsupported", reason: "bend" } });
    expect(build.notes).toContainEqual(expect.objectContaining({ code: "pickup:bend", entity_number: 6 }));
});

it.each([
    { turn: "left", side: "north", mirror: false, layout: "bend-left-upstream" },
    { turn: "left", side: "terminal", mirror: true, layout: "bend-left-terminal" },
    { turn: "right", side: "open", mirror: false, layout: "bend-right-open-side" },
    { turn: "right", side: "terminal", mirror: true, layout: "bend-right-terminal" },
    { turn: "right", side: "north", mirror: true, layout: "bend-right-upstream" },
] as const)("captures $turn $side with mirror $mirror", ({ turn, side, mirror, layout }) => {
    const { arm } = paste(0, [1, 2], undefined, { turn, side, mirror });
    expect(arm?.source).toMatchObject({ pickup_layout: layout, pickup_lane_lines: [1, 2],
        pickup_capture: { status: "supported", model_version: 4 } });
});

it.each([[[1, 2]], [[1]], [[2]]] as const)("captures the right upstream bend with items on physical lines %j, and says when the inserter is mirrored", lanes => {
    for (const mirror of [false, true]) {
        const { build, arm } = paste(0, lanes, undefined, { turn: "right", side: "north", mirror });
        if (arm?.source.type !== "belt") throw new Error("Expected a pasted belt pickup");
        const plates = (line: 1 | 2) => (lanes as readonly number[]).includes(line) ? { name: "iron-plate", quality: "normal" } : null;
        expect(build.belts.find(belt => belt.id === arm.source.id)?.lanes.map(lane => lane.ingredient)).toEqual([plates(1), plates(2)]);
        expect(arm.source).toMatchObject({ pickup_layout: "bend-right-upstream", pickup_lane_lines: [1, 2], near_lane: 1 });
        expect(arm.source.pickup_capture).toEqual({ status: "supported", model: "belt", model_version: 4,
            entity_type: "transport-belt", entity_name: "turbo-transport-belt", ...(mirror && { mirrored: true }) });
        expect(build.notes).not.toContainEqual(expect.objectContaining({ code: "pickup:bend", entity_number: 6 }));
        expect(pasteRefusals(build)).toEqual([]);
    }
});

it.each(["straight", "nothing", "splitter", "bend", "underground"] as const)("captures the right upstream bend before %s for the unmirrored legendary stack inserter", exit => {
    const { build, arm } = paste(0, [1, 2], undefined, { turn: "right", side: "north", exit });
    expect(arm?.source).toMatchObject({ pickup_layout: "bend-right-upstream", pickup_lane_lines: [1, 2], near_lane: 1,
        pickup_capture: { status: "supported", model_version: 4 } });
    expect(pasteRefusals(build)).toEqual([]);
    for (const other of [{ mirror: true }, { quality: "epic" }, { side: "open" }, { turn: "left" }] as const) {
        const { arm } = paste(0, [1, 2], undefined, { turn: "right", side: "north", exit, ...other });
        expect(arm?.source, JSON.stringify(other)).toMatchObject({ pickup_capture: exit === "straight" ? { status: "supported" } : { status: "unsupported", reason: "bend" } });
    }
});

it("captures the right upstream bend of a belt whose lanes are not known for the unmirrored legendary stack inserter only", () => {
    const options = { turn: "right", side: "north", exit: "loader", fed_loader: true } as const;
    const { build, arm } = paste(0, [], undefined, options);
    expect(build.notes).toContainEqual(expect.objectContaining({ code: "ids:splitter-or-loader-lane" }));
    expect(arm?.source).toMatchObject({ pickup_layout: "bend-right-upstream", pickup_lane_lines: [1, 2], near_lane: 1,
        pickup_capture: { status: "supported", model_version: 4 } });
    expect(paste(0, [], undefined, { ...options, mirror: true }).arm?.source).toMatchObject({ pickup_capture: { status: "unsupported", reason: "bend" } });
});

const OTHERS = [["inserter", "legendary"], ["long-handed-inserter", "rare"], ["fast-inserter", "normal"], ["bulk-inserter", "epic"], ["stack-inserter", "normal"]] as const;
const BENDS = (["right", "left"] as const).flatMap(turn => ([["north", "upstream"], ["open", "open-side"], ["terminal", "terminal"]] as const)
    .flatMap(([side, name]) => [false, true].map(mirror => ({ turn, side, mirror, layout: `bend-${turn}-${name}` }))));

it.each(OTHERS.flatMap(([prototype, quality]) => BENDS.map(bend => ({ prototype, quality, ...bend }))))(
    "captures the $quality $prototype at $layout with its physical lines, mirrored $mirror", ({ layout, ...options }) => {
        for (const [quarters, lanes] of [[0, [1, 2]], [1, [1]], [2, [2]], [3, [1, 2]]] as const) {
            const { build, arm } = paste(quarters, lanes, undefined, options);
            expect(arm).toMatchObject({ prototype: options.prototype, quality: options.quality, source: {
                pickup_layout: layout, pickup_length: 1, pickup_lane_lines: [1, 2], near_lane: 1,
                pickup_capture: { status: "supported", model: "belt", model_version: 4, entity_type: "transport-belt" },
            } });
            const plates = (line: 1 | 2) => (lanes as readonly number[]).includes(line) ? { name: "iron-plate", quality: "normal" } : null;
            expect(build.belts.find(belt => belt.id === arm?.source.id)?.lanes.map(lane => lane.ingredient)).toEqual([plates(1), plates(2)]);
            expect(build.notes).not.toContainEqual(expect.objectContaining({ code: "pickup:bend", entity_number: 6 }));
        }
    });

it("keeps the refusal of the bend capture for another inserter on a slower belt", () => {
    for (const [prototype, quality] of OTHERS) {
        const { build, arm } = paste(0, [1, 2], "express-transport-belt", { prototype, quality });
        expect(arm?.source).toMatchObject({ pickup_capture: { status: "unsupported", reason: "bend" } });
        expect(build.notes).toContainEqual(expect.objectContaining({ code: "pickup:bend", entity_number: 6 }));
    }
});

it("refuses the pickup as side-loaded after a second feed straightens the bend", () => {
    const { arm } = paste(0, [1, 2], undefined, { second_feed: true });
    expect(arm?.source).toMatchObject({ pickup_layout: "side-straight", pickup_capture: { status: "unsupported", reason: "side-loaded" } });
});

it.skipIf(coreMissing() !== undefined)("takes the witnessed moving line-2 stack from the exact pasted rows", () => {
    const { build, arm } = paste(0, [2]);
    const belt = build.belts.find(belt => belt.id === arm?.source.id);
    const chest = build.chests.find(chest => chest.id === arm?.sink.id);
    if (!belt || !arm || !chest) throw new Error("Expected the pasted belt, arm and chest");
    const config = ConfigSchema.parse({
        setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 4, copies: 1 },
        machines: [], belts: [belt], inserters: [arm], chests: [chest],
    });
    const inserter = `inserter:${arm.id}`;
    const core = openCoreForTests();
    try {
        core.watch();
        // Full-03, left-west-u/moving-lane2, Factorio. The stack enters the bend at 263/256 tile.
        const { build, answers } = askCorePart(config, [
            { seed_fed: { inserter, lane: 1, stacks: [[263, 4]], dead_end: false } },
            { probe_tick: { tick: 1, inserters: false } },
            { line: { inserter, lane: 1 } },
            { pickup: { inserter, tick: 1 } },
            { line: { inserter, lane: 1 } },
        ]);
        // the empty physical line 1 is listed too, at its inner arc
        expect(build.inserters.find(arm => arm.id === inserter)?.belt_pickup?.lengths).toEqual([106, 295]);
        expect(answers.slice(2)).toEqual([[[231, 4]], { item: { name: "iron-plate", quality: "normal" }, quantity: 4 }, []]);
    } finally {
        core.close();
    }
});
