import { formatNumberText } from '@/utils/numberText';
import { shortSwingCount, swingCountText } from '@/utils/swingCounts';
import { timingKey, type Bar, type TimingRow, type TimingView } from './timingRows';

const n = (value: number) => formatNumberText(value, { useGrouping: Number.isInteger(value) });

/** One copy's missed swings on one inserter, as the engine counts them */
export interface MissedCopy { missed: number; swings: number; copy?: number }
export interface Missed { copies: MissedCopy[]; text: string }

/** "✕ copy 2: 66 · copy 3: 32 of 490" */
export function missedText(miss: Missed): string {
    const swings = new Set(miss.copies.map(copy => copy.swings));
    const parts = miss.copies.map(copy => `${copy.copy !== undefined ? `copy ${copy.copy}: ` : ''}${n(copy.missed)}${swings.size > 1 ? ` of ${n(copy.swings)}` : ''}`);
    return `✕ misses ${parts.join(' · ')}${swings.size === 1 ? ` of ${n([...swings][0])}` : ''}`;
}

/** Programmed bars repeated over the domain: a clock's enable windows repeat every window cycle */
function tiled(bars: Bar[], period: number, domain: { start: number; end: number }): Bar[] {
    if (period <= 0) return bars;
    const out: Bar[] = [];
    const first = Math.floor(domain.start / period) - 1, last = Math.ceil(domain.end / period);
    for (let k = first; k <= last; k++) for (const bar of bars) {
        const start = bar.start + k * period, end = bar.end + k * period;
        if (end > domain.start && start < domain.end) out.push({ ...bar, start, end, own: k === 0 ? undefined : { start: bar.start, end: bar.end } });
    }
    return out;
}

/** The rows of a clock with their programmed bars repeated over the domain: every window cycle, or every cycle of a clock of its own */
export const tiledRows = (rows: TimingRow[], window_cycle_ticks: number, domain: { start: number; end: number }) =>
    rows.map((row): TimingRow => row.repeats ? { ...row, bars: tiled(row.bars, row.own_cycle ?? window_cycle_ticks, domain) } : row);

/** The two clocks in compare, by their rank in the rail: "#1", "#7" */
export interface CompareTags { a: string; b: string; period_a: number; period_b: number }

const isWhole = (value: number) => Math.abs(value - Math.round(value)) < 1e-9;

export function recordedSwingText(row: TimingRow, compact = false): string {
    if (row.recorded_end === undefined) return '';
    const span = { kind: 'recording', ticks: row.recorded_end } as const;
    if (!compact) return swingCountText(row.swing_count, span);
    const parts = shortSwingCount(row.swing_count, span);
    return parts.count + parts.span;
}

/**
 * What differs on a row between the selected clock (A) and the other (B), in words a reader can act on. Swings are
 * counted over each recording. Enable windows are compared over the longer window cycle.
 */
export function compareNote(view: TimingView, a: TimingRow, b: TimingRow, tags: CompareTags, detailed = false): string {
    const { a: A, b: B, period_a, period_b } = tags;
    const span = Math.max(period_a, period_b);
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
            const count = swingCountText(na, { kind: 'recording', ticks: a.recorded_end, each: true });
            if (timingKey(a) === timingKey(b)) return detailed ? count : 'Same swings';
            const summary = shift ? `${B} starts ${Math.abs(shift)} ticks ${shift > 0 ? 'later' : 'earlier'}` : 'Different spacing';
            return detailed ? `${count}. ${summary}.` : summary;
        }
        const counts = `${B} ${recordedSwingText(b, !detailed)} · ${A} ${recordedSwingText(a, !detailed)}`;
        if (!detailed) return counts;
        return na * b.recorded_end === nb * a.recorded_end ? `${counts}. Same swing rate.` : counts;
    }
    // windows and output cycles: programmed enable windows
    if (a.windows_key === b.windows_key && period_a === period_b) return 'Same windows';
    if (b.windows_key === 'always') return `${B} leaves it always on`;
    if (a.windows_key === 'always') return `${B} opens ${b.window_count} ${b.window_count === 1 ? 'window' : 'windows'} per ${period_b} ticks; ${A} leaves it on`;
    if (b.window_count === 0) return `${B} never switches it on`;
    const ca = a.window_count * span / period_a, cb = b.window_count * span / period_b;
    const plural = (count: number) => count === 1 ? 'window' : 'windows';
    if (ca !== cb) {
        if (period_a === period_b) return `${B} opens ${b.window_count} ${plural(b.window_count)} per ${period_b} ticks; ${A} opens ${a.window_count}`;
        if (isWhole(ca)) return `${B} opens ${b.window_count} ${plural(b.window_count)} per ${period_b} ticks; ${A} opens ${n(ca)} in the same span`;
        return `${B} opens ${b.window_count} ${plural(b.window_count)} per ${period_b} ticks; ${A} ${a.window_count} per ${period_a}`;
    }
    // the windows of one window cycle: [window][segment] = [first tick, last tick]
    const windows = (row: TimingRow) => JSON.parse(row.windows_key) as [number, number][][];
    const on = (row: TimingRow) => windows(row).flat().reduce((sum, [start, end]) => sum + end - start + 1, 0) / Math.max(1, row.window_count);
    const first = (row: TimingRow) => windows(row)[0]?.[0]?.[0] ?? 0;
    const shift = first(b) - first(a), longer = Math.round(on(b) - on(a));
    const parts = [
        shift ? `opens ${Math.abs(shift)} ticks ${shift > 0 ? 'later' : 'earlier'}` : '',
        longer ? `stays on ${Math.abs(longer)} ticks ${longer > 0 ? 'longer' : 'shorter'} per window` : '',
    ].filter(Boolean);
    return parts.length ? `${B} ${parts.join(' and ')}` : `${B} spaces its windows differently`;
}
