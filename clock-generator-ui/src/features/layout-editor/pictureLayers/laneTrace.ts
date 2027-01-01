import { useSyncExternalStore } from 'react';

export type TracedLane = 1 | 2 | null;

export interface LaneTraceState {
    /** Entity number of the chosen belt piece (stretch) that anchors the followed lane. */
    entity_number: number;
    lane: 1 | 2;
}

let current: LaneTraceState | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

const getSnapshot = () => current;

/** Sets the followed physical lane (`1` or `2`) anchored to `entity_number`, or `null` to clear. */
export function setTracedLane(entity_number: number | null, lane: TracedLane): void {
    const next = entity_number === null || lane === null ? null : { entity_number, lane };
    if (current?.entity_number === next?.entity_number && current?.lane === next?.lane) return;
    current = next;
    for (const listener of listeners) listener();
}

/** Returns the active followed stretch and lane, or `null` when none is followed. */
export function useLaneTraceState(): LaneTraceState | null {
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Returns the followed lane (`1` or `2`) only when anchored to `entity_number`, else `null`. */
export function useTracedLane(entity_number: number | null): TracedLane {
    const state = useLaneTraceState();
    return entity_number !== null && state?.entity_number === entity_number ? state.lane : null;
}
