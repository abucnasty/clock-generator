import { useSyncExternalStore } from 'react';

export type TracedLane = 1 | 2 | null;

interface LaneTraceState {
    belt_key: string;
    lane: 1 | 2;
}

let current: LaneTraceState | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

const getSnapshot = () => current;

/** Sets the followed physical lane (`1` or `2`) for `belt_key`, or `null` for the whole belt. */
export function setTracedLane(belt_key: string | null, lane: TracedLane): void {
    const next = belt_key === null || lane === null ? null : { belt_key, lane };
    if (current?.belt_key === next?.belt_key && current?.lane === next?.lane) return;
    current = next;
    for (const listener of listeners) listener();
}

/** Returns the followed lane (`1` or `2`) if it belongs to `belt_key`, else `null`. */
export function useTracedLane(belt_key: string | null): TracedLane {
    const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    return belt_key !== null && state?.belt_key === belt_key ? state.lane : null;
}
