import { useLayoutEffect, useMemo, useState } from 'react';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { beltLabelsOf } from '../utils/layoutBeltLabels';
import type { PictureLook } from '../utils/layoutLook';
import type { RouteAnswer } from '../utils/layoutPainter';
import type { ViewBox } from '../utils/layoutRouteCamera';
import { routeLodOf } from '../utils/layoutRouteCanvas';
import type { RouteScene } from '../utils/layoutRouteScene';
import { CORNER_INSET_PX, type LayoutCamera } from './useLayoutCamera';

/** The room of the zoom buttons over the lower left corner, with one for each of the four */
const ZOOM_BUTTONS = { width: 34, height: 126 };

const sameBox = (a: ViewBox | null, b: ViewBox | null) =>
    a === b || (a !== null && b !== null && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);

/** The labels of the belts in view, placed anew when the scene, the camera or what they say changes, clear of what lies over the picture */
export function useBeltLabels({ scene, at, look, answers, zoom_slot }: {
    scene: RouteScene; at: Pick<LayoutCamera, 'frame' | 'camera' | 'size' | 'obstacles'>; look: PictureLook; answers?: ReadonlyMap<number, RouteAnswer>; zoom_slot?: HTMLElement | null;
}) {
    const { frame, camera, size, obstacles } = at;
    const slotted = Boolean(zoom_slot);
    const [scope_box, setScopeBox] = useState<ViewBox | null>(null);

    useLayoutEffect(() => {
        if (!look.belts.rates || frame === null) return;
        const host = frame.closest('[data-layout-picture]') ?? frame;
        const measure = () => {
            const badge = host.querySelector<HTMLElement>('[data-belt-rates-notice]');
            if (badge === null) {
                setScopeBox(prev => prev === null ? prev : null);
                return;
            }
            const host_rect = frame.getBoundingClientRect();
            const rect = badge.getBoundingClientRect();
            const next = rect.width > 0 && rect.height > 0
                ? { left: Math.round(rect.left - host_rect.left), top: Math.round(rect.top - host_rect.top), width: Math.ceil(rect.width), height: Math.ceil(rect.height) }
                : null;
            setScopeBox(prev => sameBox(prev, next) ? prev : next);
        };
        const raf = requestAnimationFrame(measure);
        const badge = host.querySelector<HTMLElement>('[data-belt-rates-notice]');
        const observer = badge !== null && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
        if (observer !== null && badge !== null) observer.observe(badge);
        return () => {
            cancelAnimationFrame(raf);
            observer?.disconnect();
        };
    }, [frame, look.belts.rates, scene, size.width, size.height]);

    const active_scope_box = look.belts.rates ? scope_box : null;
    return useMemo(() => {
        const extra = [
            ...(slotted ? [] : [{ left: CORNER_INSET_PX, top: size.height - CORNER_INSET_PX - ZOOM_BUTTONS.height, ...ZOOM_BUTTONS }]),
            ...(active_scope_box !== null ? [active_scope_box] : []),
        ];
        return beltLabelsOf({
            scene, camera, size, look, answers, lod: routeLodOf(camera.zoom * LAYOUT_TILE_PX),
            obstacles: extra.length === 0 ? obstacles : [...obstacles, ...extra],
        });
    }, [scene, camera, size, look, answers, obstacles, slotted, active_scope_box]);
}
