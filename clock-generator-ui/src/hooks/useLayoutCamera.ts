import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { makeCanvas } from '../utils/layoutCanvas';
import { locatorViewportOf, routeLocatorOf } from '../utils/layoutRouteCanvas';
import { clearOfCovers, routeFitOf, zoomAbout, type RouteCamera, type ViewBox } from '../utils/layoutRouteCamera';
import type { RouteScene, TileRect } from '../utils/layoutRouteScene';

/** A view narrower than this, as on a phone, has the compact locator */
const COMPACT_LOCATOR_BELOW_PX = 560;
/** The distance of the locator and of the zoom buttons from the view's lower corners, and the locator's border */
export const CORNER_INSET_PX = 8, LOCATOR_BORDER_PX = 1;
const NO_BOXES: ViewBox[] = [];

interface LayoutCameraInput {
    scene: RouteScene;
    /** The height until the view is measured */
    height: number;
    /** The camera, where the owner keeps it (null: Fit); absent, the view keeps its own */
    view?: RouteCamera | null;
    onViewChange?(view: RouteCamera | null): void;
    /** A slot outside the picture for the zoom buttons, which then cover nothing of it */
    zoom_slot?: HTMLElement | null;
    /** Fit stays at what the build covered when it was last asked for, so that an edit does not move the picture */
    hold_fit?: boolean;
    /** Build and keep the minimap overview (false hides it without reserving corner space) */
    show_locator?: boolean;
    /** Shift a fixed camera on resize so the same world point stays centred */
    keep_center_on_resize?: boolean;
}

/** Where a picture of a build stands: its measured size, its camera with Fit, the wheel, and what lies over its corners */
export function useLayoutCamera({ scene, height, view: owned, onViewChange, zoom_slot, hold_fit = false, show_locator = true, keep_center_on_resize = false }: LayoutCameraInput) {
    const [frame, setFrame] = useState<HTMLDivElement | null>(null);
    const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null);
    const size = useMemo(() => ({ width: measured?.width || 800, height: measured?.height || height }), [measured, height]);
    // the camera: the owner's where it keeps one, else this view's; null is Fit
    const [own_view, setOwnView] = useState<RouteCamera | null>(null);
    const controlled = owned !== undefined;
    const view = controlled ? owned : own_view;
    const [held, setHeld] = useState<{ bounds: RouteScene['bounds']; owned: RouteCamera | null | undefined }>({ bounds: scene.bounds, owned });
    if (controlled && owned === null && held.owned !== null) setHeld({ bounds: scene.bounds, owned });
    else if (held.owned !== owned) setHeld({ bounds: held.bounds, owned });
    const bounds = hold_fit ? held.bounds : scene.bounds;
    const fit = useMemo(() => routeFitOf(bounds, size), [bounds, size]);
    const prev_size = useRef<{ width: number; height: number } | null>(null);
    const live = useRef({ view: view ?? null, onViewChange, keep_center_on_resize, controlled });
    useEffect(() => {
        live.current = { view: view ?? null, onViewChange, keep_center_on_resize, controlled };
    });
    useEffect(() => {
        if (!frame || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(([entry]) => {
            const next = { width: entry.contentRect.width, height: entry.contentRect.height };
            if (next.width <= 0 || next.height <= 0) return;
            const prev = prev_size.current;
            prev_size.current = next;
            setMeasured(next);
            const cur = live.current;
            if (cur.keep_center_on_resize && cur.view !== null && prev !== null && (prev.width !== next.width || prev.height !== next.height)) {
                const recentered = {
                    zoom: cur.view.zoom,
                    x: cur.view.x + (next.width - prev.width) / 2,
                    y: cur.view.y + (next.height - prev.height) / 2,
                };
                live.current.view = recentered;
                cur.onViewChange?.(recentered);
                if (!cur.controlled) setOwnView(recentered);
            }
        });
        observer.observe(frame);
        return () => observer.disconnect();
    }, [frame]);

    // where nothing is placed, the origin is in the middle
    const camera = useMemo(() => view ?? fit?.camera ?? { x: size.width / 2, y: size.height / 2, zoom: 1 }, [view, fit, size]);
    const min_zoom = fit?.min_zoom ?? 0.1;
    const setView = useCallback((next: RouteCamera | null) => {
        if (next === null) setHeld(current => ({ bounds: scene.bounds, owned: current.owned }));
        onViewChange?.(next);
        if (!controlled) setOwnView(next);
    }, [onViewChange, controlled, scene]);
    const zoomStep = (factor: number) => setView(zoomAbout(camera, factor, { x: size.width / 2, y: size.height / 2 }, min_zoom));

    // a view as narrow as a phone has the compact locator, and the belt's labels keep clear of it
    const compact = size.width < COMPACT_LOCATOR_BELOW_PX;
    const locator = useMemo(() => show_locator ? routeLocatorOf(scene, makeCanvas, compact) : null, [scene, compact, show_locator]);
    const viewport = locator === null ? null : locatorViewportOf(scene, locator, camera, size);
    const locator_box = useMemo((): ViewBox[] => {
        if (locator === null) return [];
        const width = locator.width + 2 * LOCATOR_BORDER_PX, height = locator.height + 2 * LOCATOR_BORDER_PX;
        return [{ left: size.width - CORNER_INSET_PX - width, top: size.height - CORNER_INSET_PX - height, width, height }];
    }, [locator, size.width, size.height]);
    const zoom_buttons = useRef<HTMLDivElement | null>(null);
    /** A camera moved on so that neither the zoom buttons nor the locator it shows cover `rect` */
    const uncovered = (camera: RouteCamera, rect: TileRect): RouteCamera => {
        const coversAt = (at: RouteCamera): ViewBox[] => {
            const buttons = zoom_slot ? null : zoom_buttons.current;
            const width = buttons?.offsetWidth ?? 0, height = buttons?.offsetHeight ?? 0;
            return [...(height > 0 ? [{ left: CORNER_INSET_PX, top: size.height - CORNER_INSET_PX - height, width, height }] : []),
                ...(locator !== null && locatorViewportOf(scene, locator, at, size) !== null ? locator_box : [])];
        };
        const moved = clearOfCovers(camera, rect, size, coversAt(camera));
        // the move itself can bring the locator in
        return moved === camera ? camera : clearOfCovers(moved, rect, size, coversAt(moved));
    };

    // the wheel zooms about the pointer; a listener of its own, as React's is passive and the page would scroll
    useEffect(() => {
        if (!frame) return;
        const onWheel = (event: WheelEvent) => {
            event.preventDefault();
            const rect = frame.getBoundingClientRect();
            setView(zoomAbout(camera, Math.exp(-event.deltaY * 0.0015), { x: event.clientX - rect.left, y: event.clientY - rect.top }, min_zoom));
        };
        frame.addEventListener('wheel', onWheel, { passive: false });
        return () => frame.removeEventListener('wheel', onWheel);
    }, [frame, camera, min_zoom, setView]);

    return {
        frame, setFrame, measured, size, camera, min_zoom, view, setView, zoomStep, uncovered, zoom_buttons, locator, viewport,
        /** The locator's box while it is shown */
        obstacles: viewport === null ? NO_BOXES : locator_box,
    };
}

export type LayoutCamera = ReturnType<typeof useLayoutCamera>;
