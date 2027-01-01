// What a user stated for a belt, and its number, after an edit cuts, joins, moves or reverses it.
import { describe, expect, it } from "vitest";
import { EDITS, type Edited, type LayoutEdit } from "../../../tests/import/edited-builds";
import { arm, at, belts, buildOf, DATA, type RawEntity, readStored, type CaseBuild } from "../../../tests/import/layout-builds";
import type { BeltAddition } from "../../layout-build/additions";
import { editDataOf } from "../../stored-build/edit-data";

const EDIT_DATA = editDataOf(DATA);
const [IRON, COPPER] = ["iron-plate", "copper-plate"].map(name => ({ name, quality: "normal" as const }));
const EVERYTHING: BeltAddition = { flow_direction: 4, lane_1: { item: IRON, supply_rate: 20, export_rate: 5, stack_size: 2 }, lane_2: { item: IRON, sharing: "shared", lane_end: "dead_end" } };

function edit(build: CaseBuild, apply: LayoutEdit): Edited {
    const outcome = apply(build, EDIT_DATA);
    if (outcome.kind === "refused") throw new Error(`${outcome.code}: ${outcome.reason}`);
    return outcome;
}
const withBelts = (entities: readonly RawEntity[], additions: Record<number, BeltAddition>, change: Partial<CaseBuild> = {}) => buildOf(entities, { additions: { belts: additions }, ...change });
const beltsOf = ({ build }: { build: CaseBuild }) => build.additions?.belts;
const entitiesOf = ({ build }: { build: CaseBuild }) => build.blueprint.entities as RawEntity[];
const pieces = (first: number, last: number, number: number) => Object.fromEntries(Array.from({ length: last - first + 1 }, (_, index) => [first + index, number]));

/** Gears from an iron belt (11-18) and from a copper belt (31-38), each made onto a belt of its own */
const TWO_BELTS: RawEntity[] = [
    ...belts(11, 8, 0.5, -1.5), arm(2, 2.5, -0.5), at(1, "assembling-machine-3", 2.5, 1.5, { recipe: "iron-gear-wheel" }), arm(3, 2.5, 3.5), ...belts(21, 4, 0.5, 4.5),
    ...belts(31, 4, 0.5, 9.5), ...belts(36, 3, 5.5, 9.5), arm(5, 2.5, 10.5), at(4, "assembling-machine-3", 2.5, 12.5, { recipe: "copper-cable" }), arm(6, 2.5, 14.5), ...belts(41, 4, 0.5, 15.5),
];
const STATED = { 18: { lane_1: { item: IRON }, lane_2: { item: IRON } }, 31: { lane_1: { item: COPPER }, lane_2: { item: COPPER } } };

const { copyEntities, drawBelt, editInOneStep, moveEntities, placeEntities, removeBeltLine, removeEntities, setBeltAdditions, setBeltLine, turnEntities } = EDITS;

