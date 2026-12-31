import { useEffect, useRef, useState } from 'react';
import { askEngine } from '../worker/engineClient';
import type { EngineAnswers, EngineQuery } from '../worker/types';

interface DelayedQueryOptions<Q extends EngineQuery> {
    key: string;
    delay_ms: number;
    enabled: boolean;
    buildQuery: () => Q;
    /** Coarser key that retains the previous answer while a new question with the same `keep_key` waits. */
    keep_key?: string;
    isEqual?: (previous: EngineAnswers[Q['kind']], next: EngineAnswers[Q['kind']]) => boolean;
    /** Handles an active rejection; when `keep_on_error` is true, existing state stays untouched. */
    onError?: (error: unknown) => void;
    keep_on_error?: boolean;
}

/** Debounces a read-only engine query, drops superseded or unmounted replies, and tracks answer freshness. */
export function useDelayedEngineQuery<Q extends EngineQuery>(options: DelayedQueryOptions<Q>) {
    type Answer = EngineAnswers[Q['kind']];
    const { key, delay_ms, enabled, keep_key = key, keep_on_error = false } = options;
    const [result, setResult] = useState<
        | { key: string; keep_key: string; status: 'ok'; answer: Answer }
        | { key: string; keep_key: string; status: 'error'; error: unknown }
        | null
    >(null);
    const latest = useRef(options);
    useEffect(() => { latest.current = options; });

    useEffect(() => {
        if (!enabled) return;
        let active = true;
        const timer = setTimeout(() => {
            askEngine(latest.current.buildQuery()).then(
                answer => {
                    if (!active) return;
                    setResult(previous => previous?.status === 'ok' && previous.key === key && previous.keep_key === keep_key
                        && latest.current.isEqual?.(previous.answer, answer) ? previous : { key, keep_key, status: 'ok', answer });
                },
                error => {
                    if (!active) return;
                    latest.current.onError?.(error);
                    if (!keep_on_error) setResult({ key, keep_key, status: 'error', error });
                },
            );
        }, delay_ms);
        return () => { active = false; clearTimeout(timer); };
    }, [enabled, key, keep_key, delay_ms, keep_on_error]);

    const current = result !== null && result.key === key && result.keep_key === keep_key;
    const kept = result !== null && result.keep_key === keep_key;
    return {
        answer: kept && result.status === 'ok' ? result.answer : null,
        failed: current && result.status === 'error',
        error: current && result.status === 'error' ? result.error : null,
        current,
    };
}
