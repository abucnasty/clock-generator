// Whole entities that are moved, turned, copied and removed, with all that hangs on them.
import { describe, expect, it } from "vitest";
import { FORMATS, type Edited, type LayoutEdit } from "../../../tests/import/edited-builds";
import { arm, at, belts, blueprintOf, buildOf, DATA, type RawEntity } from "../../../tests/import/layout-builds";
import type { LayoutBuild } from "../../layout-build/schema";
import { editDataOf } from "../../stored-build/edit-data";

const EDIT_DATA = editDataOf(DATA);
const IRON = { name: "iron-plate", quality: "normal" as const };

function edit(build: LayoutBuild, ...edits: LayoutEdit[]): Edited {
    let result: Edited = { kind: "edited", build, placed: [], belt_notices: [] };
    for (const apply of edits) {
        const outcome = apply(result.build, EDIT_DATA);
        if (outcome.kind === "refused") throw new Error(`${outcome.code}: ${outcome.reason}`);
        result = outcome;
    }
    return result;
}
const entitiesOf = ({ build }: { build: LayoutBuild }) => build.blueprint.entities as RawEntity[];

describe.each(FORMATS)("on $format,", ({ edits: { copyEntities, editInOneStep, moveEntities, placeEntities, removeEntities, turnEntities, withWholeSection }, read: readStored }) => {
    describe("a group", () => {
        // a belt into a splitter, which is two tiles wide: the box is 2 wide and 2 high at first, 3 with the chest
        const SPLITTER = [at(1, "transport-belt", 0.5, 1.5), at(2, "splitter", 1, 0.5), at(3, "steel-chest", 2.5, 0.5)];

        it("with a splitter turns clockwise about its middle, and four turns are the start", () => {
            const build = buildOf(SPLITTER);
            // 3 wide and 2 high: half a tile is left over, and the corner goes down to (0, -1)
            expect(entitiesOf(edit(build, turnEntities([1, 2, 3], 1)))).toEqual([at(1, "transport-belt", 0.5, -0.5, { direction: 4 }), at(2, "splitter", 1.5, 0, { direction: 4 }), at(3, "steel-chest", 1.5, 1.5)]);
            expect(edit(build, turnEntities([1, 2, 3], 4)).build).toEqual(build);
            const turn = turnEntities([1, 2, 3], 1);
            expect(edit(build, turn, turn, turn, turn).build).toEqual(build);
            expect(edit(build, turnEntities([1, 2, 3], -1)).build).toEqual(edit(build, turnEntities([1, 2, 3], 3)).build);
        });

        it("moves by one tile onto its own place", () => {
            expect(entitiesOf(edit(buildOf(belts(1, 3, 0.5, 0.5)), moveEntities([1, 2, 3], { by: { x: 1, y: 0 } })))).toEqual(belts(1, 3, 1.5, 0.5));
        });

        it("of all kinds comes back from four turns and from a way there and back, with its additions and numbers", () => {
            const group: RawEntity[] = [
                at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "pipe", mirror: true }), at(2, "electric-furnace", 5.5, 1.5), at(3, "medium-electric-pole", 3.5, 0.5), at(4, "big-electric-pole", 9, 1),
                at(5, "recycler", 9, 5, { direction: 4 }), ...belts(11, 3, 0.5, 4.5), at(14, "fast-underground-belt", 0.5, 6.5, { direction: 4, type: "input" }), at(15, "fast-underground-belt", 4.5, 6.5, { direction: 4, type: "output" }),
                at(16, "splitter", 5.5, 4, { direction: 4, output_priority: "left" }), at(17, "cargo-wagon", 14, 4, { orientation: 0.25 }), at(18, "straight-rail", 14, 4, { direction: 4 }),
            ];
            const first = buildOf([...group, ...belts(21, 3, 0.5, 20.5)], { additions: {
                entities: { 1: { crafting_speed: 3 } },
                belts: { 12: { flow_direction: 4, lane_1: { item: IRON, supply_rate: 9, lane_end: "infinite" } }, 15: { lane_2: { item: IRON } }, 22: { lane_1: { item: IRON } } },
            } });
            // a build of records has no number for a list without rows
            const build = { ...first, numbers: Object.fromEntries(Object.entries(readStored(first).numbers).filter(([, table]) => Object.keys(table).length > 0)) };
            const numbers = group.map(entity => entity.entity_number);
            const turn = turnEntities(numbers, 1);
            // a turn would cover the belt below: the turns are made to the side
            const away = moveEntities(numbers, { by: { x: 100, y: 0 } });
            const turned = edit(build, away, turn, turn, turn, turn, moveEntities(numbers, { by: { x: -100, y: 0 } }));
            expect(turned.build).toEqual(build);
            expect(turned.belt_notices).toEqual([]);
            const once = entitiesOf(edit(build, away, turn));
            expect(once.find(({ name }) => name === "cargo-wagon")).toMatchObject({ orientation: 0.5 });
            expect(once.find(({ name }) => name === "straight-rail")).toMatchObject({ direction: 8 });
        });
    });

    it("a copy has the settings, additions, circuits and inner wires of what it is of, and no number", () => {
        const machine = at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "pipe", quality: "rare" });
        const poles = [at(3, "medium-electric-pole", 3.5, 0.5), at(4, "medium-electric-pole", 3.5, 2.5), at(5, "medium-electric-pole", 3.5, 4.5)];
        const build = buildOf([], {
            blueprint: blueprintOf([machine, arm(2, 1.5, 3.5), ...poles], { wires: [[3, 5, 4, 5], [4, 5, 5, 5]] }),
            additions: { entities: { 2: { filters: [IRON] } } }, circuit_set: { 2: ["filters"] }, numbers: { machines: { 1: 7 }, inserters: { 2: 3 } },
        });
        const { build: { blueprint, additions, circuit_set, numbers }, placed } = edit(build, copyEntities([1, 2, 3, 4], { by: { x: 10, y: 0 } }));
        expect(placed).toEqual([6, 7, 8, 9]);
        expect((blueprint.entities as RawEntity[])[5]).toEqual({ ...machine, entity_number: 6, position: { x: 11.5, y: 1.5 } });
        expect(blueprint.wires).toEqual([[3, 5, 4, 5], [4, 5, 5, 5], [8, 5, 9, 5]]);
        expect([additions, circuit_set, numbers]).toEqual([{ entities: { 2: { filters: [IRON] }, 7: { filters: [IRON] } } }, { 2: ["filters"], 7: ["filters"] }, build.numbers]);
    });

    it("a removed entity leaves nothing behind that refers to it", () => {
        const wagons = [at(1, "locomotive", 0, 0, { orientation: 0 }), at(2, "cargo-wagon", 0, 7, { orientation: 0 }), at(3, "small-electric-pole", 5.5, 0.5), at(4, "small-electric-pole", 5.5, 3.5)];
        const build = buildOf([], {
            blueprint: blueprintOf(wagons, { wires: [[3, 5, 4, 5]], stock_connections: [{ stock: 1, back: 2 }, { stock: 2, front: 1 }], schedules: [{ locomotives: [1], schedule: {} }] }),
            additions: { entities: { 2: { contents: [] } } }, circuit_set: { 2: ["enabled"] }, numbers: { chests: { 2: 1 } },
        });
        expect(edit(build, removeEntities([1, 3, 2])).build).toEqual(buildOf([wagons[3]]));
        expect(edit(build, removeEntities([1])).build.blueprint).toEqual(blueprintOf(wagons.slice(1), { wires: [[3, 5, 4, 5]], stock_connections: [{ stock: 2 }] }));
    });

    /** Two units of gears that share no belt: machine, input inserter, output inserter */
    const unit = (n: number, x: number): RawEntity[] => [at(n, "assembling-machine-3", x, 1.5, { recipe: "iron-gear-wheel" }), arm(n + 1, x, -0.5), arm(n + 2, x, 3.5), ...belts(n + 3, 3, x - 1, -1.5), ...belts(n + 6, 3, x - 1, 4.5)];
    const UNITS = [...unit(1, 1.5), ...unit(11, 21.5)];

    describe("a chosen section", () => {
        it("is lost with its last entity, and the edit says so", () => {
            const outcome = edit(buildOf(UNITS, { section: { entities: [1], product: { name: "iron-gear-wheel", quality: "normal" } } }), removeEntities([1]));
            expect(outcome.section_lost).toBe(true);
            expect("section" in outcome.build).toBe(false);
        });

        it("that names all of its unit keeps the rest of it chosen", () => {
            const build = buildOf(UNITS, { section: { entities: [11] } });
            const named = withWholeSection(build, readStored(build).build.units);
            expect(named.section).toEqual({ entities: [11, 12, 13] });
            const outcome = edit(named, removeEntities([11]));
            expect(outcome.section_lost).toBeUndefined();
            expect(outcome.build.section).toEqual({ entities: [12, 13] });
            const { build: left } = readStored(edit(named, removeEntities([12])).build);
            expect(left.entities.filter(({ row }) => row?.list === "machines").map(({ entity_number }) => entity_number)).toEqual([11]);
        });
    });

    it("a new inserter with the entity number of a removed one does not get its number", () => {
        const build = buildOf([arm(1, 0.5, 0.5), arm(2, 2.5, 0.5)], { numbers: { inserters: { 1: 7, 2: 9 } } });
        const removed = removeEntities([2]), placed = placeEntities([{ name: "fast-inserter", position: { x: 5.5, y: 0.5 } }]);
        for (const outcome of [edit(build, removed, placed), edit(build, editInOneStep([removed, placed]))]) {
            expect(outcome.placed).toEqual([2]);
            expect(outcome.build.numbers).toEqual({ inserters: { 1: 7 } });
        }
    });
});
