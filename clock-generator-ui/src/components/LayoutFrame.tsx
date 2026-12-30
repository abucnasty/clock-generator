import { createPortal } from 'react-dom';
import { useEffect, useId, useRef, type DOMAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { Box, IconButton } from '@mui/material';
import Add from '@mui/icons-material/Add';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import HighlightAlt from '@mui/icons-material/HighlightAlt';
import Remove from '@mui/icons-material/Remove';
import { CORNER_INSET_PX, LOCATOR_BORDER_PX, type LayoutCamera } from '../hooks/useLayoutCamera';
import type { useRouteIcons } from '../hooks/useRouteIcons';
import { contextOf } from '../utils/layoutCanvas';
import { LAYOUT_GROUND, LAYOUT_MARKS } from '../utils/layoutColours';
import type { BeltLabel } from '../utils/layoutBeltLabels';
import type { PictureLook } from '../utils/layoutLook';
import { paintRouteScene, type RoutePaintOptions } from '../utils/layoutRouteCanvas';
import type { RouteScene } from '../utils/layoutRouteScene';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';

const FOCUS_OUTLINE = '#4fc3f7';
export const ZOOM_STEP = 1.25;

type SurfaceHandlers = Pick<DOMAttributes<HTMLDivElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerLeave' | 'onPointerCancel' | 'onLostPointerCapture'>;

interface LayoutFrameProps {
    scene: RouteScene;
    at: LayoutCamera;
    icons: ReturnType<typeof useRouteIcons>;
    look: PictureLook;
    labels: readonly BeltLabel[];
    /** What the answers say of the belts, by their line */
    answers?: RoutePaintOptions['answers'];
    height: number;
    zoom_slot?: HTMLElement | null;
    onKeyDown(event: KeyboardEvent<HTMLDivElement>): void;
    surface: SurfaceHandlers;
    cursor: string;
    /** What a screen reader is told as it changes, and the keys */
    spoken: string;
    guide: string;
    /** The "Draw a box" button, where there is one */
    boxing?: { on: boolean; onToggle(): void };
    /** What lies over the canvas */
    children: ReactNode;
}

/** The picture of a build: its entities on a canvas behind one keyboard stop, the zoom buttons, and the locator while it is cropped */
export function LayoutFrame({ scene, at, icons, look, labels, answers, height, zoom_slot, onKeyDown, surface, cursor, spoken, guide, boxing, children }: LayoutFrameProps) {
    const { camera, size, locator, viewport, setFrame, setView, zoomStep, zoom_buttons } = at;
    const canvas = useRef<HTMLCanvasElement | null>(null);
    const locator_canvas = useRef<HTMLCanvasElement | null>(null);
    const spoken_id = useId();
    const guide_id = useId();

    // the canvas: painted from the index for the camera; another look or label repaints it without rebuilding anything
    useEffect(() => {
        const context = canvas.current === null ? null : contextOf(canvas.current, size);
        if (context !== null) paintRouteScene(context, scene, { camera, ...size }, { look, labels, answers, ...icons });
    }, [scene, camera, size, look, labels, answers, icons]);

    const cropped = viewport !== null;
    useEffect(() => {
        const element = locator_canvas.current;
        if (!cropped || element === null || locator === null) return;
        const context = contextOf(element, locator);
        if (context === null) return;
        context.drawImage(locator.canvas, 0, 0, locator.width, locator.height);
    // the locator's canvas is mounted while the view is cropped: it is drawn each time it mounts
    }, [locator, cropped]);

    const controls = (
        <Box ref={zoom_buttons} sx={{ display: 'flex', bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: 1,
            ...(zoom_slot ? { '& button': { p: 0.25 }, '& svg': { fontSize: 17 } } : { position: 'absolute', left: CORNER_INSET_PX, bottom: CORNER_INSET_PX, flexDirection: 'column' }) }}>
            <IconButton size="small" aria-label="Zoom in" onClick={() => zoomStep(ZOOM_STEP)}><Add fontSize="small" /></IconButton>
            <IconButton size="small" aria-label="Zoom out" onClick={() => zoomStep(1 / ZOOM_STEP)}><Remove fontSize="small" /></IconButton>
            <IconButton size="small" aria-label="Fit View" title="Fit View" onClick={() => setView(null)}><CenterFocusStrong fontSize="small" /></IconButton>
            {boxing && <IconButton size="small" aria-label="Draw a box" title="Draw a box" aria-pressed={boxing.on} onClick={boxing.onToggle}
                sx={boxing.on ? { bgcolor: 'primary.main', color: 'primary.contrastText', '&:hover': { bgcolor: 'primary.dark' } } : undefined}><HighlightAlt fontSize="small" /></IconButton>}
        </Box>
    );
    return (
        <Box sx={{ position: 'relative', height, border: '1px solid', borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
            <Box ref={setFrame} tabIndex={0} role="application" aria-roledescription="interactive layout" aria-label="The layout of the build" aria-describedby={`${spoken_id} ${guide_id}`}
                onKeyDown={onKeyDown} data-route-diagram=""
                sx={{ position: 'absolute', inset: 0, background: LAYOUT_GROUND, outline: 'none', '&:focus-visible': { outline: `3px solid ${FOCUS_OUTLINE}`, outlineOffset: '-3px' } }}>
                <div data-route-surface="" style={{ position: 'absolute', inset: 0, touchAction: 'none', cursor, userSelect: 'none' }} {...surface}>
                    <canvas ref={canvas} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }} />
                    {children}
                </div>
                <span id={spoken_id} aria-live="polite" style={VISUALLY_HIDDEN} data-route-focus="">{spoken}</span>
                <span id={guide_id} style={VISUALLY_HIDDEN} data-route-guide="">{guide}</span>
            </Box>
            {viewport !== null && locator !== null && (
                <Box data-route-locator="" aria-hidden="true" sx={{ position: 'absolute', right: CORNER_INSET_PX, bottom: CORNER_INSET_PX, width: locator.width, height: locator.height, border: `${LOCATOR_BORDER_PX}px solid`, borderColor: 'divider', bgcolor: LAYOUT_GROUND, pointerEvents: 'none' }}>
                    <canvas ref={locator_canvas} style={{ width: locator.width, height: locator.height, display: 'block' }} />
                    <Box component="span" data-route-viewport="" sx={{ position: 'absolute', left: viewport.x, top: viewport.y, width: Math.max(2, viewport.width), height: Math.max(2, viewport.height), border: `1.5px solid ${LAYOUT_MARKS.selection.light}` }} />
                </Box>
            )}
            {zoom_slot ? createPortal(controls, zoom_slot) : controls}
        </Box>
    );
}
