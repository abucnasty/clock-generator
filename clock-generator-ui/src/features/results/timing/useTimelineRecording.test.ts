// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import type { RecordTimelineRequest } from 'clock-generator/browser';
import { expect, it, vi } from 'vitest';
import * as client from '../../../worker/timelineClient';
import { useTimelineRecording } from './useTimelineRecording';

it('reuses the request key across playback ticks and restarts for changed inputs or retry', () => {
    const request = { config: {}, mode: 'clock', window_cycle_ticks: 100, terminal_swing_count: 1, windows: {} } as RecordTimelineRequest;
    const encode = vi.spyOn(client, 'timelineRecordingKey');
    const record = vi.spyOn(client, 'requestTimelineRecording').mockImplementation(() => new Promise(() => {}));
    try {
        const initial = { request, retry: 0 };
        const { rerender } = renderHook(({ request, retry }) => useTimelineRecording(request, retry), { initialProps: initial });
        rerender(initial);
        expect(encode).toHaveBeenCalledOnce();
        rerender(structuredClone(initial));
        expect(record).toHaveBeenCalledOnce();
        const changed = { ...request, window_cycle_ticks: 200 };
        rerender({ request: changed, retry: 0 });
        expect(record.mock.calls[0][1].aborted).toBe(true);
        expect(record.mock.calls[1][0].window_cycle_ticks).toBe(200);
        rerender({ request: changed, retry: 1 });
        expect(record.mock.calls[1][1].aborted).toBe(true);
        expect(record).toHaveBeenCalledTimes(3);
    } finally {
        vi.restoreAllMocks();
    }
});
