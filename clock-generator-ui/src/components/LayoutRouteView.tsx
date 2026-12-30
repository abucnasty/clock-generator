import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Typography } from '@mui/material';
import { escapeIsAbove } from '../utils/escapeOrder';
import { referenceOf } from '../utils/importSessionModel';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { isBoxDrag, machineIdsInBox, pixelRectIn, tileRectOf, type PixelRect } from '../utils/layoutBoxHits';
import type { Layout } from '../utils/layoutOf';
import { DEFAULT_LOOK, type PictureLook } from '../utils/layoutLook';
import type { RouteAnswer } from '../utils/layoutRouteCanvas';
import {
    aroundPiece, cameraTo, firstSubjectOf, frameStretchOf, laneOfPick, lanePickable, nextSubjectOf, panToShow, placedIn, routeSubjectsOf,
    type RouteActive, type RouteCamera, type RouteSubject, type ViewSize,
} from '../utils/layoutRouteCamera';
import { footprintOf, queryRouteScene, routeSceneOf, stretchOf, unitExtentsOf, type RouteSceneInput, type ScenePictures, type TileRect } from '../utils/layoutRouteScene';
import type { PicturePlace } from '../utils/selectionIds';
import type { RegionTints } from '../utils/layoutRegions';
import { useBeltLabels } from '../hooks/useBeltLabels';
import { useLayoutCamera } from '../hooks/useLayoutCamera';
import { useRouteIcons } from '../hooks/useRouteIcons';
import { LayoutFrame, ZOOM_STEP } from './LayoutFrame';
import { LayoutRouteOverlay, type RouteUnitFrame } from './LayoutRouteOverlay';

/** Where a pick landed, in tiles, and the lane it named where the lane was a target of its own */
interface RoutePick { x: number; y: number; lane: 1 | 2 | null }

/**
 * The import's full-route mode of the Layout view: the whole paste drawn on a canvas from its route pieces, with a thin
 * overlay for the active belt and one keyboard stop. The view itself changes no answer: it reports what is activated.
 */
export interface LayoutRouteMode {
    /** The whole paste's route pieces; where the import gives none, each line's reached pieces are drawn */
    route_pieces?: RouteSceneInput['pieces'];
    lines: RouteSceneInput['lines'];
    drills?: RouteSceneInput['drills'];
    unpaired_output_entrances?: readonly number[];
    /** Sections to choose (scope) or belts, drills, entrances and machines to answer (questions) */
    subjects: 'questions' | 'scope';
    /** The belt of the current question, the lane its editor has in focus and the visit's reference tile */
    active?: RouteActive | null;
    /** An entity a message links to: ringed, and brought into view once for each `request` */
    mark?: { place: PicturePlace; request: number } | null;
    /** The keyboard's focus went to another subject */
    onFocusMove?(): void;
    /** What the answers say, by a line's first piece or an entrance's entity number: a change repaints only */
    answers?: ReadonlyMap<number, RouteAnswer>;
    /** The camera, where the owner keeps it (null: Fit); absent, the view keeps its own */
    view?: RouteCamera | null;
    onViewChange?(view: RouteCamera | null): void;
    /** A click or Enter/Space on a subject; a click on a belt says where it landed */
    onActivate(subject: RouteSubject, pick: RoutePick | null): void;
}

interface LayoutRouteViewProps {
    route: LayoutRouteMode;
    layout: Pick<Layout, 'boxes' | 'inserters' | 'not_clocked' | 'ground_inserters'> & Partial<Pick<Layout, 'left_out_drills'>>;
    /** The section or region that fills each entity, by its picture key */
    fill: ReadonlyMap<string, number> | null;
    /** The paste's units with their frames (Plan as), where there are frames */
    outline?: RegionTints | null;
    /** The entities of the units a selection takes, by picture key, each with its unit */
    taken?: ReadonlyMap<string, number> | null;
    /** The pictures of each box of the lists, by picture key */
    pictures?: ScenePictures;
    height: number;
    box?: { onPreview(machines: readonly number[] | null): void; onCommit(machines: readonly number[]): void };
    /** What the view says where nothing of the build is placed */
    empty: string;
    /** A slot outside the picture for the zoom buttons, as the docked view has */
    zoom_slot?: HTMLElement | null;
}

