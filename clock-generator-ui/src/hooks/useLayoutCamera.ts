import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { makeCanvas } from '../utils/layoutCanvas';
import { locatorViewportOf, routeLocatorOf } from '../utils/layoutRouteCanvas';
import { clearOfCovers, routeFitOf, zoomAbout, type RouteCamera, type ViewBox } from '../utils/layoutRouteCamera';
import type { RouteScene, TileRect } from '../utils/layoutRouteScene';

/** A view narrower than this, as on a phone, has the compact locator */
const COMPACT_LOCATOR_BELOW_PX = 560;
/** The distance of the locator and of the zoom buttons from the view's lower corners, and the locator's border */
export const CORNER_INSET_PX = 8, LOCATOR_BORDER_PX = 1;
const NO_BOXES: ViewBox[] = [];

interface FrameRect { left: number; top: number; width: number; height: number }
interface WindowSize { width: number; height: number }
interface FrameSnapshot { rect: FrameRect; win: WindowSize; scroll_height: number; camera: RouteCamera }

const readWindow = (): WindowSize => ({ width: window.innerWidth, height: window.innerHeight });
const readScrollHeight = (): number => document.documentElement?.scrollHeight ?? 0;

function readFrameRect(frame: HTMLElement, entry?: ResizeObserverEntry): FrameRect | null {
    const bcr = frame.getBoundingClientRect();
    if (bcr.width > 0 && bcr.height > 0) return { left: bcr.left, top: bcr.top, width: bcr.width, height: bcr.height };
    if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
        return { left: bcr.left, top: bcr.top, width: entry.contentRect.width, height: entry.contentRect.height };
    }
    return null;
}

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
}

