import { createPortal } from 'react-dom';
import { useEffect, useId, useRef, type DOMAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { Box, IconButton } from '@mui/material';
import Add from '@mui/icons-material/Add';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import HighlightAlt from '@mui/icons-material/HighlightAlt';
import Remove from '@mui/icons-material/Remove';
import { CORNER_INSET_PX, type LayoutCamera } from '../hooks/useLayoutCamera';
import type { useRouteIcons } from '../hooks/useRouteIcons';
import { contextOf } from '../utils/layoutCanvas';
import { LAYOUT_GROUND } from '../utils/layoutColours';
import type { BeltLabel } from '../utils/layoutBeltLabels';
import type { PictureLook } from '../utils/layoutLook';
import { paintRouteScene, type RoutePaintOptions } from '../utils/layoutRouteCanvas';
import type { RouteScene, SceneItem } from '../utils/layoutRouteScene';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import { LayoutLocator } from './LayoutLocator';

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
    /** Hide the floating minimap overview (for narrow screens where nothing floats over the picture) */
    show_locator?: boolean;
    /** Omit Fit View from the zoom controls when another Fit control sits beside them */
    hide_fit?: boolean;
    /** Wait for `zoom_slot` rather than floating the zoom controls inside the picture */
    slot_only?: boolean;
    onKeyDown(event: KeyboardEvent<HTMLDivElement>): void;
    /** Any key pressed while focus is on the picture (capture phase, before window handlers) */
    onKeyDownCapture?(event: KeyboardEvent<HTMLDivElement>): void;
    /** Focus entered the picture visibly (e.g. Tab, Shift+Tab, or keyboard-triggered focus move) */
    onEnter?(): void;
    /** The keyboard has left the picture */
    onLeave?(): void;
    surface: SurfaceHandlers;
    cursor: string;
    /** What a screen reader is told as it changes, and the keys */
    spoken: string;
    guide: string;
    /** The "Draw a box" button, where there is one */
    boxing?: { on: boolean; onToggle(): void };
    /** The locator moves the view, and marks these items */
    locator_moves?: { marked: readonly SceneItem[] };
    /** What lies over the canvas */
    children: ReactNode;
}

/** The picture of a build: its entities on a canvas behind one keyboard stop, the zoom buttons, and the locator while it is cropped */
export function LayoutFrame({ scene, at, icons, look, labels, answers, height, zoom_slot, show_locator = true, hide_fit = false, slot_only = false, onKeyDown, onKeyDownCapture, onEnter, onLeave, surface, cursor, spoken, guide, boxing, locator_moves, children }: LayoutFrameProps) {
    const { camera, size, setFrame, setView, zoomStep, zoom_buttons } = at;
    const canvas = useRef<HTMLCanvasElement | null>(null);
    const spoken_id = useId();
    const guide_id = useId();

    // the canvas: painted from the index for the camera; another look or label repaints it without rebuilding anything
    useEffect(() => {
        const context = canvas.current === null ? null : contextOf(canvas.current, size);
        if (context !== null) paintRouteScene(context, scene, { camera, ...size }, { look, labels, answers, ...icons });
    }, [scene, camera, size, look, labels, answers, icons]);

    const controls = (
        <Box ref={zoom_buttons} data-picture-cover="" sx={{ display: 'flex', bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: 1,
            ...(zoom_slot ? { '& button': { p: 0.25 }, '& svg': { fontSize: 17 } } : { position: 'absolute', left: CORNER_INSET_PX, bottom: CORNER_INSET_PX, flexDirection: 'column', '& button': { minWidth: { xs: 40, md: 0 }, minHeight: { xs: 40, md: 0 } } }) }}>
            <IconButton size="small" aria-label="Zoom in" onClick={() => zoomStep(ZOOM_STEP)}><Add fontSize="small" /></IconButton>
            <IconButton size="small" aria-label="Zoom out" onClick={() => zoomStep(1 / ZOOM_STEP)}><Remove fontSize="small" /></IconButton>
            {!hide_fit && <IconButton size="small" aria-label="Fit View" title="Fit View" onClick={() => setView(null)}><CenterFocusStrong fontSize="small" /></IconButton>}
            {boxing && <IconButton size="small" aria-label="Draw a box" title="Draw a box" aria-pressed={boxing.on} onClick={boxing.onToggle}
                sx={boxing.on ? { bgcolor: 'primary.main', color: 'primary.contrastText', '&:hover': { bgcolor: 'primary.dark' } } : undefined}><HighlightAlt fontSize="small" /></IconButton>}
        </Box>
    );
    return (
        <Box sx={{ position: 'relative', height, border: '1px solid', borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
            <Box ref={setFrame} tabIndex={0} role="application" aria-roledescription="interactive layout" aria-label="The layout of the build" aria-describedby={`${spoken_id} ${guide_id}`}
                onKeyDown={onKeyDown}
                onKeyDownCapture={onKeyDownCapture}
                onFocus={({ target, currentTarget }) => {
                    if (target !== currentTarget) return;
                    try { if (target.matches(':focus-visible')) onEnter?.(); } catch { /* ignore unsupported selector */ }
                }}
                onBlur={({ target, currentTarget }) => { if (target === currentTarget) onLeave?.(); }} data-route-diagram=""
                sx={{ position: 'absolute', inset: 0, background: LAYOUT_GROUND, outline: 'none',
                    '&:focus-visible::after': { content: '""', position: 'absolute', inset: 0, pointerEvents: 'none', outline: `3px solid ${FOCUS_OUTLINE}`, outlineOffset: '-3px', zIndex: 5 } }}>
                <div data-route-surface="" style={{ position: 'absolute', inset: 0, touchAction: 'none', cursor, userSelect: 'none' }} {...surface}>
                    <canvas ref={canvas} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }} />
                    {children}
                </div>
                <span id={spoken_id} aria-live="polite" style={VISUALLY_HIDDEN} data-route-focus="">{spoken}</span>
                <span id={guide_id} style={VISUALLY_HIDDEN} data-route-guide="">{guide}</span>
            </Box>
            {show_locator && <LayoutLocator scene={scene} at={at} moves={locator_moves} />}
            {zoom_slot ? createPortal(controls, zoom_slot) : slot_only ? null : controls}
        </Box>
    );
}
