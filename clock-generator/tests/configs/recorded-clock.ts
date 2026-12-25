import * as fs from "fs";
import * as path from "path";
import type { SerializableClockWindows } from "../../src/crafting/clock/clock";

const RECORD = path.resolve(__dirname, "..", "..", "record");

export interface RecordedClock { readonly id: string; readonly windows: SerializableClockWindows; readonly window_cycle_ticks: number }

/**
 * The selected clock of a job of the record (record/<job>.json), for a test that checks a given clock and makes none. The record is
 * made again when the selected clock changes, so the windows are always those the generator selects.
 */
export function recordedClockOf(job: string): RecordedClock {
    const record = JSON.parse(fs.readFileSync(path.join(RECORD, `${job}.json`), "utf8")) as {
        selected: string; selected_windows: Record<string, string>; alternatives: { id: string; window_cycle_ticks: number }[] };
    const windows = Object.fromEntries(Object.entries(record.selected_windows).map(([id, ranges]) => [id, ranges.split(",").filter(range => range !== "").map(range => {
        const [start, end] = range.split("-").map(Number);
        return { start, end };
    })]));
    return { id: record.selected, windows, window_cycle_ticks: record.alternatives.find(it => it.id === record.selected)!.window_cycle_ticks };
}
