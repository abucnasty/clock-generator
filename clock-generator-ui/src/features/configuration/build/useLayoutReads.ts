import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { QUERY_LIMIT_MS, QUERY_NO_ANSWER } from '@/hooks/useDelayedEngineQuery';
import { askEngine } from '@/worker/engineClient';
import { useDismissMessage, useNotify } from '@/hooks/useMessages';
import type { LayoutBuild } from 'clock-generator/browser';
import type { LayoutRead } from '@/worker/layoutTypes';
import type { ConfigFormData } from '@/utils/configForm/formData';

const READ_AGAIN = 'Read again';
const readFailed = (reason: string) => `The last change is kept, but the build could not be read after it: ${reason}`;

/**
 * Reads the open build in the worker after each edit. One read runs at a time, and only the newest build waits behind it.
 * `applyRead` gets every answer with the build it was asked for, and drops one that is not of the build as it is now.
 */
export function useLayoutReads(form: ConfigFormData, form_ref: RefObject<ConfigFormData>, applyRead: (build: LayoutBuild, read: LayoutRead) => void, readAgain: () => void, enabled = true) {
    const notify = useNotify();
    const dismiss = useDismissMessage();
    const running_ref = useRef<symbol | null>(null);
    const mounted_ref = useRef(false);
    const layout = form._layout;

    const readNext = useCallback(function readNext() {
        const next = form_ref.current._layout;
        if (!enabled || running_ref.current !== null || next === undefined || next.read !== null) return;
        const { build } = next;
        const running = Symbol('read');
        running_ref.current = running;
        const end = (read: LayoutRead) => {
            clearTimeout(limit);
            const is_running = running_ref.current === running;
            if (is_running) running_ref.current = null;
            // an answer after the limit still counts, a failure after it was told already
            if (mounted_ref.current && (is_running || read?.kind !== 'failed')) applyRead(build, read);
            if (mounted_ref.current && is_running && form_ref.current._layout?.build !== build) readNext();
        };
        const limit = setTimeout(() => end({ kind: 'failed', message: QUERY_NO_ANSWER }), QUERY_LIMIT_MS);
        askEngine({ kind: 'layout-read', build }).then(end,
            error => end({ kind: 'failed', message: error instanceof Error ? error.message : QUERY_NO_ANSWER }));
    }, [enabled, form_ref, applyRead]);

    useEffect(() => {
        mounted_ref.current = true;
        return () => { mounted_ref.current = false; };
    }, []);
    useEffect(() => { readNext(); }, [enabled, layout, readNext]);

    const failure = layout?.read?.kind === 'failed' ? layout.read.message : null;
    useEffect(() => {
        if (failure === null) return;
        // where another message takes the news, Check only and Generate read the build again too
        const id = notify({ severity: 'error', is_news: true, duration_ms: null, text: readFailed(failure), action: { label: READ_AGAIN, onClick: readAgain } });
        return () => dismiss(id);
    }, [failure, notify, dismiss, readAgain]);
}
