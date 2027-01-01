import { useEffect, useMemo, useRef, useState } from 'react';
import type { BeltRateHints, BeltTargetRate, Config } from 'clock-generator/browser';
import { useConfigSnapshot } from '@/hooks/useConfigSnapshot';
import { askEngine } from '@/worker/engineClient';

/** A setpoint that is being typed asks once */
const TYPING_MS = 180;

interface BeltRatesState {
    readonly key: string;
    readonly rates: ReadonlyMap<number, BeltTargetRate> | null;
    readonly error: string | null;
}

export interface BeltTargetRatesView {
    readonly rates: ReadonlyMap<number, BeltTargetRate> | null;
    /** True once the current query has returned a result, including an empty result on a build without belts. */
    readonly settled: boolean;
    /** Engine reason when belt lane rates at the setpoint could not be calculated; null otherwise */
    readonly error: string | null;
}

const errorText = (error: unknown): string =>
    error instanceof Error && error.message.trim().length > 0
        ? error.message
        : 'Could not calculate lane rates at the setpoint.';

/**
 * Items per second carried by each belt and lane at the target setpoint, keyed by `config.belts` ID.
 * Returns `rates: null` while the layer is off, the build is being read again, a question is open, the target is
 * missing, or the answer for the current configuration has not arrived yet, so old numbers are never shown.
 * When the query fails, returns `rates: null` along with the engine's `error` reason.
 */
export function useBeltTargetRates(
    config: Config,
    hints: BeltRateHints | undefined,
    ready: boolean,
    wanted: boolean,
): BeltTargetRatesView {
    const active = wanted && ready;
    const { key: config_key, config: asked } = useConfigSnapshot(config);
    const hints_key = useMemo(() => (hints === undefined ? '' : JSON.stringify(hints)), [hints]);
    const key = `${config_key}|${hints_key}`;
    const [result, setResult] = useState<BeltRatesState | null>(null);
    const was_active = useRef(false);

    useEffect(() => {
        if (!active) {
            was_active.current = false;
            return;
        }
        const delay = was_active.current ? TYPING_MS : 0;
        was_active.current = true;
        let live = true;
        const timer = setTimeout(() => {
            void askEngine({ kind: 'layout-belt-target-rates', config: asked, ...(hints !== undefined && { hints }) }).then(
                list => {
                    if (live) setResult({ key, rates: new Map(list.map(entry => [entry.belt_id, entry])), error: null });
                },
                err => {
                    if (live) setResult({ key, rates: null, error: errorText(err) });
                },
            );
        }, delay);
        return () => { live = false; clearTimeout(timer); };
    }, [active, asked, hints, key]);

    if (!active) return { rates: null, settled: false, error: null };
    return result?.key === key
        ? { rates: result.rates, settled: result.error === null && result.rates !== null, error: result.error }
        : { rates: null, settled: false, error: null };
}
