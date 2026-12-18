import { isItemRef, type ItemRef } from "clock-generator/light";
import { memo, useId, useState, type KeyboardEvent, type ReactNode, type Ref, type SVGProps } from 'react';
import type { GroundInserter } from 'clock-generator/browser';
import type { Layout, LayoutBeltTile, LayoutBox, LayoutInserter, LayoutNotClocked } from '../utils/layoutOf';
import { TILE_GRID_SHADE } from '../theme/tileGrid';
import { LAYOUT_TILE_PX as PX } from '../utils/layoutBounds';
import { badgeBox, MARK_HEIGHT, px, type Box, type LayoutMarks } from '../utils/layoutMarks';
import { combinatorColour, COMBINATOR_INK } from '../utils/combinatorColours';
import type { LayoutCombinator } from '../utils/layoutCombinators';
import { beltColour, LAYOUT_GROUND, regionColour } from '../utils/layoutColours';
import type { RegionTints } from '../utils/layoutRegions';
import { useGameNames } from '../hooks/useGameNames';
import { groundInserterLine } from '../utils/blueprintPaste';
import { entityLabel } from '../utils/entityLabel';
import { tileKey, type LaneEditorBelt } from '../utils/layoutLanes';
import { factorioIconPath } from '../utils/factorioIcon';
import { WithQuality } from './QualityBadge';
import type { EntityClickType } from './ConfigFlowDiagram';

/** The colours of the picture: it is drawn on its own dark ground, so they hold in either theme */
const INK = '#1a1a1a';
/** The selection and the keyboard focus, each in a colour no belt, region or box has */
const SELECTED = '#e6007e';
const FOCUS = '#ffffff';
const WARNING = '#ff6b5e';
const HAND = '#f5c400';
/** The stroke of a unit that the selection takes, the colour of the box that is drawn */
const TAKEN = '#4fc3f7';
/** An outline that shows on the dark ground */
const RIM = '#e4e4e4';
const BOX_COLOURS = { machine: '#8fbf8f', drill: '#c9b48a', chest: '#b9b9c9' } as const;
/** The grey and its hatch of a machine that is not clocked */
const NOT_CLOCKED = '#8a8a8a';
const NOT_CLOCKED_HATCH = '#5c5c5c';
const DIRECTION_VECTOR: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };

interface LayoutPictureProps {
    docked?: boolean;
    layout: Layout;
    marks: LayoutMarks;
    /** The name of each entity box, by key "machine:3": its label and, under it, what it makes */
    names: ReadonlyMap<string, BoxName>;
    tints: RegionTints | null;
    /** The unit outlines of a plan, drawn over the tints; they are the tints' own where no part tint is given */
    outline?: RegionTints | null;
    /** The entities of the units a selection takes, or a box would take, by picture key "machine:3", each with its unit's key: a stroke is drawn round each unit */
    taken?: ReadonlyMap<string, number> | null;
    selection: { kind: EntityClickType; id: number } | null;
    onSelect(kind: EntityClickType, id: number): void;
    /** What screen readers say after each entity's name: what a pick of it does beyond selecting it. None: it only selects */
    description?: string;
    /**
     * The combinators of a clock that is current for the build, by "inserter:5" or "drill:2": each carries its tag after the
     * number, and the one the selection is in joins its entities by a line. Null: no tag, and the inserters carry the matching
     * inserter's number of another region
     */
    combinators?: ReadonlyMap<string, LayoutCombinator> | null;
    /**
     * The lane editor mode: the belts drawn with their two lanes, and the tile of the belt in `anchorBelt` that hands its
     * element to `onAnchor`. Null: every belt is drawn as it is without the mode
     */
    lanes?: LaneDrawing | null;
    /** Highlight the inserters on at the playhead and track entities the user points at. */
    playback?: LayoutPlayback | null;
}

export interface LayoutPlayback {
    /** Inserter numbers whose enable window is on at the playhead: their number badge is filled */
    on: ReadonlySet<number>;
    /** Entities outlined, by picture key "machine:3", "belt:2", "inserter:5": what a pointed-at row or group names */
    outlined: ReadonlySet<string>;
    /** The pointer entered an entity, or left it (null) */
    onPoint?(entity: { kind: EntityClickType; id: number } | null): void;
}
const ON_FILL = '#F0E442';
const OUTLINE = '#FFA600';

/** What the picture draws of the lanes of the belts of a lane editor */
interface LaneDrawing {
    belts: ReadonlyMap<number, LaneEditorBelt>;
    anchor_belt: number | null;
    onAnchor(element: SVGGElement | null): void;
}

