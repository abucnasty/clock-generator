import { useRef, type PointerEvent } from 'react';

export interface TickDomain {
    start: number;
    /** Exclusive. */
    end: number;
}

export function clampTick(tick: number, { start, end }: TickDomain): number {
    return Math.max(start, Math.min(end - 1, Number.isNaN(tick) ? start : Math.round(tick)));
}

export function tickFromFraction(fraction: number, domain: TickDomain): number {
    return clampTick(domain.start + fraction * (domain.end - domain.start), domain);
}

export function tickGridStep(span: number): number {
    if (span >= 300) return Math.max(100, Math.ceil(span / 600) * 100);
    if (span >= 120) return 50;
    return span >= 50 ? 20 : 10;
}

export const PLAYHEAD_KEYLINE_SX = {
    borderLeft: '2px solid var(--studio-accent)',
    boxShadow: '0 0 0 1px var(--studio-on-accent)',
    pointerEvents: 'none',
} as const;

/** Keep the pointerdown cycle throughout a drag, including when seeking changes the cycle on screen. */
export function useTickScrub(domain: TickDomain, onSeek?: (tick: number) => void) {
    const drag = useRef<{ pointerId: number; domain: TickDomain } | null>(null);
    const move = (event: PointerEvent<HTMLElement>) => {
        if (!onSeek || drag.current?.pointerId !== event.pointerId) return;
        const { left, width } = event.currentTarget.getBoundingClientRect();
        onSeek(tickFromFraction((event.clientX - left) / Math.max(1, width), drag.current.domain));
    };
    const stop = (event: PointerEvent<HTMLElement>) => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null;
    };
    if (!onSeek) return undefined;
    return {
        onPointerDown(event: PointerEvent<HTMLElement>) {
            if (event.button !== 0 || drag.current) return;
            drag.current = { pointerId: event.pointerId, domain: { ...domain } };
            event.currentTarget.setPointerCapture?.(event.pointerId);
            move(event);
        },
        onPointerMove: move,
        onPointerUp: stop,
        onPointerCancel: stop,
        onLostPointerCapture: stop,
    };
}
