import { DRAWING, LAYOUT_GROUND, LAYOUT_MARKS } from '@/theme/layoutColors';
import { referenceOf } from '../utils/importSessionModel';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import type { PixelRect } from '../utils/layoutBoxHits';
import type { RouteAnswer } from '../utils/layoutPainter';
import { placeCallouts, visibleTiles, type CalloutTag, type RouteActive, type RouteCamera, type RouteSubject, type ViewBox, type ViewSize } from '../utils/layoutRouteCamera';
import { footprintOf, stretchOf, undergroundLinksOf, type RouteScene, type TileRect } from '../utils/layoutRouteScene';

/** The current subject and its active lane, in the colour of a selection */
const CURRENT = LAYOUT_MARKS.selection.light;
const FOCUS_RING = DRAWING.focus;
const HOVER = DRAWING.text;
const MARK = DRAWING.text;
const TAKEN = DRAWING.focus;
const INK = DRAWING.ink;
const WARNING = DRAWING.warning;
const TAG_HEIGHT = 18;
/** At most this many entrance tags in view */
const MAX_ENTRANCE_TAGS = 12;

interface OverlayProps {
    scene: RouteScene;
    camera: RouteCamera;
    size: ViewSize;
    active: RouteActive | null;
    subjects: readonly RouteSubject[];
    /** The subject the keyboard focus rests on, shown with a ring */
    focus: RouteSubject | null;
    /** What the pointer is over: outlined only */
    hover: TileRect | null;
    /** The box drawn so far, in view pixels */
    marquee: PixelRect | null;
    mode: 'questions' | 'scope';
    answers?: ReadonlyMap<number, RouteAnswer>;
    /** The frames of the paste's units (Plan as), each round the tiles of its entities */
    frames: readonly RouteUnitFrame[];
    /** The units a selection takes, each round the tiles of its entities */
    taken: readonly { unit: number; rect: TileRect }[];
    /** The machines the box being drawn holds, outlined while it is drawn */
    preview: readonly TileRect[];
    /** The entity a message links to: its box, or the pieces of its belt */
    marked: { key: string; rects: readonly TileRect[] } | null;
    /** Boxes on the view the tags keep clear of: the locator and the numbers of the belts */
    obstacles?: readonly ViewBox[];
}

/** A unit of the paste: kept (true), repeated (false, faded) or the whole build (null), with its legend name */
export interface RouteUnitFrame { unit: number; rect: TileRect; kept: boolean | null; label: string }

const RUN: Record<number, readonly [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
const ARROWS: Record<number, string> = { 0: '↑', 4: '→', 8: '↓', 12: '←' };

/**
 * What changes as the user works, over the canvas: the active stretch with its focused lane half and its underground links,
 * the hover outline, the few callout tags, the box being drawn and the keyboard's focus ring. Nothing here takes focus or a
 * pointer; the diagram's one tab stop handles both.
 */
export function LayoutRouteOverlay({ scene, camera, size, active, subjects, focus, hover, marquee, mode, answers, frames, taken, preview, marked, obstacles = [] }: OverlayProps) {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const box = (rect: TileRect, pad = 0) => ({ x: rect.min_x * scale + camera.x - pad, y: rect.min_y * scale + camera.y - pad, width: (rect.max_x - rect.min_x) * scale + 2 * pad, height: (rect.max_y - rect.min_y) * scale + 2 * pad });
    const at = (point: { x: number; y: number }) => ({ x: point.x * scale + camera.x, y: point.y * scale + camera.y });
    const stretch = active === null ? [] : stretchOf(scene, active.first);
    const reference = active === null ? null : referenceOf({ route_pieces: stretch, lines: [] }, active.first, active.reference);
    const links = active === null ? [] : undergroundLinksOf(scene, active.first);
    const lane_half = reference === null || active?.lane === undefined ? null : laneHalfOf(reference, active.lane);
    const tags = calloutsOf({ scene, size, camera, active, reference, subjects, mode, at, answers, obstacles });
    return (
        <svg width="100%" height="100%" aria-hidden="true" focusable="false" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} data-route-overlay="">
            {frames.map(frame => {
                const bounds = box(frame.rect, 0.4 * scale);
                const colour = frame.kept === true ? DRAWING.active : frame.kept === false ? DRAWING.inactive : WARNING;
                return <g key={`unit-${frame.unit}`} data-unit-frame={frame.unit} data-kept={frame.kept === null ? undefined : String(frame.kept)}>
                    {frame.kept === false && <rect {...bounds} fill={LAYOUT_GROUND} fillOpacity={0.62} rx={6} />}
                    <rect {...bounds} fill="none" stroke={colour} strokeWidth={frame.kept === true ? 4 : 2} strokeDasharray={frame.kept === false ? '6 4' : undefined} rx={6} />
                    <text x={bounds.x + 4} y={bounds.y + 14} fontSize={12} fontWeight={700} fill={colour} stroke={INK} strokeWidth={3} paintOrder="stroke">{frame.label}</text>
                </g>;
            })}
            {taken.map(({ unit, rect }) => {
                const bounds = box(rect, 0.7 * scale);
                return <g key={`taken-${unit}`} data-taken-unit={unit}>
                    <rect {...bounds} fill="none" stroke={INK} strokeWidth={6} rx={7} />
                    <rect {...bounds} fill="none" stroke={TAKEN} strokeWidth={3} rx={7} />
                </g>;
            })}
            {preview.map((rect, index) => <rect key={`preview-${index}`} data-route-preview="" {...box(rect, 2)} fill="none" stroke={TAKEN} strokeWidth={2} strokeDasharray="4 3" />)}
            {stretch.length > 0 && <g data-route-stretch="" fill="none" stroke={CURRENT} strokeWidth={2}>
                {stretch.map(it => <rect key={it.entity_number} {...box(footprintOf(it))} />)}
            </g>}
            {lane_half !== null && <rect data-route-lane={active?.lane} {...box(lane_half)} fill={CURRENT} fillOpacity={0.45} stroke={CURRENT} strokeWidth={2} />}
            {links.map(link => {
                const from = at(link.from), to = at(link.to);
                return <line key={`${link.from.x},${link.from.y}`} data-route-link="" x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={CURRENT} strokeWidth={2} strokeDasharray="4 4" />;
            })}
            {hover !== null && <rect data-route-hover="" {...box(hover, 1)} fill="none" stroke={HOVER} strokeWidth={1.5} strokeDasharray="3 2" />}
            {tags.map(tag => (
                <g key={tag.key} data-route-tag={tag.key}>
                    <rect x={tag.left} y={tag.top} width={tag.width} height={tag.height} rx={4} fill={DRAWING.tag} stroke={tag.key.startsWith('belt:') ? CURRENT : DRAWING.tagEdge} />
                    <text x={tag.left + tag.width / 2} y={tag.top + tag.height / 2} fill={DRAWING.text} fontSize={12} textAnchor="middle" dominantBaseline="central">{tag.text}</text>
                </g>
            ))}
            {marquee !== null && <rect data-layout-box="" x={marquee.x0} y={marquee.y0} width={marquee.x1 - marquee.x0} height={marquee.y1 - marquee.y0} fill={DRAWING.focus} fillOpacity={0.15}
                stroke={DRAWING.focus} strokeWidth={2} strokeDasharray="6 4" />}
            {marked !== null && <g data-route-mark={marked.key} fill="none">
                {[{ stroke: INK, width: 7 }, { stroke: MARK, width: 3 }].map(({ stroke, width }) => marked.rects.map((rect, index) =>
                    <rect key={`${stroke}-${index}`} {...box(rect, 3)} rx={4} stroke={stroke} strokeWidth={width} />))}
            </g>}
            {focus !== null && <rect data-route-ring="" {...box(focus.rect ?? { min_x: focus.x - 0.5, min_y: focus.y - 0.5, max_x: focus.x + 0.5, max_y: focus.y + 0.5 }, 4)}
                rx={4} fill="none" stroke={FOCUS_RING} strokeWidth={3} />}
        </svg>
    );
}