describe("a belt that is cut", () => {
    it("states everything for both parts, tells the rates that are now said twice, and leaves the lane end with the old end", () => {
        // 1 to 8 going east, all said on piece 2; the cut at 5 leaves the end with 6 to 8
        const cut = edit(withBelts(belts(1, 8, 0.5, 0.5), { 2: EVERYTHING }), removeEntities([5]));
        const { lane_end: _lane_end, ...lane_2 } = EVERYTHING.lane_2!;
        expect(beltsOf(cut)).toEqual({ 2: { ...EVERYTHING, lane_2 }, 6: EVERYTHING });
        expect(cut.belt_notices).toEqual(expect.arrayContaining([
            { kind: "repeated", entity_number: 6, lane: 1, field: "supply_rate" }, { kind: "repeated", entity_number: 6, lane: 1, field: "export_rate" },
            { kind: "calculated", entity_number: 2, lane: 2, field: "lane_end" },
        ]));
        expect(cut.belt_notices).toHaveLength(3);
    });

    it("moves what the removed piece stated to the nearest piece of each part", () => {
        const cut = edit(withBelts(belts(1, 8, 0.5, 0.5), { 5: { lane_1: { item: IRON, supply_rate: 20 } } }), removeEntities([5]));
        expect(beltsOf(cut)).toEqual({ 4: { lane_1: { item: IRON, supply_rate: 20 } }, 6: { lane_1: { item: IRON, supply_rate: 20 } } });
        expect(cut.belt_notices).toEqual([{ kind: "repeated", entity_number: 6, lane: 1, field: "supply_rate" }]);
    });

    it("leaves the lane end where it was said when the end itself is removed", () => {
        const cut = edit(withBelts(belts(1, 8, 0.5, 0.5), { 2: { lane_1: { lane_end: "infinite" } } }), removeEntities([5, 8]));
        expect(beltsOf(cut)).toEqual({ 2: { lane_1: { lane_end: "infinite" } } });
        expect(cut.belt_notices).toEqual([{ kind: "calculated", entity_number: 6, lane: 1, field: "lane_end" }]);
    });

    it("gives a part the nearest of two statements that disagreed", () => {
        const cut = edit(withBelts(belts(1, 8, 0.5, 0.5), { 1: { lane_1: { item: IRON } }, 3: { lane_1: { item: COPPER } } }), removeEntities([5]));
        expect(beltsOf(cut)).toEqual({ 1: { lane_1: { item: IRON } }, 3: { lane_1: { item: COPPER } }, 6: { lane_1: { item: COPPER } } });
    });
});

describe("a belt that is moved", () => {
    it("piece by piece into another belt asks nothing: the other belt's items count there, and the old number stays", () => {
        const build = withBelts(TWO_BELTS, STATED, { numbers: { belts: { ...pieces(11, 18, 5), ...pieces(31, 34, 6), ...pieces(36, 38, 7) } } });
        // the last iron piece, which states the items, closes the gap in the copper belt
        const moved = edit(build, moveEntities([18], { by: { x: -3, y: 11 } }));
        expect(beltsOf(moved)).toEqual({ 17: STATED[18], 31: STATED[31] });
        expect(moved.belt_notices).toEqual([]);
        const read = readStored(moved.build);
        expect(read.questions).toEqual([]);
        expect(read.numbers.belts).toMatchObject({ ...pieces(11, 17, 5), 18: 6, ...pieces(31, 34, 6), ...pieces(36, 38, 6) });
        // the reader would leave the number with the lowest entity number, which is the piece that goes here
        const first = edit(build, moveEntities([11], { by: { x: 4, y: 11 } }));
        expect(readStored(first.build).numbers.belts).toMatchObject({ 11: 6, ...pieces(12, 18, 5), ...pieces(31, 34, 6) });
    });

    it("as a whole onto another keeps both statements: the reader asks, and a statement on one piece answers it", () => {
        const build = withBelts([...belts(1, 3, 0.5, 0.5), ...belts(11, 3, 0.5, 5.5)], { 2: { lane_1: { item: IRON } }, 12: { lane_1: { item: COPPER } } });
        const moved = edit(build, moveEntities([1, 2, 3], { by: { x: 3, y: 5 } }));
        expect(beltsOf(moved)).toEqual(beltsOf({ build }));
        const asked = readStored(moved.build).questions.filter(({ kind }) => kind === "belt-addition");
        expect(asked).toMatchObject([{ field: "item", values: [{ value: IRON, tiles: [2] }, { value: COPPER, tiles: [12] }] }]);
        const answered = edit(moved.build, setBeltAdditions(13, { lane_1: { item: IRON } }));
        expect(beltsOf(answered)).toEqual({ 13: { lane_1: { item: IRON } } });
        expect(readStored(answered.build).questions.filter(({ kind }) => kind === "belt-addition")).toEqual([]);
    });

    it("in part takes along what its new place does not state and the lane end of the last tile, with a word on both", () => {
        const moved = edit(withBelts(belts(1, 4, 0.5, 0.5), { 4: { flow_direction: 4, lane_1: { item: IRON, supply_rate: 20, lane_end: "infinite" } } }), moveEntities([3, 4], { by: { x: 0, y: 9 }, quarter_turns: 1 }));
        expect(beltsOf(moved)).toEqual({ 2: { flow_direction: 4, lane_1: { item: IRON, supply_rate: 20 } }, 4: { flow_direction: 8, lane_1: { item: IRON, supply_rate: 20, lane_end: "infinite" } } });
        expect(moved.belt_notices).toHaveLength(2);
        expect(moved.belt_notices).toEqual(expect.arrayContaining([{ kind: "repeated", entity_number: 4, lane: 1, field: "supply_rate" }, { kind: "calculated", entity_number: 2, lane: 1, field: "lane_end" }]));
    });

    it("by one tile that turns out of its middle and back has the rows that it had", () => {
        const build = withBelts(TWO_BELTS, STATED);
        const start = readStored(build);
        const there = edit({ ...build, numbers: start.numbers }, turnEntities([14], 1));
        const back = edit({ ...there.build, numbers: readStored(there.build).numbers }, turnEntities([14], -1));
        const end = readStored(back.build);
        expect(end.questions).toEqual([]);
        expect([end.build.belts, end.build.inserters, end.build.machines]).toEqual([start.build.belts, start.build.inserters, start.build.machines]);
    });
});

