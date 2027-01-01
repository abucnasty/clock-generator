import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react';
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

interface HudNodes {
    readout: Element | null; thumb: HTMLElement | null; fill: HTMLElement | null; slider: Element | null;
    live_tick: Element | null; prev_btn: HTMLButtonElement | null; next_btn: HTMLButtonElement | null;
}
const HUD_CACHE = new WeakMap<HTMLElement, HudNodes>();
function hudNodesOf(bar: HTMLElement): HudNodes {
    let nodes = HUD_CACHE.get(bar);
    if (!nodes) {
        nodes = {
            readout: bar.querySelector('[data-replay-readout]'),
            thumb: bar.querySelector<HTMLElement>('[data-replay-thumb]'),
            fill: bar.querySelector<HTMLElement>('[data-replay-fill]'),
            slider: bar.querySelector('[role="slider"]'),
            live_tick: null,
            prev_btn: bar.querySelector<HTMLButtonElement>('[data-replay-prev-transfer]'),
            next_btn: bar.querySelector<HTMLButtonElement>('[data-replay-next-transfer]'),
        };
        HUD_CACHE.set(bar, nodes);
    }
    if (!nodes.live_tick?.isConnected) nodes.live_tick = bar.querySelector('[data-replay-live-tick]');
    return nodes;
}

function setButtonDisabled(button: HTMLButtonElement | null, disabled: boolean) {
    if (!button || button.disabled === disabled) return;
    button.disabled = disabled;
    button.tabIndex = disabled ? -1 : 0;
    button.classList.toggle('Mui-disabled', disabled);
}

/** Updates readout, live tick text, scrubber and transfer-button disabled states at 60 fps without React re-renders. */
export function useReplayHud(end_tick: number, first_transfer: number | null, last_transfer: number | null, disabled: boolean) {
    const [bar, setBar] = useState<HTMLElement | null>(null);
    const sync = useCallback((frac_tick: number) => {
        if (!bar) return;
        const shown = Math.max(0, Math.min(end_tick, Math.floor(frac_tick)));
        const pct = end_tick > 0 ? `${(shown / end_tick) * 100}%` : '0%';
        const nodes = hudNodesOf(bar);
        if (nodes.readout) nodes.readout.textContent = `${shown} / ${end_tick} · ${secondsText(shown)}`;
        if (nodes.live_tick) nodes.live_tick.textContent = String(shown);
        if (nodes.thumb) nodes.thumb.style.left = pct;
        if (nodes.fill) nodes.fill.style.width = pct;
        nodes.slider?.setAttribute('aria-valuenow', String(shown));
        setButtonDisabled(nodes.prev_btn, disabled || first_transfer === null || shown <= first_transfer);
        setButtonDisabled(nodes.next_btn, disabled || last_transfer === null || shown >= last_transfer);
    }, [bar, end_tick, first_transfer, last_transfer, disabled]);
    return { setBar, sync };
}

/** Pointer scrubbing mapped 1-to-1 to the thumb's `tick / end_tick` track coordinates. */
export function useReplayScrub(end_tick: number, onSeek?: (tick: number) => void) {
    const drag = useRef<{ pointer_id: number; end_tick: number } | null>(null);
    const seekAt = (event: PointerEvent<HTMLElement>, limit: number) => {
        if (!onSeek) return;
        const { left, width } = event.currentTarget.getBoundingClientRect();
        const frac = Math.max(0, Math.min(1, (event.clientX - left) / Math.max(1, width)));
        onSeek(limit > 0 ? Math.round(frac * limit) : 0);
    };
    const stop = (event: PointerEvent<HTMLElement>) => {
        if (drag.current?.pointer_id === event.pointerId) drag.current = null;
    };
    if (!onSeek) return undefined;
    return {
        onPointerDown(event: PointerEvent<HTMLElement>) {
            if (event.button !== 0 || drag.current) return;
            drag.current = { pointer_id: event.pointerId, end_tick };
            event.currentTarget.setPointerCapture?.(event.pointerId);
            seekAt(event, end_tick);
        },
        onPointerMove(event: PointerEvent<HTMLElement>) {
            if (drag.current?.pointer_id === event.pointerId) seekAt(event, drag.current.end_tick);
        },
        onPointerUp: stop,
        onPointerCancel: stop,
        onLostPointerCapture: stop,
    };
}

interface Playhead { playing: boolean; origin_ms: number; origin_tick: number; speed: number; end_tick: number; tick: number }
interface UseReplayPlaybackArgs {
    active: boolean; identity: string; picture: unknown; end_tick: number; disabled: boolean; reduced_motion: boolean; tick: number; onTick(tick: number): void;
}

function advanceHead(head: Playhead, now: number): number {
    if (!head.playing) return head.tick;
    // Tick 0 is the state before tick 1 and `end_tick` is after the last tick, so a period of N ticks repeats mod N.
    const period = head.end_tick;
    if (period <= 0) return 0;
    const next = (head.origin_tick + Math.max(0, now - head.origin_ms) * 60 * head.speed / 1000) % period;
    head.tick = next;
    return next;
}

