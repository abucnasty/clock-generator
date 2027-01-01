import { useEffect, useMemo, useRef, useState } from 'react';
import type { BeltDropLanding, BeltTargetRate, Config } from 'clock-generator/browser';
import { useConfigSnapshot } from '@/hooks/useConfigSnapshot';
import { askEngine } from '@/worker/engineClient';

/** A setpoint that is being typed asks once */
const TYPING_MS = 180;

interface BeltRatesState {
    readonly key: string;
    readonly rates: ReadonlyMap<number, BeltTargetRate> | null;
}

/**
 * Items per second carried by each belt and lane at the target setpoint, keyed by `config.belts` ID.
 * Returns `null` while the layer is off, the build is being read again, a question is open, the target is missing,
 * or the answer for the current configuration has not arrived yet, so old numbers are never shown.
 */
export function useBeltTargetRates(
    config: Config,
    drop_landings: readonly BeltDropLanding[],
    ready: boolean,
    wanted: boolean,
): ReadonlyMap<number, BeltTargetRate> | null {
    const active = wanted && ready;
    const { key: config_key, config: asked } = useConfigSnapshot(config);
    const landings_key = useMemo(() => JSON.stringify(drop_landings), [drop_landings]);
    const key = `${config_key}|${landings_key}`;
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
            void askEngine({ kind: 'layout-belt-target-rates', config: asked, ...(drop_landings.length > 0 && { drop_landings }) }).then(
                list => {
                    if (live) setResult({ key, rates: new Map(list.map(entry => [entry.belt_id, entry])) });
                },
                () => {
                    if (live) setResult({ key, rates: null });
                },
            );
        }, delay);
        return () => { live = false; clearTimeout(timer); };
    }, [active, asked, drop_landings, key]);

    if (!active) return null;
    return result?.key === key ? result.rates : null;
}