it("a copy of a part states what the belt states, and leaves its lane end to the import", () => {
    const copied = edit(withBelts(belts(1, 6, 0.5, 0.5), { 2: { flow_direction: 4, lane_2: { item: IRON, export_rate: 5, lane_end: "infinite" } } }), copyEntities([4, 5], { by: { x: 0, y: 4 }, quarter_turns: 2 }));
    expect(copied.placed).toEqual([7, 8]);
    expect(entitiesOf(copied).slice(6)).toEqual([at(7, "turbo-transport-belt", 4.5, 4.5, { direction: 12 }), at(8, "turbo-transport-belt", 3.5, 4.5, { direction: 12 })]);
    expect(beltsOf(copied)).toEqual({ 2: { flow_direction: 4, lane_2: { item: IRON, export_rate: 5, lane_end: "infinite" } }, 7: { flow_direction: 12, lane_2: { item: IRON, export_rate: 5 } } });
    expect(copied.belt_notices).toEqual([{ kind: "repeated", entity_number: 7, lane: 2, field: "export_rate" }, { kind: "calculated", entity_number: 7, lane: 2, field: "lane_end" }]);
});

it("a copy of a whole belt keeps its lane end too, with a word on all that was said about one end", () => {
    const LANE = { item: IRON, supply_rate: 20, lane_end: "infinite" as const };
    const copied = edit(withBelts(belts(1, 3, 0.5, 0.5), { 2: { lane_1: LANE } }), copyEntities([1, 2, 3], { by: { x: 0, y: 4 } }));
    expect(beltsOf(copied)).toEqual({ 2: { lane_1: LANE }, 5: { lane_1: LANE } });
    expect(copied.belt_notices).toEqual((["supply_rate", "lane_end"] as const).map(field => ({ kind: "repeated", entity_number: 5, lane: 1, field })));
});

const conflictsOf = (build: CaseBuild) => readStored(build).questions.filter(({ kind }) => kind === "belt-addition");

