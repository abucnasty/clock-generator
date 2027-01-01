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
    const drag = useRef<number | null>(null);
    const seekAt = (event: PointerEvent<HTMLElement>) => {
        if (!onSeek) return;
        const { left, width } = event.currentTarget.getBoundingClientRect();
        const frac = Math.max(0, Math.min(1, (event.clientX - left) / Math.max(1, width)));
        onSeek(end_tick > 0 ? Math.round(frac * end_tick) : 0);
    };
    const stop = (event: PointerEvent<HTMLElement>) => {
        if (drag.current === event.pointerId) drag.current = null;
    };
    if (!onSeek) return undefined;
    return {
        onPointerDown(event: PointerEvent<HTMLElement>) {
            if (event.button !== 0 || drag.current !== null) return;
            drag.current = event.pointerId;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            seekAt(event);
        },
        onPointerMove(event: PointerEvent<HTMLElement>) {
            if (drag.current === event.pointerId) seekAt(event);
        },
        onPointerUp: stop,
        onPointerCancel: stop,
        onLostPointerCapture: stop,
    };
}

interface Playhead {
    /** Single source of truth for the tick shown on screen (fractional while advancing inside `tickAt`). */
    tick: number;
    /** Frame anchor captured on the first frame after start, speed change, or tab hide (`null` until anchored). */
    anchor: { ms: number; tick: number } | null;
}
interface UseReplayPlaybackArgs {
    active: boolean; identity: string; picture: unknown; end_tick: number; disabled: boolean; reduced_motion: boolean; tick: number; onTick(tick: number): void;
}

/**
 * Owns replay transport with one source for the shown tick: only the frame callback (`tickAt`) reads frame time and moves
 * the playhead. Pause, step, seek, speed change, visibility hide, leave, and reset all read only the last-painted tick.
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
    const moving = playing && !reduced_motion;
    const step_span = Math.max(1, end_tick + 1);
    const loop_period = Math.max(1, end_tick);
    const safe_tick = Math.max(0, Math.min(end_tick, Math.round(tick)));
    const head_ref = useRef<Playhead>({ tick: safe_tick, anchor: null });
    const committed_on_stop = useRef(false);
    const on_tick_ref = useRef(onTick);
    useEffect(() => { on_tick_ref.current = onTick; }, [onTick]);

    const shownTick = useCallback(() => {
        const raw = moving ? head_ref.current.tick : safe_tick;
        return Math.max(0, Math.min(end_tick, Math.floor(raw)));
    }, [moving, safe_tick, end_tick]);

    const liveFracTick = useCallback(() => {
        const raw = moving ? head_ref.current.tick : safe_tick;
        return Math.max(0, Math.min(end_tick, raw));
    }, [moving, safe_tick, end_tick]);

    const commit = useCallback((next: number) => {
        const clamped = Math.max(0, Math.min(end_tick, Math.round(next)));
        head_ref.current.tick = clamped;
        head_ref.current.anchor = null;
        on_tick_ref.current(clamped);
    }, [end_tick]);

    const pause = useCallback(() => {
        if (!playing) return;
        const settled = shownTick();
        committed_on_stop.current = true;
        setPlaying(false);
        commit(settled);
    }, [playing, shownTick, commit]);

    useEffect(() => {
        if (moving || disabled) return;
        head_ref.current.tick = safe_tick;
        head_ref.current.anchor = null;
    }, [moving, disabled, safe_tick]);

    const prev_source = useRef({ identity, picture });
    useEffect(() => {
        if (prev_source.current.identity === identity && prev_source.current.picture === picture) return;
        prev_source.current = { identity, picture };
        committed_on_stop.current = true;
        setPlaying(false);
        commit(0);
    }, [identity, picture, commit]);

    useEffect(() => {
        if (!playing) return;
        const onVisibility = () => {
            head_ref.current.anchor = null;
            if (document.hidden) pause();
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [playing, pause]);

    // Commit the last-painted tick if smooth play ends via unmount, tab switch (`active` false), disable, or reduced-motion toggle.
    useEffect(() => {
        if (!moving) return;
        const head = head_ref.current;
        committed_on_stop.current = false;
        head.anchor = null;
        return () => {
            head.anchor = null;
            if (committed_on_stop.current) return;
            const settled = Math.max(0, Math.floor(head.tick));
            head.tick = settled;
            on_tick_ref.current(settled);
        };
    }, [moving]);

    useEffect(() => {
        if (!playing || !reduced_motion) return;
        const step_ms = speed < 1 ? Math.round(REDUCED_STEP_MS / speed) : REDUCED_STEP_MS;
        const delta = speed < 1 ? 1 : Math.max(1, Math.round(speed));
        const id = window.setInterval(() => {
            const next = mod(Math.floor(head_ref.current.tick) + delta, loop_period);
            head_ref.current.tick = next;
            on_tick_ref.current(next);
        }, step_ms);
        return () => window.clearInterval(id);
    }, [playing, reduced_motion, speed, loop_period]);

    // The ONLY function that reads frame time (`now`) or advances the playhead.
    const tickAt = useCallback((now: number) => {
        const head = head_ref.current;
        if (!moving || loop_period <= 0) return safe_tick;
        if (head.anchor === null) {
            head.anchor = { ms: now, tick: head.tick };
            return head.tick;
        }
        const elapsed = Math.max(0, now - head.anchor.ms);
        if (elapsed === 0) return head.tick;
        // Tick 0 is the state before tick 1 and `end_tick` is after the last tick, so a period of N ticks repeats mod N.
        head.tick = (head.anchor.tick + elapsed * 60 * speed / 1000) % loop_period;
        return head.tick;
    }, [moving, loop_period, safe_tick, speed]);

    const togglePlay = useCallback(() => {
        if (!can_play) return;
        if (playing) { pause(); return; }
        head_ref.current.tick = safe_tick;
        head_ref.current.anchor = null;
        setPlaying(true);
    }, [can_play, playing, pause, safe_tick]);

    const step = useCallback((by: number) => {
        if (!can_play) return;
        const base = shownTick();
        committed_on_stop.current = true;
        setPlaying(false);
        commit(mod(base + by, step_span));
    }, [can_play, shownTick, step_span, commit]);

    const seek = useCallback((target: number) => {
        if (disabled) return;
        committed_on_stop.current = true;
        setPlaying(false);
        commit(target);
    }, [disabled, commit]);

    const setSpeed = useCallback((next: number) => {
        head_ref.current.anchor = null;
        setSpeedState(next);
    }, []);

    const applySwitch = useCallback((next_tick: number, next_playing: boolean, commit_tick: boolean) => {
        const next = Math.max(0, Math.round(next_tick));
        head_ref.current.tick = next;
        head_ref.current.anchor = null;
        if (next_playing) {
            committed_on_stop.current = false;
            setPlaying(true);
        } else {
            committed_on_stop.current = true;
            setPlaying(false);
        }
        if (commit_tick) {
            on_tick_ref.current(next);
        }
    }, []);

    return { playing, speed, tick: safe_tick, moving, tickAt, liveTick: shownTick, liveFracTick, togglePlay, pause, step, seek, setSpeed, applySwitch };
}
