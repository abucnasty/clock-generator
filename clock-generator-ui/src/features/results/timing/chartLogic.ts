import { formatNumberText, TICK_DECIMALS } from '@/utils/numberText';
import { shortSwingCount, swingCountText } from '@/utils/swingCounts';
import { tickAt } from '@/utils/wakeWindows';
import { DROPS_NOT_RECORDED, timingKey, type Bar, type TimingRow, type TimingView } from './timingRows';

const n = (value: number) => formatNumberText(value, { useGrouping: Number.isInteger(value) });
/** A tick count as the notes beside the chart give it */
export const ticks = (value: number) => formatNumberText(value, { max_decimals: TICK_DECIMALS });

/** One copy's missed swings on one inserter, as the engine counts them */
export interface MissedCopy { missed: number; swings: number; copy?: number }
export interface Missed { copies: MissedCopy[]; text: string }

/** "✕ copy 2: 66 · copy 3: 32 of 490" */
export function missedText(miss: Missed): string {
    const swings = new Set(miss.copies.map(copy => copy.swings));
    const parts = miss.copies.map(copy => `${copy.copy !== undefined ? `copy ${copy.copy}: ` : ''}${n(copy.missed)}${swings.size > 1 ? ` of ${n(copy.swings)}` : ''}`);
    return `✕ misses ${parts.join(' · ')}${swings.size === 1 ? ` of ${n([...swings][0])}` : ''}`;
}

/** Programmed bars repeated over the domain, each at the whole ticks that come by in it: a clock's enable windows repeat every window cycle */
function tiled(bars: Bar[], period: number, domain: { start: number; end: number }): Bar[] {
    if (period <= 0) return bars;
    const out: Bar[] = [];
    const first = Math.floor(domain.start / period) - 1, last = Math.ceil(domain.end / period);
    const inCycle = (bar: Bar, k: number) => ({ start: tickAt(bar.start, k, period), end: tickAt(bar.end, k, period) });
    for (let k = first; k <= last; k++) for (const bar of bars) {
        const { start, end } = inCycle(bar, k);
        if (end > start && end > domain.start && start < domain.end) out.push({ ...bar, start, end, own: k === 0 ? undefined : inCycle(bar, 0) });
    }
    return out;
}

/** The rows of a clock with their programmed bars repeated over the domain: every window cycle, or every cycle of a clock of its own */
export const tiledRows = (rows: TimingRow[], window_cycle_ticks: number, domain: { start: number; end: number }) =>
    rows.map((row): TimingRow => row.repeats ? { ...row, bars: tiled(row.bars, row.own_cycle ?? window_cycle_ticks, domain) } : row);

/** The two clocks in compare, by their rank in the rail: "#1", "#7" */
export interface CompareTags { a: string; b: string; period_a: number; period_b: number }

/** A row's windows as text, without the period that `windows_key` has in front for a clock of its own */
const windowsText = (row: TimingRow) => row.windows_key.replace(/^[\d.]+:/, '');

/** The windows of one period: [window][segment] = [first tick, last tick] */
const windowsOf = (row: TimingRow) => JSON.parse(windowsText(row)) as [number, number][][];
const ticksOn = (window: [number, number][]) => window.reduce((sum, [start, end]) => sum + end - start + 1, 0);

/** Whether two rows are on at the same ticks for good: then their windows also repeat at the greatest common divisor of the two whole periods */
function sameForGood(a: TimingRow, period_a: number, b: TimingRow, period_b: number): boolean {
    if (!Number.isInteger(period_a) || !Number.isInteger(period_b)) return false;
    let repeat = period_a;
    for (let rest = period_b; rest > 0;) [repeat, rest] = [rest, repeat % rest];
    const [in_a, in_b] = [[a, period_a] as const, [b, period_b] as const].map(([row, period]) => {
        const windows = windowsOf(row);
        if (windows.some(window => ticksOn(window) === period)) return 'on';
        const places = new Set(windows.map(window => `${window[0][0] % repeat}+${ticksOn(window)}`));
        return places.size * period === windows.length * repeat ? [...places].sort().join() : null;
    });
    return in_a !== null && in_a === in_b;
}

export function recordedSwingText(row: TimingRow, compact = false): string {
    if (row.recorded_end === undefined) return '';
    if (row.kind === 'drill') return DROPS_NOT_RECORDED;
    const span = { ticks: row.recorded_end };
    if (!compact) return swingCountText(row.swing_count, span);
    const parts = shortSwingCount(row.swing_count, span);
    return parts.count + parts.span;
}