describe("two belts that disagree", () => {
    it("still ask after one of the tiles turns and stays connected", () => {
        const build = withBelts(belts(1, 2, 0.5, 0.5), { 1: { flow_direction: 4, lane_1: { item: IRON } }, 2: { flow_direction: 4, lane_1: { item: COPPER } } });
        const turned = edit(build, turnEntities([2], 1));
        expect(beltsOf(turned)).toEqual(beltsOf({ build }));
        expect(conflictsOf(turned.build)).toMatchObject([{ field: "item", values: [{ value: IRON, tiles: [1] }, { value: COPPER, tiles: [2] }] }]);
    });

    it("ask when a copy of a whole belt joins another, and not when it makes its own belt longer", () => {
        const build = withBelts([...belts(1, 1, 0.5, 0.5), ...belts(2, 1, 0.5, 5.5)], { 1: { lane_1: { item: IRON } }, 2: { flow_direction: 4, lane_1: { item: COPPER } } });
        const joined = edit(build, copyEntities([2], { by: { x: 1, y: -5 } }));
        expect(conflictsOf(joined.build)).toMatchObject([{ field: "item", values: [{ value: IRON, tiles: [1] }, { value: COPPER, tiles: [3] }] }]);
        const longer = edit(build, copyEntities([2], { by: { x: 1, y: 0 }, quarter_turns: 1 }));
        expect(beltsOf(longer)).toEqual(beltsOf({ build }));
    });
});

describe("a copy of a whole belt", () => {
    const TWO = [...belts(1, 1, 0.5, 0.5), ...belts(2, 1, 0.5, 5.5)];

    it("that turns onto another belt disagrees about the way they flow, as the belt itself does when it is moved there", () => {
        const build = withBelts(TWO, { 1: { flow_direction: 4 }, 2: { flow_direction: 4 } });
        const way = { by: { x: 1, y: -5 }, quarter_turns: 1 };
        const copied = edit(build, copyEntities([2], way));
        expect(beltsOf(copied)).toEqual({ 1: { flow_direction: 4 }, 2: { flow_direction: 4 }, 3: { flow_direction: 8 } });
        expect(conflictsOf(copied.build)).toMatchObject([{ field: "flow_direction", values: [{ value: 4, tiles: [1] }, { value: 8, tiles: [3] }] }]);
        expect(beltsOf(edit(build, moveEntities([2], way)))).toEqual({ 1: { flow_direction: 4 }, 2: { flow_direction: 8 } });
    });

    it("that is a loop keeps its lane end, and a part of it does not", () => {
        const LOOP = [[0.5, 0.5, 4], [1.5, 0.5, 8], [1.5, 1.5, 12], [0.5, 1.5, 0]].map(([x, y, direction], index) => at(index + 1, "transport-belt", x, y, { ...(direction > 0 && { direction }) }));
        const build = withBelts(LOOP, { 2: { lane_1: { lane_end: "infinite" } } });
        const whole = edit(build, copyEntities([1, 2, 3, 4], { by: { x: 9, y: 0 } }));
        expect(beltsOf(whole)).toEqual({ 2: { lane_1: { lane_end: "infinite" } }, 6: { lane_1: { lane_end: "infinite" } } });
        expect(whole.belt_notices).toEqual([{ kind: "repeated", entity_number: 6, lane: 1, field: "lane_end" }]);
        const part = edit(build, copyEntities([1, 2], { by: { x: 9, y: 0 } }));
        expect(beltsOf(part)).toEqual(beltsOf({ build }));
        expect(part.belt_notices).toEqual([{ kind: "calculated", entity_number: 6, lane: 1, field: "lane_end" }]);
    });
});

