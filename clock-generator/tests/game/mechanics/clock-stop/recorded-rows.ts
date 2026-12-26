import path from "node:path";
import {config_paths} from "../../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../../src/config/loader";
import {runClockOnBuild} from "../../../../src/crafting/trial/trial-core";
import {stockSeriesOf} from "../../../../src/crafting/wake-ups/machine-stock";
import {itemRef} from "../../../../src/data/item-ref";
import {OpenRange} from "../../../../src/data-types";
import {readCommittedJson} from "../../../committed-data.cjs";
import {PERIOD} from "../../builds/agricultural-science-250-clock-stop";
import {setAlwaysOn, type Recorded} from "./always-on";

interface Recording {
    clock: {clock_sha256: string; windows: Record<string, {start_inclusive: number; end_inclusive: number}[]>};
    recorded: Recorded;
}

export const readRecording = (name: string) => readCommittedJson<Recording>(path.join(__dirname, "recordings", `${name}.json.zst`));

const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};
export const COPIES = [1, 2, 3, 4, 5];
const EGG = "pentapod-egg";

/** Row r of the game is the state after tick r - ROW_OF_TICK_0 of the simulator: window tick 0 of the first window cycle shows in row 5 */
export const ROW_OF_TICK_0 = 5;
/** The simulated ticks that a recording has a row for */
const ticksOf = (recorded: Recorded) => recorded.rows - ROW_OF_TICK_0 + 1;

/** What is compared: every hand but those at the belts, which differ between the copies as well, and the eggs into and out of both egg biochambers */
export const COMPARED = [...[3, 4, 5, 6, 7, 8, 9, 10, 12].map(id => `hand_${id}`), ...[3, 4].flatMap(id => [`m${id}_in_${EGG}`, `m${id}_out`])];

/** The value of a column in each row, from row 1 on */
export function rowsOf(recorded: Recorded, column: string): number[] {
    const changes = recorded.changes[column], values = new Array<number>(recorded.rows + 1).fill(0);
    for (let i = 0, row = 0; i < changes.length; i += 2) {
        row += changes[i];
        values.fill(changes[i + 1], row, i + 2 < changes.length ? row + changes[i + 2] : undefined);
    }
    return values;
}

/** The clock without a window during the stops ([first row without a window, row of window tick 0 again]) and with window tick 0 after each, as one long window cycle */
function stoppedWindows({clock, recorded}: Recording, stops: readonly number[][]): Map<string, OpenRange[]> {
    const edges = [ROW_OF_TICK_0, ...stops.flat(), ROW_OF_TICK_0 + ticksOf(recorded)].map(row => row - ROW_OF_TICK_0);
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

/** The simulated value of each compared column in the rows of the recording, from the same start and with the same stops */
export async function simulatedRows(recording: Recording, stops: readonly number[][] = []): Promise<Record<string, number[]>> {
    const config = setAlwaysOn(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250));
    const stock = runClockOnBuild(config, stoppedWindows(recording, stops), ticksOf(recording.recorded), quiet, {
        warmup_window_cycles: 0, simulate_window_cycles: 1, machine_stock: true, stock_detail: "full", factorio_states: false,
    }).machine_stock!;
    const simulated: Record<string, number[]> = {}, before = new Array<number>(ROW_OF_TICK_0).fill(0);
    for (const {inserter_id, held} of stock.inserters) simulated[inserter_id.replace("inserter:", "hand_")] = [...before, ...held!];
    for (const id of [3, 4]) {
        const machine = stock.machines.find(it => it.machine_id === `machine:${id}`)!;
        simulated[`m${id}_in_${EGG}`] = [...before, ...stockSeriesOf(machine.inputs, itemRef(EGG))!];
        simulated[`m${id}_out`] = [...before, ...stockSeriesOf(machine.outputs, itemRef(EGG))!];
    }
    return simulated;
}

/** The rows in which a copy of the game holds something else than the simulator, or the simulator has no value */
export function differentRows(recorded: Recorded, copy: number, column: string, simulated: Record<string, number[]>): number[] {
    const game = rowsOf(recorded, `c${copy}_${column}`), rows: number[] = [];
    for (let row = ROW_OF_TICK_0; row <= recorded.rows; row++) if (!(Math.abs(game[row] - simulated[column][row]) <= 1e-6)) rows.push(row);
    return rows;
}
