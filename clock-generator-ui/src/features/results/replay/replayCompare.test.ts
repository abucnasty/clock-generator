import { describe, expect, it } from 'vitest';
import type { TimelineRecording } from 'clock-generator/browser';
import {
    classifyRecording,
    initialCompareState,
    onManualSeek,
    onPlaybackChange,
    onRecordingArrived,
    onSwitchSlot,
    type CompareSwitchState,
    type ReplayRecordingState,
    type ReplaySlotSnapshot,
} from './replayCompare';

type TargetKind = 'ready' | 'loading' | 'missing' | 'empty' | 'failed' | 'truncated';

function slotFor(id: 'A' | 'B', state: ReplayRecordingState): ReplaySlotSnapshot {
    const short_label = id === 'A' ? '#1' : '#2';
    return { id, identity: `${id}:id`, label: `${short_label}: Clock ${id}`, short_label, state };
}

function targetState(kind: TargetKind, end_tick: number): ReplayRecordingState {
    switch (kind) {
        case 'ready': return { kind: 'ready', end_tick, truncated: false, requested_ticks: end_tick };
        case 'truncated': return { kind: 'ready', end_tick, truncated: true, requested_ticks: end_tick * 2 };
        case 'loading': return { kind: 'loading' };
        case 'missing': return { kind: 'missing' };
        case 'empty': return { kind: 'empty' };
        case 'failed': return { kind: 'failed', message: 'Worker failed' };
    }
}