describe("the number of a belt", () => {
    const NUMBERS = { belts: { 1: 7, 2: 7, 3: 9 } };
    const numbersOf = (build: CaseBuild) => readStored(build).numbers.belts;

    it("stays with a tile that turns, also when the rest of its belt goes in the same step", () => {
        const build = buildOf([...belts(1, 2, 0.5, 0.5), ...belts(3, 1, 2.5, 0.5)].map(entity => entity.entity_number === 3 ? { ...entity, position: { x: 9.5, y: 0.5 } } : entity), { numbers: NUMBERS });
        for (const steps of [[turnEntities([2], 1), removeEntities([1])], [moveEntities([2], { by: { x: 0, y: 5 } }), removeEntities([1])]]) {
            expect(numbersOf(edit(build, editInOneStep(steps)).build)).toEqual({ 2: 7, 3: 9 });
        }
    });

    it("stays with the belt that others are moved to", () => {
        const first = buildOf([...belts(1, 2, 0.5, 0.5), ...belts(3, 1, 9.5, 5.5)]);
        const steps = editInOneStep([moveEntities([2], { by: { x: 7, y: 5 } }), removeEntities([1])]);
        expect(numbersOf(edit({ ...first, numbers: NUMBERS }, steps).build)).toEqual({ 2: 9, 3: 9 });
    });

    it("does not come back for a new tile that gets the entity number of a removed one, also in its place", () => {
        const build = buildOf([...belts(1, 1, 0.5, 0.5), ...belts(2, 1, 5.5, 0.5)], { numbers: { belts: { 1: 7, 2: 9 } } });
        for (const x of [9.5, 5.5]) {
            const step = editInOneStep([removeEntities([2]), placeEntities([{ name: "turbo-transport-belt", position: { x, y: 0.5 }, direction: 4 }])]);
            expect(edit(build, step).build.numbers).toEqual({ belts: { 1: 7 } });
            expect(numbersOf(edit(build, step).build)).toEqual({ 1: 7, 2: 8 });
        }
    });
});

describe("the notices of a step with several edits", () => {
    const FOUR = belts(1, 4, 0.5, 0.5);

    it("follow a repeated rate to the tile that it goes to", () => {
        const cut = edit(withBelts(FOUR, { 1: { lane_1: { supply_rate: 5 } } }), editInOneStep([removeEntities([2]), removeEntities([3])]));
        expect(beltsOf(cut)).toEqual({ 1: { lane_1: { supply_rate: 5 } }, 4: { lane_1: { supply_rate: 5 } } });
        expect(cut.belt_notices).toEqual([{ kind: "repeated", entity_number: 4, lane: 1, field: "supply_rate" }]);
    });

    it("follow a lane that changes sides, and a lane end that is calculated", () => {
        const build = withBelts(FOUR, { 1: { lane_1: { supply_rate: 5, lane_end: "infinite" } } });
        const cut = edit(build, editInOneStep([removeEntities([3]), setBeltLine(1, { reverse: true }), setBeltLine(4, { reverse: true }), removeEntities([1])]));
        expect(beltsOf(cut)).toEqual({ 2: { lane_2: { supply_rate: 5 } }, 4: { lane_2: { supply_rate: 5, lane_end: "infinite" } } });
        expect(cut.belt_notices).toHaveLength(2);
        expect(cut.belt_notices).toEqual(expect.arrayContaining([{ kind: "repeated", entity_number: 4, lane: 2, field: "supply_rate" }, { kind: "calculated", entity_number: 2, lane: 2, field: "lane_end" }]));
    });

    it("are none for a rate that only one belt states in the end, though another belt has the same rate", () => {
        const build = withBelts([...belts(1, 3, 0.5, 0.5), ...belts(11, 2, 0.5, 9.5)], { 1: { lane_1: { supply_rate: 5 } }, 11: { lane_1: { supply_rate: 5 } } });
        const steps = edit(build, editInOneStep([removeEntities([2]), removeEntities([1])]));
        expect(steps).toEqual(edit(build, removeEntities([1, 2])));
        expect(steps.belt_notices).toEqual([]);
    });

    it("tell of a rate that the step itself states, and of a step inside the step", () => {
        const cut: LayoutEdit[] = [setBeltAdditions(1, { lane_1: { supply_rate: 5 } }), removeEntities([2])];
        const notices = [{ kind: "repeated", entity_number: 4, lane: 1, field: "supply_rate" }];
        for (const steps of [[...cut, removeEntities([3])], [editInOneStep(cut), removeEntities([3])], [cut[0], editInOneStep([cut[1], removeEntities([3])])]]) {
            const { build, belt_notices } = edit(buildOf(FOUR), editInOneStep(steps));
            expect(build.additions).toEqual({ belts: { 1: { lane_1: { supply_rate: 5 } }, 4: { lane_1: { supply_rate: 5 } } } });
            expect(belt_notices).toEqual(notices);
        }
    });

    it("stay for the part that is still apart when another one is joined again", () => {
        const steps = [removeEntities([2, 4]), drawBelt("turbo-transport-belt", [{ x: 1, y: 0 }], { direction: 4 })];
        const { build, belt_notices } = edit(withBelts(belts(1, 5, 0.5, 0.5), { 1: { lane_1: { supply_rate: 5 } } }), editInOneStep(steps));
        expect(beltsOf({ build })).toMatchObject({ 5: { lane_1: { supply_rate: 5 } } });
        expect(belt_notices).toEqual([{ kind: "repeated", entity_number: 5, lane: 1, field: "supply_rate" }]);
    });

    it("are none when the first belt goes after a step inside the step", () => {
        const steps = [removeEntities([2]), editInOneStep([removeEntities([3])]), removeEntities([1])];
        const outcome = edit(withBelts(FOUR, { 1: { lane_1: { supply_rate: 5 } } }), editInOneStep(steps));
        expect(beltsOf(outcome)).toEqual({ 4: { lane_1: { supply_rate: 5 } } });
        expect(outcome.belt_notices).toEqual([]);
    });

    it("are none when the belt is whole again", () => {
        const build = withBelts(FOUR, { 1: { lane_1: { supply_rate: 5, lane_end: "infinite" } } });
        const again = edit(build, editInOneStep([removeEntities([2]), drawBelt("turbo-transport-belt", [{ x: 1, y: 0 }], { direction: 4 })]));
        expect(again.belt_notices).toEqual([]);
        expect(conflictsOf(again.build)).toEqual([]);
    });
});

