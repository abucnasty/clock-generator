import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { makeCanvas } from '../utils/layoutCanvas';
import { locatorViewportOf, routeLocatorOf } from '../utils/layoutRouteCanvas';
import { clearOfCovers, panIntoView, routeFitOf, zoomAbout, type RouteCamera, type ViewBox } from '../utils/layoutRouteCamera';
import type { RouteScene, TileRect } from '../utils/layoutRouteScene';

/** A view narrower than this, as on a phone, has the compact locator */
const COMPACT_LOCATOR_BELOW_PX = 560;
/** The distance of the locator and of the zoom buttons from the view's lower corners, and the locator's border */
export const CORNER_INSET_PX = 8, LOCATOR_BORDER_PX = 1;
const NO_BOXES: ViewBox[] = [];

interface PagePlace { left: number; top: number }
interface ViewSize { width: number; height: number }
interface CameraAnchor { camera: RouteCamera; place: PagePlace; size: ViewSize; win: ViewSize; user_moved: boolean }

const readWindow = (): ViewSize => ({ width: window.innerWidth, height: window.innerHeight });

function readFrameSize(frame: HTMLElement, entry?: ResizeObserverEntry): ViewSize | null {
    const bcr = frame.getBoundingClientRect();
    if (bcr.width > 0 && bcr.height > 0) return { width: bcr.width, height: bcr.height };
    if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
        return { width: entry.contentRect.width, height: entry.contentRect.height };
    }
    return null;
}

/** Frame position in page coordinates; returns null while hidden (display: none or zero box). */
export function readPagePlace(frame: HTMLElement, entry?: ResizeObserverEntry): PagePlace | null {
    const bcr = frame.getBoundingClientRect();
    if (bcr.width > 0 && bcr.height > 0) return { left: bcr.left + window.scrollX, top: bcr.top + window.scrollY };
    if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
        return { left: bcr.left + window.scrollX, top: bcr.top + window.scrollY };
    }
    return null;
}

function shiftedBy(anchor: CameraAnchor, place: PagePlace): RouteCamera {
    const dx = place.left - anchor.place.left;
    const dy = place.top - anchor.place.top;
    if (dx === 0 && dy === 0) return anchor.camera;
    return { zoom: anchor.camera.zoom, x: anchor.camera.x - dx, y: anchor.camera.y - dy };
}

const centerOf = (size: ViewSize): RouteCamera => ({ x: size.width / 2, y: size.height / 2, zoom: 1 });
const samePlace = (a: PagePlace | null, b: PagePlace): boolean => a !== null && a.left === b.left && a.top === b.top;

interface LayoutCameraInput {
    scene: RouteScene;
    /** The height until the view is measured, or a CSS height such as '100%' */
    height: number | string;
    /** The camera, where the owner keeps it (null: Fit); absent, the view keeps its own */
    view?: RouteCamera | null;
    onViewChange?(view: RouteCamera | null): void;
    /** Called with the measured view size whenever it changes */
    onSizeChange?(size: { width: number; height: number }): void;
    /** A slot outside the picture for the zoom buttons, which then cover nothing of it */
    zoom_slot?: HTMLElement | null;
    /** Fit stays at what the build covered when it was last asked for, so that an edit does not move the picture */
    hold_fit?: boolean;
    /** Build and keep the minimap overview (false hides it without reserving corner space) */
    show_locator?: boolean;
    /** Shift a fixed camera on window resize so the same world point stays centred */
    keep_center_on_resize?: boolean;
    /** Hold each square at its page position across non-window frame moves/resizes by deriving the drawn camera from an anchor */
    hold_screen_place?: boolean;
    /** When true, ResizeObserver updates `measured` without shifting `view` (keeps camera frozen during a pointer press or pinch) */
    freeze_view_ref?: RefObject<boolean>;
}