/** Where a picture of a build stands: its measured size, its camera with Fit, the wheel, and what lies over its corners */
export function useLayoutCamera({ scene, height, view: owned, onViewChange, onSizeChange, zoom_slot, hold_fit = false, show_locator = true, keep_center_on_resize = false }: LayoutCameraInput) {
    const [frame, setFrame] = useState<HTMLDivElement | null>(null);
    const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null);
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
    const camera = useMemo(() => view ?? fit?.camera ?? { x: size.width / 2, y: size.height / 2, zoom: 1 }, [view, fit, size]);

    const snapshot_ref = useRef<FrameSnapshot | null>(null);
    const user_moved_ref = useRef(view !== null);
    const internal_view_ref = useRef(false);
    const prev_view_ref = useRef(view);
    const frame_shift_ref = useRef({ seq: 0, dx: 0, dy: 0 });
    const live = useRef({ view: view ?? null, camera, bounds, onViewChange, onSizeChange, keep_center_on_resize, controlled });
    useLayoutEffect(() => {
        if (view !== prev_view_ref.current) {
            prev_view_ref.current = view;
            if (!internal_view_ref.current) user_moved_ref.current = view !== null;
            internal_view_ref.current = false;
        }
        live.current = { view: view ?? null, camera, bounds, onViewChange, onSizeChange, keep_center_on_resize, controlled };
        if (snapshot_ref.current !== null) snapshot_ref.current.camera = camera;
    });

    const applyView = useCallback((next: RouteCamera | null) => {
        internal_view_ref.current = true;
        live.current.view = next;
        live.current.onViewChange?.(next);
        if (!live.current.controlled) setOwnView(next);
    }, []);

    useEffect(() => {
        if (!frame || typeof ResizeObserver === 'undefined') return;
        const syncFrame = (entries?: ResizeObserverEntry[]) => {
            const own_entry = entries?.find(entry => entry.target === frame);
            const next_rect = readFrameRect(frame, own_entry);
            if (next_rect === null) return;
            const next_win = readWindow();
            const next_scroll_height = readScrollHeight();
            const next_size = { width: next_rect.width, height: next_rect.height };
            const cur = live.current;
            const prev = snapshot_ref.current;

            if (prev === null) {
                const initial_camera = cur.view ?? routeFitOf(cur.bounds, next_size)?.camera ?? { x: next_size.width / 2, y: next_size.height / 2, zoom: 1 };
                snapshot_ref.current = { rect: next_rect, win: next_win, scroll_height: next_scroll_height, camera: initial_camera };
                setMeasured(next_size);
                cur.onSizeChange?.(next_size);
                return;
            }

            const size_changed = prev.rect.width !== next_rect.width || prev.rect.height !== next_rect.height;
            const pos_changed = prev.rect.left !== next_rect.left || prev.rect.top !== next_rect.top;
            const win_changed = prev.win.width !== next_win.width || prev.win.height !== next_win.height;
            if (!size_changed && !pos_changed && !win_changed) {
                prev.scroll_height = next_scroll_height;
                return;
            }

            if (win_changed) {
                let next_camera = prev.camera;
                if (user_moved_ref.current && cur.keep_center_on_resize && cur.view !== null && size_changed) {
                    next_camera = {
                        zoom: cur.view.zoom,
                        x: cur.view.x + (next_rect.width - prev.rect.width) / 2,
                        y: cur.view.y + (next_rect.height - prev.rect.height) / 2,
                    };
                    applyView(next_camera);
                } else if (!user_moved_ref.current && size_changed) {
                    next_camera = routeFitOf(cur.bounds, next_size)?.camera ?? { x: next_size.width / 2, y: next_size.height / 2, zoom: 1 };
                    if (cur.view !== null) applyView(null);
                }
                snapshot_ref.current = { rect: next_rect, win: next_win, scroll_height: next_scroll_height, camera: next_camera };
            } else {
                // Non-window frame move or resize: keep zoom and each square's screen position.
                const dx = next_rect.left - prev.rect.left;
                const dy = next_rect.top - prev.rect.top;
                frame_shift_ref.current = {
                    seq: frame_shift_ref.current.seq + 1,
                    dx: frame_shift_ref.current.dx + dx,
                    dy: frame_shift_ref.current.dy + dy,
                };
                const next_camera: RouteCamera = {
                    zoom: prev.camera.zoom,
                    x: prev.camera.x - dx,
                    y: prev.camera.y - dy,
                };
                snapshot_ref.current = { rect: next_rect, win: next_win, scroll_height: next_scroll_height, camera: next_camera };
                applyView(next_camera);
            }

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

        const onScroll = (event: Event) => {
            const target = event.target;
            if (target !== document && target !== window && !(target instanceof Node && target.contains(frame))) return;
            const prev = snapshot_ref.current;
            if (prev === null) return;
            const next_scroll_height = readScrollHeight();
            // A scroll caused by the page shrinking keeps the previous rect so syncFrame sees the real screen shift.
            if (next_scroll_height !== prev.scroll_height) return;
            const next_rect = readFrameRect(frame);
            if (next_rect !== null) prev.rect = next_rect;
        };
        const onWindowResize = () => syncFrame();
        window.addEventListener('scroll', onScroll, { passive: true, capture: true });
        window.addEventListener('resize', onWindowResize);
        return () => {
            observer.disconnect();
            window.removeEventListener('scroll', onScroll, { capture: true });
            window.removeEventListener('resize', onWindowResize);
        };
    }, [frame, applyView]);

    const min_zoom = fit?.min_zoom ?? 0.1;
    const setView = useCallback((next: RouteCamera | null) => {
        if (next === null) {
            setHeldBounds(scene.bounds);
            user_moved_ref.current = false;
        } else {
            user_moved_ref.current = true;
        }
        if (snapshot_ref.current !== null && frame !== null) {
            const rect = readFrameRect(frame);
            if (rect !== null) snapshot_ref.current.rect = rect;
            snapshot_ref.current.win = readWindow();
            snapshot_ref.current.scroll_height = readScrollHeight();
            snapshot_ref.current.camera = next ?? routeFitOf(scene.bounds, size)?.camera ?? { x: size.width / 2, y: size.height / 2, zoom: 1 };
        }
        live.current.view = next;
        onViewChange?.(next);
        if (!controlled) setOwnView(next);
    }, [onViewChange, controlled, scene, frame, size]);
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
        frame_shift_ref,
        /** The locator's box while it is shown */
        obstacles: viewport === null ? NO_BOXES : locator_box,
    };
}

export type LayoutCamera = ReturnType<typeof useLayoutCamera>;
