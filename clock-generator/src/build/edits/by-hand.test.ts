// A build made from an empty grid with the edits, as a user makes it, is the same build as its blueprint pasted.
import { expect, it } from "vitest";
import { EDITS, type LayoutEdit } from "../../../tests/import/edited-builds";
import { arm, at, blueprintOf, buildOf, DATA, encode, importOf, inPasteNumbers, saved, takenOf, withoutLabels, type RawEntity, readStored, type CaseBuild } from "../../../tests/import/layout-builds";
import type { ImportInputs } from "../../import";
import type { LayoutBuildRead } from "../../layout-build/read";
import { editDataOf } from "../../stored-build/edit-data";
const unusedOf = (read: { stated: readonly { entity_number: number; field: string; state: string; lane?: 1 | 2 }[] }) => read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size").map(e => ({ entity_number: e.entity_number, field: e.field, ...("lane" in e && e.lane !== undefined && { lane: e.lane }) }));

const EDIT_DATA = editDataOf(DATA);
const GEAR = { name: "iron-gear-wheel", quality: "normal" as const };
const IRON = { name: "iron-plate", quality: "normal" as const };
const SETPOINT = { item: GEAR, items_per_second: 4, copies: 1 };
const BELT = "turbo-transport-belt";

/** Plates come from the north, turn east, go under two tiles and through a splitter past a machine, whose gears go into a chest */
const PASTED: RawEntity[] = [
    at(1, "assembling-machine-3", 1.5, 1.5, { recipe: GEAR.name }), arm(2, 1.5, -0.5), arm(3, 1.5, 3.5), at(4, "steel-chest", 1.5, 4.5),
    at(5, BELT, -5.5, -3.5, { direction: 8 }), at(6, BELT, -5.5, -2.5, { direction: 8 }), at(7, BELT, -5.5, -1.5, { direction: 4 }), at(8, BELT, -4.5, -1.5, { direction: 4 }),
    at(9, "turbo-underground-belt", -3.5, -1.5, { direction: 4, type: "input" }), at(10, "turbo-underground-belt", -0.5, -1.5, { direction: 4, type: "output" }),
    at(11, "turbo-splitter", 0.5, -2, { direction: 4 }),
    at(12, BELT, 1.5, -1.5, { direction: 4 }), at(13, BELT, 2.5, -1.5, { direction: 4 }), at(14, BELT, 1.5, -2.5, { direction: 4 }),
];
const MACHINE_AT = { x: 1.5, y: 1.5 }, LAST_BELT_AT = { x: 2.5, y: -1.5 };

const entitiesOf = ({ blueprint }: CaseBuild) => blueprint.entities as RawEntity[];
const numberAt = (build: CaseBuild, { x, y }: { x: number; y: number }): number =>
    entitiesOf(build).find(({ position }) => (position as { x: number }).x === x && (position as { y: number }).y === y)!.entity_number;
const { drawBelt, placeEntities, setBeltAdditions, setEntityAdditions, setValues } = EDITS;

const place = (...numbers: number[]): LayoutEdit => placeEntities(PASTED.filter(({ entity_number }) => numbers.includes(entity_number)).map(({ entity_number: _number, recipe: _recipe, ...entity }) => entity as never));
const setRecipe: LayoutEdit = build => setValues([numberAt(build, MACHINE_AT)], { recipe: GEAR.name })(build, EDIT_DATA);
const setSpeed: LayoutEdit = build => setEntityAdditions([numberAt(build, MACHINE_AT)], { crafting_speed: 12.5 })(build, EDIT_DATA);
const emptyLane: LayoutEdit = build => setBeltAdditions(numberAt(build, LAST_BELT_AT), { lane_1: { item: IRON }, lane_2: { item: null } })(build, EDIT_DATA);
const SUPPLY = [drawBelt(BELT, [{ x: -6, y: -4 }, { x: -6, y: -3 }, { x: -6, y: -2 }, { x: -5, y: -2 }]), place(9), place(10), place(11), drawBelt(BELT, [{ x: 1, y: -2 }, { x: 2, y: -2 }]), place(14)];

/** The edits one by one from nothing. As on the page, the numbers of each read are stored before the next edit. */
function madeByHand(edits: readonly LayoutEdit[]): CaseBuild {
    return edits.reduce<CaseBuild>((build, edit) => {
        const outcome = edit(build, EDIT_DATA);
        if (outcome.kind === "refused") throw new Error(outcome.reason);
        return { ...outcome.build, numbers: readStored(outcome.build).numbers };
    }, buildOf([], { setpoint: SETPOINT }));
}

const byNumber = (rows: unknown): unknown => Array.isArray(rows) ? [...rows as { id: number }[]].sort((a, b) => a.id - b.id) : rows;
const inOrder = (taken: Partial<ReturnType<typeof takenOf>>) => {
    const { base, ...research } = taken.research!;
    const sorted = Object.fromEntries(Object.entries(taken).map(([key, value]) => [key, ["machines", "inserters", "belts", "chests"].includes(key) ? byNumber(value) : value]));
    return withoutLabels({ ...sorted, research: { ...research, base: Object.fromEntries(Object.entries(base).map(([list, rows]) => [list, byNumber(rows)])) } });
};

/** The tiles of each belt by the numbers of the paste, with what can be on them */
const beltsOf = ({ belt_tiles }: LayoutBuildRead, numberOf: (entity_number: number) => number) => belt_tiles.map(({ entity_number, line, lanes }) => ({
    entity_number: numberOf(entity_number), lanes, with: belt_tiles.filter(tile => tile.line === line).map(tile => numberOf(tile.entity_number)).sort((a, b) => a - b),
})).sort((a, b) => a.entity_number - b.entity_number);

it.each([
    ["the order of the paste", [place(1), setRecipe, place(2), place(3), place(4), ...SUPPLY, setSpeed, emptyLane]],
    ["another order", [...SUPPLY, place(4), place(3), place(2), place(1), emptyLane, setSpeed, setRecipe]],
])("gives the rows of its paste when it is made by hand in %s", (_, edits) => {
    const text = encode(blueprintOf(PASTED));
    const inputs: Partial<ImportInputs> = { setpoint: { item: GEAR, copies: 1 }, answers: { "lane-item:5:1": "iron-plate", "lane-item:5:2": null } };
    const pasted = saved(text, { research: buildOf([]).research, answers: {}, ...inputs }, importOf(text, inputs), { items_per_second: 4 });
    const paste = readStored({ ...pasted, additions: { entities: { 1: { crafting_speed: 12.5 } }, belts: { 13: { lane_1: { item: IRON }, lane_2: { item: null } } } } });

    const build = madeByHand(edits);
    const read = readStored(build);
    expect([read.questions, unusedOf(read), read.status]).toEqual([[], [], "ready"]);
    // each entity under the number that the paste gives the one at its place
    const pasted_number = new Map(entitiesOf(build).map(({ entity_number, position }) => [entity_number, numberAt(pasted, position as { x: number; y: number })]));
    const { taken } = inPasteNumbers({ ...read.build, entities: read.build.entities.map(entity => ({ ...entity, entity_number: pasted_number.get(entity.entity_number)! })) }, paste.build);
    expect(inOrder(taken)).toEqual(inOrder(takenOf(paste.build)));
    expect(beltsOf(read, number => pasted_number.get(number)!)).toEqual(beltsOf(paste, number => number));
    expect(paste.build.machines.map(({ crafting_speed }) => crafting_speed)).toEqual([12.5]);
    expect([read.build.machines, read.build.inserters, read.build.chests].map(rows => rows.length)).toEqual([1, 2, 1]);
});
