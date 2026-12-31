import type { RecordTimelineRequest, TimelineRecording } from 'clock-generator/browser';
import { withNewWorker } from './newWorker';

const MAX_CACHE_BYTES = 20_000_000;
const cache = new Map<string, { value: TimelineRecording; bytes: number }>();
let cached_bytes = 0;

/** All reproduction inputs, including the saved build and fuel clocks, are part of the identity. */
export const timelineRecordingKey = (request: RecordTimelineRequest) => JSON.stringify(request);

function keep(key: string, value: TimelineRecording): void {
    const bytes = value.entities.reduce((sum, entity) => sum + entity.signals.reduce((n, signal) => n + signal.ticks.length * 32, 0), 0) + value.events.length * 128;
    if (bytes > MAX_CACHE_BYTES) return;
    const previous = cache.get(key);
    cached_bytes -= previous?.bytes ?? 0;
    cache.delete(key);
    while (cache.size && (cached_bytes + bytes > MAX_CACHE_BYTES || cache.size >= 4)) {
        const oldest = cache.keys().next().value!;
        cached_bytes -= cache.get(oldest)!.bytes;
        cache.delete(oldest);
    }
    cache.set(key, { value, bytes });
    cached_bytes += bytes;
}

const cancelled = () => new DOMException('Recording cancelled', 'AbortError');

/** Dedicated, cancellable worker: recording cannot hold up form validation or generation. */
export async function requestTimelineRecording(request: RecordTimelineRequest, signal: AbortSignal): Promise<TimelineRecording> {
    if (signal.aborted) throw cancelled();
    const key = timelineRecordingKey(request);
    const found = cache.get(key);
    if (found) {
        cache.delete(key);
        cache.set(key, found);
        return found.value;
    }
    const result = await withNewWorker(signal, ask => ask(
        { type: 'query', requestId: 1, query: { kind: 'timeline-recording', request } },
        response => {
            if (response.type === 'query-failed') throw new Error(response.message);
            if (response.type === 'answer' && response.requestId === 1) return response.answer as TimelineRecording;
            return undefined;
        },
    ), {
        onAbort: cancelled,
        onCrash: event => new Error(event.message || 'Timeline recording worker stopped.'),
        mapLoadError: error => error instanceof Error ? error : new Error(String(error)),
    });
    keep(key, result);
    return result;
}

export function clearTimelineRecordingCache(): void { cache.clear(); cached_bytes = 0; }
