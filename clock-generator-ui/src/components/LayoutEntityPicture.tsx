import { DRAWING, LAYOUT_MARKS } from '@/theme/layoutColors';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { useBeltLabels } from '../hooks/useBeltLabels';
import { useLayoutCamera, readPagePlace } from '../hooks/useLayoutCamera';
import { useRouteIcons } from '../hooks/useRouteIcons';
import { escapeIsAbove } from '../utils/escapeOrder';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { contextOf, makeCanvas } from '../utils/layoutCanvas';
import { DEFAULT_LOOK, type PictureLook } from '../utils/layoutLook';
import type { RouteAnswer } from '../utils/layoutPainter';
import { paintSceneItems, paintSelectedBeacons, paintSelectedEnds, type RoutePaintOptions } from '../utils/layoutRouteCanvas';
import { cameraTo, firstSubjectOf, nearestSubjectOf, nextSubjectOf, panToShow, placedIn, visibleTiles, zoomAbout, type RouteCamera, type ViewSize } from '../utils/layoutRouteCamera';
import { initialFramingState, stepFraming, type FramingEvent, type FramingState, type FramingTarget } from '../utils/layoutSelectionFraming';
import { footprintOf, queryRouteScene, type RouteScene, type SceneItem, type TileRect } from '../utils/layoutRouteScene';
import { selectTool } from '../utils/layoutSelectTool';
import type { PictureHandle, PictureLayer, PictureSurface, PictureTool, ToolPointer, ToolSession } from '../utils/layoutTools';
import { LayoutFrame, ZOOM_STEP } from './LayoutFrame';

interface LayoutEntityPictureProps {
    /** What is drawn (`entitySceneOf`). An edit gives a new scene; another build gives the picture a new React key, so that it starts at Fit */
    scene: RouteScene;
    /** The keys of the selected entities. One that is not in the scene is not drawn */
    selection: ReadonlySet<string>;
    /** Draws the selection thin and grey, where something laid over the picture has to stand out from it */
    quiet_selection?: boolean;
    /** `at`: where it was clicked, in tiles; left out where the keys, a box, or a click with Shift or Ctrl selected */
    onSelectionChange(selection: ReadonlySet<string>, at?: { x: number; y: number }): void;
    /** Called when selecting the same non-empty selection again (for example tapping an already-selected entity) */
    onSelectSame?(selection: ReadonlySet<string>, at?: { x: number; y: number }): void;
    /** The words of an entity, as a screen reader hears it */
    labelOf(item: SceneItem): string;
    /** The tool in use; without one the user selects */
    tool?: PictureTool | null;
    /** What is drawn over the build. Keep the list and its layers while they stay the same: a new list is drawn again */
    layers?: readonly PictureLayer[];
    answers?: ReadonlyMap<number, RouteAnswer>;
    /** What is shown of the entities. Keep the object while it stays the same: a new one is drawn anew */
    look?: PictureLook;
    height: number | string;
    /** The camera, where the owner keeps it (null: Fit); absent, the picture keeps its own */
    view?: RouteCamera | null;
    onViewChange?(view: RouteCamera | null): void;
    /** Called with the measured view size whenever it changes */
    onSizeChange?(size: { width: number; height: number }): void;
    /** Called with the drawn camera whenever it changes, including anchor shifts while zoomed or panned. Keep the function while it stays the same */
    onFitted?(camera: RouteCamera): void;
    zoom_slot?: HTMLElement | null;
    /** Whether to show the minimap overview over the picture */
    show_locator?: boolean;
    /** Omit Fit View from the zoom controls when another Fit control sits beside them */
    hide_fit?: boolean;
    /** Wait for `zoom_slot` rather than floating zoom controls over the picture */
    slot_only?: boolean;
    /** Fit stays at what the build covered when it was last asked for (false keeps Fit following the live build) */
    hold_fit?: boolean;
    /** Shift a fixed camera on resize so the same world point stays centred */
    keep_center_on_resize?: boolean;
    /** Keep a single selected entity's footprint inside stage edges and clear of covers (locator, zoom buttons) once per selection or stage resize */
    keep_selection_in_view?: boolean;
    /** Whether the owner shows the picture in full screen: with `keep_selection_in_view`, a change of it leaves the view where the user had moved it away from the selection */
    full_screen?: boolean;
    /** Hold each square at its page position across non-window frame moves/resizes (editor picture only) */
    hold_screen_place?: boolean;
    /** The locator is a map that moves the view and shows the selection */
    map?: boolean;
    /** Announced once after entities are removed, paired with the new focused entity (or that the build is empty) */
    removal?: { count: number; seq: number } | null;
    onRemovalHandled?(seq: number): void;
    ref?: Ref<PictureHandle>;
}

const NO_LAYERS: readonly PictureLayer[] = [];
const FOCUS_RING = DRAWING.focus;
/** The room between the focused entity and the edge of the view, and what of it has to be in view with its ring */
const PAN_MARGIN = 24, RING_ROOM = 6;
/** A press that moves less than this many pixels is a click */
const DRAG_FROM_PX = 4, TOUCH_DRAG_FROM_PX = 8;
const SELECT_GUIDE = 'Arrow keys move between entities, Page Down and Page Up go through all of them row by row. Enter or Space selects the one in focus, with Shift it adds or removes it. Shift and one of these keys add the next one. '
    + 'Ctrl and A selects all, Escape selects none. Plus and minus zoom, Home fits the build. Press ? for all keys. Tab leaves the picture.';
