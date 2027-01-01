import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IncomingBuildLoads, LOADING_INDICATOR_DELAY_MS } from '@/utils/incomingBuildLoad';

/**
 * Shared state for any incoming build currently being fetched or checked.
 * `loading` flips immediately (0 ms) so Generate and Check only disable right away;
 * `visible` waits `LOADING_INDICATOR_DELAY_MS` so instant loads do not flicker the toolbar.
 */
export function useIncomingBuildLoad() {
    const [loading, setLoading] = useState(false);
    const [delayed_visible, setDelayedVisible] = useState(false);
    const tracker_ref = useRef<IncomingBuildLoads | null>(null);
    if (tracker_ref.current === null) {
        tracker_ref.current = new IncomingBuildLoads(active => {
            setLoading(active);
            if (!active) setDelayedVisible(false);
        });
    }

    useEffect(() => {
        if (!loading) return;
        const timer = setTimeout(() => setDelayedVisible(true), LOADING_INDICATOR_DELAY_MS);
        return () => clearTimeout(timer);
    }, [loading]);

    useEffect(() => () => {
        tracker_ref.current?.clear();
    }, []);

    const begin = useCallback(() => tracker_ref.current!.begin(), []);
    const isLoading = useCallback(() => tracker_ref.current!.active, []);

    return {
        loading,
        visible: loading && delayed_visible,
        begin,
        isLoading,
    };
}

/** One active incoming-load slot: starting replaces any earlier handle, and `release` or unmount ends it cleanly. */
export function useIncomingLoadSlot(onBegin?: () => () => void) {
    const end_ref = useRef<(() => void) | null>(null);
    const release = useCallback(() => {
        end_ref.current?.();
        end_ref.current = null;
    }, []);
    const start = useCallback(() => {
        release();
        const done = onBegin?.() ?? (() => {});
        const end = () => {
            if (end_ref.current === end) end_ref.current = null;
            done();
        };
        end_ref.current = end;
        return end;
    }, [onBegin, release]);
    useLayoutEffect(() => release, [release]);
    return useMemo(() => ({ start, release }), [start, release]);
}
