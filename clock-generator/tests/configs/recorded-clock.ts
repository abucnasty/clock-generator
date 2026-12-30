import * as fs from "fs";
import * as path from "path";
import type { SerializableClockWindows } from "../../src/crafting/clock/clock";
import { isOfAnotherStrategy } from "../crafting/backward-scheduling-test-helpers";

const RECORD = path.resolve(__dirname, "..", "..", "record");

export interface RecordedClock { readonly id: string; readonly windows: SerializableClockWindows; readonly window_cycle_ticks: number }

/**
 * The selected clock of a job of the record (record/<job>.json), for a test that checks a given clock and makes none. The record is
 * made again when the selected clock changes, so the windows are always those the generator selects.
 */
export function recordedClockOf(job: string): RecordedClock {
    const { selected, selected_windows, alternatives } = readJob(job);
    return { id: selected, windows: windowsOf(selected_windows), window_cycle_ticks: alternatives.find(it => it.id === selected)!.window_cycle_ticks };
}

/**
 * The clock that a job of the record selects when Backward Scheduling makes none, for a test whose subject is what that clock does and
 * the selected clock does not. The record keeps the windows of the selected clock only, so clocks-of-other-strategies.json keeps them
 * where that is one of Backward Scheduling. Throws where the generator no longer makes the kept clock.
 */
export function clockOfAnotherStrategyOf(job: string): RecordedClock {
    if (isOfAnotherStrategy({ id: readJob(job).selected })) return recordedClockOf(job);
    const kept = (JSON.parse(fs.readFileSync(path.join(__dirname, "clocks-of-other-strategies.json"), "utf8")) as Record<string, { id: string; clock_sha256: string; windows: Record<string, string> }>)[job];
    const made = readJob(job).alternatives.find(it => it.clock_sha256 === kept.clock_sha256);
    if (!made) throw new Error(`${job} no longer makes the clock ${kept.id} of clocks-of-other-strategies.json: keep the windows of the one it makes now.`);
    return { id: kept.id, windows: windowsOf(kept.windows), window_cycle_ticks: made.window_cycle_ticks };
}

interface RecordedJob { selected: string; selected_windows: Record<string, string>; alternatives: { id: string; window_cycle_ticks: number; clock_sha256: string }[] }

const readJob = (job: string) => JSON.parse(fs.readFileSync(path.join(RECORD, `${job}.json`), "utf8")) as RecordedJob;

const windowsOf = (ranges_of: Record<string, string>): SerializableClockWindows => Object.fromEntries(Object.entries(ranges_of).map(([id, ranges]) => [id, ranges.split(",").filter(range => range !== "").map(range => {
    const [start, end] = range.split("-").map(Number);
    return { start, end };
})]));
