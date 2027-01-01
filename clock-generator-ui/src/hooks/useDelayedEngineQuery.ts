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
    /** Optional time limit for a slow query; omitted means wait indefinitely. */
    limit_ms?: number;
    /** Incremented to wait again on a late in-flight query without sending a duplicate request. */
    wait_again?: number;
}

/** Debounces a read-only engine query, drops superseded or unmounted replies, and tracks answer freshness. */
export function useDelayedEngineQuery<Q extends EngineQuery>(options: DelayedQueryOptions<Q>) {
    type Answer = EngineAnswers[Q['kind']];
    const { key, delay_ms, enabled, keep_key = key, keep_on_error = false, limit_ms, wait_again = 0 } = options;
    const [result, setResult] = useState<
        | { key: string; keep_key: string; status: 'ok'; answer: Answer }
        | { key: string; keep_key: string; status: 'error'; error: unknown; kept_answer: Answer | null }
        | { key: string; keep_key: string; status: 'late'; wait_again: number; error: Error; kept_answer: Answer | null }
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
                    setResult(previous => ({
                        key,
                        keep_key,
                        status: 'error',
                        error,
                        kept_answer: keep_on_error && previous !== null && previous.keep_key === keep_key
                            ? (previous.status === 'ok' ? previous.answer : previous.kept_answer)
                            : null,
                    }));
                },
            );
        }, delay_ms);
        return () => { active = false; clearTimeout(timer); };
    }, [enabled, key, keep_key, delay_ms, keep_on_error]);

    useEffect(() => {
        if (!enabled || limit_ms === undefined) return;
        const done = result !== null && result.key === key && result.keep_key === keep_key
            && (result.status !== 'late' || result.wait_again === wait_again);
        if (done) return;
        const wait_ms = wait_again > 0 ? limit_ms : delay_ms + limit_ms;
        const timer = setTimeout(() => {
            const error = new Error(QUERY_NO_ANSWER);
            latest.current.onError?.(error);
            setResult(previous => {
                if (previous !== null && previous.key === key && previous.keep_key === keep_key && previous.status !== 'late') {
                    return previous;
                }
                return {
                    key,
                    keep_key,
                    status: 'late',
                    wait_again,
                    error,
                    kept_answer: keep_on_error && previous !== null && previous.keep_key === keep_key
                        ? (previous.status === 'ok' ? previous.answer : previous.kept_answer)
                        : null,
                };
            });
        }, wait_ms);
        return () => clearTimeout(timer);
    }, [enabled, key, keep_key, delay_ms, limit_ms, wait_again, keep_on_error, result]);

    const current = result !== null && result.key === key && result.keep_key === keep_key
        && (result.status !== 'late' || result.wait_again === wait_again);
    const kept = result !== null && result.keep_key === keep_key;
    const is_failure = current && result.status !== 'ok' && !keep_on_error;
    return {
        answer: !kept ? null : result.status === 'ok' ? result.answer : result.kept_answer,
        failed: is_failure,
        late: is_failure && result.status === 'late',
        error: is_failure ? result.error : null,
        current,
    };
}