/** An entity of the picture that a click or Enter selects */
function Pickable({ label, description, selected, onPick, anchor_ref, onPoint, children }: { label: string; description?: string; selected: boolean; onPick(): void; anchor_ref?: Ref<SVGGElement>; onPoint?(on: boolean): void; children: ReactNode }) {
    const onKeyDown = (event: KeyboardEvent<SVGGElement>) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPick(); }
    };
    // a ring for a keyboard user only: a pointer click focuses the entity too, and the selection shows that
    const [focused, setFocused] = useState(false);
    return (
        <g ref={anchor_ref} role="button" tabIndex={0} aria-label={label} aria-description={description} aria-pressed={selected} onClick={onPick} onKeyDown={onKeyDown}
            onFocus={event => setFocused(event.currentTarget.matches(':focus-visible'))} onBlur={() => setFocused(false)}
            onMouseEnter={onPoint && (() => onPoint(true))} onMouseLeave={onPoint && (() => onPoint(false))}
            data-focused={focused ? '' : undefined}
            style={{ cursor: 'pointer', outline: focused ? `3px solid ${FOCUS}` : 'none', outlineOffset: 3 }}>
            {children}
        </g>
    );
}

/** Frames and fading are drawn over the original entities, so the selected units keep their places. */
function UnitFrames({ layout, tints }: { layout: Layout; tints: RegionTints }) {
    return <g pointerEvents="none" data-unit-frames>
        {layout.belt_tiles.filter(tile => tints.named_belts?.has(tile.belt_id)).map(tile =>
            <Rect key={`named-${tile.belt_id}-${tile.x}-${tile.y}`} data-named-belt={tile.belt_id} x={tile.x} y={tile.y} width={1.1} height={1.1} fill="none" stroke={WARNING} strokeWidth={3} />)}
        {(tints.frames ?? []).map(frame => {
            const parts = [
                ...layout.boxes.filter(box => tints.of.get(`${box.kind}:${box.id}`) === frame.unit).map(box => ({ x: box.x, y: box.y, w: Math.max(box.width, box.height), h: Math.max(box.width, box.height) })),
                ...layout.inserters.filter(inserter => tints.of.get(`inserter:${inserter.id}`) === frame.unit).map(inserter => ({ x: inserter.x, y: inserter.y, w: 1, h: 1 })),
            ];
            if (parts.length === 0) return null;
            const min_x = Math.min(...parts.map(p => p.x - p.w / 2)) - 0.4, max_x = Math.max(...parts.map(p => p.x + p.w / 2)) + 0.4;
            const min_y = Math.min(...parts.map(p => p.y - p.h / 2)) - 0.4, max_y = Math.max(...parts.map(p => p.y + p.h / 2)) + 0.4;
            const bounds = { x: (min_x + max_x) / 2, y: (min_y + max_y) / 2, width: max_x - min_x, height: max_y - min_y };
            const colour = frame.kept === true ? '#ffc400' : frame.kept === false ? '#9e9e9e' : WARNING;
            return <g key={frame.unit} data-unit-frame={frame.unit} data-kept={frame.kept === null ? undefined : String(frame.kept)}>
                {frame.kept === false && <Rect {...bounds} fill={LAYOUT_GROUND} fillOpacity={0.62} rx={6} />}
                <Rect {...bounds} fill="none" stroke={colour} strokeWidth={frame.kept === true ? 4 : 2} strokeDasharray={frame.kept === false ? '6 4' : undefined} rx={6} />
                <text x={px(min_x) + 4} y={px(min_y) + 14} fontSize={12} fontWeight={700} fill={colour} stroke={INK} strokeWidth={3} paintOrder="stroke">{frame.label}</text>
            </g>;
        })}
    </g>;
}