describe('replayCompare', () => {
    it('classifies loading, failed, missing, empty, truncated, and ready recordings distinctly', () => {
        const base: TimelineRecording = {
            version: 1, mode: 'clock', start_tick: 0, end_tick: 120, window_cycle_ticks: 120,
            requested_ticks: 120, ticks_before_recording: 0, ticks_per_second: 60, copies: 1,
            truncated: false, entities: [{ id: 'machine:1', type: 'machine', items: [], signals: [] }], events: [],
        };
        expect(classifyRecording(null, 'loading', null)).toEqual({ kind: 'loading' });
        expect(classifyRecording(null, 'error', 'Boom')).toEqual({ kind: 'failed', message: 'Boom' });
        expect(classifyRecording(base, 'ready', 'Late error')).toEqual({ kind: 'failed', message: 'Late error' });
        expect(classifyRecording(null, 'idle', null)).toEqual({ kind: 'missing' });
        expect(classifyRecording(null, 'ready', null)).toEqual({ kind: 'missing' });
        expect(classifyRecording({ ...base, entities: [] }, 'ready', null)).toEqual({ kind: 'empty' });
        expect(classifyRecording({ ...base, end_tick: 0 }, 'ready', null)).toEqual({ kind: 'empty' });
        expect(classifyRecording({ ...base, truncated: true, end_tick: 80 }, 'ready', null)).toEqual({
            kind: 'ready', end_tick: 80, truncated: true, requested_ticks: 120,
        });
        expect(classifyRecording(base, 'ready', null)).toEqual({
            kind: 'ready', end_tick: 120, truncated: false, requested_ticks: 120,
        });
    });

    const play_modes = [false, true] as const;
    const target_kinds: readonly TargetKind[] = ['ready', 'loading', 'missing', 'empty', 'failed', 'truncated'];
    const tick_positions = [
        { name: 'inside', tick: 90, target_end: 120, origin_end: 180 },
        { name: 'beyond', tick: 150, target_end: 120, origin_end: 180 },
    ] as const;
    const switch_back_modes = [false, true] as const;

    const cases = play_modes.flatMap(was_playing =>
        target_kinds.flatMap(target_kind =>
            tick_positions.flatMap(pos =>
                switch_back_modes.map(switch_back => ({
                    was_playing,
                    target_kind,
                    pos_name: pos.name,
                    tick: pos.tick,
                    target_end: pos.target_end,
                    origin_end: pos.origin_end,
                    switch_back,
                })),
            ),
        ),
    );

    it.each(cases)(
        'handles {playing=$was_playing, target=$target_kind, tick=$pos_name, switch_back=$switch_back}',
        ({ was_playing, target_kind, tick, target_end, origin_end, switch_back }) => {
            const origin = slotFor('A', targetState('ready', origin_end));
            const target = slotFor('B', targetState(target_kind, target_end));
            const start: CompareSwitchState = { ...initialCompareState(), playing: was_playing };

            const switched = onSwitchSlot(start, tick, target);
            const playable = target_kind === 'ready' || target_kind === 'truncated';
            const beyond = tick > target_end;

            if (playable) {
                expect(switched.next.slot).toBe('B');
                expect(switched.next.waiting).toBeNull();
                expect(switched.playing).toBe(was_playing);
                expect(switched.commit_tick).toBe(true);
                if (beyond) {
                    expect(switched.tick).toBe(target_end);
                    expect(switched.next.clamp_notice).toContain(String(tick));
                    expect(switched.next.clamp_notice).toContain(String(target_end));
                } else {
                    expect(switched.tick).toBe(tick);
                    expect(switched.next.clamp_notice).toBeNull();
                }

                // Switching back to A preserves the current tick without resetting to 0
                if (switch_back) {
                    const back = onSwitchSlot(switched.next, switched.tick, origin);
                    expect(back.next.slot).toBe('A');
                    expect(back.tick).toBe(switched.tick);
                    expect(back.playing).toBe(was_playing);
                    expect(back.next.clamp_notice).toBeNull();
                }
                return;
            }

            // Target is loading / missing / empty / failed: pauses, holds exact tick from switch, never resets to 0
            expect(switched.next.slot).toBe('B');
            expect(switched.playing).toBe(false);
            expect(switched.tick).toBe(tick);
            expect(switched.commit_tick).toBe(false);
            expect(switched.next.waiting).toEqual({ slot: 'B', held_tick: tick });
            expect(switched.next.clamp_notice).toBeNull();

            if (switch_back) {
                // Switching back to A BEFORE B finishes restores the exact held tick from the moment of the switch
                const back = onSwitchSlot(switched.next, 0, origin);
                expect(back.next.slot).toBe('A');
                expect(back.next.waiting).toBeNull();
                expect(back.tick).toBe(tick);
                expect(back.playing).toBe(false);
                expect(back.commit_tick).toBe(true);
                expect(back.next.clamp_notice).toBeNull();

                // Late arrival of B after switching back to A must be ignored
                const late_b = slotFor('B', targetState('ready', target_end));
                expect(onRecordingArrived(back.next, late_b)).toBeNull();
                return;
            }

            // Staying on B until its recording arrives:
            // (a) Non-ready arrival (e.g. loading -> failed/empty/missing) still holds the tick
            const still_unready = onRecordingArrived(switched.next, slotFor('B', targetState('failed', target_end)));
            expect(still_unready).not.toBeNull();
            expect(still_unready!.tick).toBe(tick);
            expect(still_unready!.playing).toBe(false);
            expect(still_unready!.commit_tick).toBe(false);
            expect(still_unready!.next.waiting).toEqual({ slot: 'B', held_tick: tick });

            // (b) Ready arrival applies keep-or-clamp from the exact held tick
            const arrived_b = slotFor('B', targetState('ready', target_end));
            const arrived = onRecordingArrived(switched.next, arrived_b);
            expect(arrived).not.toBeNull();
            expect(arrived!.next.waiting).toBeNull();
            expect(arrived!.playing).toBe(false);
            expect(arrived!.commit_tick).toBe(true);
            if (beyond) {
                expect(arrived!.tick).toBe(target_end);
                expect(arrived!.next.clamp_notice).toContain(String(tick));
                expect(arrived!.next.clamp_notice).toContain(String(target_end));
            } else {
                expect(arrived!.tick).toBe(tick);
                expect(arrived!.next.clamp_notice).toBeNull();
            }
        },
    );

    it('clears clamp notice on manual seek and updates playing via onPlaybackChange', () => {
        const b_short = slotFor('B', targetState('ready', 120));
        const clamped = onSwitchSlot({ ...initialCompareState(), playing: true }, 150, b_short);
        expect(clamped.next.clamp_notice).not.toBeNull();
        expect(onPlaybackChange(clamped.next, false).playing).toBe(false);
        expect(onManualSeek(clamped.next).clamp_notice).toBeNull();
    });
});
