import { useEffect, useRef, useState } from 'react';
import { askEngine } from '../worker/engineClient';
import type { EngineAnswers, EngineQuery } from '../worker/types';

/** Same time limit as layout reads: a hung worker ends the waiting state instead of stalling forever. */
export const QUERY_LIMIT_MS = 30_000;
export const QUERY_NO_ANSWER = 'the page got no answer.';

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
        | { key: string; keep_key: string; status: 'error'; error: unknown; kept_answer: Answer | null }
        | null
    >(null);
    const latest = useRef(options);
    useEffect(() => { latest.current = options; });

    useEffect(() => {
        if (!enabled) return;
        let active = true;
        let timed_out = false;
        let limit: ReturnType<typeof setTimeout> | undefined;
        const fail = (error: unknown) => {
            latest.current.onError?.(error);
            setResult(previous => ({
                key,
                keep_key,
                status: 'error',
                error,
                kept_answer: keep_on_error && previous !== null && previous.keep_key === keep_key
                    ? (previous.status === 'ok' ? previous.answer : previous.kept_answer)
                    : null,
            }));
        };
        const timer = setTimeout(() => {
            limit = setTimeout(() => {
                if (!active) return;
                timed_out = true;
                fail(new Error(QUERY_NO_ANSWER));
            }, QUERY_LIMIT_MS);
            askEngine(latest.current.buildQuery()).then(
                answer => {
                    clearTimeout(limit);
                    if (!active) return;
                    setResult(previous => previous?.status === 'ok' && previous.key === key && previous.keep_key === keep_key
                        && latest.current.isEqual?.(previous.answer, answer) ? previous : { key, keep_key, status: 'ok', answer });
                },
                error => {
                    clearTimeout(limit);
                    if (!active || timed_out) return;
                    fail(error);
                },
            );
        }, delay_ms);
        return () => { active = false; clearTimeout(timer); clearTimeout(limit); };
    }, [enabled, key, keep_key, delay_ms, keep_on_error]);

    const current = result !== null && result.key === key && result.keep_key === keep_key;
    const kept = result !== null && result.keep_key === keep_key;
    return {
        answer: !kept ? null : result.status === 'ok' ? result.answer : result.kept_answer,
        failed: current && result.status === 'error' && !keep_on_error,
        error: current && result.status === 'error' && !keep_on_error ? result.error : null,
        current,
    };
}
