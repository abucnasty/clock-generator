import path from "node:path";
import {describe, expect, test} from "vitest";
import {config_paths} from "../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../src/config/loader";
import {runClockOnBuild} from "../../../src/crafting/trial/trial-core";
import {stockSeriesOf} from "../../../src/crafting/wake-ups/machine-stock";
import {itemRef} from "../../../src/data/item-ref";
import {OpenRange} from "../../../src/data-types";
import {readCommittedJson} from "../../committed-data.cjs";
import {CLOCK_SHA256, CLOCK_STOP_RUNS, PERIOD, SWITCH_TICKS, folderOf} from "./agricultural-science-250-clock-stop";

/** The values of one column of the game's rows: [row, value] in each row the value changes in */
type Changes = [number, number][];
interface Recording {
    clock_sha256: string;
    /** The enable windows of the clock that ran, first and last tick: the selected clock of this build can change, the recording stays with its own */
    windows: Record<string, [number, number][]>;
    rows: number;
    events: {did: string; at: number; eggs?: number}[];
    copies: {copy: number; hands: Record<string, Changes>; eggs: Record<string, {input: Changes; output: Changes}>}[];
}

const recordingOf = (name: string) => readCommittedJson<Recording>(path.join(__dirname, "agricultural-science-250-clock-stop-recordings", `${folderOf(name)}.json.zst`));
const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};

/** Row r of the game is the state after tick r - ROW_OF_TICK_0 of the simulator: window tick 0 of the first window cycle shows in row 5 */
const ROW_OF_TICK_0 = 5;
/** Rows of the first bioflux hands, which wait for the belts to fill in three of the five copies */
const BELTS_FULL = 960;
const BIOFLUX_HANDS = ["inserter:1", "inserter:2"];
const EGG = itemRef("pentapod-egg");
const EGG_HANDS = ["inserter:5", "inserter:8"];

function valuesOf(changes: Changes, rows: number): number[] {
    const values = new Array<number>(rows + 1).fill(0);
    changes.forEach(([row, value], i) => values.fill(value, row, changes[i + 1]?.[0] ?? rows + 1));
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

/** The clock without a window from tick `stop` to `start`, then from window tick 0 on, as one long window cycle of `ticks` */
function stoppedWindows(clock: Recording["windows"], stop: number, start: number, ticks: number): Map<string, OpenRange[]> {
    return new Map(Object.entries(clock).map(([inserter, windows]) => {
        const stretched: OpenRange[] = [];
        for (const [from, to] of [[0, stop], [start, ticks]]) {
            for (let cycle = from; cycle < to; cycle += PERIOD) {
                for (const [first, last] of windows) if (cycle + first < to) stretched.push(OpenRange.from(cycle + first, Math.min(cycle + last, to - 1)));
            }
        }
        return [inserter, stretched];
    }));
}

describe.each(CLOCK_STOP_RUNS.filter(run => run.name !== "setup check"))("agricultural science, $name", run => {
    const recording = recordingOf(run.name), at = (did: string) => recording.events.find(event => event.did === did)!.at;
    const stop = at("lock_on") + SWITCH_TICKS, start = at("lock_off") + SWITCH_TICKS;

    test("the simulator holds what the game holds in every hand and egg machine of the five copies", async () => {
        expect(recording.clock_sha256).toBe(CLOCK_SHA256);
        // the simulator puts no eggs into a machine, so a run is compared up to the second stop
        const last = "cure" in run ? at("lock_on_again") : recording.rows, ticks = last - ROW_OF_TICK_0 + 1;
        const config = await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250);
        const stock = runClockOnBuild(config, stoppedWindows(recording.windows, stop - ROW_OF_TICK_0, start - ROW_OF_TICK_0, ticks), ticks, quiet, {
            warmup_window_cycles: 0, simulate_window_cycles: 1, machine_stock: true, stock_detail: "full", factorio_states: false,
        }).machine_stock!;
        const different: string[] = [];
        const compare = (what: string, changes: Changes, simulated: number[], from: number) => {
            const game = valuesOf(changes, recording.rows);
            for (let row = from; row <= last; row++) {
                if (Math.abs(game[row] - simulated[row - ROW_OF_TICK_0]) > 1e-6) return void different.push(`${what} in row ${row}: game ${game[row]}, simulator ${simulated[row - ROW_OF_TICK_0]}`);
            }
        };
        for (const {copy, hands, eggs} of recording.copies) {
            for (const hand of stock.inserters) compare(`copy ${copy} ${hand.inserter_id}`, hands[hand.inserter_id], hand.held, BIOFLUX_HANDS.includes(hand.inserter_id) ? BELTS_FULL : ROW_OF_TICK_0);
            for (const [id, {input, output}] of Object.entries(eggs)) {
                const machine = stock.machines.find(it => it.machine_id === id)!;
                compare(`copy ${copy} ${id} eggs`, input, stockSeriesOf(machine.inputs, EGG)!, ROW_OF_TICK_0);
                compare(`copy ${copy} ${id} output`, output, stockSeriesOf(machine.outputs, EGG)!, ROW_OF_TICK_0);
            }
        }
        expect(recording.copies).toHaveLength(5);
        expect(different).toEqual([]);
    });

    test("the packs of each window cycle in the game", () => {
        for (const {hands} of recording.copies) {
            const output = valuesOf(hands["inserter:12"], recording.rows);
            expect(packsFrom(output, ROW_OF_TICK_0, 5)).toEqual([656, 784, 736, 800, 800]);
            if ("cure" in run) {
                expect(packsFrom(output, start, 10)).toEqual([240, ...Array(9).fill(0)]);
                expect(EGG_HANDS.map(id => valuesOf(hands[id], recording.rows)[at("lock_on_again")])).toEqual([14, 14]);
                expect(packsFrom(output, at("lock_off_again") + SWITCH_TICKS, 6)).toEqual([736, ...Array(5).fill(800)]);
            } else {
                expect(packsFrom(output, start, 10)).toEqual([768, ...Array(9).fill(800)]);
            }
        }
    });
});