const SELECT_ONE_GUIDE = 'Arrow keys move between entities, Page Down and Page Up go through all of them row by row. Enter or Space selects the one in focus, Escape selects none. Plus and minus zoom, Home fits the build. Press ? for all keys. Tab leaves the picture.';
const SELECT_REPLAY_GUIDE = 'Arrow keys move between entities, Page Down and Page Up go through all of them row by row. Enter opens the entity panel, Space plays or pauses, Escape closes the panel. Plus and minus zoom, Home fits the build. Tab leaves the picture.';
const CURSOR_GUIDE = 'Arrow keys move the tile cursor, with Shift by five tiles. Enter or Space uses the tool, or starts and places a belt. Plus and minus zoom, Home fits the build. Press ? for all keys. Tab leaves the picture.';
const CURSOR_SAY_MS = 250;
const OPPOSITE: Record<string, string> = { ArrowUp: 'ArrowDown', ArrowDown: 'ArrowUp', ArrowLeft: 'ArrowRight', ArrowRight: 'ArrowLeft' };
const STEP: Record<string, readonly [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };

/** The keys that step through all entities in reading order */
const PAGE: Record<string, 1 | -1> = { PageDown: 1, PageUp: -1 };

const centreOf = ({ min_x, min_y, max_x, max_y }: TileRect) => ({ x: (min_x + max_x) / 2, y: (min_y + max_y) / 2 });
const sameKeys = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every(key => b.has(key));

/** The pictures and the look that everything is drawn with */
type Shown = RoutePaintOptions & Pick<PictureSurface, 'icon'>;

const withEnds = (look: PictureLook = DEFAULT_LOOK): PictureLook => ({ ...look, inserters: { ...look.inserters, drops: true, pickups: true } });

/** What a layer and a tool draw on, for one paint */
function surfaceOf(ctx: CanvasRenderingContext2D, scene: RouteScene, camera: RouteCamera, size: ViewSize, options: Shown, now: number): PictureSurface {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    return {
        ctx, scene, camera, ...size, scale, now, icon: options.icon,
        at: ({ x, y }) => ({ x: x * scale + camera.x, y: y * scale + camera.y }),
        boxOf: (rect, pad = 0) => ({ x: rect.min_x * scale + camera.x - pad, y: rect.min_y * scale + camera.y - pad, width: (rect.max_x - rect.min_x) * scale + 2 * pad, height: (rect.max_y - rect.min_y) * scale + 2 * pad }),
        inView: () => queryRouteScene(scene, visibleTiles(camera, size)).items,
        drawItems: (items, by, with_ends = false) => paintSceneItems(ctx, scene, items, camera, with_ends ? { ...options, look: withEnds(options.look) } : options, by),
    };
}

/** Outlines rectangles, each stroke over all of them at once */
function outlined({ ctx, boxOf }: PictureSurface, rects: readonly TileRect[], pad: number, strokes: readonly { colour: string; width: number }[]) {
    if (rects.length === 0) return;
    ctx.beginPath();
    for (const rect of rects) {
        const { x, y, width, height } = boxOf(rect, pad);
        ctx.rect(x, y, width, height);
    }
    for (const stroke of strokes) {
        ctx.strokeStyle = stroke.colour;
        ctx.lineWidth = stroke.width;
        ctx.stroke();
    }
}
const SELECTED = [{ colour: LAYOUT_MARKS.selection.dark, width: 7 }, { colour: LAYOUT_MARKS.selection.light, width: 4 }];
const QUIET_SELECTED = [{ colour: LAYOUT_MARKS.selection.dark, width: 3 }, { colour: DRAWING.edge, width: 1.5 }];
const RING = [{ colour: FOCUS_RING, width: 3 }];

/**
 * The picture of a build by its own entities: it selects, by click, box and keyboard, and is extended from outside by
 * layers and tools (utils/layoutTools.ts). It draws on up to three canvases, so that each is drawn only for what changed:
 * the entities, then what stands still over them (layers, selection, tool, focus), then the layers that move.
 */
