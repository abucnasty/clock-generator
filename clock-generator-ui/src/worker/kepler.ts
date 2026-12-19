import type { OrdinarySelection } from 'clock-generator/browser';
import type { KeplerBinding, KeplerRef, KeplerReply, KeplerRequest } from './types';

export interface KeplerTransport {
    inputKey: (config: KeplerRequest['config']) => string | Promise<string>;
    clear?: () => void;
    // The resolver must check the current occurrence and exact stored bytes before export.
    exportClock?: (ref: KeplerRef, exportKey: string) => boolean;
    compare: (request: KeplerRequest, signal: AbortSignal, expected: KeplerBinding, selection?: OrdinarySelection) => Promise<KeplerReply>;
}

const reasons = new Set(['disabled', 'unsupported', 'ambiguous', 'rate', 'service', 'arithmetic', 'period',
    'routing', 'budget', 'incomplete', 'rejected', 'stale', 'timeout', 'engine']);
const present = (value: string) => typeof value === 'string' && value.trim().length > 0;
const nonnegative = (value: number) => Number.isFinite(value) && value >= 0;

export function matches(a: KeplerBinding, b: KeplerBinding) {
    return Number.isSafeInteger(a.runId) && a.runId > 0 && present(a.requestId) && present(a.ordinaryRevision)
        && present(a.inputKey) && a.runId === b.runId && a.requestId === b.requestId
        && a.ordinaryRevision === b.ordinaryRevision && a.inputKey === b.inputKey;
}

export function boundReply(expected: KeplerBinding, reply: KeplerReply): boolean {
    if (reply.type !== 'kepler-result' || !matches(expected, reply)) return false;
    const result = reply.outcome;
    if (result.kind !== 'verified') return ['abstain', 'rejected', 'error'].includes(result.kind) && reasons.has(result.reason);
    if (!Number.isSafeInteger(result.periodTicks) || result.periodTicks <= 0
        || !Number.isSafeInteger(result.delivered) || result.delivered <= 0
        || !Number.isSafeInteger(result.recoveryTicks) || result.recoveryTicks < 0
        || !nonnegative(result.wakesPerMinute) || !nonnegative(result.signalsPerMinute)
        || !['better', 'tie', 'worse'].includes(result.comparison)) return false;
    const { ref, exportKey } = result;
    return matches(expected, ref) && ref.rule === 'kepler_chest_v1' && ref.variant === 'plain'
        && present(ref.controlsKey) && present(exportKey);
}

// The isolated session owns the expected binding. Never derive it from the incoming message.
export async function runKepler(request: KeplerRequest, expected: KeplerBinding,
    inputKey: (config: KeplerRequest['config']) => string, verify: (request: KeplerRequest) => Promise<KeplerReply>): Promise<KeplerReply> {
    const { runId, requestId, ordinaryRevision, inputKey: key } = request;
    const binding = { runId, requestId, ordinaryRevision, inputKey: key };
    try {
        if (request.type === 'kepler-compare' && matches(expected, request) && key && inputKey(request.config) === key) {
            const result = await verify(request);
            if (boundReply(binding, result)) return result;
        }
        return { ...binding, type: 'kepler-result', outcome: { kind: 'error', reason: 'stale' } };
    } catch {
        return { ...binding, type: 'kepler-result', outcome: { kind: 'error', reason: 'engine' } };
    }
}
