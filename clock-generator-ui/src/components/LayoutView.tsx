import { ItemSet } from "clock-generator/light";
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Box, IconButton, Tooltip, Typography } from '@mui/material';
import { Add, CenterFocusStrong, HighlightAlt, Remove } from '@mui/icons-material';
import type { FoundOrbit } from 'clock-generator/browser';
import { wiringGroupSummary } from 'clock-generator/light';
import { useGameNames } from '../hooks/useGameNames';
import type { BeltFormData, ChestFormData, DrillFormData, InserterFormData, MachineFormData } from '../hooks/useConfigForm';
import { machineIconName, chestTypeIcon, type GroundInserterNote } from '../utils/configForm/formData';
import { chestLabel, entityLabel, nameInSentence, type LabelKind } from '../utils/entityLabel';
import { boundsOf, LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { beltColour, LAYOUT_GROUND, regionColour } from '../utils/layoutColours';
import { layoutOf, type EntityRef, type Layout, type NotClockedRow } from '../utils/layoutOf';
import { layoutMarks } from '../utils/layoutMarks';
import { regionTintsOf, type UnitOutline } from '../utils/layoutRegions';
import type { PartTints } from '../utils/partTints';
import { isBoxDrag, machineIdsInBox, pixelRectIn, tileRectOf, type PixelRect } from '../utils/layoutBoxHits';
import { tileSizeOf } from '../utils/layoutSizes';
import type { EntityClickType } from './ConfigFlowDiagram';
import type { LaneEditor } from '../utils/layoutLanes';
import { LayoutGround, LayoutPicture, type BoxName, type LayoutPlayback } from './LayoutPicture';
import { LayoutLanePopover } from './LayoutLanePopover';
import { FactorioIcon } from './FactorioIcon';
import { ItemIcon } from './ItemIcon';
import { CombinatorTag } from './CombinatorTag';
import type { ClockInstallFacts } from '../worker/installFacts';
import { combinatorOfEntity, layoutCombinatorsOf, switchesText, type LayoutCombinator } from '../utils/layoutCombinators';
import { ENTER_TO_EDIT, OPEN_TO_EDIT, useEntityEditDialog, type EntityDialogProps } from '../hooks/useEntityEditDialog';

/** What a build with no position at all says, in place of a picture */
const NO_POSITIONS = 'This build has no positions; paste a blueprint of it';

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

interface LayoutViewProps {
    machines: MachineFormData[];
    inserters: InserterFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    drills: DrillFormData[];
    /** The machines of a pasted blueprint that are not clocked: each is drawn as a marked box that nothing selects */
    notClocked?: readonly NotClockedRow[];
    groundInserters?: readonly GroundInserterNote[];
    /** What the engine found of the copied regions: null while it loads, where there is none and where it could not tell */
    orbits: FoundOrbit[] | null;
    selection: { kind: EntityClickType; id: number } | null;
    onSelectionChange(selection: { kind: EntityClickType; id: number } | null): void;
    /**
     * What the install steps know of the selected clock, given only while that clock is current for the build: the letter and
     * colour of each combinator go on its inserters and drills, in the legend and on the selected line. Null (or without
     * letters): the view is as it is with no clock
     */
    install?: ClockInstallFacts | null;
    height?: number;
    /** Docks reserve a slot outside the picture, clear of the build at every zoom. */
    zoomSlot?: HTMLElement | null;
    /**
     * The lane editor mode, off where it is null or absent: each belt it has lanes for is drawn with its two lanes, and the
     * selected one shows an editor for them. An edit goes to its `onEdit`; the view changes no list
     */
    laneEditor?: LaneEditor | null;
    /** The original paste's units and the subset selected for planning. */
    unitOutline?: UnitOutline | null;
    /** The parts of a paste cut at its belts: each is a fill on the picture and a line in the legend, and the unit outlines stay the stroke */
    partTints?: PartTints | null;
    /**
     * Where this is given, the tool strip has a "Draw a box" toggle: while it is on, a drag draws a rectangle instead of panning. The
     * view reports the machines (by their id in the picture) whose centre is inside it, live while it is drawn and once when it is
     * done; the mode is off again after one box. The view changes no list and no selection.
     */
    box?: { onPreview(machines: readonly number[] | null): void; onCommit(machines: readonly number[]): void };
    /** The entities of the units the selection takes, by picture key, each with its unit's key: each unit is drawn with a stroke round it */
    taken?: ReadonlyMap<string, number> | null;
    /**
     * Where this is given, choosing an entity of the picture (a click, Enter) also opens the Diagram's edit dialog for it,
     * with these props, and the view says so. A combinator's line in the legend only selects. Absent: a pick only selects
     */
    edit?: EntityDialogProps;
    /** Highlight entities beside a timeline and hide the legend's help text. */
    playback?: LayoutPlayback | null;
}

interface Transform { x: number; y: number; zoom: number }

const labelOf = (chests: readonly ChestFormData[], { kind, id }: { kind: LabelKind; id: number }) =>
    kind === 'chest' ? chestLabel(chests.find(chest => chest.id === id) ?? { id }) : entityLabel(kind, id);

/** The entities the picture could not draw, and the ones standing at the same place, in words */
function Notes({ layout, chests }: { layout: Layout; chests: readonly ChestFormData[] }) {
    const marked = [...layout.boxes, ...layout.inserters].filter(entity => entity.samePlace.length > 0);
    const kindOf = (entity: (typeof marked)[number]): EntityRef['kind'] => 'kind' in entity ? entity.kind : 'inserter';
    const idOf = (entity: (typeof marked)[number]) => entity.id;
    return (
        <>
            {layout.leftOut.length > 0 && (
                <Typography variant="body2" sx={{ mt: 1 }} data-layout-left-out>
                    Not drawn, no position: {layout.leftOut.map(it => labelOf(chests, it)).join(', ')}.
                </Typography>
            )}
            {marked.length > 0 && (
                <Box component="ul" sx={{ m: 0, mt: 1, pl: 3 }} data-layout-same-place>
                    {marked.map(entity => (
                        <Typography component="li" variant="body2" key={`${kindOf(entity)}:${idOf(entity)}:${entity.x}:${entity.y}:${entity.samePlace.map(it => it.id).join(',')}`}>
                            {labelOf(chests, { kind: kindOf(entity), id: idOf(entity) })}: same place as {entity.samePlace.map(it => nameInSentence(labelOf(chests, it))).join(', ')}
                        </Typography>
                    ))}
                </Box>
            )}
        </>
    );
}

/** The colour of a region or a belt, with an edge that holds 3 to 1 on the panel in both themes (the text colour) */
function Swatch({ colour }: { colour: string }) {
    return <Box component="span" sx={{ display: 'inline-block', width: 14, height: 14, bgcolor: colour, border: '1px solid', borderColor: 'text.primary', borderRadius: '2px', verticalAlign: 'text-bottom', mr: 0.75 }} />;
}

/** The mark of a unit in the legend where the fill is the part's: an outline with no fill, as the units are drawn */
function OutlineMark() {
    return <Box component="span" data-outline-mark="" sx={{ display: 'inline-block', width: 14, height: 14, border: '2px solid', borderColor: 'text.primary', borderRadius: '2px', verticalAlign: 'text-bottom', mr: 0.75 }} />;
}

type LegendCombinator = LayoutCombinator & { summary: string };

interface LegendProps {
    unitOutline?: UnitOutline | null;
    partTints?: PartTints | null;
    layout: Layout;
    regions: ReturnType<typeof regionTintsOf>;
    belts: readonly BeltFormData[];
    combinators: readonly LegendCombinator[];
    selectedCombinator: LegendCombinator | undefined;
    onSelectCombinator(combinator: LayoutCombinator): void;
    /** A pick opens the edit dialog: the help says how */
    editable: boolean;
    /** Leave out the paragraph of help */
    brief?: boolean;
    docked?: boolean;
}

function Legend({ unitOutline, partTints = null, layout, regions, belts, combinators, selectedCombinator, onSelectCombinator, editable, docked, brief = false }: LegendProps) {
    const { itemLabel } = useGameNames();
    const regionNumbers = regions === null ? [] : unitOutline ? unitOutline.frames.map(frame => frame.unit) : Array.from({ length: regions.count }, (_, index) => index + 1);
    const machinesIn = (region: number) => [...(regions?.of ?? [])].flatMap(([key, number]) => number === region && key.startsWith('machine:') ? [Number(key.slice('machine:'.length))] : []).sort((a, b) => a - b);
    return (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2.5, rowGap: 0.5, mt: 1 }} data-layout-legend>
            {partTints !== null && Array.from({ length: partTints.count }, (_, index) => index + 1).map(part => (
                <Typography variant="caption" key={`part-${part}`} data-layout-part={part}><Swatch colour={regionColour(part)} />Section {part}: machines {[...partTints.of].flatMap(([key, number]) => number === part && key.startsWith('machine:') ? [Number(key.slice('machine:'.length))] : []).sort((a, b) => a - b).join(', ')}{partTints.picked.has(part) && ' (picked)'}</Typography>
            ))}
            {regionNumbers.map(region => (
                <Typography variant="caption" key={`region-${region}`}>{partTints === null ? <Swatch colour={regionColour(region)} /> : <OutlineMark />}{unitOutline?.frames.find(frame => frame.unit === region)?.label ?? `Region ${region}`}: machines {machinesIn(region).join(', ')}</Typography>
            ))}
            {regions !== null && !regions.namedBelts && partTints === null && <Typography variant="caption"><Swatch colour={regionColour(0)} />{unitOutline ? 'Outside the groups' : 'Between the regions'}</Typography>}
            {unitOutline?.beltLabel && <Typography variant="caption"><Box component="span" sx={{ display: 'inline-block', width: 14, height: 14, border: '3px solid #ff6b5e', verticalAlign: 'text-bottom', mr: 0.75 }} />{unitOutline.beltLabel}</Typography>}
            {combinators.length === 0 && regions !== null && regions.twins.size > 0 && <Typography variant="caption">=N: the matching inserter of another region</Typography>}
            {combinators.map(combinator => {
                const switches = switchesText(combinator);
                const qualifiedItems = combinator.items.filter(item => item.quality !== 'normal').map(itemLabel);
                return <Tooltip key={`combinator-${combinator.key}`} title={[switches, ...qualifiedItems].join(' · ')} describeChild>
                    <Typography variant="caption" component="button" type="button" onClick={() => onSelectCombinator(combinator)}
                        aria-pressed={selectedCombinator === combinator} aria-description={switches} data-layout-combinator={combinator.letter.letter}
                        sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, border: 0, p: 0, bgcolor: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer', textAlign: 'left',
                            fontWeight: selectedCombinator === combinator ? 700 : undefined }}>
                        <CombinatorTag letter={combinator.letter} />
                        <FactorioIcon name="decider-combinator" size={16} />
                        {combinator.items.map((item, index) => <ItemIcon key={index} item={item} size={16} />)}
                        {combinator.summary}
                    </Typography>
                </Tooltip>;
            })}
            {layout.belts.filter(belt => belt.tiles > 0).map(belt => (
                <Typography variant="caption" key={`belt-${belt.id}`} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
                    <Swatch colour={beltColour(belt.id)} />{entityLabel('belt', belt.id)}
                    {/* the items its lanes carry, as pictures; their names are the pictures' own text */}
                    {[...new ItemSet((belts.find(it => it.id === belt.id)?.lanes ?? []).map(lane => lane.ingredient).filter(item => item !== null))].map((item, index) => <ItemIcon key={index} item={item} size={16} titled />)}
                </Typography>
            ))}
            {!brief && <Typography variant="caption" sx={{ flexBasis: '100%' }}>
                {docked ? <>
                    Numbers match the List. Inserters pick up at the dot and drop at the arrow. Belt arrows show travel direction.
                    {editable && ' Click or press Enter to edit.'}
                </> : <>
                    Number: the inserter's number, as in the List. The number of a machine, drill or chest is in the dark corner of its box. Each inserter is drawn from the side it picks from (dot) to the side it drops on (arrow).
                    A belt tile is one an inserter reaches; the arrow on it is the way the belt runs at a drop.
                    {editable && ' Click an entity, or press Enter on it, to edit it.'}
                </>}
            </Typography>}
        </Box>
    );
}

