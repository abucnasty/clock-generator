import type { TimelineSeries, TimelineValue } from 'clock-generator/browser';

export interface TimelineRange { start: number; end: number }
export type TimelineSignalGroup = TimelineSeries['group'] | 'transfers' | 'throughput' | 'buffers';
export interface TimelineInspection {
    /** 'states' is accepted for older saved contexts and migrates to Activity with a signal preset. */
    view: 'windows' | 'activity' | 'states' | 'transfers' | 'cycles' | 'replay';
    run: 'clock' | 'plan';
    entityId: string | null;
    tick: number;
    ranges: Partial<Record<'windows' | 'clock' | 'plan', TimelineRange>>;
    signals: TimelineSignalGroup[];
    showConnections?: boolean;
    cycleIndex?: number;
}
const DEFAULT_SIGNALS: TimelineSignalGroup[] = ['state', 'inventory', 'transfers'];
const SIGNAL_GROUPS: TimelineSignalGroup[] = ['state', 'inventory', 'transfers', 'buffers', 'progress', 'hand', 'fuel', 'production', 'throughput'];

export function validInspection(value: unknown): TimelineInspection {
    const input = value && typeof value === 'object' ? value as Partial<TimelineInspection> : {};
    const ranges: TimelineInspection['ranges'] = {};
    for (const key of ['windows', 'clock', 'plan'] as const) {
        const range = input.ranges?.[key];
        if (range && Number.isFinite(range.start) && Number.isFinite(range.end) && range.start >= 0 && range.end > range.start && range.end <= 500_000) ranges[key] = { start: range.start, end: range.end };
    }
    return {
        view: input.view === 'states' ? 'activity' : ['windows', 'activity', 'transfers', 'cycles', 'replay'].includes(input.view ?? '') ? input.view! : 'windows',
        run: input.run === 'plan' ? 'plan' : 'clock',
        entityId: typeof input.entityId === 'string' && /^(machine|inserter|drill|belt|chest):\d+$/.test(input.entityId) ? input.entityId : null,
        tick: typeof input.tick === 'number' && Number.isFinite(input.tick) ? Math.max(0, Math.min(500_000, Math.round(input.tick))) : 0,
        ranges,
        signals: input.view === 'states' ? ['state'] : Array.isArray(input.signals) ? [...new Set(input.signals.filter(group => SIGNAL_GROUPS.includes(group)))] : DEFAULT_SIGNALS,
        showConnections: input.showConnections === true,
        ...(typeof input.cycleIndex === 'number' && Number.isSafeInteger(input.cycleIndex) && input.cycleIndex >= 0 ? { cycleIndex: input.cycleIndex } : {}),
    };
}

export function upperBound(ticks: readonly number[], tick: number): number {
    let lo = 0, hi = ticks.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (ticks[mid] <= tick) lo = mid + 1; else hi = mid; }
    return lo;
}
export function timelineValueAt(series: TimelineSeries, tick: number): TimelineValue | undefined {
    return series.values[Math.max(0, upperBound(series.ticks, tick) - 1)];
}
