import {describe, expect, test} from "vitest";
import {CELLS, FILLER_LAST, FILLERS, NUMBERED_BUILDS, SMALL_HOLD} from "./cases";
import {rowsAgainst} from "./drill-order";
import {countOf, emptiedAt, loadRecording, rowsOf, takesOf} from "./recording";

/**
 * The three retained games of several fillers at one full container (fillers.game.test.ts, probe.lua), read offline: who fills the
 * room that a take of 16 items makes. Row t is the state before the game's update of tick t. See README.md.
 */
const first = loadRecording("fillers"), second = loadRecording("filler-last"), small_hold = loadRecording("small-hold");
/** The game with the filling inserter built last holds two cells of its own and a control */
const of = (cell: string) => cell.endsWith("-filler-last") ? second : first;
const ITEMS = ["iron-ore", "copper-ore", "iron-plate"];
const takes = (cell: string) => takesOf(of(cell), cell, ITEMS);
const held = (cell: string, inserter: string) => rowsOf(of(cell), cell, `${inserter}.hand`).map(hand => Number(String(hand).split("=")[1] ?? 0));
const times = <T>(count: number, value: T): T[] => Array.from({length: count}, () => value);

test.each([[FILLERS, first], [FILLER_LAST, second], [SMALL_HOLD, small_hold]])("$name: the setup held, and every part was built in the order of the case", (run, recording) => {
    expect(recording.info.checks).toEqual([]);
    expect(recording.info.game_version).toBe("2.1.24");
    expect([recording.first, recording.last]).toEqual([0, run.end]);
    expect(recording.info.force.mining_drill_productivity_bonus).toBeCloseTo(799.9);
    expect(recording.info.cells.map(cell => [cell.name, cell.built.map(part => part.id)])).toEqual(run.cells.map(cell => [cell.name, cell.parts.map(part => part.id)]));
    for (const [k, {name, container, productivity, built}] of recording.info.cells.entries()) {
        const bonus = run.cells[k].productivity;
        expect(productivity, name).toBe(bonus);
        for (const {productivity_bonus} of built) if (productivity_bonus !== undefined) expect(productivity_bonus, name).toBeCloseTo(bonus ?? 799.9);
        const units = built.map(part => part.unit);
        expect(units, name).toEqual([...units].sort((a, b) => a - b));
        for (const part of built) {
            if (part.id === "container") expect(part.name).toBe(container);
            else if (part.id === "taker") expect([part.takes_from, part.drops_into, part.stack], name).toEqual([container, "infinity-chest", 16]);
            else expect(part.drops_into, `${name}: ${part.id}`).toBe(container);
        }
    }
});

describe("two drills at one silo", () => {
    test.each([["silo-copper-last", "copper", "iron"], ["silo-iron-last", "iron", "copper"]])(
        "%s: one fills alone until it has dropped its last ore, then the other does; the last built begins", (cell, last, other) => {
            const fills = takes(cell).map(({same, next}) => {
                expect(next).toEqual({});
                return [same[`${last}-ore`] ?? 0, same[`${other}-ore`] ?? 0];
            });
            expect(fills).toEqual([[118, 0], ...times(5, [16, 0]), [2, 14], ...times(11, [0, 16]), [6, 10], ...times(12, [16, 0]), [2, 14],
                ...times(11, [0, 16]), [6, 10], ...times(12, [16, 0]), [3, 13], [0, 16]]);
            expect(emptiedAt(of(cell), cell, last, takes(cell))).toEqual([7, 32, 57]);
            expect(emptiedAt(of(cell), cell, other, takes(cell))).toEqual([19, 44]);
        });
});

describe("two drills at one steel chest or car, all on iron ore: only the takes at which a drill runs empty show who dropped", () => {
    test.each([["chest-east-last", "east", "west"], ["chest-west-last", "west", "east"], ["car-south-last", "south", "west"], ["car-west-last", "west", "south"]])(
        "%s: the last built runs empty first, then the two by turns", (cell, last, other) => {
            const all = takes(cell);
            expect(all.map(({same, next}) => [same, next])).toEqual(times(50, [{"iron-ore": 16}, {}]));
            expect(emptiedAt(of(cell), cell, last, all)).toEqual([13, 38]);
            expect(emptiedAt(of(cell), cell, other, all)).toEqual([25, 50]);
        });
});

test.each(["silo-copper-last", "silo-iron-last", "chest-east-last", "chest-west-last", "car-south-last", "car-west-last"])(
    "%s: drills that hold about 200 ore fit both orders in every row, by sleep and by the hold that ran empty first", cell => {
        expect([rowsAgainst(first, cell, "sleep"), rowsAgainst(first, cell, "empty")]).toEqual([[], []]);
    });