/** The half of the reference piece that a lane runs on: lane 1 on the left looking the way the belt runs */
function laneHalfOf(reference: { x: number; y: number; direction: number }, lane: 1 | 2): TileRect | null {
    const run = RUN[reference.direction];
    if (run === undefined) return null;
    const side = lane === 1 ? 1 : -1;
    const cx = reference.x + run[1] * 0.25 * side, cy = reference.y - run[0] * 0.25 * side;
    const half_w = run[0] !== 0 ? 0.5 : 0.25, half_h = run[0] !== 0 ? 0.25 : 0.5;
    return { min_x: cx - half_w, min_y: cy - half_h, max_x: cx + half_w, max_y: cy + half_h };
}

interface CalloutInput {
    scene: RouteScene;
    size: ViewSize;
    camera: RouteCamera;
    active: { first: number } | null;
    reference: { x: number; y: number; direction: number } | null;
    subjects: readonly RouteSubject[];
    mode: 'questions' | 'scope';
    answers: ReadonlyMap<number, RouteAnswer> | undefined;
    at(point: { x: number; y: number }): { x: number; y: number };
    obstacles: readonly ViewBox[];
}

/** The few tags of the view: the active belt's, the unpaired output entrances in view and, in scope mode, the sections */
function calloutsOf({ scene, size, camera, active, reference, subjects, mode, at, answers, obstacles }: CalloutInput) {
    const tags: (CalloutTag & { text: string })[] = [];
    const tag = (key: string, text: string, anchor: { x: number; y: number }, priority: number) => {
        const point = at(anchor);
        tags.push({ key, text, x: point.x, y: point.y, width: text.length * 7 + 12, height: TAG_HEIGHT, priority });
    };
    if (active !== null && reference !== null) {
        const place = scene.lines.get(active.first)?.place;
        const lanes = reference.direction === 12 || reference.direction === 8 ? '2 | 1' : '1 | 2';
        if (place !== undefined) tag(`belt:${active.first}`, `Belt ${place} ${ARROWS[reference.direction] ?? ''} ${lanes}`.replace(/\s+/g, ' '), reference, 3);
    }
    const view = visibleTiles(camera, size);
    const inside = (point: { x: number; y: number }) => point.x >= view.min_x && point.x <= view.max_x && point.y >= view.min_y && point.y <= view.max_y;
    scene.entrances.filter(inside).slice(0, MAX_ENTRANCE_TAGS).forEach(entrance => {
        const place = scene.lines.get(entrance.line)?.place;
        const end = answers?.get(entrance.entity_number)?.end;
        const name = place === undefined ? 'End' : `End of belt ${place}`;
        tag(`entrance:${entrance.entity_number}`, end === undefined ? name : `${name}: ${end}`, entrance, entrance.line === active?.first ? 2 : 1);
    });
    if (mode === 'scope') for (const subject of subjects) if (subject.kind === 'section' && inside(subject)) tag(subject.key, subject.label, subject, 1);
    return placeCallouts(tags, size, obstacles).map(placed => ({ ...placed, text: tags.find(it => it.key === placed.key)!.text }));
}
