import { isPositiveRate } from 'clock-generator/light';
import { useMemo } from 'react';
import type { Config, TargetRateMax } from 'clock-generator/browser';
import { useConfigSnapshot } from './useConfigSnapshot';
import { useDelayedEngineQuery } from './useDelayedEngineQuery';

/** The result of `useTargetRateMax`: the maximum, whether it is for the target typed in, and any failure. */
interface TargetRateMaxResult {
    max: TargetRateMax | null;
    /** False while the answer is for another rate of the same build: the maximum is the same, what it says of the target is not */
    current: boolean;
    failed: boolean;
    late: boolean;
    error: unknown;
}

/**
 * The most the target can be before the engine's feasibility pass refuses it (`targetRateMaxOf`), for the build as it is.
 * Asked after edits settle. While a new answer is on its way, the last one stays only for the same build at another rate,
 * whose maximum does not move; for another build it is dropped at once so an older build's answer is never offered.
 */
export function useTargetRateMax(config: Config, enabled: boolean, attempt = 0, limit_ms?: number, wait_again = 0): TargetRateMaxResult {
    const { key: base_key, config: snapshot } = useConfigSnapshot(config);
    const key = attempt === 0 ? base_key : `${base_key}#${attempt}`;
    // a rate of nothing yet, or not a number, is asked as 1: the maximum is the same, and the engine can work it out
    const build = useMemo(() => JSON.stringify({ ...config, setpoint: { ...config.setpoint, items_per_second: 0 } }), [config]);
    const { answer: max, current, failed, late, error } = useDelayedEngineQuery({
        key, keep_key: build, delay_ms: 200, enabled: enabled && Boolean(snapshot.setpoint.item), limit_ms, wait_again,
        buildQuery: () => ({
            kind: 'target-rate-max',
            config: isPositiveRate(snapshot.setpoint.items_per_second) ? snapshot : { ...snapshot, setpoint: { ...snapshot.setpoint, items_per_second: 1 } },
        }),
    });
    return useMemo(() => ({ max, current, failed, late, error }), [max, current, failed, late, error]);
}