/** A stroke round each unit that a selection takes: the box of everything of it that the picture draws */
function TakenFrames({ layout, taken }: { layout: Layout; taken: ReadonlyMap<string, number> }) {
    // one pass over the boxes and inserters: the extent of each unit grows as its entities are met
    const extents = new Map<number, { min_x: number; min_y: number; max_x: number; max_y: number }>();
    const grow = (unit: number | undefined, x: number, y: number, w: number, h: number) => {
        if (unit === undefined) return;
        const extent = extents.get(unit);
        if (extent === undefined) { extents.set(unit, { min_x: x - w / 2, min_y: y - h / 2, max_x: x + w / 2, max_y: y + h / 2 }); return; }
        extent.min_x = Math.min(extent.min_x, x - w / 2);
        extent.min_y = Math.min(extent.min_y, y - h / 2);
        extent.max_x = Math.max(extent.max_x, x + w / 2);
        extent.max_y = Math.max(extent.max_y, y + h / 2);
    };
    for (const box of layout.boxes) {
        const side = Math.max(box.width, box.height);
        grow(taken.get(`${box.kind}:${box.id}`), box.x, box.y, side, side);
    }
    for (const inserter of layout.inserters) grow(taken.get(`inserter:${inserter.id}`), inserter.x, inserter.y, 1, 1);
    return <g pointerEvents="none" data-taken-frames>
        {[...extents].sort((a, b) => a[0] - b[0]).map(([unit, extent]) => {
            const min_x = extent.min_x - 0.7, max_x = extent.max_x + 0.7, min_y = extent.min_y - 0.7, max_y = extent.max_y + 0.7;
            return <g key={unit} data-taken-unit={unit}>
                <Rect x={(min_x + max_x) / 2} y={(min_y + max_y) / 2} width={max_x - min_x} height={max_y - min_y} fill="none" stroke={INK} strokeWidth={6} rx={7} />
                <Rect x={(min_x + max_x) / 2} y={(min_y + max_y) / 2} width={max_x - min_x} height={max_y - min_y} fill="none" stroke={TAKEN} strokeWidth={3} rx={7} />
            </g>;
        })}
    </g>;
}

function Rect({ x, y, width, height, ...props }: { x: number; y: number; width: number; height: number } & SVGProps<SVGRectElement>) {
    return <rect x={px(x - width / 2)} y={px(y - height / 2)} width={px(width)} height={px(height)} {...props} />;
}

function Footprint({ box, tint, selected }: { box: LayoutBox; tint: number | undefined; selected: boolean }) {
    const outline = selected ? { stroke: SELECTED, strokeWidth: 3.5 } : { stroke: INK, strokeWidth: 1.5 };
    const halo = tint === undefined ? null : <Rect x={box.x} y={box.y} width={box.width + 1} height={box.height + 1} fill={regionColour(tint)} rx={6} />;
    if (box.free_facing) {
        // no orientation in the config: both footprints, drawn as outlines, and the place of its middle
        return (
            <>
                {halo && <Rect x={box.x} y={box.y} width={Math.max(box.width, box.height) + 1} height={Math.max(box.width, box.height) + 1} fill={regionColour(tint!)} rx={6} />}
                <Rect x={box.x} y={box.y} width={box.width} height={box.height} fill={BOX_COLOURS.chest} fillOpacity={0.25} strokeDasharray="4 3" {...outline} stroke={selected ? SELECTED : RIM} />
                {box.width !== box.height && <Rect x={box.x} y={box.y} width={box.height} height={box.width} fill={BOX_COLOURS.chest} fillOpacity={0.25} strokeDasharray="4 3" {...outline} stroke={selected ? SELECTED : RIM} />}
                <Rect x={box.x} y={box.y} width={0.8} height={0.8} fill={BOX_COLOURS.chest} {...outline} />
            </>
        );
    }
    return (
        <>
            {halo}
            <Rect x={box.x} y={box.y} width={box.width} height={box.height} fill={BOX_COLOURS[box.kind]} {...outline} />
        </>
    );
}

/**
 * A machine of the paste that is not clocked: a grey hatched box with its paste entity number and status.
 * Its accessible name and hover text also give the reason. It is no entity of the lists, so it cannot be picked.
 */
function NotClockedBox({ box }: { box: LayoutNotClocked }) {
    const hatch = useId();
    const machine = entityLabel('machine', box.entity_number);
    const label = `${machine}, ${box.words}`;
    const font_size = Math.min(box.width, box.height) >= 3 ? 10 : 7;
    return (
        <g role="img" aria-label={label} data-not-clocked={box.entity_number}>
            <title>{label}</title>
            <Rect x={box.x} y={box.y} width={box.width} height={box.height} fill={`url(#${hatch})`} stroke={RIM} strokeWidth={1.5} strokeDasharray="4 3" />
            <defs>
                <pattern id={hatch} width={8} height={8} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <path d="M0 0H8V8H0Z" fill={NOT_CLOCKED} />
                    <path d="M0 0V8" stroke={NOT_CLOCKED_HATCH} strokeWidth={3} />
                </pattern>
            </defs>
            <text x={px(box.x)} y={px(box.y) - font_size / 2} textAnchor="middle" dominantBaseline="middle" fontSize={font_size} fontWeight={700} fill="#ffffff" stroke={INK} strokeWidth={2} paintOrder="stroke" pointerEvents="none">
                <tspan>{machine}</tspan>
                <tspan x={px(box.x)} dy={font_size + 2}>not clocked</tspan>
            </text>
        </g>
    );
}

