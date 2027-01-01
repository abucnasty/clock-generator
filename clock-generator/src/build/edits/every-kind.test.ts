// One build with an entity of every kind: what is stated for each and cleared again, and a long chain of edits, each against a fresh paste
import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import { at, arm, belts, blueprintOf, DATA, encode, expectOneNumber, importOf, inCaseTerms, inPasteNumbers, settle, takenOf, withoutLabels } from "../../../tests/import/layout-builds";
import { GEAR, GEARS, outputAt, ROCKET, STORES } from "../../../tests/import/made-builds";
import { readJson, storedJson } from "../../../tests/import/stored-builds";
import type { KindName } from "../../entities/record/kinds";
import type { LayoutBuildRead } from "../../layout-build/read";
import { editDataOf } from "../../stored-build/edit-data";
import { typesIn } from "../../stored-build/read";
import { readBuild, type StoredBuild } from "../build";
import { setBeltAdditions, setEntityAdditions } from "./additions";
import { copyEntities, moveEntities, removeEntities, turnEntities } from "./entities";
import { setModules } from "./modules";
import { withReadRecords } from "./of-read";
import type { LayoutEdit } from "./records";
import { setValues } from "./values";

const EDIT_DATA = editDataOf(DATA);
const MOLTEN = { name: "molten-iron", mode: "at-least", percentage: 1 };
const ALL = [
    ...GEARS, at(45, "turbo-splitter", 3.5, 5, { direction: 4 }), ...belts(46, 2, 4.5, 4.5), arm(48, 5.5, 5.5), at(49, "steel-chest", 5.5, 6.5),
    ...ROCKET, ...STORES, ...outputAt(60, 100),
    ...belts(61, 2, -0.5, 9.5), at(60, "turbo-loader", 2, 9.5, { direction: 4, type: "input" }), at(63, "steel-chest", 3.5, 9.5), arm(64, -0.5, 8.5), at(65, "assembling-machine-3", -0.5, 6.5, { recipe: "iron-gear-wheel" }),
    at(80, "foundry", 0.5, 20.5, { recipe: "casting-iron" }), at(81, "infinity-pipe", -0.5, 23.5, { infinity_settings: MOLTEN }), at(90, "medium-electric-pole", 5.5, 1.5),
];
const text = encode(blueprintOf(ALL)), settled = settle(text, { setpoint: { item: GEAR, copies: 1 } });
const START = storedJson(text, settled.inputs, settled.build) as unknown as StoredBuild;
/** Read from the text that the build is saved as */
const read = (build: StoredBuild): LayoutBuildRead => readJson(JSON.parse(JSON.stringify(build)));
function edited(build: StoredBuild, edit: LayoutEdit): StoredBuild {
    const outcome = edit(build, EDIT_DATA);
    if (outcome.kind === "refused") throw new Error(outcome.reason);
    return outcome.build;
}

/** The parts of a record that only the user states, and the number of its row */
const STATED = ["overrides", "fuel", "ore", "front_end_supply", "contents", "remove_cargo", "output_end", "flow_direction", "lanes", "number"];

/** The build is what a fresh paste of its blueprint gives: as saved, once it has the same statements, and in its rows, before it has any */
function expectAsPasted(build: StoredBuild): LayoutBuildRead {
    const { blueprint } = inCaseTerms(build), text = encode(blueprint), pasted = importOf(text, { setpoint: { item: GEAR, copies: 1 } });
    const fresh = storedJson(text, { ...settled.inputs, answers: {} }, pasted) as unknown as StoredBuild;
    const pick = (record: object, stated: boolean) => Object.fromEntries(Object.entries(record).filter(([key]) => STATED.includes(key) === stated));
    const restated = { ...fresh, entities: fresh.entities.map((record, index) => ({ ...pick(record, false), ...pick(build.entities[index], true) })) } as StoredBuild;
    expect(restated).toEqual(build);
    const json: unknown = JSON.parse(JSON.stringify(build));
    expect(readBuild(json, typesIn(DATA))).toStrictEqual({ kind: "build", build });
    const bare = read({ ...build, entities: build.entities.map(record => pick(record, false)) } as StoredBuild);
    expect(withoutLabels(inPasteNumbers(bare.build, pasted).taken)).toEqual(withoutLabels(takenOf(pasted)));
    const now = read(build);
    expectOneNumber(now);
    return now;
}

type Rows = LayoutBuildRead["build"];
/** The row of the entity that stands there */
const rowAt = (list: "machines" | "chests", x: number, y: number) => (rows: Rows) => rows[list].find(({ position }) => position?.x === x && position.y === y) as Record<string, unknown> | undefined;
const ORE = [{ slot: 1, item: { name: "calcite", quality: "normal" as const }, count: 5 }];

