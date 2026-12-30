import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { askEngine } from '@/worker/engineClient';
import { useDismissMessage, useNotify } from '@/hooks/useMessages';
import type { LayoutBuild } from 'clock-generator/browser';
import type { LayoutRead } from '@/worker/layoutTypes';
import type { ConfigFormData } from '@/utils/configForm/formData';

/** A read takes well under a second; the first one after a crash waits for a new worker and its game data */
const READ_LIMIT_MS = 30_000;
const NO_ANSWER = 'the page got no answer.';
const READ_AGAIN = 'Read again';
const readFailed = (reason: string) => `The last change is kept, but the build could not be read after it: ${reason}`;

/**
 * Reads the open build in the worker after each edit. One read runs at a time, and only the newest build waits behind it.
 * `applyRead` gets every answer with the build it was asked for, and drops one that is not of the build as it is now.
 */
export function useLayoutReads(form: ConfigFormData, form_ref: RefObject<ConfigFormData>, applyRead: (build: LayoutBuild, read: LayoutRead) => void, readAgain: () => void) {
    const notify = useNotify();
    const dismiss = useDismissMessage();
    const running_ref = useRef<symbol | null>(null);
    const mounted_ref = useRef(false);
    const layout = form._layout;

    const readNext = useCallback(function readNext() {
        const next = form_ref.current._layout;
        if (running_ref.current !== null || next === undefined || next.read !== null) return;
        const { build } = next;
        const running = Symbol('read');
        running_ref.current = running;
        const end = (read: LayoutRead) => {
            clearTimeout(limit);
            const is_running = running_ref.current === running;
            if (is_running) running_ref.current = null;
            // an answer after the limit still counts, a failure after it was told already
            if (mounted_ref.current && (is_running || read.kind !== 'failed')) applyRead(build, read);
            if (mounted_ref.current && is_running) readNext();
        };
        const limit = setTimeout(() => end({ kind: 'failed', message: NO_ANSWER }), READ_LIMIT_MS);
        askEngine({ kind: 'layout-read', build }).then(end,
            error => end({ kind: 'failed', message: error instanceof Error ? error.message : NO_ANSWER }));
    }, [form_ref, applyRead]);

    useEffect(() => {
        mounted_ref.current = true;
        return () => { mounted_ref.current = false; };
    }, []);
    useEffect(() => { readNext(); }, [layout, readNext]);

    const failure = layout?.read?.kind === 'failed' ? layout.read.message : null;
    useEffect(() => {
        if (failure === null) return;
        const id = notify({ severity: 'error', duration_ms: null, text: readFailed(failure), action: { label: READ_AGAIN, onClick: readAgain } });
        return () => dismiss(id);
    }, [failure, notify, dismiss, readAgain]);
}
