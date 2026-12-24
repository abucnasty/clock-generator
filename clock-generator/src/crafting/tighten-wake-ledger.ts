import { FactorioInserterState as State } from '../state/factorio-state-names';
import type { SerializableClockWindows } from './clock';
import type { WakeUpListeners } from './inserter-counters';
import type { StockRecording } from './machine-stock';
import type { WindowRange } from './timetable';
import { WATCHED_END } from './wake-ups-types';

/** What one inserter does in each tick of the window cycle, over every window cycle counted */
interface InserterPhases {
    /** A wake-up counted falls on the tick */
    wakes: Uint8Array;
    /** Not asleep on a list after the tick */
    awake: Uint8Array;
    /** Neither asleep nor waiting with the hand it had */
    busy: Uint8Array;
}

export type WakeLedger = ReadonlyMap<string, InserterPhases>;

const phaseOf = (tick: number, period: number) => ((tick % period) + period) % period;

/** Counts a run with `count` and gives where in the window cycle its wake-ups fell; `offset` is the tick of the run at which its clock stands at 0 */
export function withWakeLedger<T>(stock: StockRecording, from_tick: number, to_tick: number, period: number, offset: number,
    count: (told: WakeUpListeners) => T): { counted: T; ledger: WakeLedger } {
    const asleep = new Map(stock.inserters.map(it => [it.inserter_id, new Uint8Array(to_tick)]));
    const ledger = new Map<string, InserterPhases>(stock.inserters.map(it =>
        [it.inserter_id, { wakes: new Uint8Array(period), awake: new Uint8Array(period), busy: new Uint8Array(period) }]));
    const counted = count({
        onWake: (id, tick) => {
            const phases = ledger.get(id);
            if (phases !== undefined) phases.wakes[phaseOf(tick - offset, period)] = 1;
        },
        onAsleep: (id, tick, to) => { asleep.get(id)?.fill(1, tick, to); },
    });
    for (const { inserter_id, factorio_state, held } of stock.inserters) {
        const sleeps = asleep.get(inserter_id)!, { awake, busy } = ledger.get(inserter_id)!;
        for (let tick = Math.max(1, from_tick); tick < to_tick; tick++) {
            if (sleeps[tick] === 1) continue;
            const phase = phaseOf(tick - offset, period);
            awake[phase] = 1;
            const state = factorio_state[tick];
            if (state !== State.DISABLED_BY_CONTROL_BEHAVIOR && WATCHED_END[state] === undefined || held[tick] !== held[tick - 1]
                || tick + 1 < to_tick && held[tick + 1] !== held[tick]) busy[phase] = 1;
        }
    }
    return { counted, ledger };
}

function openTicks(ranges: readonly WindowRange[], period: number): Uint8Array {
    const open = new Uint8Array(period);
    for (const { start, end } of ranges) for (let tick = start; tick <= end; tick++) open[phaseOf(tick, period)] = 1;
    return open;
}

/**
 * Whether narrowing the windows `from`, whose run the ledger is of, to `to` can save a wake-up. It can where the run changes: an
 * inserter is busy or is woken in a tick it loses, or a window that a wake-up follows while the inserter is off now ends before
 * the inserter sleeps. A change saves none where no wake-up falls between the opening of a window it cuts and the next opening.
 */
export function narrowingCanSave(ledger: WakeLedger, from: SerializableClockWindows, to: SerializableClockWindows, period: number): boolean {
    return Object.entries(to).some(([id, ranges]) => {
        if (ranges === from[id]) return false;
        const phases = ledger.get(id);
        if (phases === undefined) return true;
        const { wakes, awake, busy } = phases;
        const was = openTicks(from[id], period), is = openTicks(ranges, period);
        const before = (tick: number) => (tick + period - 1) % period;
        const after = (tick: number) => (tick + 1) % period;
        const wokenFromItsOpening = (tick: number): boolean => {
            let at = tick;
            while (was[before(at)] && before(at) !== tick) at = before(at);
            for (let steps = 0, closed = false; steps <= period; steps++, at = after(at)) {
                if (wakes[at]) return true;
                if (!was[at]) closed = true;
                else if (closed) break;
            }
            return false;
        };
        let changes = false;
        for (let tick = 0; tick < period; tick++) {
            if (is[tick] && !was[tick]) return true;
            if (was[tick] && !is[tick] && (busy[tick] || wakes[tick] || wakes[after(tick)])) changes = true;
            if (!was[tick] && wakes[tick]) {
                let end = before(tick);
                while (end !== tick && !was[end]) end = before(end);
                if (is[end]) continue;
                while (was[end] && !is[end] && end !== tick) end = before(end);
                if (!was[end] || awake[end]) changes = true;
            }
        }
        // one tick of each block of lost ticks: the blocks of a window share its opening
        return changes && was.some((open, tick) => open === 1 && is[tick] === 0 && (tick === 0 || was[tick - 1] === 0 || is[tick - 1] === 1) && wokenFromItsOpening(tick));
    });
}