const PAN_MARGIN = 24;
/** The questions name an inserter by its number */
const LOOK: PictureLook = { ...DEFAULT_LOOK, inserters: { ...DEFAULT_LOOK.inserters, label: 'numbers' } };
const QUESTION_GUIDE = 'Arrow keys move between belts, drills, output ends and machines. Enter or Space opens the one in focus. Plus and minus zoom, Home fits the build.';
const SCOPE_GUIDE = 'Arrow keys move between sections. Enter or Space selects the one in focus. Plus and minus zoom, Home fits the build.';

/** The footprints of the machines a box being drawn holds */
const previewRects = (machines: readonly { id: number; x: number; y: number; width: number; height: number }[], ids: readonly number[]): TileRect[] =>
    ids.length === 0 ? [] : machines.filter(machine => ids.includes(machine.id)).map(footprintOf);

export function LayoutRouteView({ route, layout, fill, outline = null, taken = null, pictures, height, box, empty, zoom_slot }: LayoutRouteViewProps) {
    const { route_pieces, lines, drills, unpaired_output_entrances, subjects: mode, active = null, mark = null, answers, onActivate } = route;
    // built once per paste: an answer, the camera or the active belt never rebuild it
    const scene = useMemo(() => routeSceneOf({ pieces: route_pieces, lines, entrances: unpaired_output_entrances, layout, tints: fill, drills, pictures }),
        [route_pieces, lines, unpaired_output_entrances, layout, fill, drills, pictures]);
    // the frames of the units and of what a selection takes: one pass over the scene each, when they change
    const unit_frames = useMemo((): RouteUnitFrame[] => {
        if (!outline?.frames || outline.frames.length === 0) return [];
        const extents = unitExtentsOf(scene, key => outline.of.get(key));
        return outline.frames.flatMap(frame => {
            const rect = extents.get(frame.unit);
            return rect === undefined ? [] : [{ unit: frame.unit, rect, kept: frame.kept, label: frame.label }];
        });
    }, [scene, outline]);
    const taken_frames = useMemo(() => taken === null || taken.size === 0 ? []
        : [...unitExtentsOf(scene, key => taken.get(key))].sort((a, b) => a[0] - b[0]).map(([unit, rect]) => ({ unit, rect })), [scene, taken]);
    const subjects = useMemo(() => routeSubjectsOf(scene, mode), [scene, mode]);
    const icons = useRouteIcons();
    const at = useLayoutCamera({ scene, height, view: route.view, onViewChange: route.onViewChange, zoom_slot });
    const { frame, size, measured, camera, view, setView, zoomStep, uncovered, obstacles } = at;
    const labels = useBeltLabels({ scene, at, look: LOOK, answers, zoom_slot });
    const covered = useMemo(() => [...obstacles, ...labels], [obstacles, labels]);

    // the first question frames its stretch; a later one pans the least distance to show its reference, or not at all
    const active_first = active?.first ?? null;
    const picked = active?.reference;
    const active_visit = active_first === null ? null : `${active_first}@${picked?.x ?? ''},${picked?.y ?? ''}`;
    const last_visit = useRef<string | null>(null);
    // the camera this view chose for the first question or a mark, how it is chosen for a size, and what of it must not be covered
    const framed = useRef<{ camera: RouteCamera; choose: (size: ViewSize) => RouteCamera; near: TileRect } | null>(null);
    useEffect(() => {
        // leaving the belts forgets the visit: coming back to the same belt frames it again
        if (active_first === null) { last_visit.current = null; return; }
        if (active_visit === last_visit.current) return;
        last_visit.current = active_visit;
        const reference = referenceOf({ route_pieces: stretchOf(scene, active_first), lines: [] }, active_first, picked);
        if (reference === null) return;
        const around = aroundPiece(reference);
        const near = footprintOf({ x: reference.x, y: reference.y, width: 1, height: 1 });
        if (view === null) {
            const camera_framed = uncovered(frameStretchOf(around, size), near);
            framed.current = { camera: camera_framed, choose: size => frameStretchOf(around, size), near };
            setView(camera_framed);
            return;
        }
        const panned = uncovered(panToShow(view, near, size, PAN_MARGIN), near);
        if (panned !== view) setView(panned);
    // the camera follows a change of the active belt or its reference only
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active_visit, scene]);
    // after the belt's frame, so that a mark wins where the view mounts with both
    const marked = useMemo(() => mark === null ? null : placedIn(scene, mark.place), [scene, mark]);
    useEffect(() => {
        if (marked === null) return;
        const choose = (size: ViewSize) => cameraTo(view, marked, scene.bounds, size, PAN_MARGIN);
        const shown = uncovered(choose(size), marked.near);
        framed.current = { camera: shown, choose, near: marked.near };
        if (shown !== view) setView(shown);
    // the camera follows a new request only
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mark?.request]);
    // the frame is chosen again each time the view is measured (first laid out, then the dialog's rows settle), unless the
    // user has moved since
    useEffect(() => {
        const first_frame = framed.current;
        if (measured === null || first_frame === null || view !== first_frame.camera) return;
        const again = uncovered(first_frame.choose(size), first_frame.near);
        if (again.x === view.x && again.y === view.y && again.zoom === view.zoom) return;
        first_frame.camera = again;
        setView(again);
    // only a new measurement re-frames
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [measured]);

    // the keyboard's focus, on one subject at a time, read out through the live description
    const [focus_key, setFocusKey] = useState<string | null>(null);
    const focus = focus_key === null ? null : subjects.find(subject => subject.key === focus_key) ?? null;
    const active_key = active_first === null ? null : `belt:${active_first}`;
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        // a key typed in a field inside the dialog is the field's
        if (event.target !== event.currentTarget) return;
        const { key } = event;
        if (key.startsWith('Arrow')) {
            const next = focus === null ? firstSubjectOf(subjects, active_key) : nextSubjectOf(subjects, focus, key) ?? focus;
            if (next === null) return;
            event.preventDefault();
            setFocusKey(next.key);
            if (next !== focus) route.onFocusMove?.();
            const rect = next.rect ?? footprintOf({ x: next.x, y: next.y, width: 1, height: 1 });
            const shown = uncovered(panToShow(camera, rect, size, PAN_MARGIN), rect);
            if (shown !== camera) setView(shown);
        } else if (key === 'Enter' || key === ' ') {
            if (focus === null) return;
            event.preventDefault();
            onActivate(focus, null);
        } else if (key === '+' || key === '=') {
            event.preventDefault();
            zoomStep(ZOOM_STEP);
        } else if (key === '-') {
            event.preventDefault();
            zoomStep(1 / ZOOM_STEP);
        } else if (key === 'Home' || key === '0') {
            event.preventDefault();
            setView(null);
        }
    };

    // the pointer: a drag pans (or draws a box in box mode), a click picks, and moving only outlines
    const [hover, setHover] = useState<{ key: string; rect: TileRect } | null>(null);
    const [box_mode, setBoxMode] = useState(false);
    const [marquee, setMarquee] = useState<PixelRect | null>(null);
    const [previewed, setPreviewed] = useState<readonly number[]>([]);
    // a pan: where the pointer went down and the camera then, so every move is measured from the start
    const drag = useRef<{ x: number; y: number; camera: RouteCamera; moved: boolean; pointer: number; element: HTMLElement } | null>(null);
    const box_drag = useRef<{ from: { x: number; y: number }; element: HTMLElement; pointer: number } | null>(null);
    const tileAt = (event: PointerEvent<HTMLElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const scale = camera.zoom * LAYOUT_TILE_PX;
        return { x: (event.clientX - rect.left - camera.x) / scale, y: (event.clientY - rect.top - camera.y) / scale };
    };
    const hitAt = (point: { x: number; y: number }) => {
        const near = queryRouteScene(scene, { min_x: point.x - 0.01, min_y: point.y - 0.01, max_x: point.x + 0.01, max_y: point.y + 0.01 }).items
            .filter(item => item.kind !== 'inserter' && point.x >= item.rect.min_x && point.x <= item.rect.max_x && point.y >= item.rect.min_y && point.y <= item.rect.max_y);
        return near.find(item => item.kind === 'piece') ?? near.find(item => item.kind === 'box') ?? null;
    };
    const subjectOf = (item: NonNullable<ReturnType<typeof hitAt>>): RouteSubject | null => {
        const by = (key: string) => subjects.find(subject => subject.key === key) ?? null;
        if (item.kind === 'piece') {
            if (mode === 'scope') return null;
            return by(`entrance:${item.piece.entity_number}`) ?? by(`belt:${item.piece.line}`);
        }
        if (item.kind !== 'box') return null;
        if (mode === 'scope') return item.box.tint === undefined ? by(item.box.key) : by(`section:${item.box.tint}`) ?? by(item.box.key);
        return by(item.box.key);
    };
    const machine_centres = useMemo(() => scene.boxes.filter(it => it.kind === 'machine'), [scene]);
    const endBox = (preview: boolean) => {
        const held = box_drag.current;
        if (held !== null) { try { held.element.releasePointerCapture?.(held.pointer); } catch { /* the pointer was already let go */ } }
        box_drag.current = null;
        setMarquee(null);
        setPreviewed([]);
        if (preview) box?.onPreview(null);
    };
    // Escape ends the box mode before a dialog round the view sees it, after a menu or popover open above the view
    useEffect(() => {
        if (!box_mode) return;
        const onKey = (event: globalThis.KeyboardEvent) => {
            if (event.key !== 'Escape' || escapeIsAbove(event, frame)) return;
            event.stopPropagation();
            endBox(true);
            setBoxMode(false);
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    // endBox reads only refs and the box callbacks of this render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [box_mode, box, frame]);
    const boxOf = (event: PointerEvent<HTMLElement>) => {
        const start = box_drag.current!;
        const rect = pixelRectIn(start.element.getBoundingClientRect(), start.from, { x: event.clientX, y: event.clientY });
        return { rect, machines: machineIdsInBox(machine_centres, tileRectOf(rect, camera)) };
    };
    const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
        // only the main button pans, draws or picks
        if (event.button !== 0) return;
        if (box_mode && box) {
            box_drag.current = { from: { x: event.clientX, y: event.clientY }, element: event.currentTarget, pointer: event.pointerId };
            try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* no capture where the pointer is gone */ }
            return;
        }
        drag.current = { x: event.clientX, y: event.clientY, camera, moved: false, pointer: event.pointerId, element: event.currentTarget };
    };
    const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
        if (box_drag.current !== null) {
            const { rect, machines } = boxOf(event);
            const dragged = isBoxDrag(rect);
            setMarquee(dragged ? rect : null);
            setPreviewed(dragged ? machines : []);
            box?.onPreview(dragged ? machines : null);
            return;
        }
        const start = drag.current;
        if (start !== null) {
            const dx = event.clientX - start.x, dy = event.clientY - start.y;
            if (!start.moved && Math.hypot(dx, dy) < 4) return;
            if (!start.moved) {
                start.moved = true;
                try { start.element.setPointerCapture?.(start.pointer); } catch { /* no capture where the pointer is gone */ }
            }
            setView({ ...start.camera, x: start.camera.x + dx, y: start.camera.y + dy });
            return;
        }
        const item = hitAt(tileAt(event));
        if ((item?.key ?? null) !== (hover?.key ?? null)) setHover(item === null ? null : { key: item.key, rect: item.rect });
    };
    const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
        if (box_drag.current !== null) {
            const { rect, machines } = boxOf(event);
            endBox(true);
            // a drag under 4 pixels is a click: it takes nothing and the mode stays on
            if (!isBoxDrag(rect)) return;
            setBoxMode(false);
            box?.onCommit(machines);
            return;
        }
        const start = drag.current;
        drag.current = null;
        if (start?.moved) { try { start.element.releasePointerCapture?.(start.pointer); } catch { /* the pointer was already let go */ } }
        if (start === null || start.moved) return;
        const point = tileAt(event);
        const item = hitAt(point);
        const subject = item === null ? null : subjectOf(item);
        if (item === null || subject === null) return;
        const lane = item.kind === 'piece' && subject.kind === 'belt' && lanePickable(camera.zoom) ? laneOfPick(item.piece, point) : null;
        onActivate(subject, subject.kind === 'belt' ? { x: point.x, y: point.y, lane } : null);
    };

    if (scene.bounds === null) {
        return <Typography variant="body2" sx={{ fontStyle: 'italic', mb: 3 }} data-layout-empty>{empty}</Typography>;
    }
    return (
        <LayoutFrame scene={scene} at={at} icons={icons} look={LOOK} labels={labels} answers={answers} height={height} zoom_slot={zoom_slot} onKeyDown={onKeyDown} cursor={box_mode ? 'crosshair' : 'grab'}
            spoken={focus?.label ?? ''} guide={mode === 'scope' ? SCOPE_GUIDE : QUESTION_GUIDE}
            boxing={box && { on: box_mode, onToggle: () => { if (box_mode) endBox(true); setBoxMode(on => !on); } }}
            surface={{ onPointerDown, onPointerMove, onPointerUp,
                onPointerLeave: () => { if (box_drag.current === null) { drag.current = null; setHover(null); } }, onPointerCancel: () => endBox(true) }}>
            <LayoutRouteOverlay scene={scene} camera={camera} size={size} active={active} subjects={subjects} focus={focus} hover={hover?.rect ?? null} marquee={marquee} mode={mode}
                answers={answers} frames={unit_frames} taken={taken_frames} preview={previewRects(machine_centres, previewed)} obstacles={covered} marked={marked} />
        </LayoutFrame>
    );
}