/**
 * The Layout view of the Build panel: the build drawn from above from the positions its config holds, north up, with the
 * numbers of its inserters and the belts they reach. A click selects, as in the diagram; where `edit` is given it also opens
 * the diagram's edit dialog, and the view itself changes nothing.
 */
export function LayoutView({ machines, inserters, belts, chests, drills, notClocked, groundInserters, orbits, selection, onSelectionChange, install = null, height = 640, zoomSlot, laneEditor = null, unitOutline = null, partTints = null, box, taken = null, edit, playback = null }: LayoutViewProps) {
    const { recipeLabel, itemLabel } = useGameNames();
    const layout = useMemo(() => layoutOf({ machines, drills, inserters, belts, chests, notClocked, groundInserters }, tileSizeOf), [machines, drills, inserters, belts, chests, notClocked, groundInserters]);
    const tints = useMemo(() => unitOutline ?? regionTintsOf(orbits), [orbits, unitOutline]);
    // the fill is the part's where parts are given, else the tints' own
    const fill = partTints ?? tints;
    const combinatorList = useMemo((): LegendCombinator[] => {
        const groups = layoutCombinatorsOf(install);
        if (groups.length === 0) return [];
        const endLabel = (end: { type: LabelKind; id: number }) => labelOf(chests, { kind: end.type, id: end.id });
        const moves = new Map<string, { from?: string; to: string }>([
            ...inserters.map(({ id, source, sink }) => [`inserter:${id}`, { from: endLabel(source), to: endLabel(sink) }] as const),
            ...drills.map(({ id, target }) => [`drill:${id}`, { to: endLabel(target) }] as const),
        ]);
        return groups.map(group => ({
            ...group,
            summary: wiringGroupSummary(group.kind, group.ids.length, group.ids.flatMap(id => moves.get(`${group.kind}:${id}`) ?? [])),
        }));
    }, [install, inserters, drills, chests]);
    // null with no clock: the view is then exactly the view of the build alone
    const combinators = useMemo(() => combinatorList.length === 0 ? null : combinatorOfEntity(combinatorList), [combinatorList]);
    const marks = useMemo(
        () => layoutMarks(layout, fill?.twins, combinators === null ? null : new Map([...combinators].map(([key, combinator]) => [key, combinator.letter.letter]))),
        [layout, fill, combinators],
    );
    const bounds = useMemo(() => boundsOf(layout, undefined, marks.groundBadges), [layout, marks.groundBadges]);
    const selectedCombinator = selection === null || combinators === null ? undefined : combinators.get(`${selection.kind}:${selection.id}`);
    const names = useMemo(() => new Map<string, BoxName>([
        // a machine is its recipe's picture, a drill its ore's, a chest its type's; the words stay as the name and the hover text
        ...machines.map(machine => [`machine:${machine.id}`, { title: entityLabel('machine', machine.id), id: machine.id, icon: machine.recipe, recipe: true,
            corner: machineIconName(machine), detail: machine.recipe ? recipeLabel(machine.recipe) : undefined }] as const),
        ...drills.map(drill => [`drill:${drill.id}`, { title: entityLabel('drill', drill.id), id: drill.id, icon: drill.mined_item_name ?? undefined,
            corner: drill.type, detail: drill.mined_item_name === null ? undefined : itemLabel(drill.mined_item_name) }] as const),
        ...chests.map(chest => [`chest:${chest.id}`, { title: chestLabel(chest), id: chest.id, icon: chestTypeIcon(chest.type) }] as const),
    ]), [machines, drills, chests, recipeLabel, itemLabel]);

    // the lane editor: the selected belt's tile that its editor stands beside
    const [anchor, setAnchor] = useState<SVGGElement | null>(null);
    const editedBelt = laneEditor !== null && selection?.kind === 'belt' ? selection.id : null;
    const laneBelts = laneEditor?.belts ?? null;
    const editedLanes = editedBelt === null ? undefined : laneBelts?.get(editedBelt);
    const lanes = useMemo(() => laneBelts === null ? null : { belts: laneBelts, anchorBelt: editedLanes === undefined ? null : editedBelt, onAnchor: setAnchor }, [laneBelts, editedBelt, editedLanes]);

    const [frame, setFrame] = useState<SVGSVGElement | null>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    // what the user has panned or zoomed to, for the extent and the measured canvas it was made for; else the fit
    const [moved, setMoved] = useState<{ key: string; transform: Transform } | null>(null);
    const drag = useRef<{ x: number; y: number; moved: boolean; down: boolean } | null>(null);
    // the box mode: a rectangle drawn in the frame's pixels, a pointer held for it, and a click that a box drag must not make
    const [boxMode, setBoxMode] = useState(false);
    const [drawn, setDrawn] = useState<PixelRect | null>(null);
    const boxDrag = useRef<{ from: { x: number; y: number }; pointerId: number; frame: SVGSVGElement } | null>(null);
    const swallowClick = useRef(false);

    useEffect(() => {
        if (!frame || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
        observer.observe(frame);
        return () => observer.disconnect();
    }, [frame]);

    const fitted = useMemo((): Transform => {
        if (bounds === null) return { x: 0, y: 0, zoom: 1 };
        const width = size.width || 800, high = size.height || height;
        const boundsWidth = (bounds.maxX - bounds.minX) * LAYOUT_TILE_PX, boundsHeight = (bounds.maxY - bounds.minY) * LAYOUT_TILE_PX;
        const zoom = clampZoom(Math.min(width / boundsWidth, high / boundsHeight));
        return { zoom, x: (width - boundsWidth * zoom) / 2 - bounds.minX * LAYOUT_TILE_PX * zoom, y: (high - boundsHeight * zoom) / 2 - bounds.minY * LAYOUT_TILE_PX * zoom };
    }, [bounds, size.width, size.height, height]);
    // a pan or zoom holds until the build's extent changes or the canvas is first measured, not on every resize
    const fitKey = `${bounds?.minX},${bounds?.minY},${bounds?.maxX},${bounds?.maxY}|${size.width > 0}`;
    const transform = moved?.key === fitKey ? moved.transform : fitted;
    const setTransform = useCallback((change: (before: Transform) => Transform) => setMoved(before => ({ key: fitKey, transform: change(before?.key === fitKey ? before.transform : fitted) })), [fitKey, fitted]);
    const fit = () => setMoved(null);

    // the wheel zooms about the pointer; a listener of its own, as React's is passive and the page would scroll
    useEffect(() => {
        if (!frame) return;
        const onWheel = (event: WheelEvent) => {
            event.preventDefault();
            const rect = frame.getBoundingClientRect();
            const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
            setTransform(before => {
                const zoom = clampZoom(before.zoom * Math.exp(-event.deltaY * 0.0015));
                const ratio = zoom / before.zoom;
                return { zoom, x: at.x - (at.x - before.x) * ratio, y: at.y - (at.y - before.y) * ratio };
            });
        };
        frame.addEventListener('wheel', onWheel, { passive: false });
        return () => frame.removeEventListener('wheel', onWheel);
    }, [frame, setTransform]);

    const editing = useEntityEditDialog(onSelectionChange);
    const selectOnly = useCallback((kind: EntityClickType, id: number) => onSelectionChange({ kind, id }), [onSelectionChange]);
    const onSelect = edit ? editing.open : selectOnly;
    const zoomBy = (factor: number) => setTransform(before => {
        const zoom = clampZoom(before.zoom * factor);
        const centre = { x: (size.width || 800) / 2, y: (size.height || height) / 2 };
        const ratio = zoom / before.zoom;
        return { zoom, x: centre.x - (centre.x - before.x) * ratio, y: centre.y - (centre.y - before.y) * ratio };
    });
    const machineCentres = useMemo(() => layout.boxes.filter(entity => entity.kind === 'machine'), [layout]);
    /** The box dragged so far as pixels of the frame, and the machines it holds */
    const boxOf = (event: PointerEvent<SVGSVGElement>) => {
        const start = boxDrag.current!;
        const rect = pixelRectIn(start.frame.getBoundingClientRect(), start.from, { x: event.clientX, y: event.clientY });
        return { rect, machines: machineIdsInBox(machineCentres, tileRectOf(rect, transform)) };
    };
    const endBox = (preview: boolean) => {
        const held = boxDrag.current;
        if (held !== null) { try { held.frame.releasePointerCapture?.(held.pointerId); } catch { /* the pointer was already let go */ } }
        boxDrag.current = null;
        setDrawn(null);
        if (preview) box?.onPreview(null);
    };
    // Escape ends the mode and a box not yet finished. It is taken in the capture phase and stopped, before a dialog round the view
    // sees it: the box ends, and the dialog stays open
    useEffect(() => {
        if (!boxMode) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            endBox(true);
            setBoxMode(false);
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    // endBox reads only refs and the box callbacks of this render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [boxMode, box]);
    const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
        swallowClick.current = false;
        if (boxMode && box) {
            const frameElement = event.currentTarget;
            boxDrag.current = { from: { x: event.clientX, y: event.clientY }, pointerId: event.pointerId, frame: frameElement };
            frameElement.setPointerCapture?.(event.pointerId);
            return;
        }
        drag.current = { x: event.clientX, y: event.clientY, moved: false, down: true };
    };
    const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
        if (boxDrag.current !== null) {
            const { rect, machines } = boxOf(event);
            const dragged = isBoxDrag(rect);
            setDrawn(dragged ? rect : null);
            box?.onPreview(dragged ? machines : null);
            return;
        }
        const start = drag.current;
        if (!start?.down) return;
        const dx = event.clientX - start.x, dy = event.clientY - start.y;
        if (!start.moved && Math.hypot(dx, dy) < 4) return;
        start.moved = true;
        drag.current = { ...start, x: event.clientX, y: event.clientY, moved: true };
        setTransform(before => ({ ...before, x: before.x + dx, y: before.y + dy }));
    };
    const onPointerEnd = () => { if (drag.current) drag.current = { ...drag.current, down: false }; };
    const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
        if (boxDrag.current === null) { onPointerEnd(); return; }
        const { rect, machines } = boxOf(event);
        endBox(true);
        // a drag under 4 pixels is a click: it takes nothing and the mode stays on
        if (!isBoxDrag(rect)) return;
        swallowClick.current = true;
        setBoxMode(false);
        box?.onCommit(machines);
    };

    if (bounds === null) {
        return <Typography variant="body2" sx={{ fontStyle: 'italic', mb: 3 }} data-layout-empty>{NO_POSITIONS}</Typography>;
    }
    const controls = (
        <Box sx={{ display: 'flex',
            ...(zoomSlot ? { '& button': { p: 0.25 }, '& svg': { fontSize: 17 } } : { position: 'absolute', left: 8, bottom: 8, flexDirection: 'column' }),
            bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
            <IconButton size="small" aria-label="Zoom in" onClick={() => zoomBy(1.25)}><Add fontSize="small" /></IconButton>
            <IconButton size="small" aria-label="Zoom out" onClick={() => zoomBy(0.8)}><Remove fontSize="small" /></IconButton>
            <IconButton size="small" aria-label="Fit View" title="Fit View" onClick={fit}><CenterFocusStrong fontSize="small" /></IconButton>
            {box && <IconButton size="small" aria-label="Draw a box" title="Draw a box" aria-pressed={boxMode} onClick={() => { if (boxMode) endBox(true); setBoxMode(on => !on); }}
                sx={boxMode ? { bgcolor: 'primary.main', color: 'primary.contrastText', '&:hover': { bgcolor: 'primary.dark' } } : undefined}><HighlightAlt fontSize="small" /></IconButton>}
        </Box>
    );
    return (
        <Box sx={{ mb: playback || zoomSlot ? 0 : 3 }}>
            {selection && (
                <Typography variant="body2" sx={{ mb: 0.5 }}>
                    Selected: {labelOf(chests, selection)}.{edit && ` ${OPEN_TO_EDIT}`}{selectedCombinator !== undefined && ` Combinator ${selectedCombinator.letter.letter}: ${selectedCombinator.summary}.`}
                </Typography>
            )}
            <Box sx={{ position: 'relative', height, maxHeight: zoomSlot && !playback ? 'clamp(240px, 100dvh - 285px, 500px)' : undefined, border: '1px solid', borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
                <svg ref={setFrame} width="100%" height="100%" role="group" aria-label="The layout of the build" style={{ display: 'block', touchAction: 'none', cursor: boxMode ? 'crosshair' : 'grab', userSelect: boxMode ? 'none' : undefined, background: LAYOUT_GROUND }}
                    onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={() => { if (boxDrag.current === null) onPointerEnd(); }}
                    onPointerCancel={() => endBox(true)}
                    // a drag that panned, or drew a box, is not a click on what was under it
                    onClickCapture={event => { if (drag.current?.moved || swallowClick.current) event.stopPropagation(); }}>
                    <LayoutGround x={transform.x} y={transform.y} zoom={transform.zoom} />
                    <g transform={`translate(${transform.x} ${transform.y}) scale(${transform.zoom})`}>
                        <LayoutPicture docked={Boolean(zoomSlot)} layout={layout} marks={marks} names={names} tints={fill} outline={unitOutline} taken={taken} selection={selection} onSelect={onSelect} description={edit ? ENTER_TO_EDIT : undefined} combinators={combinators} lanes={lanes} playback={playback} />
                    </g>
                    {drawn && <rect data-layout-box="" x={drawn.x0} y={drawn.y0} width={drawn.x1 - drawn.x0} height={drawn.y1 - drawn.y0} fill="#4fc3f7" fillOpacity={0.15}
                        stroke="#4fc3f7" strokeWidth={2} strokeDasharray="6 4" pointerEvents="none" />}
                </svg>
                {zoomSlot ? createPortal(controls, zoomSlot) : controls}
            </Box>
            {laneEditor !== null && editedBelt !== null && editedLanes !== undefined && anchor !== null && (
                <LayoutLanePopover beltId={editedBelt} belt={editedLanes} editor={laneEditor} anchor={anchor} followed={transform} onClose={() => onSelectionChange(null)} />
            )}
            <Legend unitOutline={unitOutline} partTints={partTints} layout={layout} regions={tints} belts={belts} combinators={combinatorList} selectedCombinator={selectedCombinator}
                onSelectCombinator={combinator => onSelectionChange({ kind: combinator.kind, id: combinator.ids[0] })} editable={edit !== undefined} docked={Boolean(zoomSlot)} brief={playback !== null} />
            <Notes layout={layout} chests={chests} />
            {edit && editing.dialog(edit)}
        </Box>
    );
}