/** What a box is called, as a number and as pictures; the words are its accessible name and its hover text */
export interface BoxName {
    /** "Machine 3": the accessible name */
    title: string;
    /** The number badge */
    id: number;
    /** The picture in the middle: a machine's recipe, a drill's ore, a chest's type */
    icon: string | ItemRef | undefined;
    /** The picture is a recipe's, not an item's */
    recipe?: boolean;
    /** The small picture in the corner: what the machine or the drill is */
    corner?: string;
    /** The words of the picture, shown where the game has no icon for it, and on hover */
    detail?: string;
}

/** Native SVG icon image so pan/zoom transforms stay aligned in WebKit/Safari without foreignObject. */
function SvgIcon({ name, recipe = false, x, y, size, fallback = null }: {
    name: string | ItemRef | undefined; recipe?: boolean; x: number; y: number; size: number; fallback?: ReactNode;
}) {
    const [failed_path, setFailedPath] = useState<string | null>(null);
    const icon_path = name === undefined ? null : factorioIconPath(name, recipe);
    const quality = isItemRef(name) && name.quality !== 'normal' ? name.quality : undefined;
    if (icon_path === null || failed_path === icon_path) return <>
        {fallback}
        {quality !== undefined && <WithQuality quality={quality} size={size} svg_position={{ x, y }}>{null}</WithQuality>}
    </>;
    const sprite = (
        <image
            key={icon_path}
            href={icon_path}
            x={quality === undefined ? x : 0}
            y={quality === undefined ? y : 0}
            width={size}
            height={size}
            preserveAspectRatio="xMidYMid meet"
            style={{ imageRendering: 'pixelated' }}
            onError={() => setFailedPath(icon_path)}
        />
    );
    return quality === undefined ? sprite : <WithQuality quality={quality} size={size} svg_position={{ x, y }}>{sprite}</WithQuality>;
}

function BoxLabel({ box, name }: { box: LayoutBox; name: BoxName }) {
    const { plainItemLabel } = useGameNames();
    const detail = !name.recipe && isItemRef(name.icon) ? plainItemLabel(name.icon) : name.detail;
    // a marker has no box of its own: its label is one tile around it
    const small = box.free_facing || box.unsized;
    const span = small ? 1 : box.width, span_height = small ? 1 : box.height;
    const left = px(box.x - span / 2), top = px(box.y - span_height / 2);
    const width = px(span), height = px(span_height);
    const side = Math.min(span, span_height) * PX;
    const icon_size = Math.min(40, Math.round(side * 0.52)), corner_size = Math.round(Math.min(24, side * 0.3));
    const id_text = String(name.id);
    const badge_width = Math.max(14, id_text.length * 7 + 6), badge_height = 15;
    return (
        <g pointerEvents="none" data-box-label="">
            <SvgIcon
                name={name.icon}
                recipe={name.recipe}
                x={left + (width - icon_size) / 2}
                y={top + (height - icon_size) / 2}
                size={icon_size}
                fallback={detail ? (
                    <text x={left + width / 2} y={top + height / 2} textAnchor="middle" dominantBaseline="central" fontSize={9.5} fill={INK}>
                        {detail}
                    </text>
                ) : null}
            />
            {name.corner && !small && (
                <SvgIcon name={name.corner} x={left + width - corner_size - 2} y={top + height - corner_size - 2} size={corner_size} />
            )}
            <rect data-box-number-bg="" x={left + 2} y={top + 2} width={badge_width} height={badge_height} fill={INK} stroke={RIM} strokeWidth={1} />
            <text data-box-number="" x={left + 2 + badge_width / 2} y={top + 2 + badge_height / 2 + 0.5} textAnchor="middle" dominantBaseline="central"
                fontSize={10} fontWeight={700} fontFamily="sans-serif" fill="#ffffff">{id_text}</text>
        </g>
    );
}

function Arrow({ direction, size, fill }: { direction: number; size: number; fill: string }) {
    return <polygon points={`0,${-size} ${size * 0.8},${size * 0.7} ${-size * 0.8},${size * 0.7}`} transform={`rotate(${direction * 22.5})`} fill={fill} stroke={INK} strokeWidth={1} />;
}

