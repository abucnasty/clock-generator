import { useMemo, useState } from 'react';
import { RANKING_MODEL, type RankingModelId } from 'clock-generator/light';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { clockTableOf, heldOrderOf, type ClockTable } from './clockTable';

/**
 * The displayed clock table for a listing, holding row order while a run adds clocks, re-sorting immediately when
 * the ranking model changes, and sorting by rank once the run ends.
 */
export function useClockTable(
    alternatives: ClockAlternativeView[],
    running: boolean,
    ranking_model: RankingModelId = RANKING_MODEL.short_name,
): ClockTable {
    const [held, setHeld] = useState<{ model: RankingModelId; keys: readonly string[] }>({ model: ranking_model, keys: [] });
    const base_keys = held.model === ranking_model ? held.keys : [];
    const next_keys = running ? heldOrderOf(base_keys, alternatives, ranking_model) : [];
    const changed = held.model !== ranking_model || next_keys.length !== held.keys.length || next_keys.some((id, at) => id !== held.keys[at]);
    if (changed) {
        setHeld({ model: ranking_model, keys: next_keys });
    }
    const order = running ? (changed ? next_keys : held.keys) : undefined;
    return useMemo(() => clockTableOf(alternatives, order, ranking_model), [alternatives, order, ranking_model]);
}
