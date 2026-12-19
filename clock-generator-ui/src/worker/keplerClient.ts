import type { KeplerCost, KeplerExport, OrdinarySelection } from 'clock-generator/browser';
import { createSimulationWorker, loadFactorioData } from './engineClient';
import { generationCore } from './coreClient';
import { boundReply, matches, type KeplerTransport } from './kepler';
import type { KeplerOpen, KeplerResult } from './keplerSession';
import { digest, pageKey, versions } from './keplerVersion';
import type { KeplerBinding, KeplerRequest, KeplerRef } from './types';

function dispatch(worker: Worker, request: KeplerRequest, expected: KeplerBinding, ordinary: OrdinarySelection,
    signal: AbortSignal): Promise<KeplerResult> {
    return new Promise((resolve, reject) => {
        let ready = false;
        const fail = () => reject(Error('Comparison failed'));
        signal.addEventListener('abort', fail, { once: true });
        worker.onerror = fail;
        worker.onmessageerror = fail;
        worker.onmessage = ({ data }) => {
            if (signal.aborted) return;
            if (ready && data?.type === 'kepler-result') return resolve(data);
            if (ready || data?.type !== 'initialized') return fail();
            ready = true;
            try { worker.postMessage(request); } catch { fail(); }
        };
        Promise.all([loadFactorioData(), generationCore()]).then(([factorio_data, core]) => {
            if (!signal.aborted) worker.postMessage({ type: 'kepler-open', expected, ordinary, factorio_data, core } satisfies KeplerOpen);
        }).catch(fail);
    });
}

function download(blueprint: string) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([blueprint], { type: 'text/plain' }));
    link.download = 'kepler-clock.txt';
    try {
        document.body.append(link);
        link.click();
    } finally {
        link.remove();
        // Let the browser consume the Blob after the click task returns.
        setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    }
}

function count(n: number) {
    return Number.isSafeInteger(n) && n >= 0;
}

function verifiedCost(cost: KeplerCost) {
    const { attempts, dispatches, batch_members, ledger, before, after } = cost;
    if (cost.outcome !== 'verified' || cost.failure !== undefined || cost.reason !== undefined
        || cost.unknown !== 0 || cost.refused !== 0 || !count(attempts) || !count(dispatches) || !count(batch_members)
        || !dispatches || dispatches > attempts || batch_members > attempts
        || (batch_members === 0 ? attempts !== dispatches : attempts - batch_members >= dispatches)
        || !before || !after || before.panics !== 0 || after.panics !== 0) return false;
    const answers = Object.values(after.answered);
    if (!Object.values(before.answered).every(value => value === 0) || !answers.every(count)
        || answers.reduce((sum, value) => sum + value, 0) !== attempts) return false;
    return Array.isArray(ledger?.rows) && ledger.rows.some(row => row.ticks > 0)
        && ledger.rows.every(row => row.maker === cost.rule && row.purpose && row.purpose !== 'no_purpose'
            && row.loop && ['prepare', 'warm_up', 'judged'].includes(row.stage)
            && count(row.runs) && row.runs > 0 && count(row.ticks)
            && count(row.left_out ?? 0) && count(row.credited_ticks ?? 0));
}

export function keplerClient(): KeplerTransport {
    let saved: { ref: KeplerRef; key: string; plain: KeplerExport } | undefined;
    return {
        clear() { saved = undefined; },
        async inputKey(config) {
            return pageKey(config, await versions(await loadFactorioData()));
        },
        async compare(request, signal, expected, ordinary) {
            saved = undefined;
            signal.throwIfAborted();
            if (!ordinary || !matches(expected, request)) throw Error('Missing publication');
            const lifetime = new AbortController();
            const stop = () => lifetime.abort();
            signal.addEventListener('abort', stop, { once: true });
            const timer = setTimeout(stop, 120_000);
            let worker: Worker | undefined;
            let measured: KeplerCost | undefined;
            let accepted = false;
            let reason = 'engine';
            try {
                worker = createSimulationWorker();
                const reply = await dispatch(worker, request, expected, ordinary, lifetime.signal);
                const { plain, cost, outcome, ...binding } = reply;
                if (!boundReply(expected, reply) || (cost && !matches(expected, cost))) {
                    reason = 'stale';
                    return { ...expected, type: 'kepler-result', outcome: { kind: 'error', reason: 'stale' } };
                }
                if (cost?.stage === 'comparison' && cost.rule === 'kepler_chest_v1' && count(cost.unknown)) measured = cost;
                if (measured?.failure === 'timeout' && outcome.kind !== 'verified') {
                    reason = 'timeout';
                    return { ...expected, type: 'kepler-result', outcome: { kind: 'error', reason: 'timeout' } };
                }
                if (outcome.kind === 'verified') {
                    if (!measured || !verifiedCost(measured) || !plain || typeof plain.blueprint !== 'string'
                        || typeof plain.schedule !== 'string' || !plain.blueprint || !plain.schedule
                        || await digest(JSON.stringify([plain.blueprint, plain.schedule])) !== outcome.exportKey) {
                        throw Error('Invalid comparison export');
                    }
                    lifetime.signal.throwIfAborted();
                    saved = { ref: Object.freeze({ ...outcome.ref }), key: outcome.exportKey,
                        plain: Object.freeze({ blueprint: plain.blueprint, schedule: plain.schedule }) };
                }
                accepted = outcome.kind !== 'error';
                if (outcome.kind === 'error') reason = outcome.reason;
                return { ...binding, outcome };
            } catch (error) {
                if (lifetime.signal.aborted && !signal.aborted) throw new DOMException('Comparison timed out', 'TimeoutError');
                throw error;
            } finally {
                clearTimeout(timer);
                signal.removeEventListener('abort', stop);
                worker?.terminate();
                const observed = measured ?? { ...expected, rule: 'kepler_chest_v1', stage: 'comparison', unknown: 1 };
                console.debug('Kepler', accepted && measured ? measured : { ...observed,
                    outcome: signal.aborted ? 'cancelled' : 'error', reason: signal.aborted ? 'cancelled' : lifetime.signal.aborted ? 'timeout' : reason });
            }
        },
        exportClock(ref, key) {
            // Both strings are immutable copies of the pair whose digest was checked before publication.
            if (!saved || !matches(saved.ref, ref) || ref.controlsKey !== saved.ref.controlsKey
                || ref.rule !== saved.ref.rule || ref.variant !== saved.ref.variant || key !== saved.key) return false;
            download(saved.plain.blueprint);
            return true;
        },
    };
}
