import {beforeAll, describe, expect, test} from "vitest";
import {CLOCK_SHA256, lastTickWithoutStop} from "./always-on";
import {COMPARED, COPIES, differentRows, readRecording, rowsOf, simulatedRows} from "./recorded-rows";

const recording = readRecording("always-on-without-a-stop"), {clock, recorded} = recording;

/**
 * An egg biochamber finishes 3 eggs. One of its two takers waits with 14 of 16 eggs, asleep on two wake-up lists: the output of this
 * biochamber and the input of the other one, which starts a craft in the same tick. The other taker has an empty hand and sleeps on the
 * output list alone. The one with 14 has slept longer and takes first.
 */
const CONTESTS = [
    {machine: 4, row: 11_295, part_hand: 5, empty_hand: 10},
    {machine: 3, row: 21_855, part_hand: 8, empty_hand: 9},
];

describe("agricultural science with the inserters between its egg biochambers always on, its clock never stopped", () => {
    test("the game played the clock without a stop", () => {
        expect(clock.clock_sha256).toBe(CLOCK_SHA256);
        expect(recorded.rows).toBe(lastTickWithoutStop(23));
        expect(recorded.gaps).toEqual([]);
        for (const column of ["lock", "without_power"]) expect(new Set(rowsOf(recorded, column))).toEqual(new Set([0]));
        for (const copy of COPIES) expect(new Set(rowsOf(recorded, `c${copy}_spoiled`))).toEqual(new Set([0]));
    });

    test.each(CONTESTS)("at egg biochamber $machine inserter $part_hand takes 2 of the 3 eggs and inserter $empty_hand gets 1", ({machine, row, part_hand, empty_hand}) => {
        for (const copy of COPIES) {
            const held = [`m${machine}_out`, `hand_${part_hand}`, `hand_${empty_hand}`].map(column => rowsOf(recorded, `c${copy}_${column}`).slice(row - 1, row + 1));
            expect(held).toEqual([[3, 0], [14, 16], [0, 1]]);
        }
    });

    describe("against the simulator", () => {
        let simulated: Record<string, number[]>;
        beforeAll(async () => {simulated = await simulatedRows(recording);});

        test.each(COPIES)("copy %i holds the same in every tick in the hands away from the belts and in the eggs of both egg biochambers", copy => {
            for (const column of COMPARED) expect([column, differentRows(recorded, copy, column, simulated)]).toEqual([column, []]);
        });

        test("a row the simulator has no value for counts as different", () => {
            const cut = {...simulated, hand_12: simulated.hand_12.slice(0, recorded.rows)};
            expect(differentRows(recorded, 1, "hand_12", cut)).toEqual([recorded.rows]);
        });
    });
});
