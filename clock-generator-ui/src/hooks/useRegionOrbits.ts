import type { Config, FoundOrbit } from 'clock-generator/browser';
import { useConfigSnapshot } from './useConfigSnapshot';
import { useDelayedEngineQuery } from './useDelayedEngineQuery';

/**
 * A read-only worker query for the copied regions of the build, which the Layout view tints. `orbits` is null while the
 * answer is loading, where the build has none and where the engine could not answer: the view draws no region then.
 */
export function useRegionOrbits(config: Config, enabled = true): FoundOrbit[] | null {
    const { key, config: asked } = useConfigSnapshot(config);
    return useDelayedEngineQuery({ key, delay_ms: 180, enabled, buildQuery: () => ({ kind: 'region-orbits', config: asked }) }).answer;
}
