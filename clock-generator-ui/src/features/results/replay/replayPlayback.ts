import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { mod } from 'clock-generator/light';
import { secondsText } from '@/utils/numberText';

export const REPLAY_SPEEDS = [0.25, 0.5, 1, 2, 4, 8] as const;
const REDUCED_STEP_MS = 250;
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

const subscribeReduced = (onChange: () => void) => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
    const query = window.matchMedia(REDUCED_QUERY);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
};
const readReduced = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(REDUCED_QUERY).matches : false;

/** Tracks the system reduced-motion setting reactively, defaulting to false where `matchMedia` is absent. */
export function useReducedMotion(): boolean {
    return useSyncExternalStore(subscribeReduced, readReduced, () => false);
}

/** Updates readout and scrubber DOM nodes directly at 60 fps without React re-renders. */
export function useReplayHud(end_tick: number) {
    const [bar, setBar] = useState<HTMLElement | null>(null);
    const sync = useCallback((frac_tick: number) => {
        if (!bar) return;
        const shown = Math.max(0, Math.min(end_tick, Math.floor(frac_tick)));
        const pct = end_tick > 0 ? `${(shown / end_tick) * 100}%` : '0%';
        const readout = bar.querySelector('[data-replay-readout]');
        const thumb = bar.querySelector<HTMLElement>('[data-replay-thumb]');
        const fill = bar.querySelector<HTMLElement>('[data-replay-fill]');
        if (readout) readout.textContent = `${shown} / ${end_tick} · ${secondsText(shown)}`;
        if (thumb) thumb.style.left = pct;
        if (fill) fill.style.width = pct;
        bar.querySelector('[role="slider"]')?.setAttribute('aria-valuenow', String(shown));
    }, [bar, end_tick]);
    return { setBar, sync };
}

interface Playhead { playing: boolean; origin_ms: number; origin_tick: number; speed: number; end_tick: number; tick: number }
interface UseReplayPlaybackArgs {
    active: boolean; identity: string; picture: unknown; end_tick: number; disabled: boolean; reduced_motion: boolean; tick: number; onTick(tick: number): void;
}

/**
 * Owns replay transport: zero-rerender 60 fps playhead while playing, calm 4 Hz stepping under reduced motion,
 * automatic pause on `visibilitychange` or inactive tab, and reset to tick 0 on result replacement.
 */
export function useReplayPlayback({ active, identity, picture, end_tick, disabled, reduced_motion, tick, onTick }: UseReplayPlaybackArgs) {
    const [playing_state, setPlaying] = useState(false);
    const [speed, setSpeedState] = useState<number>(1);
    const can_play = active && !disabled && end_tick > 0;
    const playing = playing_state && can_play;
    const span = Math.max(1, end_tick + 1);
    const safe_tick = Math.max(0, Math.min(end_tick, Math.round(tick)));
    const head_ref = useRef<Playhead>({ playing: false, origin_ms: 0, origin_tick: safe_tick, speed: 1, end_tick, tick: safe_tick });

    const commit = useCallback((next: number) => {
        const clamped = Math.max(0, Math.min(end_tick, Math.round(next)));
        Object.assign(head_ref.current, { tick: clamped, origin_tick: clamped });
        onTick(clamped);
    }, [end_tick, onTick]);

    const pause = useCallback(() => {
        if (!playing) return;
        const settled = Math.max(0, Math.min(end_tick, Math.floor(head_ref.current.tick)));
        Object.assign(head_ref.current, { playing: false, tick: settled, origin_tick: settled });
        setPlaying(false);
        onTick(settled);
    }, [playing, end_tick, onTick]);

    useEffect(() => {
        if (playing) return;
        Object.assign(head_ref.current, { tick: safe_tick, origin_tick: safe_tick, end_tick });
    }, [playing, safe_tick, end_tick]);

    const prev_source = useRef({ identity, picture });
    useEffect(() => {
        if (prev_source.current.identity === identity && prev_source.current.picture === picture) return;
        prev_source.current = { identity, picture };
        Object.assign(head_ref.current, { playing: false, origin_ms: 0, origin_tick: 0, speed, end_tick, tick: 0 });
        setPlaying(false);
        onTick(0);
    }, [identity, picture, end_tick, speed, onTick]);

    useEffect(() => {
        if (!playing) return;
        const onVisibility = () => { if (document.hidden) pause(); };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [playing, pause]);

    useEffect(() => {
        const head = head_ref.current;
        if (!playing) { head.playing = false; return; }
        if (!reduced_motion) {
            Object.assign(head, { playing: true, origin_ms: performance.now(), origin_tick: head.tick, speed, end_tick });
            return () => { head.playing = false; };
        }
        head.playing = false;
        const delta = Math.max(1, Math.round(speed));
        const id = window.setInterval(() => {
            const next = mod(Math.floor(head.tick) + delta, span);
            Object.assign(head, { tick: next, origin_tick: next });
            onTick(next);
        }, REDUCED_STEP_MS);
        return () => window.clearInterval(id);
    }, [playing, end_tick, reduced_motion, speed, span, onTick]);

    const tickAt = useCallback((now: number) => {
        const head = head_ref.current;
        if (!head.playing) return head.tick;
        const total = head.end_tick + 1;
        if (total <= 1) return 0;
        const next = (head.origin_tick + Math.max(0, now - head.origin_ms) * 60 * head.speed / 1000) % total;
        head.tick = next;
        return next;
    }, []);

    const liveTick = useCallback(() => playing ? Math.floor(head_ref.current.tick) : safe_tick, [playing, safe_tick]);

    const togglePlay = useCallback(() => {
        if (!can_play) return;
        if (playing) { pause(); return; }
        Object.assign(head_ref.current, { playing: !reduced_motion, origin_ms: performance.now(), origin_tick: safe_tick, speed, end_tick, tick: safe_tick });
        setPlaying(true);
    }, [can_play, end_tick, playing, pause, reduced_motion, safe_tick, speed]);

    const step = useCallback((by: number) => {
        if (!can_play) return;
        const base = playing ? Math.floor(head_ref.current.tick) : safe_tick;
        head_ref.current.playing = false;
        setPlaying(false);
        commit(mod(base + by, span));
    }, [can_play, playing, safe_tick, span, commit]);

    const seek = useCallback((target: number) => {
        if (disabled) return;
        head_ref.current.playing = false;
        setPlaying(false);
        commit(target);
    }, [disabled, commit]);

    const setSpeed = useCallback((next: number) => {
        if (playing && !reduced_motion) Object.assign(head_ref.current, { origin_tick: head_ref.current.tick, origin_ms: performance.now() });
        head_ref.current.speed = next;
        setSpeedState(next);
    }, [playing, reduced_motion]);

    return { playing, speed, tick: safe_tick, moving: playing && !reduced_motion, tickAt, liveTick, togglePlay, pause, step, seek, setSpeed };
}
