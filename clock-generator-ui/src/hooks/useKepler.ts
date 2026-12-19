import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Config, OrdinarySelection } from 'clock-generator/browser';
import { boundReply, type KeplerTransport } from '../worker/kepler';
import type { KeplerOrdinary, KeplerReason, KeplerReply, KeplerRequest } from '../worker/types';

type Publication = Pick<KeplerRequest, 'config' | 'runId' | 'ordinaryRevision'> & { ordinary: KeplerOrdinary; selection?: OrdinarySelection };

type Verified = Extract<KeplerReply['outcome'], { kind: 'verified' }>;
type State = { status: 'verified'; result: Verified; exportClock?: () => boolean }
    | { status: 'ready' | 'pending' | 'cancelled' | KeplerReason };

export type KeplerCard = State & { ordinary: KeplerOrdinary; compare: () => void; cancel: () => void };

function validMetrics({ rate, periodTicks, recoveryTicks, signalsPerMinute, wakesPerMinute }: KeplerOrdinary) {
    return Number.isFinite(rate) && rate > 0
        && (periodTicks === undefined || (Number.isSafeInteger(periodTicks) && periodTicks > 0))
        && (recoveryTicks == null || (Number.isSafeInteger(recoveryTicks) && recoveryTicks >= 0))
        && [signalsPerMinute, wakesPerMinute].every(value => value == null || (Number.isFinite(value) && value >= 0));
}

export function useKepler(enabled: boolean, transport?: KeplerTransport) {
    const current = useRef<Publication | null>(null);
    const verified = useRef<Verified | null>(null);
    const pending = useRef<AbortController | null>(null);
    const [publication, setPublication] = useState<Publication | null>(null);
    const [state, setState] = useState<State>({ status: 'ready' });

    const clear = useRef<KeplerTransport['clear']>(undefined);
    const dispose = useCallback(() => {
        clear.current?.();
        clear.current = undefined;
        current.current = null;
        verified.current = null;
        pending.current?.abort();
        pending.current = null;
    }, []);
    useLayoutEffect(() => dispose, [dispose]);

    const invalidate = useCallback(() => {
        if (!current.current) return;
        dispose();
        setPublication(null);
        setState(previous => previous.status === 'ready' ? previous : { status: 'ready' });
    }, [dispose]);

    useLayoutEffect(() => {
        if (!enabled) invalidate();
    }, [enabled, invalidate]);

    const complete = useCallback((run_id: number, config: Config, ordinary: KeplerOrdinary, selection?: OrdinarySelection) => {
        if (!enabled) return;
        if (!validMetrics(ordinary) || !globalThis.crypto?.randomUUID) {
            invalidate();
            return;
        }
        dispose();
        const next = { runId: run_id, ordinary, selection: structuredClone(selection), config: structuredClone(config), ordinaryRevision: crypto.randomUUID() };
        current.current = next;
        setPublication(next);
        setState({ status: 'ready' });
    }, [enabled, dispose, invalidate]);

    function cancel() {
        if (publication !== current.current || !pending.current) return;
        pending.current.abort();
        pending.current = null;
        setState({ status: 'cancelled' });
    }

    async function compare() {
        if (!publication || publication !== current.current || pending.current) return;
        if (!transport) {
            setState({ status: 'disabled' });
            return;
        }
        verified.current = null;
        clear.current?.();
        clear.current = transport.clear;
        const controller = new AbortController();
        pending.current = controller;
        setState({ status: 'pending' });
        try {
            const { runId, ordinaryRevision, config } = publication;
            const key = transport.inputKey(config);
            const input_key = typeof key === 'string' ? key : await key;
            if (controller.signal.aborted) return;
            const binding = Object.freeze({ runId, ordinaryRevision, requestId: crypto.randomUUID(), inputKey: input_key });
            const request: KeplerRequest = { ...binding, type: 'kepler-compare', config: structuredClone(config) };
            const reply = await transport.compare(request, controller.signal, binding, publication.selection);
            if (controller.signal.aborted) return;
            if (!boundReply(binding, reply)) {
                clear.current?.();
                setState({ status: 'stale' });
            } else if (reply.outcome.kind === 'verified') {
                const result = reply.outcome;
                verified.current = result;
                const exportClock = transport.exportClock && (() => {
                    if (verified.current !== result || publication !== current.current) return false;
                    try {
                        if (transport.exportClock?.(result.ref, result.exportKey)) return true;
                        setState({ status: 'stale' });
                    } catch {
                        setState({ status: 'engine' });
                    }
                    clear.current?.();
                    verified.current = null;
                    return false;
                });
                setState({ status: 'verified', result, exportClock });
            } else {
                setState({ status: reply.outcome.reason });
            }
        } catch (error) {
            if (!controller.signal.aborted) setState({ status: error instanceof DOMException && error.name === 'TimeoutError' ? 'timeout' : 'engine' });
        } finally {
            if (pending.current === controller) pending.current = null;
        }
    }

    const kepler: KeplerCard | null = enabled && publication
        ? { ...state, ordinary: publication.ordinary, compare, cancel } : null;
    return { kepler, complete, invalidate };
}