/**
 * What differs on a row between the selected clock (A) and the other (B), in words a reader can act on. Swings are
 * counted over each recording. Enable windows are compared over the period of each row: its own clock's, else the window cycle.
 */
export function compareNote(view: TimingView, a: TimingRow, b: TimingRow, tags: CompareTags, detailed = false): string {
    const { a: A, b: B } = tags;
    if (view === 'activity') {
        if (a.note || b.note || !a.bars.length || !b.bars.length) return '';
        const share = (row: TimingRow) => {
            const recorded = Math.max(1, (row.recorded_end ?? 1));
            return Math.round(row.bars.filter(bar => bar.state === 'working').reduce((sum, bar) => sum + bar.end - bar.start, 0) / recorded * 100);
        };
        const sa = share(a), sb = share(b);
        if (sa === sb) return `Both work ${sa}% of their recording`;
        return `${B} works ${sb}% of its recording; ${A} ${sa}%`;
    }
    if (view === 'transfers') {
        const na = a.swing_count, nb = b.swing_count;
        if (a.recorded_end === undefined || b.recorded_end === undefined || (na === 0 && nb === 0)) return '';
        if (na === nb && a.recorded_end === b.recorded_end) {
            const shift = (b.bars[0]?.start ?? 0) - (a.bars[0]?.start ?? 0);
            const count = swingCountText(na, { ticks: a.recorded_end, each: true });
            if (timingKey(a) === timingKey(b)) return detailed ? count : 'Same swings';
            const summary = shift ? `${B} starts ${Math.abs(shift)} ticks ${shift > 0 ? 'later' : 'earlier'}` : 'Different spacing';
            return detailed ? `${count}. ${summary}.` : summary;
        }
        const counts = `${B} ${recordedSwingText(b, !detailed)} · ${A} ${recordedSwingText(a, !detailed)}`;
        if (!detailed) return counts;
        return na * b.recorded_end === nb * a.recorded_end ? `${counts}. Same swing rate.` : counts;
    }
    // windows and output cycles: programmed enable windows
    const period_a = a.own_cycle ?? tags.period_a, period_b = b.own_cycle ?? tags.period_b;
    if (windowsText(a) === windowsText(b) && period_a === period_b) return 'Same windows';
    if (b.windows_key === 'always') return `${B} leaves it always on`;
    const uncounted = a.uncounted || b.uncounted;
    if (a.windows_key === 'always') return uncounted ? '' : `${B} opens ${b.window_count} ${b.window_count === 1 ? 'window' : 'windows'} per ${ticks(period_b)} ticks; ${A} leaves it on`;
    if (b.window_count === 0) return `${B} never switches it on`;
    if (uncounted) return '';
    if (sameForGood(a, period_a, b, period_b)) return 'Same windows';
    // the windows of A in one period of B, whole but for the rounding of a fractional period
    const exact = a.window_count * period_b / period_a, a_count = Math.abs(exact - Math.round(exact)) < 1e-6 ? Math.round(exact) : exact;
    const plural = (count: number) => count === 1 ? 'window' : 'windows';
    if (a_count !== b.window_count) {
        if (period_a === period_b) return `${B} opens ${b.window_count} ${plural(b.window_count)} per ${ticks(period_b)} ticks; ${A} opens ${a.window_count}`;
        if (Number.isInteger(a_count)) return `${B} opens ${b.window_count} ${plural(b.window_count)} per ${ticks(period_b)} ticks; ${A} opens ${n(a_count)} in the same span`;
        return `${B} opens ${b.window_count} ${plural(b.window_count)} per ${ticks(period_b)} ticks; ${A} ${a.window_count} per ${ticks(period_a)}`;
    }
    const on = (row: TimingRow) => ticksOn(windowsOf(row).flat()) / Math.max(1, row.window_count);
    const first = (row: TimingRow) => windowsOf(row)[0]?.[0]?.[0] ?? 0;
    const shift = first(b) - first(a), longer = Math.round(on(b) - on(a));
    const parts = [
        shift ? `opens ${Math.abs(shift)} ticks ${shift > 0 ? 'later' : 'earlier'}` : '',
        longer ? `stays on ${Math.abs(longer)} ticks ${longer > 0 ? 'longer' : 'shorter'} per window` : '',
    ].filter(Boolean);
    return parts.length ? `${B} ${parts.join(' and ')}` : `${B} spaces its windows differently`;
}
