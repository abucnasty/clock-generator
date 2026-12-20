import { useMemo, useState } from 'react';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { clockTableOf, heldOrderOf, type ClockTable } from './clockTable';

/**
 * The displayed clock table for a listing, holding row order while a run adds clocks and sorting by rank once the run ends.
 */
export function useClockTable(alternatives: ClockAlternativeView[], running: boolean): ClockTable {
    const [held, setHeld] = useState<readonly string[]>([]);
    const next = running ? heldOrderOf(held, alternatives) : [];
    const changed = next.length !== held.length || next.some((id, at) => id !== held[at]);
    if (changed) {
        setHeld(next);
    }
    const order = running ? (changed ? next : held) : undefined;
    return useMemo(() => clockTableOf(alternatives, order), [alternatives, order]);
}
