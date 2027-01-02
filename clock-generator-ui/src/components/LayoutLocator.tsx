import { DRAWING, LAYOUT_GROUND, LAYOUT_MARKS } from '@/theme/layoutColors';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Box } from '@mui/material';
import { CORNER_INSET_PX, LOCATOR_BORDER_PX, type LayoutCamera } from '../hooks/useLayoutCamera';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { contextOf } from '../utils/layoutCanvas';
import { visibleTiles } from '../utils/layoutRouteCamera';
import type { RouteScene, SceneItem } from '../utils/layoutRouteScene';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';

/** The part of the view that an arrow key moves the picture by */
const KEY_STEP = 0.3;
const WAYS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const GUIDE = 'Click or drag to move the picture. The arrow keys move it too. The zoom and the selection stay.';

interface LayoutLocatorProps {
    scene: RouteScene;
    at: LayoutCamera;
    /** What it does beyond showing where the view is: it moves the view, and marks these items */
    moves?: { marked: readonly SceneItem[] };
}

/** The whole build in small with a frame about what is in view, while a part of the build is out of view */
export function LayoutLocator({ scene, at, moves }: LayoutLocatorProps) {
    const { camera, size, locator, viewport, setView, frame } = at;
    const canvas = useRef<HTMLCanvasElement | null>(null);
    const guide_id = useId();
    // a drag that brings the whole build into view keeps the map until the button is up
    const [dragging, setDragging] = useState(false);
    /** From the middle of the view to the pointer, in tiles */
    const held = useRef<{ x: number; y: number } | null>(null);
    const focused = useRef(false);
    const shown = locator !== null && (viewport !== null || dragging);
    const marked = moves?.marked;

    // the canvas is on the page only while the view is cropped: it is drawn each time it comes back
    useEffect(() => {
        if (!shown || canvas.current === null) return;
        const context = contextOf(canvas.current, locator);
        if (context === null) return;
        context.drawImage(locator.canvas, 0, 0, locator.width, locator.height);
        const scale = locator.camera.zoom * LAYOUT_TILE_PX;
        context.fillStyle = LAYOUT_MARKS.selection.light;
        for (const { rect } of marked ?? []) {
            const width = Math.max(3, (rect.max_x - rect.min_x) * scale), height = Math.max(3, (rect.max_y - rect.min_y) * scale);
            context.fillRect((rect.min_x + rect.max_x) / 2 * scale + locator.camera.x - width / 2, (rect.min_y + rect.max_y) / 2 * scale + locator.camera.y - height / 2, width, height);
        }
    }, [locator, shown, marked]);

    // the keyboard goes on in the picture when the map that it was in goes away
    useLayoutEffect(() => {
        if (shown || !focused.current) return;
        focused.current = false;
        frame?.focus();
    }, [shown, frame]);

    if (!shown) return null;
    const box = { position: 'absolute', right: CORNER_INSET_PX, bottom: CORNER_INSET_PX, width: locator.width, height: locator.height, border: `${LOCATOR_BORDER_PX}px solid`, borderColor: 'divider', bgcolor: LAYOUT_GROUND } as const;
    const { x, y, width, height } = viewport ?? { x: 0, y: 0, width: locator.width, height: locator.height };
    const content = <>
        <canvas ref={canvas} style={{ width: locator.width, height: locator.height, display: 'block' }} />
        <Box component="span" data-route-viewport="" sx={{ position: 'absolute', left: x, top: y, width: Math.max(2, width), height: Math.max(2, height), border: `1.5px solid ${LAYOUT_MARKS.selection.light}`, ...(moves && { bgcolor: `${LAYOUT_MARKS.selection.light}2e` }) }} />
    </>;
    if (moves === undefined) return <Box data-route-locator="" aria-hidden="true" sx={{ ...box, pointerEvents: 'none' }}>{content}</Box>;

    const view = visibleTiles(camera, size);
    const middle = { x: (view.min_x + view.max_x) / 2, y: (view.min_y + view.max_y) / 2 };
    /** Puts a point of the build, or the nearest one, in the middle of the view */
    const centreOn = (point: { x: number; y: number }) => {
        if (scene.bounds === null) return;
        const { min_x, min_y, max_x, max_y } = scene.bounds;
        const scale = camera.zoom * LAYOUT_TILE_PX;
        setView({ zoom: camera.zoom, x: size.width / 2 - Math.min(max_x, Math.max(min_x, point.x)) * scale, y: size.height / 2 - Math.min(max_y, Math.max(min_y, point.y)) * scale });
    };
    const pointOf = (event: PointerEvent<HTMLElement>) => {
        const rect = event.currentTarget.getBoundingClientRect(), scale = locator.camera.zoom * LAYOUT_TILE_PX;
        return { x: (event.clientX - rect.left - LOCATOR_BORDER_PX - locator.camera.x) / scale, y: (event.clientY - rect.top - LOCATOR_BORDER_PX - locator.camera.y) / scale };
    };
    const onPointerDown = (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        // the browser moves the focus only after this event, and until then the picture keeps the place of its keyboard in view
        event.currentTarget.focus({ preventScroll: true });
        const point = pointOf(event);
        // a press inside the frame takes it where it is, one outside brings it there
        const inside = point.x >= view.min_x && point.x <= view.max_x && point.y >= view.min_y && point.y <= view.max_y;
        held.current = inside ? { x: point.x - middle.x, y: point.y - middle.y } : { x: 0, y: 0 };
        setDragging(true);
        try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* no capture where the pointer is gone */ }
        if (!inside) centreOn(point);
    };
    const onPointerMove = (event: PointerEvent<HTMLElement>) => {
        if (held.current === null) return;
        const point = pointOf(event);
        centreOn({ x: point.x - held.current.x, y: point.y - held.current.y });
    };
    const letGo = () => { held.current = null; setDragging(false); };
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        const way = WAYS[event.key];
        if (way === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        centreOn({ x: middle.x + way[0] * KEY_STEP * (view.max_x - view.min_x), y: middle.y + way[1] * KEY_STEP * (view.max_y - view.min_y) });
    };
    return <Box data-route-locator="" role="group" tabIndex={0} aria-label="Build overview" aria-describedby={guide_id} title={GUIDE}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={letGo} onPointerCancel={letGo} onLostPointerCapture={letGo} onKeyDown={onKeyDown}
        onFocus={() => { focused.current = true; }} onBlur={() => { focused.current = false; }}
        sx={{ ...box, borderColor: 'var(--studio-control)', cursor: dragging ? 'grabbing' : 'pointer', touchAction: 'none', userSelect: 'none', '&:focus-visible': { outline: `3px solid ${DRAWING.focus}` } }}>
        {content}
        <span id={guide_id} style={VISUALLY_HIDDEN}>{GUIDE}</span>
    </Box>;
}
