import fs from "fs";
import path from "path";
import * as pako from "pako";
import {describe, expect, test} from "vitest";
import type {OutputLines, OutputLinesGraph} from "../../../../src/config/output-lines";
import type {FactorioData} from "../../../../src/data/factorio-data-types";
import {importBlueprint, type ImportInputs} from "../../../../src/import";
import {loadRecording} from "./recording";

/**
 * The drop spots onto a belt curve and in line onto a straight belt, through the import: a small blueprint for each, imported as
 * src/import/output-walk.test.ts does, and its line and spot set against the recordings. A recorded spot is the first landing of the
 * first hand on an empty lane (`hands[0].drops[0]`, its place from the lane's downstream end) plus a step. A recording can turn the other way
 * than the blueprint: only the lane, inner or outer, counts.
 */
const STEP = 32;
const DATA = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../../resources/data-filtered.json"), "utf8")) as FactorioData;
const IRON: ImportInputs = {
    research: {profile: "Belt stacks of 4", template: "no-research",
        bonuses: {mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 3, recipes: {}}},
    answers: {}, setpoint: {item: {name: "iron-plate", quality: "normal"}},
};
const pack = (json: unknown): string => "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify(json)))).toString("base64");

type Entity = Record<string, unknown> & {name: string; position: {x: number; y: number}};
const belt = (x: number, y: number, direction: number): Entity => ({name: "turbo-transport-belt", position: {x, y}, direction});
const chest = (x: number, y: number): Entity => ({name: "infinity-chest", position: {x, y},
    infinity_settings: {remove_unfiltered_items: false, filters: [{index: 1, name: "iron-plate", count: 50, mode: "exactly"}]}});
/** An inserter that takes from the side `direction` names and drops the other way */
const inserter = (name: string, x: number, y: number, direction: number): Entity => ({name, position: {x, y}, direction});
/**
 * The main belt to the east along y 0.5, into a loader and a chest that removes every item. The line with the drop ends at (1.5, 1.5),
 * going north, and side-loads onto it
 */
const MAIN: Entity[] = [
    belt(0.5, 0.5, 4), belt(1.5, 0.5, 4), belt(2.5, 0.5, 4),
    {name: "turbo-loader", position: {x: 4, y: 0.5}, direction: 4, type: "input"},
    {name: "infinity-chest", position: {x: 5.5, y: 0.5}, infinity_settings: {remove_unfiltered_items: true}},
];

/** The line and spot of the one drop of a blueprint, with the length of that line */
function imported(label: string, entities: Entity[]): {length: number; spot: number} {
    const blueprint = {blueprint: {item: "blueprint", label, version: 562954250027018,
        entities: [...MAIN, ...entities].map((entity, index) => ({...entity, entity_number: index + 1}))}};
    const outcome = importBlueprint(pack(blueprint), IRON, DATA);
    if (outcome.kind !== "build") throw new Error(`no build: ${JSON.stringify(outcome)}`);
    const section = (outcome as unknown as {output_lines?: OutputLines | null}).output_lines as OutputLinesGraph | null | undefined;
    expect(section?.fallbacks ?? [], label).toEqual([]);
    const drops = (section as OutputLinesGraph).drops;
    expect(drops, label).toHaveLength(1);
    return {length: (section as OutputLinesGraph).lines.find(line => line.id === drops[0].line)!.length, spot: drops[0].spot};
}

/** The length of the drop line and the spot from its downstream end of a scenario, from its recording */
function recorded(run: string, scenario: string): {length?: number; spot: number} {
    const kept = loadRecording(run).scenarios[scenario];
    const [, , , position] = kept.hands[0].drops[0];
    return {...(kept.lane !== undefined && {length: kept.lane.length}), spot: position + STEP};
}

// a left curve: fed from the west, it turns north; a right curve: fed from the east
const LEFT_CURVE = [belt(0.5, 1.5, 4), belt(1.5, 1.5, 0)];
const RIGHT_CURVE = [belt(2.5, 1.5, 12), belt(1.5, 1.5, 0)];
/**
 * The outer lane is reached by a long-handed inserter over the curve's feeder, which lays single items. The line comes in from beyond the
 * blueprint, where a feeder may be missing, so the import keeps the lane at stacks of 4: the curve at (1.5, 2.5), its feeder a curve too
 */
const LEFT_CURVE_FED_FROM_OUTSIDE = [belt(0.5, 3.5, 0), belt(0.5, 2.5, 4), belt(1.5, 2.5, 0), belt(1.5, 1.5, 0)];
const RIGHT_CURVE_FED_FROM_OUTSIDE = [belt(2.5, 3.5, 0), belt(2.5, 2.5, 12), belt(1.5, 2.5, 0), belt(1.5, 1.5, 0)];

describe("a drop onto a belt curve, imported, lands where the game's does", () => {
    const INNER = recorded("bends-turbo", "bend-right-beside-empty-late");
    const OUTER = recorded("lanes-turbo", "bend-right-over-empty-late");

    test("the recordings: the inner lane is 106 long with the spot at 53, the outer lane 295 with the spot at 147", () => {
        expect([INNER, OUTER]).toEqual([{length: 106, spot: 53}, {length: 295, spot: 147}]);
    });

    test.each([
        ["a left curve, from the side away from its feeder: its inner lane", [...LEFT_CURVE, inserter("stack-inserter", 2.5, 1.5, 4), chest(3.5, 1.5)], "inner"],
        ["a left curve, a long-handed inserter over its feeder: its outer lane",
            [...LEFT_CURVE_FED_FROM_OUTSIDE, inserter("long-handed-inserter", -0.5, 2.5, 12), chest(-2.5, 2.5)], "outer"],
        ["a right curve, from the side away from its feeder: its inner lane", [...RIGHT_CURVE, inserter("stack-inserter", 0.5, 1.5, 12), chest(-0.5, 1.5)], "inner"],
        ["a right curve, a long-handed inserter over its feeder: its outer lane",
            [...RIGHT_CURVE_FED_FROM_OUTSIDE, inserter("long-handed-inserter", 3.5, 2.5, 4), chest(5.5, 2.5)], "outer"],
    ] as const)("%s", (label, entities, lane) => {
        expect(imported(label, [...entities])).toEqual(lane === "inner" ? INNER : OUTER);
    });
});

describe("a drop in line onto a straight belt, imported, lands where the game's does", () => {
    test("from upstream: the spot at 77 of the tile's 256", () => {
        const game = recorded("stack-4", "back-east-legendary-stack-empty");
        expect(game).toEqual({spot: 77});
        const pasted = imported("in line from upstream", [belt(1.5, 2.5, 0), belt(1.5, 1.5, 0), inserter("stack-inserter", 1.5, 3.5, 8), chest(1.5, 4.5)]);
        expect(pasted).toEqual({length: 256, spot: game.spot});
    });

    test("from downstream, a long-handed inserter over the curve after the drop tile: the spot at 179 of the tile's 256", () => {
        const game = recorded("stack-4", "front-east-legendary-stack-empty");
        expect(game).toEqual({spot: 179});
        const pasted = imported("in line from downstream", [belt(0.5, 2.5, 4), belt(1.5, 2.5, 0), belt(1.5, 1.5, 0),
            inserter("long-handed-inserter", 2.5, 2.5, 4), chest(4.5, 2.5)]);
        expect(pasted).toEqual({length: 256, spot: game.spot});
    });
});
