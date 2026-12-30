// The picture shows an item on a belt only where it can be: from the drop that brings it, downstream, on the lane that it lies on.
import { describe, expect, it } from "vitest";
import { arm, at, belts, buildOf, readStored, type Raw, type RawEntity } from "../../tests/import/layout-builds";
import { itemRef } from "../data/item-ref";
import type { LayoutBuild } from "./schema";

const IRON = itemRef("iron-plate"), CABLE = itemRef("copper-cable");
const G = "iron-gear-wheel", I = "iron-plate", C = "copper-cable";

/** What can be on lane 1 and lane 2 of each belt piece; "?" where the build does not show it */
function lanesOf(entities: readonly RawEntity[], change: Partial<LayoutBuild> = {}): Record<number, string[]> {
    return Object.fromEntries(readStored(buildOf(entities, change)).belt_tiles.map(({ entity_number, lanes }) => [entity_number,
        lanes.map(({ items, not_known }) => [...items.map(({ name }) => name), ...(not_known ? ["?"] : [])].join(" "))]));
}
const all = (pieces: readonly number[], lanes: [string, string]) => Object.fromEntries(pieces.map(piece => [piece, lanes]));

const belt = (entity_number: number, x: number, y: number, direction: number) => at(entity_number, "turbo-transport-belt", x, y, { direction });
/** Gears that drop from the north onto the tile at 1.5, 4.5 of a belt going east: the far lane is its right one, lane 2 */
const MAKER = [at(1, "assembling-machine-3", 1.5, 1.5, { recipe: G }), arm(13, 1.5, 3.5)];
const DROPPED = [...MAKER, ...belts(41, 4, -0.5, 4.5)];
const BEFORE = all([41, 42], ["", ""]), BEHIND = all([43, 44], ["", G]);

describe("a lane that the build itself fills", () => {
    it("is empty before the drop and has the item behind it on a straight belt", () => {
        expect(lanesOf(DROPPED)).toEqual({ ...BEFORE, ...BEHIND });
    });

    it("keeps its item through a bend and an underground belt", () => {
        const tail = [belt(45, 3.5, 4.5, 8), at(46, "turbo-underground-belt", 3.5, 5.5, { direction: 8, type: "input" }),
            at(47, "turbo-underground-belt", 3.5, 9.5, { direction: 8, type: "output" }), belt(48, 3.5, 10.5, 12)];
        expect(lanesOf([...DROPPED, ...tail])).toEqual({ ...BEFORE, ...BEHIND, ...all([45, 46, 47, 48], ["", G]) });
    });

    it("goes on from both outputs of a splitter, and not onto the other belt before it", () => {
        const splitter = [at(50, "turbo-splitter", 3.5, 5, { direction: 4 }), ...belts(51, 2, 4.5, 4.5), ...belts(53, 2, 4.5, 5.5), belt(55, 2.5, 5.5, 4)];
        expect(lanesOf([...DROPPED, ...splitter])).toEqual({ ...BEFORE, ...BEHIND, ...all([50, 51, 52, 53, 54], ["", G]), 55: ["", ""] });
    });

    it("leaves a splitter with a filter only at the output that the filter gives it", () => {
        const behind = (more: Raw) => {
            const lanes = lanesOf([...DROPPED, at(50, "turbo-splitter", 3.5, 5, { direction: 4, ...more }), ...belts(51, 1, 4.5, 4.5), ...belts(53, 1, 4.5, 5.5)]);
            return [lanes[51][1], lanes[53][1]];
        };
        const filter = (name: string | undefined, comparator = "=", quality = "normal") => ({ ...(name !== undefined && { name }), quality, comparator });
        const LEFT = { output_priority: "left" }, RIGHT = { output_priority: "right" };
        expect(behind({ ...LEFT, filter: filter(G) })).toEqual([G, ""]);
        expect(behind({ ...RIGHT, filter: filter(G) })).toEqual(["", G]);
        expect(behind({ ...LEFT, filter: filter(I) })).toEqual(["", G]);
        expect(behind({ ...RIGHT, filter: filter(I) })).toEqual([G, ""]);
        // the quality counts, also in a filter without an item
        expect(behind({ ...LEFT, filter: filter(G, "=", "rare") })).toEqual(["", G]);
        expect(behind({ ...LEFT, filter: filter(G, "<", "rare") })).toEqual([G, ""]);
        expect(behind({ ...LEFT, filter: filter(undefined, "≥", "uncommon") })).toEqual(["", G]);
        // without an output priority the game does not read the filter, and a priority alone holds nothing back
        expect(behind({ filter: filter(G) })).toEqual([G, G]);
        expect(behind(LEFT)).toEqual([G, G]);
        expect(behind({ ...LEFT, filter: filter(G, "?") })).toEqual([G, G]);
    });

    it("goes on on one lane behind a side load, and both lanes are filled only behind the second one", () => {
        // the belt goes south; the gears come onto its right lane from the west, and onto its left lane from the east
        const main = [3.5, 4.5, 5.5, 6.5, 7.5].map((y, index) => belt(60 + index, 3.5, y, 8));
        const east = [at(2, "assembling-machine-3", 6.5, 9.5, { recipe: G }), arm(14, 6.5, 7.5, { direction: 8 }), ...[7.5, 6.5, 5.5, 4.5].map((x, index) => belt(71 + index, x, 6.5, 12))];
        expect(lanesOf([...DROPPED, ...main, ...east])).toEqual({
            ...BEFORE, ...BEHIND, 60: ["", ""], 61: ["", G], 62: ["", G], 63: [G, G], 64: [G, G],
            // from the south onto a belt going west: the far lane is its right one
            71: ["", ""], ...all([72, 73, 74], ["", G]),
        });
    });

    it("goes on only on the lane that a side load brings past the hood of an underground entrance", () => {
        const entrance = (direction: number) => at(80, "turbo-underground-belt", 3.5, 4.5, { direction, type: "input" });
        // the hood holds the lane on its side back: the right lane at an entrance to the south, the left one at an entrance to the north
        expect(lanesOf([...DROPPED, entrance(8)])[80]).toEqual(["", ""]);
        expect(lanesOf([...DROPPED, entrance(0)])[80]).toEqual([G, ""]);
    });
});

