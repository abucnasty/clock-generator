import {beforeAll, describe, expect, test} from "vitest";
import {PERIOD, SWITCH_TICKS} from "../../builds/agricultural-science-250-clock-stop";
import {CLOCK_SHA256, EGG_INSERTERS, LAST_TICK, STOPS} from "./always-on";
import {COMPARED, COPIES, ROW_OF_TICK_0, differentRows, readRecording, rowsOf as rowsIn, simulatedRows} from "./recorded-rows";

const recording = readRecording("agricultural-science-always-on"), {clock, recorded} = recording;
const rowsOf = (column: string) => rowsIn(recorded, column);

/** Packs that leave the hand of the output inserter in each window cycle from the row that shows window tick 0 on */
function packsFrom(hand: number[], row: number, cycles: number): number[] {
    return Array.from({length: cycles}, (_, k) => {
        let packs = 0;
        for (let r = row + k * PERIOD; r < row + (k + 1) * PERIOD; r++) packs += Math.max(0, hand[r] - hand[r + 1]);
        return packs;
    });
}

const at = (did: string) => (recorded.lines as {did?: string; at: number}[]).filter(line => line.did === did).map(line => line.at);
/** For each stop, the first row in which the clock enables no inserter and the row that shows window tick 0 again */
const stops = at("lock_on").map((on, i) => [on + SWITCH_TICKS, at("lock_off")[i] + SWITCH_TICKS]);

describe("agricultural science with the inserters between its egg biochambers always on, its clock stopped four times", () => {
    test("the game played the clock and the stops of the game test", () => {
        expect(clock.clock_sha256).toBe(CLOCK_SHA256);
        expect(recorded.rows).toBe(LAST_TICK);
        expect(recorded.gaps).toEqual([]);
        expect(stops.map(([stop, start]) => start - stop)).toEqual(STOPS.map(({off}) => off));
        let shown = ROW_OF_TICK_0;
        for (const [i, {cycle, count}] of STOPS.entries()) {
            expect(stops[i][0]).toBe(shown + (cycle - 1) * PERIOD + count);
            shown = stops[i][1];
        }
    });

    test.each(COPIES)("in copy %i the clock enables no inserter in any row of a stop, and some again in the row after it", copy => {
        const enabled = rowsOf(`c${copy}_enabled`);
        for (const [stop, start] of stops) {
            expect(new Set(enabled.slice(stop, start))).toEqual(new Set([0]));
            expect(enabled[start]).toBeGreaterThan(0);
        }
    });

    test.each(COPIES)("copy %i makes its packs again after each stop", copy => {
        const output = rowsOf(`c${copy}_hand_12`);
        expect(packsFrom(output, ROW_OF_TICK_0, 5)).toEqual([656, 784, 736, 800, 800]);
        // with enable windows on inserters 5 and 8 as well, the first of these stops leaves 240 packs and then none (../../builds/agricultural-science-250-clock-stop.test.ts)
        expect(stops.map(([, start], i) => packsFrom(output, start, i < 3 ? 8 : 10))).toEqual([
            [736, ...Array(7).fill(800)],
            Array(8).fill(800),
            Array(8).fill(800),
            [720, ...Array(9).fill(800)],
        ]);
    });

    test.each(COPIES)("in copy %i both egg inserters put down a full hand while the clock stands still, and nothing spoils", copy => {
        for (const id of EGG_INSERTERS) {
            const hand = rowsOf(`c${copy}_hand_${id}`);
            for (const [stop, start] of stops) {
                let put = 0;
                for (let row = stop; row < start; row++) put += Math.max(0, hand[row] - hand[row + 1]);
                expect(put).toBe(16);
            }
        }
        // every reading is 0: the probe writes -1 where it could not read
        expect(new Set(rowsOf(`c${copy}_spoiled`))).toEqual(new Set([0]));
    });

    describe("against the simulator", () => {
        let simulated: Record<string, number[]>;
        beforeAll(async () => {simulated = await simulatedRows(recording, stops);});

        test.each(COPIES)("copy %i holds the same in every tick in the hands away from the belts and in the eggs of both egg biochambers", copy => {
            for (const column of COMPARED) expect([column, differentRows(recorded, copy, column, simulated)]).toEqual([column, []]);
        });
    });
});