interface Case {
    at: number; state: LayoutEdit; clear: LayoutEdit;
    /** The value in the rows that the engine calculates with, without the statement and with it */
    value: (rows: Rows, tiles: LayoutBuildRead["belt_tiles"]) => unknown; calculated: unknown; stated: unknown;
}
/** Stacks of 2 on a lane of the belt that the piece is of, in place of the 4 that research gives */
const stackOn = (at: number): Case => ({
    at, state: setBeltAdditions(at, { lane_1: { stack_size: 2 } }), clear: setBeltAdditions(at, { lane_1: undefined }),
    value: ({ belts: rows }, tiles) => rows.find(({ id }) => id === tiles.find(({ entity_number }) => entity_number === at)?.belt)?.lanes[0].stack_size, calculated: 4, stated: 2,
});
/** What the user states for an entity of each kind. A kind for which nothing can be stated has a setting of its blueprint here. */
const CASE_OF: Readonly<Record<KindName, Case>> = {
    // an assembling machine 3 crafts at 1.25, and each kind of rocket part and steel has 300% from research
    machine: { at: 1, state: setEntityAdditions([1], { crafting_speed: 5 }), clear: setEntityAdditions([1], { crafting_speed: undefined }), value: rows => rowAt("machines", 1.5, 1.5)(rows)?.crafting_speed, calculated: 1.25, stated: 5 },
    "rocket-silo": { at: 26, state: setEntityAdditions([26], { productivity: 40 }), clear: setEntityAdditions([26], { productivity: undefined }), value: rows => rowAt("chests", 27.5, 6.5)(rows)?.productivity, calculated: 300, stated: 40 },
    drill: { at: 20, state: setEntityAdditions([20], { productivity: 0 }), clear: setEntityAdditions([20], { productivity: undefined }), value: ({ drills }) => drills[0].productivity, calculated: 20, stated: 0 },
    inserter: { at: 12, state: setValues([12], { override_stack_size: 3 }), clear: setValues([12], { override_stack_size: undefined }), value: ({ inserters }) => inserters[0].stack_size, calculated: 16, stated: 3 },
    vehicle: { at: 24, state: setEntityAdditions([24], { contents: ORE }), clear: setEntityAdditions([24], { contents: undefined }), value: rows => rowAt("chests", 20.5, 6)(rows)?.contents, calculated: undefined, stated: ORE },
    belt: stackOn(31), "underground-belt": stackOn(106), loader: stackOn(60),
    // the filter sends the gears to the other side, so none come to the belt of inserter 48
    splitter: { at: 45, state: setValues([45], { filter: { name: "iron-plate", quality: "normal", comparator: "=" }, output_priority: "left" }), clear: setValues([45], { filter: undefined, output_priority: undefined }),
        value: ({ inserters }) => inserters.some(({ source }) => source.type === "belt" && source.splitter_feeds !== undefined), calculated: true, stated: false },
    // a speed module 3 gives 50%, a beacon passes on 1.5 of it, and the productivity module 3 takes 15%: 1.25 x 1.6 x (1 + 0.75 - 0.15)
    beacon: { at: 77, state: setModules([77], [null]), clear: setModules([77], [{ name: "speed-module-3", quality: "normal" }]), value: rows => rowAt("machines", 41.5, 1.5)(rows)?.crafting_speed, calculated: 3.2, stated: 1.7 },
    chest: { at: 76, state: setValues([76], { bar: 9 }), clear: setValues([76], { bar: 5 }), value: rows => rowAt("chests", 41.5, 4.5)(rows)?.storage_size, calculated: 5, stated: 9 },
    fluid: { at: 81, state: setValues([81], { infinity_settings: { ...MOLTEN, percentage: 0.5 } }), clear: setValues([81], { infinity_settings: MOLTEN }), value: ({ fluid_topology }) => JSON.stringify(fluid_topology).includes('"percentage":0.5'), calculated: false, stated: true },
    // the import calculates nothing with a pole
    other: { at: 90, state: setValues([90], { quality: "rare" }), clear: setValues([90], { quality: undefined }), value: ({ entities }) => entities.find(({ entity_number }) => entity_number === 90)?.row, calculated: undefined, stated: undefined },
};
const CASES = Object.entries(CASE_OF).map(([kind, one]) => ({ ...one, kind }));

it("has an entity of every kind", () => {
    expect(new Set(START.entities.map(({ kind }) => kind))).toEqual(new Set(Object.keys(CASE_OF)));
    expect(read(START).status).toBe("ready");
});

it.each(CASES)("calculates with what is stated for the kind $kind, and without it once it is cleared", ({ kind, at, state, clear, value, calculated, stated }) => {
    expect(START.entities.find(({ entity_number }) => entity_number === at)?.kind).toBe(kind);
    const before = read(START), changed = edited(START, state);
    expect(value(before.build, before.belt_tiles)).toEqual(calculated);
    const after = expectAsPasted(changed);
    expect(value(after.build, after.belt_tiles)).toEqual(stated);
    const cleared = edited(changed, clear);
    expect(cleared).toStrictEqual(START);
    expect(expectAsPasted(cleared)).toStrictEqual(before);
});

/** Rolls of a die, the same ones for a seed */
function rollsOf(seed: number): (sides: number) => number {
    let state = seed;
    return sides => (state = (state * 48271) % 2147483647) % sides;
}

it.each([774, 1968])("is what a fresh paste gives after each of 26 edits, two for each kind, from seed %i", seed => {
    const roll = rollsOf(seed);
    let build = START;
    for (let done = 0, tries = 0; done < 26; tries++) {
        if (tries > 300) throw new Error(`only ${done} edits`);
        const { state, clear, kind } = CASES[done % CASES.length], some = build.entities.filter(record => record.kind === kind);
        const numbers = [some[roll(some.length)].entity_number];
        const edit = [
            // the last one of its kind stays
            state, clear, some.length > 1 ? removeEntities(numbers) : clear, turnEntities(numbers, 1 + roll(3)), moveEntities(numbers, { by: { x: roll(3) - 1, y: roll(3) - 1 }, quarter_turns: 0 }),
            copyEntities(numbers, { by: { x: 100 + 30 * done, y: 2 * roll(9) }, quarter_turns: roll(4) }),
        ][roll(6)];
        const outcome = edit(build, EDIT_DATA);
        if (outcome.kind === "refused" || isDeepStrictEqual(outcome.build, build)) continue;
        // each read gives the numbers that the next build keeps
        build = withReadRecords(outcome.build, expectAsPasted(outcome.build));
        done++;
    }
});