/**
 * Owns replay transport: zero-rerender 60 fps playhead while playing, calm discrete stepping under reduced motion,
 * automatic pause on `visibilitychange`, commit-and-pause when leaving the replay, and reset to tick 0 on result replacement.
 */
export function useReplayPlayback({ active, identity, picture, end_tick, disabled, reduced_motion, tick, onTick }: UseReplayPlaybackArgs) {
    const [playing_state, setPlaying] = useState(false);
    const [was_active, setWasActive] = useState(active);
    if (was_active !== active) {
        setWasActive(active);
        if (!active && playing_state) setPlaying(false);
    }
    const [speed, setSpeedState] = useState<number>(1);
    const can_play = active && !disabled && end_tick > 0;
    const playing = playing_state && can_play;
    const step_span = Math.max(1, end_tick + 1);
    const loop_period = Math.max(1, end_tick);
    const safe_tick = Math.max(0, Math.min(end_tick, Math.round(tick)));
    const head_ref = useRef<Playhead>({ playing: false, origin_ms: 0, origin_tick: safe_tick, speed: 1, end_tick, tick: safe_tick });
    const on_tick_ref = useRef(onTick);
    useEffect(() => { on_tick_ref.current = onTick; }, [onTick]);

    const commit = useCallback((next: number) => {
        const clamped = Math.max(0, Math.min(end_tick, Math.round(next)));
        Object.assign(head_ref.current, { tick: clamped, origin_tick: clamped });
        on_tick_ref.current(clamped);
    }, [end_tick]);

    const pause = useCallback(() => {
        if (!playing) return;
        const settled = Math.max(0, Math.min(end_tick, Math.floor(advanceHead(head_ref.current, performance.now()))));
        Object.assign(head_ref.current, { playing: false, tick: settled, origin_tick: settled });
        setPlaying(false);
        on_tick_ref.current(settled);
    }, [playing, end_tick]);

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
        on_tick_ref.current(0);
    }, [identity, picture, end_tick, speed]);

    useEffect(() => {
        if (!playing) return;
        const onVisibility = () => { if (document.hidden) pause(); };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [playing, pause]);

    useEffect(() => {
        const head = head_ref.current;
        if (!playing || reduced_motion) { head.playing = false; return; }
        Object.assign(head, { playing: true, origin_ms: performance.now(), origin_tick: head.tick % loop_period, end_tick });
        return () => {
            if (!head.playing) return;
            const settled = Math.max(0, Math.min(end_tick, Math.floor(advanceHead(head, performance.now()))));
            Object.assign(head, { playing: false, tick: settled, origin_tick: settled });
            on_tick_ref.current(settled);
        };
    }, [playing, end_tick, loop_period, reduced_motion]);

    useEffect(() => {
        const head = head_ref.current;
        if (!playing || !reduced_motion) return;
        const step_ms = speed < 1 ? Math.round(REDUCED_STEP_MS / speed) : REDUCED_STEP_MS;
        const delta = speed < 1 ? 1 : Math.max(1, Math.round(speed));
        const id = window.setInterval(() => {
            const next = mod(Math.floor(head.tick) + delta, loop_period);
            Object.assign(head, { tick: next, origin_tick: next });
            on_tick_ref.current(next);
        }, step_ms);
        return () => window.clearInterval(id);
    }, [playing, reduced_motion, speed, loop_period]);

    const tickAt = useCallback((now: number) => advanceHead(head_ref.current, now), []);

    const liveTick = useCallback(() => {
        if (!playing) return safe_tick;
        return Math.max(0, Math.min(end_tick, Math.floor(advanceHead(head_ref.current, performance.now()))));
    }, [playing, safe_tick, end_tick]);

    const togglePlay = useCallback(() => {
        if (!can_play) return;
        if (playing) { pause(); return; }
        const start = safe_tick % loop_period;
        Object.assign(head_ref.current, { playing: !reduced_motion, origin_ms: performance.now(), origin_tick: start, speed, end_tick, tick: start });
        setPlaying(true);
    }, [can_play, end_tick, loop_period, playing, pause, reduced_motion, safe_tick, speed]);

    const step = useCallback((by: number) => {
        if (!can_play) return;
        const base = playing ? Math.floor(advanceHead(head_ref.current, performance.now())) : safe_tick;
        head_ref.current.playing = false;
        setPlaying(false);
        commit(mod(base + by, step_span));
    }, [can_play, playing, safe_tick, step_span, commit]);

    const seek = useCallback((target: number) => {
        if (disabled) return;
        head_ref.current.playing = false;
        setPlaying(false);
        commit(target);
    }, [disabled, commit]);

    const setSpeed = useCallback((next: number) => {
        const now = performance.now();
        if (playing && !reduced_motion) {
            const current = advanceHead(head_ref.current, now);
            Object.assign(head_ref.current, { origin_tick: current, origin_ms: now, tick: current });
        }
        head_ref.current.speed = next;
        setSpeedState(next);
    }, [playing, reduced_motion]);

    return { playing, speed, tick: safe_tick, moving: playing && !reduced_motion, tickAt, liveTick, togglePlay, pause, step, seek, setSpeed };
}
