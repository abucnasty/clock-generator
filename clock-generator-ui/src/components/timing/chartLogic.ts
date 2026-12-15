import { formatNumberText } from '../../utils/numberText';
import { shortSwingCount, swingCountText } from '../../utils/swingCounts';
import { timingKey, type Bar, type TimingRow, type TimingView } from './timingRows';

const n = (value: number) => Number.isInteger(value) ? value.toLocaleString('en-US') : formatNumberText(value, { maxDecimals: 2 });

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
export function tiled(bars: Bar[], period: number, domain: { start: number; end: number }): Bar[] {
    if (period <= 0) return bars;
    const out: Bar[] = [];
    const first = Math.floor(domain.start / period) - 1, last = Math.ceil(domain.end / period);
    for (let k = first; k <= last; k++) for (const bar of bars) {
        const start = bar.start + k * period, end = bar.end + k * period;
        if (end > domain.start && start < domain.end) out.push({ ...bar, start, end, own: k === 0 ? undefined : { start: bar.start, end: bar.end } });
    }
    return out;
}

/** The two clocks in compare, by their rank in the rail: "#1", "#7" */
export interface CompareTags { a: string; b: string; periodA: number; periodB: number }

const isWhole = (value: number) => Math.abs(value - Math.round(value)) < 1e-9;

export function recordedSwingText(row: TimingRow, compact = false): string {
    if (row.recordedEnd === undefined) return '';
    const span = { kind: 'recording', ticks: row.recordedEnd } as const;
    if (!compact) return swingCountText(row.swingCount, span);
    const parts = shortSwingCount(row.swingCount, span);
    return parts.count + parts.span;
}

/**
 * What differs on a row between the selected clock (A) and the other (B), in words a reader can act on. Swings are
 * counted over each recording. Enable windows are compared over the longer window cycle.
 */
export function compareNote(view: TimingView, a: TimingRow, b: TimingRow, tags: CompareTags, detailed = false): string {
    const { a: A, b: B, periodA, periodB } = tags;
    const span = Math.max(periodA, periodB);
    if (view === 'activity') {
        if (a.note || b.note || !a.bars.length || !b.bars.length) return '';
        const share = (row: TimingRow) => {
            const recorded = Math.max(1, (row.recordedEnd ?? 1));
            return Math.round(row.bars.filter(bar => bar.state === 'working').reduce((sum, bar) => sum + bar.end - bar.start, 0) / recorded * 100);
        };
        const sa = share(a), sb = share(b);
        if (sa === sb) return `Both work ${sa}% of their recording`;
        return `${B} works ${sb}% of its recording; ${A} ${sa}%`;
    }
    if (view === 'transfers') {
        const na = a.swingCount, nb = b.swingCount;
        if (a.recordedEnd === undefined || b.recordedEnd === undefined || (na === 0 && nb === 0)) return '';
        if (na === nb && a.recordedEnd === b.recordedEnd) {
            const shift = (b.bars[0]?.start ?? 0) - (a.bars[0]?.start ?? 0);
            const count = swingCountText(na, { kind: 'recording', ticks: a.recordedEnd, each: true });
            if (timingKey(a) === timingKey(b)) return detailed ? count : 'Same swings';
            const summary = shift ? `${B} starts ${Math.abs(shift)} ticks ${shift > 0 ? 'later' : 'earlier'}` : 'Different spacing';
            return detailed ? `${count}. ${summary}.` : summary;
        }
        const counts = `${B} ${recordedSwingText(b, !detailed)} · ${A} ${recordedSwingText(a, !detailed)}`;
        if (!detailed) return counts;
        return na * b.recordedEnd === nb * a.recordedEnd ? `${counts}. Same swing rate.` : counts;
    }
    // windows and output cycles: programmed enable windows
    if (a.windowsKey === b.windowsKey && periodA === periodB) return 'Same windows';
    if (b.windowsKey === 'always') return `${B} leaves it always on`;
    if (a.windowsKey === 'always') return `${B} opens ${b.windowCount} ${b.windowCount === 1 ? 'window' : 'windows'} per ${periodB} ticks; ${A} leaves it on`;
    if (b.windowCount === 0) return `${B} never switches it on`;
    const ca = a.windowCount * span / periodA, cb = b.windowCount * span / periodB;
    const plural = (count: number) => count === 1 ? 'window' : 'windows';
    if (ca !== cb) {
        if (periodA === periodB) return `${B} opens ${b.windowCount} ${plural(b.windowCount)} per ${periodB} ticks; ${A} opens ${a.windowCount}`;
        if (isWhole(ca)) return `${B} opens ${b.windowCount} ${plural(b.windowCount)} per ${periodB} ticks; ${A} opens ${n(ca)} in the same span`;
        return `${B} opens ${b.windowCount} ${plural(b.windowCount)} per ${periodB} ticks; ${A} ${a.windowCount} per ${periodA}`;
    }
    // the windows of one window cycle: [window][segment] = [first tick, last tick]
    const windows = (row: TimingRow) => JSON.parse(row.windowsKey) as [number, number][][];
    const on = (row: TimingRow) => windows(row).flat().reduce((sum, [start, end]) => sum + end - start + 1, 0) / Math.max(1, row.windowCount);
    const first = (row: TimingRow) => windows(row)[0]?.[0]?.[0] ?? 0;
    const shift = first(b) - first(a), longer = Math.round(on(b) - on(a));
    const parts = [
        shift ? `opens ${Math.abs(shift)} ticks ${shift > 0 ? 'later' : 'earlier'}` : '',
        longer ? `stays on ${Math.abs(longer)} ticks ${longer > 0 ? 'longer' : 'shorter'} per window` : '',
    ].filter(Boolean);
    return parts.length ? `${B} ${parts.join(' and ')}` : `${B} spaces its windows differently`;
}