/** Gears made of the plates of belt 31-34; the inserter takes from its tile 33 */
const SUPPLIED = [at(1, "assembling-machine-3", 1.5, 1.5, { recipe: G }), arm(12, 1.5, -0.5), ...belts(31, 4, -0.5, -1.5)];
/** A machine of two ingredients, fed by belt 51-54 */
const TWO = [at(9, "assembling-machine-3", 11.5, 1.5, { recipe: "electronic-circuit" }), ...belts(51, 4, 9.5, -1.5), arm(56, 11.5, -0.5)];

describe("a lane that something outside the build fills", () => {
    it("has the item along the whole belt from its start", () => {
        expect(lanesOf(SUPPLIED)).toEqual(all([31, 32, 33, 34], [I, I]));
        const stated = { belts: { 53: { lane_1: { item: IRON }, lane_2: { item: CABLE } } } };
        expect(lanesOf(TWO, { additions: stated })).toEqual(all([51, 52, 53, 54], [I, C]));
    });

    it("has it on the belt before a splitter too, and on its other output", () => {
        const before = [belt(35, -2.5, -1.5, 4), at(36, "turbo-splitter", -1.5, -2, { direction: 4 }), belt(37, -0.5, -2.5, 4)];
        expect(lanesOf([...SUPPLIED, ...before])).toEqual(all([31, 32, 33, 34, 35, 36, 37], [I, I]));
    });

    it("does not come from or go to an output of a splitter that its filter keeps free of it", () => {
        const before = (output_priority: string) => lanesOf([...SUPPLIED, belt(35, -2.5, -1.5, 4), belt(37, -0.5, -2.5, 4),
            at(36, "turbo-splitter", -1.5, -2, { direction: 4, output_priority, filter: { name: I, quality: "normal", comparator: "=" } })]);
        // belt 31-34 is at the right output, belt 37 at the left one
        expect(before("right")).toEqual({ ...all([31, 32, 33, 34, 35, 36], [I, I]), 37: ["", ""] });
        expect(before("left")).toEqual({ ...all([31, 32, 33, 34], [I, I]), ...all([35, 36, 37], ["", ""]) });
    });

    it("does not come through a lane that the user says is empty", () => {
        const entities = [at(1, "assembling-machine-3", 1.5, 1.5, { recipe: G }), arm(12, 1.5, -0.5), belt(33, 1.5, -1.5, 4),
            at(36, "turbo-splitter", 0.5, -2, { direction: 4 }), belt(35, -0.5, -1.5, 4), belt(37, -0.5, -2.5, 4),
            at(38, "turbo-splitter", -1.5, -1, { direction: 4 }), belt(39, -2.5, -1.5, 4)];
        expect(lanesOf(entities)).toEqual(all([33, 35, 36, 37, 38, 39], [I, I]));
        expect(lanesOf(entities, { additions: { belts: { 35: { lane_1: { item: null } } } } }))
            .toEqual({ ...all([33, 36, 37], [I, I]), ...all([35, 38, 39], ["", I]) });
    });

    it("has nothing where the user says that it is empty", () => {
        expect(lanesOf(SUPPLIED, { additions: { belts: { 34: { lane_2: { item: null } } } } })).toEqual(all([31, 32, 33, 34], [I, ""]));
    });
});

describe("a lane that the build does not show", () => {
    it("is not known along the whole belt while a question about it is open", () => {
        expect(lanesOf(TWO)).toEqual(all([51, 52, 53, 54], ["?", "?"]));
        // two tiles that state different items
        const conflict = { belts: { 51: { lane_1: { item: IRON }, lane_2: { item: CABLE } }, 52: { lane_1: { item: CABLE } } } };
        expect(lanesOf(TWO, { additions: conflict })).toEqual(all([51, 52, 53, 54], ["?", C]));
    });

    it("is not known only behind a machine that puts there what cannot be read", () => {
        const entities = [...MAKER, ...belts(41, 9, -6.5, 4.5), at(3, "recycler", -4, 2, { direction: 8 })];
        // the recycler puts what it makes on the left lane of tile 44
        expect(lanesOf(entities)).toEqual({ ...all([41, 42, 43], ["", ""]), ...all([44, 45, 46, 47, 48], ["?", ""]), 49: ["?", G] });
    });
});