export function LayoutEntityPicture({ scene, selection, quiet_selection = false, onSelectionChange, onSelectSame, labelOf, tool = null, layers = NO_LAYERS, answers, look = DEFAULT_LOOK, height, view: owned, onViewChange, onSizeChange, onFitted, zoom_slot, show_locator = true, hide_fit = false, slot_only = false, hold_fit = true, keep_center_on_resize = false, keep_selection_in_view = false, full_screen = false, hold_screen_place = false, map = false, removal = null, onRemovalHandled, ref }: LayoutEntityPictureProps) {
    const icons = useRouteIcons();
    const freeze_view_ref = useRef(false);
    const at = useLayoutCamera({ scene, height, view: owned, onViewChange, onSizeChange, zoom_slot, hold_fit, show_locator, keep_center_on_resize, hold_screen_place, freeze_view_ref: keep_selection_in_view ? freeze_view_ref : undefined });
    const { frame, measured, size, camera, min_zoom, view, setView, zoomStep, uncovered, showInView, page_place_ref } = at;
    const labels = useBeltLabels({ scene, at, look, answers, zoom_slot });
    const options = useMemo((): Shown => ({ ...icons, look, labels, answers }), [icons, look, labels, answers]);
    const locator_moves = useMemo(() => map ? { marked: [...selection].flatMap(key => scene.by_key.get(key) ?? []) } : undefined, [map, selection, scene]);
    const [spoken, setSpoken] = useState('');
    const marks = useRef<HTMLCanvasElement | null>(null);
    const moving = useRef<HTMLCanvasElement | null>(null);

    const [boxing, setBoxing] = useState(false);
    const selecting = useMemo(() => selectTool({ boxing, onBoxDone: () => setBoxing(false) }), [boxing]);
    const used = tool ?? selecting;
    const walks = used.walks === true;

    // the keyboard's place: an entity, or a tile while a tool is in use. The ring is shown while the keys were used last. It
    // keeps its place in view, so it ends when the keyboard leaves the picture: a button, the map or the register can then move the view away
    const [focus_key, setFocusKey] = useState<string | null>(null);
    const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
    const [by_keys, setByKeys] = useState(false);
    const [prev_tool, setPrevTool] = useState(tool);
    if (tool !== prev_tool) {
        setPrevTool(tool);
        if (prev_tool !== null && tool === null && by_keys && selection.size > 0) {
            const first = [...selection].find(key => scene.by_key.has(key));
            if (first !== undefined) setFocusKey(first);
        }
    }
    const stops = useMemo(() => scene.items.map((item, order) => ({ key: item.key, order, ...centreOf(item.rect) })), [scene]);
    /** Every entity in reading order: some entity can have no arrow that leads to it, and these steps pass all of them */
    const reading_order = useMemo(() => [...stops].sort((a, b) => a.y - b.y || a.x - b.x || a.order - b.order), [stops]);
    // Track previous scene and focus centre so removals move the ring to the nearest entity and Undo returns it to what came back
    const [prev_snapshot, setPrevSnapshot] = useState<{ scene: RouteScene; focus_centre: { x: number; y: number } | null }>({ scene, focus_centre: null });
    let next_focus_key = focus_key;
    if (scene !== prev_snapshot.scene) {
        const restored = [...selection].find(key => !prev_snapshot.scene.by_key.has(key) && scene.by_key.has(key));
        const has_live_focus = (focus_key !== null && scene.by_key.has(focus_key))
            || [...selection].some(key => scene.by_key.has(key));
        if (restored !== undefined) {
            next_focus_key = restored;
        } else if (!has_live_focus && prev_snapshot.focus_centre !== null) {
            const nearest = nearestSubjectOf(stops, prev_snapshot.focus_centre);
            next_focus_key = nearest?.key ?? null;
        }
        if (next_focus_key !== focus_key) setFocusKey(next_focus_key);
    }
    const focus = (next_focus_key !== null ? scene.by_key.get(next_focus_key) : undefined)
        ?? ([...selection].map(key => scene.by_key.get(key)).find(item => item !== undefined))
        ?? null;
    const focus_centre = focus !== null ? centreOf(focus.rect) : null;
    if (scene !== prev_snapshot.scene || focus_centre?.x !== prev_snapshot.focus_centre?.x || focus_centre?.y !== prev_snapshot.focus_centre?.y) {
        setPrevSnapshot({ scene, focus_centre });
    }
    const ring = useMemo(() => !by_keys ? null : walks ? focus?.rect ?? null : cursor === null ? null : footprintOf({ ...cursor, width: 1, height: 1 }), [by_keys, walks, focus, cursor]);
    const cursor_say_timer = useRef<number | null>(null);
    const defer_say = useRef(false);
    const clearCursorSay = useCallback(() => {
        if (cursor_say_timer.current !== null) {
            window.clearTimeout(cursor_say_timer.current);
            cursor_say_timer.current = null;
        }
    }, []);
    useEffect(() => clearCursorSay, [clearCursorSay]);
    /** The arrow presses since the focus was put somewhere, so that the opposite one goes back, and the selection they left */
    const trail = useRef<{ presses: { from: string; arrow: string }[]; selection: ReadonlySet<string> }>({ presses: [], selection });

    // what the handle, the session and a repaint read: always the last picture on the page
    const shown = useRef({ scene, selection, quiet_selection, camera, size, layers, ring, options, spoken });
    /** Has a screen reader read this. Words repeated immediately get a trailing space; during cursor hover they wait until movement stops. */
    const sayNow = useCallback((text: string, onSaid?: () => void) => {
        setSpoken(text === shown.current.spoken ? `${text}\u00a0` : text);
        onSaid?.();
    }, []);
    const say = useCallback((text: string, onSaid?: () => void) => {
        if (!defer_say.current) {
            clearCursorSay();
            sayNow(text, onSaid);
            return;
        }
        clearCursorSay();
        cursor_say_timer.current = window.setTimeout(() => {
            cursor_say_timer.current = null;
            sayNow(text, onSaid);
        }, CURSOR_SAY_MS);
    }, [clearCursorSay, sayNow]);
    const handled_removal = useRef(0);
    useLayoutEffect(() => {
        if (removal === null || removal.seq === handled_removal.current) return;
        handled_removal.current = removal.seq;
        const removed_text = `${removal.count} ${removal.count === 1 ? 'entity' : 'entities'} removed`;
        clearCursorSay();
        if (scene.items.length === 0) {
            sayNow(`${removed_text}, the build is empty`);
        } else if (focus !== null) {
            sayNow(`${removed_text}, ${labelOf(focus)}`);
        } else {
            sayNow(removed_text);
        }
        onRemovalHandled?.(removal.seq);
    }, [removal, scene.items.length, focus, labelOf, clearCursorSay, sayNow, onRemovalHandled]);
    const session = useRef<ToolSession>({});
    /** What stands still of a selection of many as it was last drawn: a drag would draw hundreds of beacons, outlines and ends again for each step */
    const still = useRef<{ of: Pick<typeof shown.current, 'scene' | 'selection' | 'quiet_selection' | 'camera' | 'size' | 'options' | 'layers'>; canvases: HTMLCanvasElement[] } | null>(null);
    const paintMarks = useCallback((again = false) => {
        const context = marks.current === null ? null : contextOf(marks.current, shown.current.size);
        if (context === null) return;
        const { scene, selection, quiet_selection, camera, size, layers, ring, options } = shown.current;
        context.clearRect(0, 0, size.width, size.height);
        const surface = surfaceOf(context, scene, camera, size, options, performance.now());
        const paint = (it: { paint?(surface: PictureSurface): void }) => {
            context.save();
            it.paint?.(surface);
            context.restore();
        };
        const paintLayers = () => { for (const layer of layers) if (!layer.moving) paint(layer); };
        const paintOverLayers = () => {
            for (const layer of layers) {
                if (layer.moving || layer.paintOver === undefined) continue;
                context.save();
                layer.paintOver(surface);
                context.restore();
            }
        };
        const below = (ctx: CanvasRenderingContext2D) => paintSelectedBeacons(ctx, scene, selection, camera, options);
        const above = (ctx: CanvasRenderingContext2D) => {
            outlined(surfaceOf(ctx, scene, camera, size, options, 0), [...selection].flatMap(key => scene.by_key.get(key)?.rect ?? []), 1, quiet_selection ? QUIET_SELECTED : SELECTED);
            paintSelectedEnds(ctx, scene, selection, camera, options);
        };
        const kept = still.current?.of;
        if (kept?.scene !== scene || kept.selection !== selection || kept.quiet_selection !== quiet_selection || kept.camera !== camera || kept.size !== size || kept.options !== options || kept.layers !== layers) still.current = null;
        const width = Math.ceil(size.width), height = Math.ceil(size.height);
        if (again && still.current === null && selection.size > 1) {
            // one canvas where no layer is drawn between the two
            const parts = layers.some(layer => !layer.moving) ? [below, above] : [(ctx: CanvasRenderingContext2D) => { below(ctx); above(ctx); }];
            const canvases = parts.flatMap(part => {
                const made = makeCanvas(width, height);
                if (made === null || made.context === null) return [];
                part(made.context);
                return [made.canvas];
            });
            if (canvases.length === parts.length) still.current = { of: { scene, selection, quiet_selection, camera, size, options, layers }, canvases };
        }
        if (still.current === null) {
            below(context);
            paintLayers();
            above(context);
        } else still.current.canvases.forEach((canvas, order) => {
            if (order === 1) paintLayers();
            context.drawImage(canvas, 0, 0, width, height);
        });
        paint(session.current);
        paintOverLayers();
        if (ring !== null) outlined(surface, [ring], 4, RING);
    }, []);

    const select = (keys: ReadonlySet<string>, at?: { x: number; y: number }) => {
        const { scene } = shown.current;
        const found = [...keys].flatMap(key => scene.by_key.get(key) ?? []);
        if (!sameKeys(keys, shown.current.selection)) onSelectionChange(keys, at);
        else if (keys.size > 0) onSelectSame?.(keys, at);
        say(found.length === 0 ? 'Nothing selected' : found.length === 1 ? `${labelOf(found[0])}, selected` : `${found.length} entities selected`);
    };
    const itemsAt = (point: { x: number; y: number }) => queryRouteScene(shown.current.scene, { min_x: point.x - 1e-6, min_y: point.y - 1e-6, max_x: point.x + 1e-6, max_y: point.y + 1e-6 }).items;
    const selectAndShow = (key: string): boolean => {
        const { scene, size } = shown.current;
        const place = placedIn(scene, { key });
        if (place === null) return false;
        const to = keep_selection_in_view
            ? showInView(cameraTo(view, place, scene.bounds, size, PAN_MARGIN), place.near, PAN_MARGIN)
            : uncovered(cameraTo(view, place, scene.bounds, size, PAN_MARGIN), place.near);
        if (to !== view) setView(to);
        trail.current.presses = [];
        setFocusKey(key);
        select(new Set([key]));
        return true;
    };
    const fit = () => setView(null);
    // the handle is one object for the life of the picture; what it calls is of the last render
    const actions = useRef({ select, selectAndShow, fit, showInView, setView });
    const [handle] = useState((): PictureHandle => ({
        scene: () => shown.current.scene,
        selection: () => shown.current.selection,
        camera: () => shown.current.camera,
        itemAt: point => itemsAt(point).at(-1) ?? null,
        itemsIn: rect => queryRouteScene(shown.current.scene, rect).items.filter(item => {
            const { x, y } = centreOf(item.rect);
            return x >= rect.min_x && x <= rect.max_x && y >= rect.min_y && y <= rect.max_y;
        }),
        select: (keys, at) => actions.current.select(new Set(keys), at),
        selectAndShow: key => actions.current.selectAndShow(key),
        say,
        redraw: () => paintMarks(true),
        fit: () => actions.current.fit(),
    }));
    useImperativeHandle(ref, () => handle, [handle]);

    const press = useRef<{ x: number; y: number; camera: RouteCamera; place: { left: number; top: number } | null; pointer: number; element: HTMLElement; taken: boolean; moved: boolean; drag_from: number } | null>(null);
    const touch_pointers = useRef(new Map<number, { x: number; y: number }>());
    const pinch = useRef<{ distance: number; mid: { x: number; y: number }; camera: RouteCamera } | null>(null);
    const framing_ref = useRef<FramingState>(initialFramingState());
    const pending_focus_move = useRef<FramingTarget | null>(null);
    const dispatchFraming = useCallback((event: FramingEvent) => {
        if (!keep_selection_in_view) return;
        const step = stepFraming(framing_ref.current, event);
        framing_ref.current = step.state;
        if (step.frame !== null) {
            const next = actions.current.showInView(shown.current.camera, step.frame.rect, PAN_MARGIN);
            if (next !== shown.current.camera) actions.current.setView(next);
        }
    }, [keep_selection_in_view]);
    const endPress = useCallback((dragged: boolean) => {
        if (!keep_selection_in_view) return;
        if (dragged) dispatchFraming({ kind: 'press_drag' });
        if (press.current === null && pinch.current === null) {
            freeze_view_ref.current = false;
            dispatchFraming({ kind: 'press_end' });
        }
    }, [keep_selection_in_view, dispatchFraming]);
    const touch_watch = useRef<AbortController | null>(null);
    const stopTouchWatch = useCallback(() => {
        touch_watch.current?.abort();
        touch_watch.current = null;
    }, []);
    const clearTouchPointer = useCallback((pointer_id: number) => {
        if (!touch_pointers.current.delete(pointer_id)) return;
        const was_pinching = pinch.current !== null;
        if (was_pinching && touch_pointers.current.size === 0) {
            pinch.current = null;
            endPress(true);
        }
        if (touch_pointers.current.size === 0) stopTouchWatch();
    }, [stopTouchWatch, endPress]);
    const ensureTouchWatch = useCallback(() => {
        if (touch_watch.current !== null) return;
        const controller = new AbortController();
        touch_watch.current = controller;
        const onWindowTouchEnd = (event: globalThis.PointerEvent) => {
            if (event.pointerType === 'touch') clearTouchPointer(event.pointerId);
        };
        window.addEventListener('pointerup', onWindowTouchEnd, { signal: controller.signal });
        window.addEventListener('pointercancel', onWindowTouchEnd, { signal: controller.signal });
    }, [clearTouchPointer]);
    useEffect(() => stopTouchWatch, [stopTouchWatch]);
    /** Ends the press of the pointer, and gives what it was */
    const letGo = useCallback((release_capture = true) => {
        const held = press.current;
        press.current = null;
        if (release_capture && held !== null) { try { held.element.releasePointerCapture?.(held.pointer); } catch { /* the pointer was already let go */ } }
        return held;
    }, []);

    // before the tool starts and before anything is painted
    useLayoutEffect(() => {
        shown.current = { scene, selection, quiet_selection, camera, size, layers, ring, options, spoken };
        actions.current = { select, selectAndShow, fit, showInView, setView };
    });
    useLayoutEffect(() => {
        const started = used.start(handle);
        session.current = started;
        paintMarks();
        return () => {
            // a press that this tool began is not the next one's
            const held = letGo();
            if (held !== null) endPress(true);
            session.current = {};
            started.cancel?.();
            started.end?.();
        };
    }, [used, handle, paintMarks, letGo, endPress]);
    useLayoutEffect(() => { onFitted?.(camera); }, [camera, onFitted]);
    useLayoutEffect(() => paintMarks(), [paintMarks, scene, selection, quiet_selection, camera, size, layers, ring, options]);

    // the layers that move: each frame draws them alone
    const has_moving = layers.some(layer => layer.moving);
    useEffect(() => {
        if (!has_moving) return;
        let request = 0;
        const paint = (now: number) => {
            request = requestAnimationFrame(paint);
            const { scene, camera, size, layers, options } = shown.current;
            const context = moving.current === null ? null : contextOf(moving.current, size);
            if (context === null) return;
            context.clearRect(0, 0, size.width, size.height);
            const surface = surfaceOf(context, scene, camera, size, options, now);
            for (const layer of layers) {
                if (!layer.moving) continue;
                context.save();
                layer.paint(surface);
                context.restore();
            }
        };
        request = requestAnimationFrame(paint);
        return () => cancelAnimationFrame(request);
    }, [has_moving]);

    // The full screen state that `measured` is of. A new observer always reports once, also where the size stays the same, and
    // together with the one that measures the frame: so the new size and the end of the change come in one commit.
    const [laid_out_full_screen, setLaidOutFullScreen] = useState(full_screen);
    useLayoutEffect(() => {
        if (!keep_selection_in_view || frame === null || laid_out_full_screen === full_screen || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => setLaidOutFullScreen(full_screen));
        observer.observe(frame);
        return () => observer.disconnect();
    }, [keep_selection_in_view, frame, laid_out_full_screen, full_screen]);

    // Event-driven framing when `keep_selection_in_view` is set; Layout editor (`!keep_selection_in_view`) keeps its existing ring path.
    const kept = useRef<{ ring: TileRect; camera: RouteCamera; size: ViewSize; place_key: string; win_key: string } | null>(null);
    const single_selected_key = useMemo(() => {
        if (!keep_selection_in_view || selection.size !== 1) return null;
        for (const key of selection) if (scene.by_key.has(key)) return key;
        return null;
    }, [keep_selection_in_view, selection, scene]);
    useLayoutEffect(() => {
        if (keep_selection_in_view) {
            const focus_target: FramingTarget | null = !by_keys
                ? null
                : walks
                    ? (focus ? { key: focus.key, rect: focus.rect } : null)
                    : (cursor ? { key: '__cursor__', rect: footprintOf({ ...cursor, width: 1, height: 1 }) } : null);
            const moved_focus = pending_focus_move.current;
            pending_focus_move.current = null;
            const selected_target: FramingTarget | null = single_selected_key !== null
                ? { key: single_selected_key, rect: scene.by_key.get(single_selected_key)!.rect }
                : null;
            const step = stepFraming(framing_ref.current, {
                kind: 'commit_changes',
                focus_moved: moved_focus,
                focus: focus_target,
                selected: selected_target,
                size: measured !== null ? size : undefined,
                camera,
                full_screen_changing: laid_out_full_screen !== full_screen,
            });
            framing_ref.current = step.state;
            if (step.frame !== null) {
                const next = showInView(camera, step.frame.rect, PAN_MARGIN);
                if (next !== camera) setView(next);
            }
            return;
        }
        const place_now = page_place_ref.current;
        const place_key = place_now ? `${place_now.left},${place_now.top}` : '';
        const win_key = `${window.innerWidth},${window.innerHeight}`;
        if (ring === null || (ring === kept.current?.ring && camera === kept.current.camera && size === kept.current.size)) return;
        const frame_only_change = hold_screen_place && ring === kept.current?.ring && win_key === kept.current?.win_key && (place_key !== kept.current?.place_key || size !== kept.current?.size);
        if (frame_only_change) {
            kept.current = { ring, camera, size, place_key, win_key };
            return;
        }
        const inside = panToShow(camera, ring, size, RING_ROOM);
        const clear = uncovered(inside, ring);
        if (clear === camera) {
            kept.current = { ring, camera, size, place_key, win_key };
            return;
        }
        const next = inside === camera ? clear : uncovered(panToShow(camera, ring, size, PAN_MARGIN), ring);
        kept.current = { ring, camera: next, size, place_key, win_key };
        setView(next);
    // `uncovered` and `showInView` follow from the scene, the camera and the size
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [keep_selection_in_view, ring, by_keys, walks, focus, cursor, single_selected_key, measured, camera, size, scene, full_screen, laid_out_full_screen]);

    // ---- the pointer
    const pointerOf = (event: PointerEvent<HTMLDivElement>, phase: ToolPointer['phase'], camera_override?: RouteCamera): ToolPointer => {
        const rect = event.currentTarget.getBoundingClientRect();
        const px = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        const camera = camera_override ?? shown.current.camera;
        const scale = camera.zoom * LAYOUT_TILE_PX;
        return { phase, x: (px.x - camera.x) / scale, y: (px.y - camera.y) / scale, px, shift: event.shiftKey, ctrl: event.ctrlKey || event.metaKey, by: 'pointer' };
    };
    // React would commit what a move changed a frame later: the tool's changes are on the page before the event ends
    const now = (run: () => void) => flushSync(run);
    const pinchGeometry = (element: HTMLDivElement) => {
        const [first, second] = [...touch_pointers.current.values()];
        if (!first || !second) return null;
        const rect = element.getBoundingClientRect();
        return {
            distance: Math.hypot(second.x - first.x, second.y - first.y),
            mid: { x: (first.x + second.x) / 2 - rect.left, y: (first.y + second.y) / 2 - rect.top },
        };
    };
    const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType === 'touch') {
            touch_pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            ensureTouchWatch();
            if (touch_pointers.current.size === 2) {
                const previous = letGo(false);
                if (previous?.taken) now(() => { session.current.cancel?.(); });
                const geometry = pinchGeometry(event.currentTarget);
                if (geometry !== null && geometry.distance > 0) {
                    pinch.current = { ...geometry, camera: shown.current.camera };
                    if (keep_selection_in_view) {
                        freeze_view_ref.current = true;
                        dispatchFraming({ kind: 'press_start' });
                        dispatchFraming({ kind: 'press_drag' });
                    }
                }
                try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* no capture where the pointer is gone */ }
                return;
            }
            if (pinch.current !== null || touch_pointers.current.size > 2) return;
        }
        // the middle button moves the picture also where a tool takes the main one
        if ((event.button !== 0 && event.button !== 1) || press.current !== null) return;
        const { currentTarget: element, pointerId: pointer, clientX: x, clientY: y } = event;
        const drag_from = event.pointerType === 'touch' ? TOUCH_DRAG_FROM_PX : DRAG_FROM_PX;
        if (keep_selection_in_view) {
            freeze_view_ref.current = true;
            dispatchFraming({ kind: 'press_start' });
        }
        now(() => {
            setByKeys(false);
            const taken = event.button === 0 && session.current.pointer?.(pointerOf(event, 'down')) === true;
            const place = hold_screen_place ? (readPagePlace(event.currentTarget) ?? page_place_ref.current) : null;
            press.current = { x, y, camera: shown.current.camera, place, pointer, element, taken, moved: event.button === 1, drag_from };
            if (event.button === 1 && keep_selection_in_view) dispatchFraming({ kind: 'press_drag' });
        });
        if (event.button === 1) event.preventDefault();
        try { element.setPointerCapture?.(pointer); } catch { /* no capture where the pointer is gone */ }
    };
    const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType === 'touch' && touch_pointers.current.has(event.pointerId)) {
            touch_pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (pinch.current !== null) {
                if (touch_pointers.current.size >= 2) {
                    const geometry = pinchGeometry(event.currentTarget);
                    if (geometry !== null && geometry.distance > 0 && pinch.current.distance > 0) {
                        const zoomed = zoomAbout(pinch.current.camera, geometry.distance / pinch.current.distance, pinch.current.mid, min_zoom);
                        now(() => setView({
                            ...zoomed,
                            x: zoomed.x + (geometry.mid.x - pinch.current!.mid.x),
                            y: zoomed.y + (geometry.mid.y - pinch.current!.mid.y),
                        }));
                    }
                }
                return;
            }
        }
        const held = press.current;
        if (held !== null && held.pointer !== event.pointerId) return;
        if (held === null || held.taken) { now(() => { session.current.pointer?.(pointerOf(event, held === null ? 'hover' : 'move')); }); return; }
        const dx = event.clientX - held.x, dy = event.clientY - held.y;
        if (!held.moved && Math.hypot(dx, dy) < held.drag_from) return;
        if (!held.moved) {
            held.moved = true;
            if (keep_selection_in_view) dispatchFraming({ kind: 'press_drag' });
        }
        const cur_place = hold_screen_place ? (readPagePlace(event.currentTarget) ?? page_place_ref.current) : null;
        const sdx = cur_place && held.place ? cur_place.left - held.place.left : 0;
        const sdy = cur_place && held.place ? cur_place.top - held.place.top : 0;
        now(() => setView({ ...held.camera, x: held.camera.x - sdx + dx, y: held.camera.y - sdy + dy }));
    };
    const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType === 'touch') {
            const was_pinching = pinch.current !== null;
            clearTouchPointer(event.pointerId);
            if (was_pinching) return;
        }
        if (press.current?.pointer !== event.pointerId) return;
        const held = letGo()!;
        if (!held.taken && held.moved) {
            endPress(true);
            return;
        }
        now(() => {
            const pointer = pointerOf(event, 'up', keep_selection_in_view && !held.moved ? held.camera : undefined);
            session.current.pointer?.(pointer);
            if (walks) focusOn(handle.itemAt(pointer)?.key ?? null);
        });
        endPress(held.moved);
    };
    const lost = (event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType === 'touch' && event.type === 'pointercancel') {
            clearTouchPointer(event.pointerId);
        }
        if (press.current?.pointer !== event.pointerId) return;
        const held = letGo()!;
        if (held.taken) now(() => { session.current.cancel?.(); });
        endPress(held.moved);
    };
    /** Puts the keyboard's focus somewhere other than by an arrow key, which is where the next arrow starts */
    const focusOn = (key: string | null) => {
        trail.current.presses = [];
        if (key !== null) setFocusKey(key);
    };

    // ---- the keyboard
    const pageTo = (by: 1 | -1) => {
        trail.current.presses = [];
        const from = focus === null ? -1 : reading_order.findIndex(stop => stop.key === focus.key);
        return focus === null ? firstSubjectOf(stops, null)?.key : reading_order[from + by]?.key;
    };
    const walkTo = (arrow: string) => {
        const { presses } = trail.current;
        // something was selected from elsewhere since: the way back ends here
        if (!sameKeys(trail.current.selection, selection)) presses.length = 0;
        const back = presses.at(-1);
        let next: string | undefined;
        if (focus !== null && back !== undefined && back.arrow === OPPOSITE[arrow] && scene.by_key.has(back.from)) {
            presses.pop();
            next = back.from;
        } else {
            next = (focus === null ? firstSubjectOf(stops, [...selection].find(key => scene.by_key.has(key)) ?? null) : nextSubjectOf(stops, { key: focus.key, ...centreOf(focus.rect) }, arrow))?.key;
            if (next !== undefined && focus !== null) presses.push({ from: focus.key, arrow });
        }
        return next;
    };
    const walk = (key: string, adds: boolean) => {
        const page = PAGE[key];
        const next = page === undefined ? walkTo(key) : pageTo(page);
        const item = next === undefined ? focus : scene.by_key.get(next)!;
        if (item === null) return;
        if (keep_selection_in_view && (next !== undefined || !by_keys)) {
            pending_focus_move.current = { key: item.key, rect: item.rect };
        }
        setFocusKey(item.key);
        const taken = adds ? new Set([...selection, ...(focus === null ? [] : [focus.key]), item.key]) : selection;
        trail.current.selection = taken;
        if (adds) { select(taken); say(`${labelOf(item)}, ${taken.size} selected`); }
        else say(selection.has(item.key) ? `${labelOf(item)}, selected` : labelOf(item));
    };
    const selectByKey = (keys: ReadonlySet<string>) => {
        trail.current.selection = keys;
        select(keys);
    };
    const pointCursor = (phase: ToolPointer['phase'], tile: { x: number; y: number }, event: KeyboardEvent) => session.current.pointer?.({
        phase, ...tile, px: { x: tile.x * camera.zoom * LAYOUT_TILE_PX + camera.x, y: tile.y * camera.zoom * LAYOUT_TILE_PX + camera.y }, shift: event.shiftKey, ctrl: event.ctrlKey || event.metaKey, by: 'keys',
    });
    const onCursorKey = (event: KeyboardEvent): boolean => {
        const step = STEP[event.key];
        const middle = () => {
            const { x, y } = focus !== null ? centreOf(focus.rect) : centreOf(visibleTiles(camera, size));
            return { x: Math.floor(x) + 0.5, y: Math.floor(y) + 0.5 };
        };
        const from = cursor ?? middle();
        if (step !== undefined) {
            const far = event.shiftKey ? 5 : 1;
            // the first arrow shows the cursor where it is
            const to = cursor === null ? from : { x: from.x + step[0] * far, y: from.y + step[1] * far };
            if (keep_selection_in_view) {
                pending_focus_move.current = { key: '__cursor__', rect: footprintOf({ ...to, width: 1, height: 1 }) };
            }
            setCursor(to);
            // wait until cursor movement pauses and merge tool status so screen readers do not talk at every tile
            const under = handle.itemAt(to);
            defer_say.current = true;
            try {
                say(`${Math.floor(to.x)}, ${Math.floor(to.y)}${under === null ? '' : `: ${labelOf(under)}`}`);
                pointCursor('hover', to, event);
            } finally {
                defer_say.current = false;
            }
            return true;
        }
        if (event.key !== 'Enter' && event.key !== ' ') return false;
        clearCursorSay();
        setCursor(from);
        pointCursor('down', from, event);
        pointCursor('up', from, event);
        return true;
    };
    const onEscape = (): boolean => {
        if (session.current.cancel?.() === true) { letGo(); return true; }
        if (boxing) { setBoxing(false); return true; }
        if (!walks || selection.size === 0) return false;
        selectByKey(new Set());
        return true;
    };
    const onPictureKey = (event: KeyboardEvent): boolean => {
        const { key, shiftKey: shift } = event;
        const ctrl = event.ctrlKey || event.metaKey;
        if (session.current.key?.({ key, shift, ctrl }) === true) return true;
        if (event.altKey) return false;
        if (ctrl) {
            if (key.toLowerCase() !== 'a' || !walks) return false;
            selectByKey(new Set(scene.by_key.keys()));
            return true;
        }
        if (key === '+' || key === '=') zoomStep(ZOOM_STEP);
        else if (key === '-') zoomStep(1 / ZOOM_STEP);
        else if (key === 'Home' || key === '0') setView(null);
        else if (!walks) return onCursorKey(event);
        else if (STEP[key] !== undefined || PAGE[key] !== undefined) walk(key, shift);
        else if ((key === 'Enter' || (!keep_selection_in_view && key === ' ')) && focus !== null) {
            const keys = new Set(shift ? selection : []);
            if (!shift || !selection.has(focus.key)) keys.add(focus.key);
            else keys.delete(focus.key);
            selectByKey(keys);
        } else return false;
        return true;
    };
    const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget || event.key === 'Tab') return;
        if (keep_selection_in_view) {
            if (STEP[event.key] !== undefined || PAGE[event.key] !== undefined || event.key === 'Enter') {
                setByKeys(true);
            }
            return;
        }
        setByKeys(true);
    };
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        // a key typed in a field over the picture is the field's
        if (event.target !== event.currentTarget) return;
        const took = event.key === 'Escape' ? !escapeIsAbove(event.nativeEvent, frame) && onEscape() : onPictureKey(event);
        if (!took) return;
        event.preventDefault();
        event.stopPropagation();
    };

    return (
        <LayoutFrame scene={scene} at={at} icons={icons} look={look} labels={labels} answers={answers} height={height} zoom_slot={zoom_slot} show_locator={show_locator} hide_fit={hide_fit} slot_only={slot_only} onKeyDown={onKeyDown} onKeyDownCapture={onKeyDownCapture} onEnter={() => setByKeys(true)} onLeave={() => { clearCursorSay(); setByKeys(false); }} cursor={used.cursor ?? 'grab'}
            spoken={spoken} guide={[used.guide, !walks ? CURSOR_GUIDE : used.selects_one ? (keep_selection_in_view ? SELECT_REPLAY_GUIDE : SELECT_ONE_GUIDE) : SELECT_GUIDE].filter(Boolean).join(' ')}
            locator_moves={locator_moves}
            boxing={tool === null ? { on: boxing, onToggle: () => setBoxing(on => !on) } : undefined}
            surface={{ onPointerDown, onPointerMove, onPointerUp, onPointerCancel: lost, onLostPointerCapture: lost,
                onPointerLeave: event => { if (press.current === null) session.current.pointer?.(pointerOf(event, 'leave')); } }}>
            <canvas ref={marks} data-picture-marks="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }} />
            {has_moving && <canvas ref={moving} data-picture-moving="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }} />}
        </LayoutFrame>
    );
}
