import type { ClockAlternativeView } from '@/worker/resultTypes';
import { lastTickOf, normalizeWindows, tickAt, untilOf } from '@/utils/wakeWindows';

/** `on` holds entity ids ("inserter:1", "drill:1"): an inserter and a drill can have the same number */
export interface EnableChange { tick: number; on: string[]; changed: boolean }

/**
 * Sweep inclusive window endpoints. Keep handoffs even if the number enabled stays constant. An inserter with a clock of its
 * own (`inserter_clocks`) repeats its windows on that clock, as its row does (`rowsOf`).
 */
export function enableChanges(ids: string[], windows: ClockAlternativeView['clockWindows'], window_ticks: number, range: { start: number; end: number },
    inserter_clocks?: ClockAlternativeView['inserterClocks']): EnableChange[] {
    if (lastTickOf(window_ticks) < 0) return [];
    const domain = { start: Math.floor(range.start), end: Math.ceil(range.end) };
    const edges = new Map<number, Map<string, boolean>>();
    const active = new Set<string>();
    const edge = (tick: number, id: string, enabled: boolean) => {
        if (tick < domain.start || tick >= domain.end) return;
        if (!edges.has(tick)) edges.set(tick, new Map());
        edges.get(tick)!.set(id, enabled);
    };
    edges.set(domain.start, new Map());
    for (const id of ids) {
        const control = inserter_clocks?.[id], own_clock = control?.own_clock ? control : undefined;
        const raw = own_clock ? own_clock.windows ?? [own_clock.window] : windows[id];
        if (!raw) { active.add(id); continue; }
        const period = own_clock?.modulus ?? window_ticks;
        const segments = normalizeWindows(raw, period).flatMap(window => window.segments);
        // Apply starts last so a window spanning the seam remains on.
        for (let cycle = Math.floor(domain.start / period) - 1; cycle * period < domain.end; cycle++) {
            const spans = segments.map(segment => ({ start: tickAt(segment.start, cycle, period), end: tickAt(untilOf(segment), cycle, period) }))
                .filter(span => span.end > span.start);
            if (spans.some(span => span.start < domain.start && domain.start <= span.end)) active.add(id);
            for (const span of spans) edge(span.end, id, false);
            for (const span of spans) edge(span.start, id, true);
        }
    }
    const changes: EnableChange[] = [];
    for (const [tick, toggles] of [...edges].sort(([a], [b]) => a - b)) {
        let changed = false;
        for (const [id, enabled] of toggles) {
            if (active.has(id) !== enabled) changed = true;
            if (enabled) active.add(id);
            else active.delete(id);
        }
        if (changed || tick === domain.start) changes.push({ tick, changed, on: ids.filter(id => active.has(id)) });
    }
    return changes;
}

export function adjacentChange(changes: EnableChange[], tick: number, direction: -1 | 1) {
    return direction === 1 ? changes.find(change => change.tick > tick)?.tick
        : changes.reduce<number | undefined>((last, change) => change.changed && change.tick < tick ? change.tick : last, undefined);
}