describe("two and three drills that hold about 6 ore each, less than a take", () => {
    const CONTROL = "chest-east-last";

    test("the control repeats the first game", () => {
        for (const name of Object.keys(first.cells[CONTROL])) {
            expect(rowsOf(small_hold, CONTROL, name), name).toEqual(rowsOf(first, CONTROL, name).slice(0, SMALL_HOLD.end + 1));
        }
    });

    test.each([["two-east-last", 86, 215], ["two-west-last", 86, 215], ["three-east-last", 85, 216], ["three-top-last", 85, 216], [CONTROL, undefined, 0]])(
        "%s: the drill that went to sleep first fills first in every row; going by the hold that ran empty first fails from row %s on", (cell, from, count) => {
            expect(rowsAgainst(small_hold, cell, "sleep")).toEqual([]);
            const wrong = rowsAgainst(small_hold, cell, "empty");
            expect([wrong[0], wrong.length]).toEqual([from, count]);
        });

    test("at takes that empty both, either drill is the first to fill at the next one", () => {
        const all = takesOf(small_hold, "two-east-last", ITEMS);
        expect(all).toHaveLength(30);
        /** The takes after which a drill has dropped all of its second hold too: its bars move once more in the tick after */
        const again = (drill: string) => {
            const bar = rowsOf(small_hold, "two-east-last", `${drill}.progress`);
            return all.flatMap(({row}, k) => bar[row + 1] !== bar[row] ? [k + 1] : []);
        };
        expect([again("east"), again("west")]).toEqual([[2, 6, 10, 15, 19, 23, 27], [4, 8, 12, 17, 21, 25, 30]]);
    });
});

test("the entity numbers of a blueprint follow the drills' x, whatever the order they were built in", () => {
    const by_x = Object.entries(NUMBERED_BUILDS[0].places).sort(([, a], [, b]) => a[0] - b[0]).map(([id]) => id).join("");
    expect(small_hold.info.numbered).toEqual(NUMBERED_BUILDS.map(({order}) => ({name: order.join(""), when_built: by_x, at_the_end: by_x})));
});

const SILO = ["silo-drill-first", "silo-drill-last", "silo-filler-last"], CHEST = ["chest-drill-first", "chest-drill-last", "chest-filler-last"];

test("the order in which drill, filling inserter and taker are built changes no row, and the control repeats the first game", () => {
    const [silo, silo_last, chest, chest_last] = ["silo-drill-first", "silo-drill-last", "chest-drill-first", "chest-drill-last"].map(cell => first.cells[cell]);
    const pairs = [[silo_last, silo], [second.cells["silo-filler-last"], silo], [chest_last, chest], [second.cells["chest-filler-last"], chest], [second.cells["chest-drill-first"], chest]];
    for (const [cell, same] of pairs) {
        expect(Object.keys(cell).sort()).toEqual(Object.keys(same).sort());
        expect(Object.keys(cell).filter(name => JSON.stringify(cell[name]) !== JSON.stringify(same[name]))).toEqual([]);
    }
});

describe("a drill and a waiting inserter, in the three orders of building that were recorded", () => {
    test.each(SILO)("%s: the drill fills in the tick of the take, the inserter drops a tick later if room is left", cell => {
        const all = takes(cell), hand = held(cell, "plates");
        // the cargo is full at every take from 2 on, and the inserter waits over it with 16 plates
        for (const {row, same, next} of all.slice(1, 6)) {
            expect([same, next, hand[row - 1], hand[row], hand[row + 1]]).toEqual([{"iron-ore": 16}, {}, 16, 16, 16]);
        }
        expect(emptiedAt(of(cell), cell, "iron", all)).toEqual([1, 7, 20, 33, 46]);
        // the drill's last ore leaves room at the end of the tick; in the next one the plates go in before the drill's ore
        expect(all[6]).toMatchObject({same: {"iron-ore": 3}, next: {"iron-plate": 16, "iron-ore": 5}});
        expect(all[32]).toMatchObject({same: {"iron-ore": 4}, next: {"iron-plate": 16, "iron-ore": 4}});
        const plates = all.flatMap(({same, next}, k) => (same["iron-plate"] ?? 0) + (next["iron-plate"] ?? 0) > 0 ? [k + 1] : []);
        expect(plates).toEqual([7, 33]);
    });

    test.each(SILO)("%s: with an empty hand it takes nothing for the full cargo, only once room is left for a tick", cell => {
        const all = takes(cell), hand = held(cell, "plates"), status = rowsOf(of(cell), cell, "plates.status");
        for (const [dropped, taken] of [[7, 20], [33, 46]]) {
            const from = all[dropped - 1].row + 1, to = all[taken - 1].row;
            expect(hand.slice(from, to + 2)).toEqual([...times(to + 1 - from, 0), 16]);
            expect(status.slice(from + 10, to + 1).every(name => name === "waiting_for_source_items")).toBe(true);
        }
    });

    test.each(CHEST)("%s: the same at a steel chest", cell => {
        const all = takes(cell), hand = held(cell, "ore");
        expect(all).toHaveLength(17);
        expect(emptiedAt(of(cell), cell, "west", all)).toEqual([13]);
        all.forEach(({row, same, next}, k) => expect([same, next, hand[row], hand[row + 1]], `take ${k + 1}`).toEqual(
            k < 12 ? [{"iron-ore": 16}, {}, 16, 16] : k === 12 ? [{"iron-ore": 7}, {"iron-ore": 9}, 16, 7] : [{"iron-ore": 16}, {}, 7, 7]));
    });

    test("the inserter wakes at the take: it works for one row and waits again", () => {
        const status = rowsOf(first, "silo-drill-first", "plates.status");
        for (const {row} of takes("silo-drill-first").slice(1, 6)) {
            expect(status.slice(row - 1, row + 2)).toEqual(["waiting_for_space_in_destination", "working", "waiting_for_space_in_destination"]);
        }
    });
});

test("the cargo never goes over its weight, a tonne", () => {
    for (const {name, container} of CELLS) if (container === "rocket-silo") {
        const weights = rowsOf(first, name, "contents").map(now => 2 * countOf(now, "iron-ore") + 2 * countOf(now, "copper-ore") + countOf(now, "iron-plate"));
        expect(Math.max(...weights)).toBe(1000);
    }
});
