import type { Config } from "../../config";
import type { OpenRange } from "../../data-types";
import type { SerializableClockWindows } from "../clock/clock";
import { inserterEnds } from "../wake-ups/inserter-counters";
import type { StockRecording } from "../wake-ups/machine-stock";
import { noteRunOfOneCopy, timedCheck } from "./maker-log";
import type { FractionalSwings } from "../plan/unclocked-run-types";
import { type InserterTimetableRecord, timetableOf, type TimetableLine, windowRangesOf } from "./timetable";
import { type Ledger, ledgerOfStock } from "../wake-ups/wake-ledger";

/**
 * What the maker log reads of the run of one copy whose wakeups the record holds (the long run of the clock-only check,
 * `runAsBuiltCheck`), only where a log asks for it: the timetable of the run and the ledger of its wakeups, over the ticks the
 * wakeups are counted on. Nothing here changes the run, and nothing of it reaches a result.
 */

/** What the log kept of a run of one copy */
export interface OneCopyForLog {
    window_cycle_ticks: number;
    /** The timetable over the ticks the wakeups are counted on; null where it could not be read (`errors`) */
    timetable: TimetableLine | null;
    /** The ticks of the run before the first tick of its stock: the warm-up. The timetable's ticks are the run's, the ledger's the stock's */
    ticks_before_stock: number | null;
    ledger: Ledger | null;
    errors: string[];
}

/** How a listed clock is run on one copy, as its long run was made: what the repeat check runs again */
export interface ClockRunForLog {
    /** The config the clock was planned on, with its output swings */
    config: Config;
    windows: SerializableClockWindows;
    window_cycle_ticks: number;
    expected_output_items: number;
    long_run_ticks: number;
    swings: FractionalSwings;
}

/** A part of the log, made where it can be: an error of it goes to `errors` */
function made<T>(make: () => T, errors: string[]): T | null {
    try {
        return make();
    } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
        return null;
    }
}

/**
 * Keep the timetable from the last one-copy check and its recorded stock alongside the wake-up count.
 */
export function runOfOneCopyForLog(config: Config, windows: ReadonlyMap<string, readonly OpenRange[]>, window_cycle_ticks: number): {
    keepTimetable?: (records: InserterTimetableRecord[]) => void;
    /** `stock`: all that was recorded; the wakeups are counted over its ticks from `from_tick` up to `to_tick` */
    keep: (wake_ups: object, stock: StockRecording, from_tick: number, to_tick: number) => void;
} {
    // a record for each run the check makes: it can run the clock again for longer and keep the first run
    const records: InserterTimetableRecord[][] = [];
    const whole = Number.isInteger(window_cycle_ticks);
    return {
        ...(whole && { keepTimetable: (read: InserterTimetableRecord[]) => { records.push(read); } }),
        keep: (wake_ups, stock, from_tick, to_tick) => timedCheck("timetable", () => {
            const errors: string[] = [];
            const ledger = made(() => ledgerOfStock({ ...stock, ticks: to_tick }, inserterEnds(config), from_tick), errors);
            let timetable: TimetableLine | null = null;
            let ticks_before_stock: number | null = null;
            if (!whole) {
                errors.push(`no timetable of a window cycle of ${window_cycle_ticks} ticks: it reads whole ticks`);
            } else if (records.length === 0) {
                errors.push("no record of the timetable was made");
            } else {
                // the record of the run whose stock this is, and the run's tick of the stock's first: the stock starts after the
                // warm-up, and a run that repeats keeps only the ticks it is judged on, so the run's ticks of the stock are found
                // where every hand of the stock is the record's: the stock's last tick is the record's too, or, where the run
                // stepped on after its stock, it is looked for from the run's start
                const linedUp = (read: InserterTimetableRecord[]): number | null => {
                    if (read.length === 0) return null;
                    const pairs = stock.inserters.map(series => ({ series, record: read.find(it => it.copy === 0 && it.inserter_id === series.inserter_id) }));
                    if (pairs.some(pair => pair.record === undefined)) return null;
                    const fits = (shift: number) => pairs.every(({ series, record }) => {
                        for (let tick = 0; tick < stock.ticks; tick++) if (record!.heldAt(tick + shift) !== series.held[tick]) return false;
                        return true;
                    });
                    const end = read[0].last_tick - (stock.ticks - 1);
                    if (fits(end)) return end;
                    for (let shift = read[0].first_tick; shift < end; shift++) {
                        if (!fits(shift)) continue;
                        // a fit at another place in the window cycle would name other windows: the record cannot be read then
                        for (let other = shift + 1; other < Math.min(end, shift + window_cycle_ticks); other++) if (fits(other)) return null;
                        return shift;
                    }
                    return null;
                };
                const reads = records;
                const read = reads.find(it => linedUp(it) !== null);
                if (read === undefined) {
                    errors.push(`the record of the timetable does not line up with the run's stock (${reads.length} of ${records.length} runs read)`);
                } else {
                    const shift = linedUp(read)!;
                    ticks_before_stock = shift;
                    timetable = made(() => timetableOf({ records: read, windows: windowRangesOf(windows), window_cycle_ticks, from: from_tick + shift, to: to_tick + shift,
                        needed_from: Math.min(...read.map(it => it.first_tick)) }), errors);
                }
            }
            noteRunOfOneCopy(wake_ups, { window_cycle_ticks, timetable, ticks_before_stock, ledger, errors });
        }),
    };
}