/** Where a picture of a build stands: its measured size, its camera with Fit, the wheel, and what lies over its corners */
export function useLayoutCamera({ scene, height, view: owned, onViewChange, onSizeChange, zoom_slot, hold_fit = false, show_locator = true, keep_center_on_resize = false, hold_screen_place = false, freeze_view_ref }: LayoutCameraInput) {
    const [frame, setFrame] = useState<HTMLDivElement | null>(null);
    const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null);
    const [place, setPlace] = useState<PagePlace | null>(null);
    const [anchor, setAnchor] = useState<CameraAnchor | null>(null);
    const fallback_height = typeof height === 'number' ? height : 600;
    const size = useMemo(() => ({ width: measured?.width || 800, height: measured?.height || fallback_height }), [measured, fallback_height]);
    // the camera: the owner's where it keeps one, else this view's; null is Fit
    const [own_view, setOwnView] = useState<RouteCamera | null>(null);
    const controlled = owned !== undefined;
    const view = controlled ? owned : own_view;
    const [held_bounds, setHeldBounds] = useState(scene.bounds);
    // While hold_fit is false (below md), held bounds follow the live scene so widening starts from the present build.
    if (!hold_fit && held_bounds !== scene.bounds) setHeldBounds(scene.bounds);
    const bounds = hold_fit ? held_bounds : scene.bounds;
    const fit = useMemo(() => routeFitOf(bounds, size), [bounds, size]);
    // where nothing is placed, the origin is in the middle
    const raw_camera = useMemo(() => view ?? fit?.camera ?? centerOf(size), [view, fit, size]);

    const prev_size_ref = useRef<ViewSize | null>(null);
    const anchor_ref = useRef<CameraAnchor | null>(null);
    const page_place_ref = useRef<PagePlace | null>(null);
    const [prev_view, setPrevView] = useState(view);

    // Sync anchor immediately during render when an external owner changes `view` (for example Focus or Fit commands).
    let active_anchor = anchor;
    if (view !== prev_view) {
        setPrevView(view);
        if (hold_screen_place && place !== null) {
            const next_cam = view ?? fit?.camera ?? centerOf(size);
            active_anchor = { camera: next_cam, place, size, win: readWindow(), user_moved: view !== null };
            setAnchor(active_anchor);
        }
    }

    const live = useRef({ view: view ?? null, bounds, size, onViewChange, onSizeChange, keep_center_on_resize, controlled, freeze_view_ref });
    useLayoutEffect(() => {
        anchor_ref.current = active_anchor;
        live.current = { view: view ?? null, bounds, size, onViewChange, onSizeChange, keep_center_on_resize, controlled, freeze_view_ref };
    });

    // When hold_screen_place is on, the drawn camera is derived from the anchor and current page place with no write-back.
    // Below md while untouched (!hold_fit && !user_moved), live bound changes (Remove/Undo) refit at the anchored frame size.
    const camera = useMemo(() => {
        if (!hold_screen_place || place === null || active_anchor === null) return raw_camera;
        const base = !active_anchor.user_moved && !hold_fit
            ? (routeFitOf(bounds, active_anchor.size)?.camera ?? centerOf(active_anchor.size))
            : active_anchor.camera;
        return shiftedBy({ ...active_anchor, camera: base }, place);
    }, [hold_screen_place, hold_fit, bounds, place, active_anchor, raw_camera]);

    // Standard mode (paste dialog, results, dock): keep exact pre-change ResizeObserver behavior on the frame alone.
    useEffect(() => {
        if (hold_screen_place || !frame || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(([entry]) => {
            const next = { width: entry.contentRect.width, height: entry.contentRect.height };
            if (next.width <= 0 || next.height <= 0) return;
            const prev = prev_size_ref.current;
            prev_size_ref.current = next;
            setMeasured(next);
            const cur = live.current;
            cur.onSizeChange?.(next);
            if (cur.keep_center_on_resize && !cur.freeze_view_ref?.current && cur.view !== null && prev !== null && (prev.width !== next.width || prev.height !== next.height)) {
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
    }, [hold_screen_place, frame]);

    // Anchored mode (editor picture): track the frame's page position (rect + scroll) and window size without scroll listeners.
    useEffect(() => {
        if (!hold_screen_place || !frame || typeof ResizeObserver === 'undefined') return;
        const syncFrame = (entries?: ResizeObserverEntry[]) => {
            const own_entry = entries?.find(entry => entry.target === frame);
            const next_place = readPagePlace(frame, own_entry);
            const next_size = readFrameSize(frame, own_entry);
            // Hidden frame (for example display: none on another tab): no place, change nothing.
            if (next_place === null || next_size === null) return;
            const next_win = readWindow();
            const cur = live.current;
            const prev_anchor = anchor_ref.current;
            const prev_place = page_place_ref.current;
            page_place_ref.current = next_place;

            if (prev_anchor === null) {
                const initial_cam = cur.view ?? routeFitOf(cur.bounds, next_size)?.camera ?? centerOf(next_size);
                const next_anchor: CameraAnchor = { camera: initial_cam, place: next_place, size: next_size, win: next_win, user_moved: cur.view !== null };
                anchor_ref.current = next_anchor;
                prev_size_ref.current = next_size;
                setMeasured(next_size);
                setPlace(next_place);
                setAnchor(next_anchor);
                cur.onSizeChange?.(next_size);
                return;
            }

            const win_changed = prev_anchor.win.width !== next_win.width || prev_anchor.win.height !== next_win.height;
            const prev_size = prev_size_ref.current ?? prev_anchor.size;
            const size_changed = prev_size.width !== next_size.width || prev_size.height !== next_size.height;
            prev_size_ref.current = next_size;

            if (win_changed) {
                let next_anchor: CameraAnchor;
                if (!prev_anchor.user_moved) {
                    const next_fit = routeFitOf(cur.bounds, next_size)?.camera ?? centerOf(next_size);
                    next_anchor = { camera: next_fit, place: next_place, size: next_size, win: next_win, user_moved: false };
                } else if (cur.keep_center_on_resize && size_changed) {
                    const drawn = shiftedBy(prev_anchor, prev_place ?? prev_anchor.place);
                    const recentered: RouteCamera = {
                        zoom: drawn.zoom,
                        x: drawn.x + (next_size.width - prev_size.width) / 2,
                        y: drawn.y + (next_size.height - prev_size.height) / 2,
                    };
                    next_anchor = { camera: recentered, place: next_place, size: next_size, win: next_win, user_moved: true };
                    live.current.view = recentered;
                    setPrevView(recentered);
                    cur.onViewChange?.(recentered);
                    if (!cur.controlled) setOwnView(recentered);
                } else {
                    const drawn = shiftedBy(prev_anchor, prev_place ?? prev_anchor.place);
                    next_anchor = { camera: drawn, place: next_place, size: next_size, win: next_win, user_moved: true };
                }
                anchor_ref.current = next_anchor;
                setAnchor(next_anchor);
            }

            setPlace(prev => (samePlace(prev, next_place) ? prev : next_place));
            if (size_changed) {
                setMeasured(next_size);
                cur.onSizeChange?.(next_size);
            }
        };

        const observer = new ResizeObserver(entries => syncFrame(entries));
        const targets = new Set<Element>([frame]);
        let node: Element | null = frame;
        while (node && node !== document.documentElement) {
            targets.add(node);
            const parent: Element | null = node.parentElement;
            if (parent) {
                for (const child of parent.children) targets.add(child);
            }
            node = parent;
        }
        if (document.documentElement) targets.add(document.documentElement);
        const header = document.querySelector('header');
        if (header) targets.add(header);
        for (const target of targets) observer.observe(target);

        const onWindowResize = () => syncFrame();
        window.addEventListener('resize', onWindowResize);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', onWindowResize);
        };
    }, [hold_screen_place, frame]);

    const min_zoom = fit?.min_zoom ?? 0.1;
    const setView = useCallback((next: RouteCamera | null) => {
        if (next === null) setHeldBounds(scene.bounds);
        if (hold_screen_place && frame !== null) {
            const current_place = readPagePlace(frame) ?? page_place_ref.current;
            if (current_place !== null) {
                page_place_ref.current = current_place;
                const next_cam = next ?? routeFitOf(scene.bounds, size)?.camera ?? centerOf(size);
                const next_anchor: CameraAnchor = { camera: next_cam, place: current_place, size, win: readWindow(), user_moved: next !== null };
                anchor_ref.current = next_anchor;
                setAnchor(next_anchor);
                setPlace(prev => (samePlace(prev, current_place) ? prev : current_place));
            }
        }
        setPrevView(next);
        live.current.view = next;
        onViewChange?.(next);
        if (!controlled) setOwnView(next);
    }, [hold_screen_place, onViewChange, controlled, scene, frame, size]);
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
    /** Smallest pan (no zoom change) so `rect` clears the stage edges by `margin` and every visible cover (zoom buttons, locator). */
    const showInView = (at: RouteCamera, rect: TileRect, margin = 24): RouteCamera => {
        const coversAt = (cam: RouteCamera): ViewBox[] => {
            const buttons = zoom_slot ? null : zoom_buttons.current;
            const bcr = buttons ? buttons.getBoundingClientRect() : null;
            const width = buttons?.offsetWidth || bcr?.width || 0;
            const height = buttons?.offsetHeight || bcr?.height || 0;
            return [...(height > 0 ? [{ left: CORNER_INSET_PX, top: size.height - CORNER_INSET_PX - height, width, height }] : []),
                ...(locator !== null && locatorViewportOf(scene, locator, cam, size) !== null ? locator_box : [])];
        };
        const first = panIntoView(at, rect, size, margin, coversAt(at));
        if (first === at) return at;
        return panIntoView(first, rect, size, margin, coversAt(first));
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
        frame, setFrame, measured, size, camera, min_zoom, view, setView, zoomStep, uncovered, showInView, zoom_buttons, locator, viewport,
        page_place_ref, hold_screen_place,
        /** The locator's box while it is shown */
        obstacles: viewport === null ? NO_BOXES : locator_box,
    };
}

export type LayoutCamera = ReturnType<typeof useLayoutCamera>;