describe("a whole belt", () => {
    /** East, under two tiles, then around a corner to the south */
    const LINE = [
        at(1, "fast-transport-belt", 0.5, 0.5, { direction: 4 }), at(2, "fast-underground-belt", 1.5, 0.5, { direction: 4, type: "input" }),
        at(3, "fast-underground-belt", 7.5, 0.5, { direction: 4, type: "output" }), at(4, "fast-transport-belt", 8.5, 0.5, { direction: 8 }), at(5, "fast-transport-belt", 8.5, 1.5, { direction: 8 }),
    ];
    const LANES: Record<number, BeltAddition> = { 5: { flow_direction: 8, lane_1: { item: IRON, supply_rate: 20 }, lane_2: { item: COPPER } } };

    it("that is reversed runs back the way it came, each side with its items, and twice is the start", () => {
        const build = withBelts(LINE, LANES);
        const reversed = edit(build, setBeltLine(3, { reverse: true }));
        expect(entitiesOf(reversed)).toEqual([
            at(1, "fast-transport-belt", 0.5, 0.5, { direction: 12 }), at(2, "fast-underground-belt", 1.5, 0.5, { direction: 12, type: "output" }),
            at(3, "fast-underground-belt", 7.5, 0.5, { direction: 12, type: "input" }), at(4, "fast-transport-belt", 8.5, 0.5, { direction: 12 }), at(5, "fast-transport-belt", 8.5, 1.5),
        ]);
        expect(beltsOf(reversed)).toEqual({ 5: { flow_direction: 0, lane_1: { item: COPPER }, lane_2: { item: IRON, supply_rate: 20 } } });
        expect(reversed.belt_notices).toEqual([]);
        expect(edit(reversed.build, setBeltLine(1, { reverse: true })).build).toEqual(build);
    });

    it("gets another belt type with the undergrounds of the same speed", () => {
        const renamed = edit(withBelts(LINE, LANES), setBeltLine(1, { name: "express-transport-belt" }));
        expect(entitiesOf(renamed).map(({ name }) => name)).toEqual(["express-transport-belt", "express-underground-belt", "express-underground-belt", "express-transport-belt", "express-transport-belt"]);
        expect(beltsOf(renamed)).toEqual(LANES);
    });

    it("is removed with all that was said for it, and the belts beside it stay", () => {
        const { build } = edit(withBelts([...LINE, ...belts(11, 2, 0.5, 4.5)], LANES), removeBeltLine(2));
        expect(build).toEqual(buildOf(belts(11, 2, 0.5, 4.5)));
    });

    it("refuses a tier change that breaks another line's underground belt pair", () => {
        // Red pair: entrance x=0 (#1), exit x=5 (#4). Yellow pair inside it: entrance x=1 (#2), exit x=3 (#3).
        const build = buildOf([
            at(1, "fast-underground-belt", 0.5, 0.5, { direction: 4, type: "input" }),
            at(2, "underground-belt", 1.5, 0.5, { direction: 4, type: "input" }),
            at(3, "underground-belt", 3.5, 0.5, { direction: 4, type: "output" }),
            at(4, "fast-underground-belt", 5.5, 0.5, { direction: 4, type: "output" }),
        ]);
        const outcome = setBeltLine(2, { name: "fast-transport-belt" })(build, EDIT_DATA);
        expect(outcome.kind).toBe("refused");
        if (outcome.kind === "refused") {
            expect(outcome.code).toBe("underground-too-far");
            expect(outcome.entities).toEqual(expect.arrayContaining([1, 4]));
        }
    });

    it("keeps an agreed holder when keep_holder is set and finds the line from the open build", () => {
        const start = withBelts(belts(1, 5, 0.5, 0.5), { 1: { lane_1: { supply_rate: 12 } } });
        // Same line: editing from tile 2 keeps the statement on tile 1
        const updated = edit(start, setBeltAdditions(2, { lane_1: { supply_rate: 24 } }, { keep_holder: true }));
        expect(beltsOf(updated)).toEqual({ 1: { lane_1: { supply_rate: 24 } } });
        // After cutting tile 3, editing from tile 5 finds only [4, 5] and leaves tile 1 untouched
        const cut = edit(updated.build, removeEntities([3]));
        const after_cut_edit = edit(cut.build, setBeltAdditions(5, { lane_1: { supply_rate: 99 } }, { keep_holder: true }));
        expect(beltsOf(after_cut_edit)).toEqual({ 1: { lane_1: { supply_rate: 24 } }, 4: { lane_1: { supply_rate: 99 } } });
    });
});

it("a drag turns the belts on its way, which keep their numbers and additions, and goes around a corner", () => {
    const build = withBelts(belts(1, 3, 0.5, 0.5), { 1: { lane_1: { item: IRON } } });
    const path = [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 }, { x: 2, y: 2 }];
    const drawn = edit(build, drawBelt("fast-transport-belt", path, { quality: "rare" }));
    expect(drawn.placed).toEqual([4, 5]);
    const piece = (entity_number: number, x: number, y: number, direction: number) => at(entity_number, "fast-transport-belt", x, y, { direction, quality: "rare" });
    expect(entitiesOf(drawn)).toEqual([belts(1, 1, 0.5, 0.5)[0], piece(2, 1.5, 0.5, 4), piece(3, 2.5, 0.5, 8), piece(4, 2.5, 1.5, 8), piece(5, 2.5, 2.5, 8)]);
    expect(beltsOf(drawn)).toEqual({ 1: { lane_1: { item: IRON } } });
    // around a square and onto its first tile, which keeps the way that the drag gave it
    const loop = edit(buildOf([]), drawBelt("transport-belt", [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: 0, y: 0 }]));
    expect(entitiesOf(loop).map(({ direction }) => direction)).toEqual([4, 8, 12, undefined]);
});