/** The two lanes of a belt tile, each half of the tile on its side of the way the belt runs, with its item's picture where it has one */
function BeltLanes({ belt, direction }: { belt: LaneEditorBelt; direction: number }) {
    const vector = DIRECTION_VECTOR[direction];
    if (vector === undefined) return null;
    // the left of the way of travel, on a picture with north up
    const left: [number, number] = [vector[1], -vector[0]];
    const horizontal = vector[0] !== 0;
    const along = PX - 4, across = PX / 2 - 2;
    return (
        <g pointerEvents="none">
            {belt.lanes.map(lane => {
                const sign = lane.side === 'left' ? 1 : -1;
                const cx = left[0] * sign * PX * 0.25, cy = left[1] * sign * PX * 0.25;
                const width = horizontal ? along : across, height = horizontal ? across : along;
                return (
                    <g key={lane.id}>
                        <rect x={cx - width / 2} y={cy - height / 2} width={width} height={height} data-lane={lane.id} data-lane-side={lane.side}
                            fill={lane.item ? '#f1f1f1' : '#2e2e2e'} fillOpacity={0.9} stroke={INK} strokeWidth={0.8} strokeDasharray={lane.item ? undefined : '2 2'} />
                        {lane.item
                            ? <SvgIcon name={lane.item} x={cx - 6} y={cy - 6} size={12}
                                fallback={<text x={cx} y={cy + 3} textAnchor="middle" fontSize={9} fontWeight={700} fill={INK}>{lane.id}</text>} />
                            : <text x={cx} y={cy + 3} textAnchor="middle" fontSize={9} fontWeight={700} fill="#ffffff">{lane.id}</text>}
                    </g>
                );
            })}
            <g transform={`translate(${vector[0] * PX * 0.42} ${vector[1] * PX * 0.42})`}><Arrow direction={direction} size={3.5} fill="#ffffff" /></g>
        </g>
    );
}

function BeltTile({ tile, onPick, description, selected, lanes, anchor_ref, onPoint }: { tile: LayoutBeltTile; onPick(): void; description?: string; selected: boolean; lanes?: LaneEditorBelt; anchor_ref?: Ref<SVGGElement>; onPoint?(on: boolean): void }) {
    const colour = beltColour(tile.belt_id);
    // a tile is drawn with its lanes where the mode knows the way the belt runs there
    const direction = lanes === undefined ? null : (lanes.directions.get(tileKey(tile.x, tile.y)) ?? tile.direction);
    return (
        <Pickable label={entityLabel('belt', tile.belt_id)} description={description} selected={selected} onPick={onPick} anchor_ref={anchor_ref} onPoint={onPoint}>
            <Rect x={tile.x} y={tile.y} width={1} height={1} fill={colour} stroke={selected ? SELECTED : RIM} strokeWidth={selected ? 3.5 : 1.5} />
            {lanes !== undefined && direction !== null ? (
                <g transform={`translate(${px(tile.x)} ${px(tile.y)})`}><BeltLanes belt={lanes} direction={direction} /></g>
            ) : tile.direction !== null && (
                <g transform={`translate(${px(tile.x)} ${px(tile.y)})`}><Arrow direction={tile.direction} size={PX * 0.3} fill="#ffffff" /></g>
            )}
        </Pickable>
    );
}

/** The hand of an inserter: from the side it picks from to the side it drops on, inside its own tile */
function InserterBody({ inserter }: { inserter: LayoutInserter }) {
    const vector = inserter.direction === null ? null : DIRECTION_VECTOR[inserter.direction];
    return (
        <g transform={`translate(${px(inserter.x)} ${px(inserter.y)})`}>
            <rect x={-PX * 0.22} y={-PX * 0.22} width={PX * 0.44} height={PX * 0.44} rx={3} fill="#6b6b6b" stroke={INK} strokeWidth={1} />
            {vector !== null && (
                <>
                    <line x1={vector[0] * PX * 0.42} y1={vector[1] * PX * 0.42} x2={-vector[0] * PX * 0.3} y2={-vector[1] * PX * 0.3} stroke={HAND} strokeWidth={3} />
                    <circle cx={vector[0] * PX * 0.42} cy={vector[1] * PX * 0.42} r={3} fill={HAND} stroke={INK} strokeWidth={1} />
                    <g transform={`translate(${-vector[0] * PX * 0.38} ${-vector[1] * PX * 0.38})`}><Arrow direction={inserter.direction! + 8} size={4.5} fill={HAND} /></g>
                </>
            )}
        </g>
    );
}

