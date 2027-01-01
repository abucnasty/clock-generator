import type { TimelineRecording } from 'clock-generator/browser';

export type ReplaySlotId = 'A' | 'B';

export type ReplayRecordingStatus = 'idle' | 'loading' | 'ready' | 'error';

export type ReplayRecordingState =
    | { kind: 'ready'; end_tick: number; truncated: boolean; requested_ticks: number }
    | { kind: 'loading' }
    | { kind: 'missing' }
    | { kind: 'empty' }
    | { kind: 'failed'; message: string };

export interface ReplaySlotSnapshot {
    id: ReplaySlotId;
    identity: string;
    label: string;
    short_label: string;
    state: ReplayRecordingState;
}

export interface CompareSwitchState {
    slot: ReplaySlotId;
    playing: boolean;
    /** Preserves the tick from the moment a switch landed on a non-playable slot so it never resets to 0. */
    waiting: {
        slot: ReplaySlotId;
        held_tick: number;
    } | null;
    clamp_notice: string | null;
}

export interface CompareTransitionResult {
    next: CompareSwitchState;
    tick: number;
    playing: boolean;
    /** True when the target slot is playable and `tick` should be committed to the parent playhead. */
    commit_tick: boolean;
}

/** Classifies a recording slot into one explicit state; loading, missing, empty, and failed stay distinct from unrecorded entities. */
export function classifyRecording(
    recording: TimelineRecording | null,
    status: ReplayRecordingStatus,
    error: string | null,
): ReplayRecordingState {
    if (status === 'loading') return { kind: 'loading' };
    if (status === 'error' || error !== null) return { kind: 'failed', message: error ?? 'Failed to record this clock.' };
    if (!recording || status !== 'ready') return { kind: 'missing' };
    if (recording.entities.length === 0 || recording.end_tick <= 0) return { kind: 'empty' };
    return {
        kind: 'ready',
        end_tick: recording.end_tick,
        truncated: recording.truncated,
        requested_ticks: recording.requested_ticks,
    };
}

export function initialCompareState(): CompareSwitchState {
    return { slot: 'A', playing: false, waiting: null, clamp_notice: null };
}

function clampNoticeFor(target: ReplaySlotSnapshot, from_tick: number, end_tick: number): string {
    return `Tick ${from_tick} is past ${target.short_label}’s period (ends at tick ${end_tick}); showing tick ${end_tick}`;
}

function landOnTarget(
    target: ReplaySlotSnapshot,
    base_tick: number,
    playing: boolean,
): CompareTransitionResult {
    const safe_base = Math.max(0, Math.round(base_tick));
    if (target.state.kind === 'ready') {
        const clamped = safe_base > target.state.end_tick;
        const tick = clamped ? target.state.end_tick : safe_base;
        const clamp_notice = clamped ? clampNoticeFor(target, safe_base, target.state.end_tick) : null;
        return {
            next: { slot: target.id, playing, waiting: null, clamp_notice },
            tick,
            playing,
            commit_tick: true,
        };
    }
    return {
        next: {
            slot: target.id,
            playing: false,
            waiting: { slot: target.id, held_tick: safe_base },
            clamp_notice: null,
        },
        tick: safe_base,
        playing: false,
        commit_tick: false,
    };
}

/**
 * Decides the next slot, tick, playing state, and clamp notice on a user switch event (`A <-> B` or compare stop).
 * If switching away from a waiting slot before its recording arrived, keeps the tick held from the original switch.
 */
export function onSwitchSlot(
    state: CompareSwitchState,
    current_tick: number,
    target: ReplaySlotSnapshot,
): CompareTransitionResult {
    const base_tick = state.waiting !== null && state.waiting.slot === state.slot
        ? state.waiting.held_tick
        : current_tick;
    if (target.id === state.slot) {
        const safe = Math.max(0, Math.round(base_tick));
        return { next: state, tick: safe, playing: state.playing, commit_tick: false };
    }
    return landOnTarget(target, base_tick, state.playing);
}

/**
 * Decides the next tick and notice when a recording arrives for a slot that a prior switch was waiting on.
 * Returns `null` when no switch is waiting on `arrived.id` (e.g. user already switched back before it became ready).
 */
export function onRecordingArrived(
    state: CompareSwitchState,
    arrived: ReplaySlotSnapshot,
): CompareTransitionResult | null {
    if (state.waiting === null || state.waiting.slot !== arrived.id || state.slot !== arrived.id) {
        return null;
    }
    if (arrived.state.kind !== 'ready') {
        return {
            next: { ...state, playing: false, clamp_notice: null },
            tick: state.waiting.held_tick,
            playing: false,
            commit_tick: false,
        };
    }
    return landOnTarget(arrived, state.waiting.held_tick, state.playing);
}

export function onPlaybackChange(state: CompareSwitchState, playing: boolean): CompareSwitchState {
    if (state.playing === playing) return state;
    return { ...state, playing };
}

export function onManualSeek(state: CompareSwitchState): CompareSwitchState {
    if (state.clamp_notice === null) return state;
    return { ...state, clamp_notice: null };
}
