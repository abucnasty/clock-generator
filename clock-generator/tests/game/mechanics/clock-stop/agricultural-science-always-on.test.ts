import path from "node:path";
import {beforeAll, describe, expect, test} from "vitest";
import {config_paths} from "../../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../../src/config/loader";
import {runClockOnBuild} from "../../../../src/crafting/trial/trial-core";
import {stockSeriesOf} from "../../../../src/crafting/wake-ups/machine-stock";
import {itemRef} from "../../../../src/data/item-ref";
import {OpenRange} from "../../../../src/data-types";
import {readCommittedJson} from "../../../committed-data.cjs";
import {PERIOD, SWITCH_TICKS} from "../../builds/agricultural-science-250-clock-stop";
import {CLOCK_SHA256, EGG_INSERTERS, LAST_TICK, STOPS, setAlwaysOn, type Recorded} from "./always-on";

interface Recording {
    clock: {clock_sha256: string; windows: Record<string, {start_inclusive: number; end_inclusive: number}[]>};
    recorded: Recorded;
}

const {clock, recorded} = readCommittedJson<Recording>(path.join(__dirname, "recordings", "agricultural-science-always-on.json.zst"));
const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};
const COPIES = [1, 2, 3, 4, 5];
const EGG = "pentapod-egg";

/** Row r of the game is the state after tick r - ROW_OF_TICK_0 of the simulator: window tick 0 of the first window cycle shows in row 5 */
const ROW_OF_TICK_0 = 5;
/** The simulated ticks that the recording has a row for */
const TICKS = recorded.rows - ROW_OF_TICK_0 + 1;

/** The value of a column in each row, from row 1 on */
function rowsOf(column: string): number[] {
    const changes = recorded.changes[column], values = new Array<number>(recorded.rows + 1).fill(0);
    for (let i = 0, row = 0; i < changes.length; i += 2) {
        row += changes[i];
        values.fill(changes[i + 1], row, i + 2 < changes.length ? row + changes[i + 2] : undefined);
    }
    return values;
}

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

/** The clock without a window during the stops and with window tick 0 after each, as one long window cycle */
function stoppedWindows(): Map<string, OpenRange[]> {
    const edges = [ROW_OF_TICK_0, ...stops.flat(), ROW_OF_TICK_0 + TICKS].map(row => row - ROW_OF_TICK_0);
    return new Map(Object.entries(clock.windows).map(([inserter, windows]) => {
        const stretched: OpenRange[] = [];
        for (let i = 0; i < edges.length; i += 2) {
            for (let cycle = edges[i]; cycle < edges[i + 1]; cycle += PERIOD) {
                for (const {start_inclusive, end_inclusive} of windows) {
                    if (cycle + start_inclusive < edges[i + 1]) stretched.push(OpenRange.from(cycle + start_inclusive, Math.min(cycle + end_inclusive, edges[i + 1] - 1)));
                }
            }
        }
        return [inserter, stretched];
    }));
}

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
        expect(Math.max(...recorded.changes[`c${copy}_spoiled`].filter((_, i) => i % 2 === 1))).toBe(0);
    });

    describe("against the simulator", () => {
        /** The simulated value of a column for each tick */
        const simulated: Record<string, number[]> = {};
        beforeAll(async () => {
            const config = setAlwaysOn(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250));
            const stock = runClockOnBuild(config, stoppedWindows(), TICKS, quiet, {
                warmup_window_cycles: 0, simulate_window_cycles: 1, machine_stock: true, stock_detail: "full", factorio_states: false,
            }).machine_stock!;
            for (const {inserter_id, held} of stock.inserters) simulated[inserter_id.replace("inserter:", "hand_")] = held;
            for (const id of [3, 4]) {
                const machine = stock.machines.find(it => it.machine_id === `machine:${id}`)!;
                simulated[`m${id}_in_${EGG}`] = stockSeriesOf(machine.inputs, itemRef(EGG))!;
                simulated[`m${id}_out`] = stockSeriesOf(machine.outputs, itemRef(EGG))!;
            }
        });

        /** The rows in which the game holds something else than the simulator */
        const differentRows = (copy: number, column: string) => {
            const game = rowsOf(`c${copy}_${column}`), rows: number[] = [];
            for (let tick = 0; tick < TICKS; tick++) if (Math.abs(game[tick + ROW_OF_TICK_0] - simulated[column][tick]) > 1e-6) rows.push(tick + ROW_OF_TICK_0);
            return rows;
        };

        test.each(COPIES)("copy %i holds the same in every tick at the output, at inserters 5, 6, 7 and 10, and in the eggs into machine 3 and out of machine 4", copy => {
            for (const column of ["hand_12", "hand_6", "hand_7", "hand_5", "hand_10", `m3_in_${EGG}`, "m4_out"]) expect([column, differentRows(copy, column)]).toEqual([column, []]);
        });

        // A known difference, not a rule. When an egg machine has made 3 eggs, the game gives 2 to the inserter that waits with 14 of 16 and 1 to the one with an empty hand.
        // The simulator does so at machine 4 (inserters 5 and 10), and at machine 3 it gives all 3 to the empty hand (inserter 9). When the simulator is put right, move these columns to the test above.
        test.each(COPIES)("copy %i does not hold the same at egg machine 3: the simulator gives the eggs to the other inserter", copy => {
            const held = (row: number) => ["hand_8", "hand_9"].map(column => [rowsOf(`c${copy}_${column}`)[row], simulated[column][row - ROW_OF_TICK_0]]);
            expect(held(2_654)).toEqual([[14, 14], [0, 0]]);
            expect(held(2_655)).toEqual([[16, 14], [1, 3]]);
            const first = Object.fromEntries(["hand_3", "hand_4", "hand_8", "hand_9", `m4_in_${EGG}`, "m3_out"].map(column => [column, differentRows(copy, column)[0]]));
            expect(first).toEqual({hand_3: 2_711, hand_4: 2_711, hand_8: 2_655, hand_9: 2_655, [`m4_in_${EGG}`]: 2_659, m3_out: 2_665});
            const rows = differentRows(copy, "hand_9");
            expect(rows.filter((row, i) => row !== rows[i - 1] + 1)).toHaveLength(26);
        });
    });
});