function GroundInserterMark({ inserter, badge }: { inserter: GroundInserter; badge: Box }) {
    const { itemLabel } = useGameNames();
    const label = groundInserterLine(inserter, itemLabel);
    const { position, pickup, drop } = inserter;
    const towards = (point: GroundInserter['pickup']) => {
        const x = point.x - position.x, y = point.y - position.y;
        const length = Math.hypot(x, y) || 1;
        return { x: x / length, y: y / length };
    };
    const from = towards(pickup), to = towards(drop);
    const direction = Math.atan2(to.x, -to.y) * 8 / Math.PI;
    const hand = '#dedede';
    return (
        <g role="img" aria-label={label} data-ground-inserter={inserter.entity_number}>
            <title>{label}</title>
            <g transform={`translate(${px(position.x)} ${px(position.y)})`}>
                <rect x={-6} y={-6} width={12} height={12} rx={3} fill={NOT_CLOCKED_HATCH} stroke={NOT_CLOCKED} strokeWidth={1.5} strokeDasharray="3 2" />
                <line x1={from.x * 10} y1={from.y * 10} x2={to.x * 8} y2={to.y * 8} stroke={hand} strokeWidth={2.5} />
                <circle cx={from.x * 10} cy={from.y * 10} r={2.5} fill={hand} stroke={INK} />
                <g transform={`translate(${to.x * 9} ${to.y * 9})`}><Arrow direction={direction} size={4.5} fill={hand} /></g>
            </g>
            <rect {...badge} rx={4} fill="#aeaeae" stroke="#454545" strokeWidth={1.5} />
            <text x={badge.x + badge.width / 2} y={badge.y + 11.5} textAnchor="middle" fontSize={11} fontWeight={700} fill={INK}>{inserter.entity_number}</text>
        </g>
    );
}

function InserterBadge({ inserter, twins, selected, on = false }: { inserter: LayoutInserter; twins: readonly number[] | undefined; selected: boolean; on?: boolean }) {
    const text = String(inserter.number);
    const { x, y, badge_width: width } = badgeBox(inserter, twins);
    return (
        <g pointerEvents="none">
            <rect x={x} y={y} width={width} height={15} rx={5} fill={on ? ON_FILL : '#ffffff'} stroke={selected ? SELECTED : INK} strokeWidth={selected ? 3.5 : 1.5} data-inserter-badge data-on={on ? '' : undefined} />
            {on && <circle cx={x + 1} cy={y + 1} r={3.2} fill={INK} stroke={ON_FILL} strokeWidth={1.3} />}
            <text x={x + width / 2} y={y + 11.5} textAnchor="middle" fontSize={11} fontWeight={700} fill={INK}>{text}</text>
            {twins !== undefined && twins.length > 0 && (
                <text x={x + width + 2} y={y + 11} fontSize={9.5} fontWeight={700} fill="#f4f4f4" stroke={INK} strokeWidth={2.5} paintOrder="stroke" data-twin-label>{`=${twins.join(',')}`}</text>
            )}
        </g>
    );
}

/**
 * The tag of a combinator: its letter on its colour, in a square, or in a round tag past the eleventh combinator, which
 * uses a colour a second time. A dark rim keeps it apart from the build under it.
 */
function CombinatorTagMark({ box, entity, combinator, selected }: { box: Box; entity: string; combinator: LayoutCombinator; selected: boolean }) {
    const { letter, round } = combinator.letter;
    return (
        <g pointerEvents="none" data-combinator-tag={letter} data-tag-for={entity} data-tag-shape={round ? 'round' : 'square'}>
            <title>{`Combinator ${letter}`}</title>
            <rect x={box.x} y={box.y} width={box.width} height={box.height} rx={round ? MARK_HEIGHT / 2 : 3} fill={combinatorColour(combinator.letter)}
                stroke={selected ? SELECTED : COMBINATOR_INK} strokeWidth={selected ? 3.5 : 1.5} />
            <text x={box.x + box.width / 2} y={box.y + 11.5} textAnchor="middle" fontSize={11} fontWeight={700} fill={COMBINATOR_INK}>{letter}</text>
        </g>
    );
}

/** The line that joins the entities of a combinator, in its colour on a dark casing: dashed, so a belt under it shows */
function JoinLine({ layout, combinator }: { layout: Layout; combinator: LayoutCombinator }) {
    const points = combinator.ids.flatMap(id => {
        const place = combinator.kind === 'inserter' ? layout.inserters.find(inserter => inserter.number === id) : layout.boxes.find(box => box.kind === 'drill' && box.id === id);
        return place === undefined ? [] : [`${px(place.x)},${px(place.y)}`];
    });
    if (points.length < 2) return null;
    return (
        <g pointerEvents="none" data-combinator-join={combinator.letter.letter}>
            <polyline points={points.join(' ')} fill="none" stroke={COMBINATOR_INK} strokeWidth={6} strokeLinejoin="round" strokeLinecap="round" />
            <polyline points={points.join(' ')} fill="none" stroke={combinatorColour(combinator.letter)} strokeWidth={3} strokeDasharray="7 5" strokeLinejoin="round" />
        </g>
    );
}

