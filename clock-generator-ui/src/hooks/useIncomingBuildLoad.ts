import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IncomingBuildLoads, LOADING_INDICATOR_DELAY_MS } from '@/utils/incomingBuildLoad';

/**
 * Shared state for any incoming build currently being fetched or checked.
 * `loading` flips immediately (0 ms) so Generate and Check only disable right away;
 * `visible` waits `LOADING_INDICATOR_DELAY_MS` so instant loads do not flicker the toolbar.
 */
export function useIncomingBuildLoad() {
    const [loading, setLoading] = useState(false);
    const [visible, setVisible] = useState(false);
    const [controller] = useState(() => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const clearTimer = () => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        };
        const loads = new IncomingBuildLoads(active => {
            setLoading(active);
            if (!active) {
                clearTimer();
                setVisible(false);
                return;
            }
            if (timer === null) {
                timer = setTimeout(() => {
                    timer = null;
                    if (loads.active) setVisible(true);
                }, LOADING_INDICATOR_DELAY_MS);
            }
        });
        return {
            begin: () => loads.begin(),
            isLoading: () => loads.active,
            dispose: () => {
                clearTimer();
                loads.clear();
            },
        };
    });

    useEffect(() => () => controller.dispose(), [controller]);

    return {
        loading,
        visible: loading && visible,
        begin: controller.begin,
        isLoading: controller.isLoading,
    };
}

/**
 * One active incoming-load slot: starting begins the replacement handle before releasing the previous one
 * so continuous replacement never drops the shared loading state or its visible indicator.
 */
export function useIncomingLoadSlot(onBegin?: () => () => void) {
    const end_ref = useRef<(() => void) | null>(null);
    const release = useCallback(() => {
        end_ref.current?.();
        end_ref.current = null;
    }, []);
    const start = useCallback(() => {
        const previous = end_ref.current;
        const done = onBegin?.() ?? (() => {});
        const end = () => {
            if (end_ref.current === end) end_ref.current = null;
            done();
        };
        end_ref.current = end;
        previous?.();
        return end;
    }, [onBegin]);
    const isActive = useCallback(() => end_ref.current !== null, []);
    useLayoutEffect(() => release, [release]);
    return useMemo(() => ({ start, release, isActive }), [start, release, isActive]);
}
