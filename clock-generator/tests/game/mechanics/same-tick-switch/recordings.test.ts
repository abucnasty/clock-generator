import {describe, expect, test} from "vitest";
import {SWITCH_AT, SWITCH_CELLS, SWITCH_TICKS, type SwitchCell} from "./cases";
import {loadRecording, rowsOf} from "./recording";

/**
 * The retained recording of the same-tick switch run (same-tick-switch.game.test.ts, probe.lua), read offline. Row t is
 * the state before the update of tick t, so an inserter that is switched on alone at tick 60 has its first items in row 64.
 * See README.md.
 */
const recording = loadRecording();

/** The first row with a difference from the row before, for each inserter's `column`; null when it never changes */
function firstChange(cell: SwitchCell, column: "disabled" | "hand") {
    const rows = rowsOf(recording, cell.name);
    // row 0 is read before the game has updated the new inserters once
    const of = (side: "a" | "b") => rows.find(row => row.t > 1 && row[`${side}.${column}`] !== rows[row.t - 1][`${side}.${column}`])?.t ?? null;
    return {A: of("a"), B: of("b")};
}

const placeOf = (cell: SwitchCell) => `${cell.site}, A ${cell.a === "fill" ? "fills" : "takes"} and B takes`;
const PLACES = [...new Set(SWITCH_CELLS.map(placeOf))];
const cellsAt = (place: string) => SWITCH_CELLS.filter(cell => placeOf(cell) === place);

test("the run: Factorio 2.1.24, every check of the setup held, every cell logged, each inserter enabled 3 ticks after its switch", () => {
    expect(recording.info.game_version).toBe("2.1.24");
    expect(Object.values(recording.info.checks)).toEqual([]);
    expect(Object.keys(recording.cells).sort()).toEqual(SWITCH_CELLS.map(cell => cell.name).sort());
    for (const cell of SWITCH_CELLS) {
        expect(rowsOf(recording, cell.name).map(row => row.t), cell.name).toEqual(Array.from({length: SWITCH_TICKS + 1}, (_, tick) => tick));
        expect(firstChange(cell, "disabled"), cell.name).toEqual({A: SWITCH_AT + 3, B: SWITCH_AT + cell.apart + 3});
    }
});

describe.each(PLACES)("%s", place => {
    const fills = cellsAt(place)[0].a === "fill";

    test("switched on a tick apart: the earlier one acts first, and room made by a take is used a tick later", () => {
        const hands = Object.fromEntries(cellsAt(place).filter(cell => cell.apart !== 0).map(cell => [cell.apart, firstChange(cell, "hand")]));
        expect(hands).toEqual(fills ? {[-1]: {A: 64, B: 63}, 1: {A: 66, B: 65}} : {[-1]: {A: null, B: 63}, 1: {A: 64, B: null}});
    });

    test.each([1, 2])("switched on in one tick, deciders: %i: the one wired last to a decider's output acts first, whatever the other orders", deciders => {
        const cells = cellsAt(place).filter(cell => cell.apart === 0 && cell.deciders === deciders);
        expect(new Set(cells.map(cell => cell.order.wire))).toEqual(new Set(["AB", "BA"]));
        const expected = (cell: SwitchCell) => {
            const b_first = cell.order.wire === "AB";
            // a filling A that looks before B's take finds no room and picks up a tick later
            if (fills) return {A: b_first ? 64 : 65, B: 64};
            return b_first ? {A: null, B: 64} : {A: 64, B: null};
        };
        expect(Object.fromEntries(cells.map(cell => [cell.name, firstChange(cell, "hand")])))
            .toEqual(Object.fromEntries(cells.map(cell => [cell.name, expected(cell)])));
    });
});