/**
 * The build from above, in tiles of PX pixels, north up, as the config gives its positions: machines, drills and chests as
 * boxes, belts as the tiles inserters reach, each inserter as a hand from the side it picks from to the side it drops on,
 * with its number. It draws what the config holds and no more. Of a clock that is current for the build it also draws the
 * letter and colour of each combinator on the inserters and drills it switches on.
 */
function LayoutPictureComponent({ docked, layout, marks, names, tints, outline = null, taken = null, selection, onSelect, description, combinators = null, lanes = null, playback = null }: LayoutPictureProps) {
    const point = (kind: EntityClickType, id: number) => playback?.onPoint ? (on: boolean) => playback.onPoint?.(on ? { kind, id } : null) : undefined;
    const isSelected = (kind: EntityClickType, id: number) => selection?.kind === kind && selection.id === id;
    const tintOf = (kind: string, id: number) => tints?.of.get(`${kind}:${id}`);
    const marked = (same_place: readonly unknown[]) => same_place.length > 0;
    const selected = selection === null || combinators === null ? undefined : combinators.get(`${selection.kind}:${selection.id}`);
    const { itemLabel } = useGameNames();
    // the editor of a belt is anchored on its first tile
    const anchor_tile = lanes?.anchor_belt == null ? undefined : layout.belt_tiles.find(tile => tile.belt_id === lanes.anchor_belt);
    return (
        <g>
            {/* halos first, so no region tint covers an entity */}
            {tints && layout.inserters.map((inserter, index) => {
                const tint = tintOf('inserter', inserter.id);
                return tint === undefined ? null : <Rect key={`halo-${index}`} x={inserter.x} y={inserter.y} width={1.5} height={1.5} fill={regionColour(tint)} rx={6} />;
            })}
            {layout.not_clocked.map(box => <NotClockedBox key={`not-clocked-${box.entity_number}`} box={box} />)}
            {layout.boxes.map(box => {
                const key = `${box.kind}:${box.id}`;
                const name: BoxName = names.get(key) ?? { title: entityLabel(box.kind, box.id), id: box.id, icon: box.name };
                const item = !name.recipe && isItemRef(name.icon) ? itemLabel(name.icon) : undefined;
                const detail = item ?? name.detail;
                const described = item ? [item, description].filter(Boolean).join('. ') : description;
                return (
                    <Pickable key={key} label={name.title} description={described} selected={isSelected(box.kind, box.id)} onPick={() => onSelect(box.kind, box.id)} onPoint={point(box.kind, box.id)}>
                        <title>{detail ? `${name.title}: ${detail}` : name.title}</title>
                        <Footprint box={box} tint={tintOf(box.kind, box.id)} selected={isSelected(box.kind, box.id)} />
                        <BoxLabel box={box} name={name} />
                        {marked(box.same_place) && <Rect x={box.x} y={box.y} width={Math.min(box.width, 1.2) + 0.2} height={Math.min(box.height, 1.2) + 0.2} fill="none" stroke={WARNING} strokeWidth={2} strokeDasharray="3 2" data-same-place />}
                    </Pickable>
                );
            })}
            {layout.belt_tiles.map(tile => (
                <BeltTile key={`${tile.belt_id}|${tile.x}|${tile.y}`} tile={tile} selected={isSelected('belt', tile.belt_id)} onPick={() => onSelect('belt', tile.belt_id)} description={description}
                    lanes={lanes?.belts.get(tile.belt_id)} anchor_ref={tile === anchor_tile ? lanes?.onAnchor : undefined} onPoint={point('belt', tile.belt_id)} />
            ))}
            {layout.inserters.map((inserter, index) => (
                <Pickable key={`inserter-${index}`} label={entityLabel('inserter', inserter.id)} description={description} selected={isSelected('inserter', inserter.id)} onPick={() => onSelect('inserter', inserter.id)} onPoint={point('inserter', inserter.id)}>
                    <rect x={px(inserter.x) - PX * 0.5} y={px(inserter.y) - PX * 0.5} width={PX} height={PX} fill="transparent" />
                    <InserterBody inserter={inserter} />
                    {marked(inserter.same_place) && <Rect x={inserter.x} y={inserter.y} width={1} height={1} fill="none" stroke={WARNING} strokeWidth={2} strokeDasharray="3 2" data-same-place />}
                </Pickable>
            ))}
            {selected !== undefined && <JoinLine layout={layout} combinator={selected} />}
            {/* Draw the outlines under the number badges to keep the numbers readable. */}
            {playback && playback.outlined.size > 0 && <g pointerEvents="none" data-playback-outlines="">
                {layout.boxes.map(box => playback.outlined.has(`${box.kind}:${box.id}`) && (
                    <Rect key={`o-${box.kind}-${box.id}`} x={box.x} y={box.y} width={box.width + 0.24} height={box.height + 0.24} fill="none" stroke={OUTLINE} strokeWidth={4} rx={4} />
                ))}
                {layout.belt_tiles.map(tile => playback.outlined.has(`belt:${tile.belt_id}`) && (
                    <Rect key={`o-b-${tile.belt_id}-${tile.x}-${tile.y}`} x={tile.x} y={tile.y} width={1.16} height={1.16} fill="none" stroke={OUTLINE} strokeWidth={3.5} rx={3} />
                ))}
                {layout.inserters.map((inserter, index) => playback.outlined.has(`inserter:${inserter.id}`) && (
                    <Rect key={`o-i-${inserter.id}-${index}`} x={inserter.x} y={inserter.y} width={1.16} height={1.16} fill="none" stroke={OUTLINE} strokeWidth={4} rx={4} />
                ))}
            </g>}
            {layout.inserters.map((inserter, index) => (
                <InserterBadge key={`badge-${index}`} inserter={inserter} twins={combinators === null ? tints?.twins.get(inserter.id) : undefined} selected={isSelected('inserter', inserter.id)} on={playback?.on.has(inserter.id)} />
            ))}
            {layout.ground_inserters.map((inserter, index) => (
                <GroundInserterMark key={inserter.entity_number} inserter={inserter} badge={marks.ground_badges[index]} />
            ))}
            {/* the belt labels, each at a corner of its tile that no number covers */}
            {layout.belt_tiles.map((tile, index) => {
                const label = { x: marks.belt_labels[index].x, y: marks.belt_labels[index].y + 8 };
                return (
                    <text key={`label-${tile.belt_id}|${tile.x}|${tile.y}`} x={label.x} y={label.y} fontSize={docked ? 11.5 : 8.5} fontWeight={700} fill="#ffffff" stroke={INK} strokeWidth={2} paintOrder="stroke" pointerEvents="none" data-belt-label>
                        {`b${tile.belt_id}`}
                    </text>
                );
            })}
            {outline?.frames && <UnitFrames layout={layout} tints={outline} />}
            {taken !== null && taken.size > 0 && <TakenFrames layout={layout} taken={taken} />}
            {/* the tags last, each after its number, clear of the numbers, the belt labels and the other tags */}
            {combinators !== null && [...marks.tags].map(([key, box]) => {
                const combinator = combinators.get(key);
                return combinator === undefined ? null : <CombinatorTagMark key={`tag-${key}`} box={box} entity={key} combinator={combinator} selected={selected === combinator} />;
            })}
        </g>
    );
}

/**
 * The ground under the picture: the checker the entity icons and the diagram use, one square to a game tile, so it is
 * drawn in the picture's own units and follows the pan and zoom. A tile is the square from a whole number to the next in
 * the config's coordinates; the lighter square is where the tile's two numbers add to an odd one.
 */
export function LayoutGround({ x, y, zoom }: { x: number; y: number; zoom: number }) {
    const id = useId();
    return (
        <g pointerEvents="none" data-layout-ground="">
            <defs>
                <pattern id={id} width={2 * PX} height={2 * PX} patternUnits="userSpaceOnUse" patternTransform={`translate(${x} ${y}) scale(${zoom})`}>
                    <rect width={2 * PX} height={2 * PX} fill={LAYOUT_GROUND} />
                    <rect x={PX} width={PX} height={PX} fill={TILE_GRID_SHADE} shapeRendering="crispEdges" />
                    <rect y={PX} width={PX} height={PX} fill={TILE_GRID_SHADE} shapeRendering="crispEdges" />
                </pattern>
            </defs>
            <rect width="100%" height="100%" fill={`url(#${id})`} />
        </g>
    );
}

// a pan or a zoom changes the view's transform only: the picture draws again when its own data changes
export const LayoutPicture = memo(LayoutPictureComponent);
