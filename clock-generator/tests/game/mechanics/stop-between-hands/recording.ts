import path from "path";
import {readCommittedJson} from "../../../committed-data.cjs";

export interface Row {tick: number; cycle: number; clock: number; plates: number; gears: number; plate_hand: number; gear_hand: number; crafts: number; chest: number}

export interface StopRecording {
    info: {version: string; speed: number; quality: string; capacities: {plates: number; gears: number}};
    /** The columns of `rows` */
    columns: (keyof Row)[];
    /** A row for every tick in which anything but the tick and the clock changed */
    rows: number[][];
    /** The ticks in which the plate chest was emptied and filled again, by stop */
    stops: {off: number; on: number}[];
    finished: boolean;
}

export const RECORDING = path.join(__dirname, "recordings", "gears.json.zst");
export const loadRecording = () => readCommittedJson(RECORDING) as StopRecording;
export const rowsOf = ({columns, rows}: StopRecording) => rows.map(row => Object.fromEntries(columns.map((column, k) => [column, row[k]])) as unknown as Row);

/** The gears the output inserter puts down in each of the first `cycles` window cycles */
export function gearsByCycle(recording: StopRecording, cycles: number): number[] {
    const sums = Array<number>(cycles).fill(0);
    let before = 0;
    for (const {cycle, gear_hand} of rowsOf(recording)) {
        if (gear_hand < before && cycle < cycles) sums[cycle] += before - gear_hand;
        before = gear_hand;
    }
    return sums;
}
