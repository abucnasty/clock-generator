import { createContext, createRef, useCallback, useLayoutEffect, useMemo, useState, type RefObject } from 'react';

import type { BuildSection } from '@/components/BuildPanel';

type Action = 'source' | 'filters' | 'pickup' | 'belt';
export type ConfigurationTarget = { build: string; revision: number; uuid: string } & (
    | { action: 'filters'; field: RefObject<HTMLButtonElement | null> }
    | { action: Exclude<Action, 'filters'>; field: RefObject<HTMLInputElement | null> }
);

export const ConfigurationFocusContext = createContext<{
    target: ConfigurationTarget | null;
    requestFocus: (uuid: string | undefined, action: Action) => void;
} | null>(null);

// Either trap can still be releasing when the user chooses something else.
// Listen through the final frame, including keyboard and assistive clicks.
export function afterFocusRelease(released: boolean, run: () => void, clear: () => void) {
    const events = ['pointerdown', 'keydown', 'click'];
    const frame = released ? requestAnimationFrame(() => {
        clear();
        run();
    }) : null;
    const cancel = () => {
        if (frame !== null) cancelAnimationFrame(frame);
        clear();
    };
    for (const event of events) document.addEventListener(event, cancel, true);
    return () => {
        if (frame !== null) cancelAnimationFrame(frame);
        for (const event of events) document.removeEventListener(event, cancel, true);
    };
}

// A route from the entity editor already waits for its own exit. Fullscreen
// can still own the focus trap until its separate exit transition completes.
export function useConfigurationFocus(build: string, revision: number, section: BuildSection | null) {
    const [pending, setPending] = useState<ConfigurationTarget | null>(null);
    const [blocked, setBlocked] = useState(false);
    const requestFocus = useCallback((uuid: string | undefined, action: Action) => {
        if (!uuid) return;
        const target = { build, revision, uuid };
        setPending(action === 'filters'
            ? { ...target, action, field: createRef<HTMLButtonElement>() }
            : { ...target, action, field: createRef<HTMLInputElement>() });
    }, [build, revision]);

    const visible = section === 'all' || section === (pending?.action === 'belt' ? 'belts-chests' : 'inserters');
    if (pending && (!visible || pending.build !== build || pending.revision !== revision)) setPending(null);

    useLayoutEffect(() => {
        if (!pending) return;
        return afterFocusRelease(!blocked, () => {
            const control = pending.field.current;
            if (!control) return;
            control.focus();
            document.activeElement?.scrollIntoView({ block: 'center' });
        }, () => setPending(null));
    }, [blocked, pending]);

    const target = blocked ? null : pending;
    const context = useMemo(() => ({ target, requestFocus }), [target, requestFocus]);
    return {
        context,
        onDiagramEnter: () => { setPending(null); setBlocked(true); },
        onDiagramExited: () => setBlocked(false),
    };
}
