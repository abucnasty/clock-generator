import { isItemRef, type ItemRef } from 'clock-generator/light';
import { Box, Button, Checkbox, FormControlLabel, LinearProgress, Typography } from '@mui/material';
import { Pause, PlayArrow, SkipNext, SkipPrevious } from '@mui/icons-material';
import { useTheme } from '@mui/material/styles';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Controls, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type Node, type NodeProps, type EdgeMarker, type Viewport } from '@xyflow/react';
import type { Config, TimelineEvent, TimelineRecording } from 'clock-generator/browser';
import { buildFlowGraph, type EntityNodeData, type InserterNodeData, type DrillNodeData, ENTITY_NODE_WIDTH, INSERTER_NODE_WIDTH, INSERTER_NODE_CHIP_WIDTH, DRILL_NODE_WIDTH } from '../utils/buildFlowGraph';
import { configToFormData } from '../utils/configForm/configMapping';
import { flowEntityKey, flowFocus } from '../utils/flowFocus';
import { adjacentTransfer, flowEventSummary, flowReplayFrame, flowReplayIndex, flowReplaySnapshot, flowReplayCycles, flowTransferTicks, flowTransferAmounts, type FlowReplaySnapshot } from '../utils/flowReplay';
import { outputCycleAt, outputCycleIndex } from '../utils/outputCycles';
import type { TimelineInspection } from '../utils/timelineInspection';
import { timelineStateLabel, timelineStateStyle } from '../utils/timelinePresentation';
import { timingPaint } from '../theme/timingPaint';
import { AppDialog } from './AppDialog';
import { flowRouteStyle, flowNodeTitleColor } from '../theme/flowDiagram';
import { themeTokens } from '../theme/runtimeTokens';
import { useMeasuredFlowNodes } from '../hooks/useMeasuredFlowNodes';
import { useGameNames } from '../hooks/useGameNames';
import { formatNumberText } from '../utils/numberText';
import { GameName } from './GameName';
import { FactorioIcon } from './FactorioIcon';
import { ItemIcon } from './ItemIcon';
import { InserterChipIcon } from './NoteLine';
import { FLOW_EDGE_TYPES } from '../utils/flowEdgeTypes';
import { FlowNodeHandles } from './FlowNodeHandles';
import { useFlowRoutes } from '../hooks/useFlowRoutes';
import { useFlowFitBounds } from '../hooks/useFlowFitBounds';
import { useFlowPortUpdates } from '../hooks/useFlowPortUpdates';
import { FlowTileBackground } from './FlowTileBackground';
import { FlowFitButton } from './FlowFitButton';
import { entityLabel, nameInSentence } from '../utils/entityLabel';
import { TickScrubberRuler } from './TickScrubberRuler';
import { SelectField } from './SelectField';

const NODE_HEIGHT = 168;
const MIN_ZOOM = 0.025;
const number = (value: number) => formatNumberText(value, { maxDecimals: 2 });
type ReplayData = (EntityNodeData | InserterNodeData | DrillNodeData) & {
    identity: string; snapshot: FlowReplaySnapshot; effects: ReturnType<typeof flowEventSummary>;
};

/** Fixed geometry: changing a state, held item or quantity never moves a neighbour. */
function ReplayNode({ data }: NodeProps<Node<ReplayData>>) {
    const tokens = themeTokens(useTheme());
    const { itemLabel, recipeLabel } = useGameNames();
    const zoom = useStore(state => state.transform[2]);
    const compact = zoom < 0.65;
    const entity = 'entityType' in data ? data : null;
    const ins = 'inserterId' in data ? data : null;
    const drill = 'drillId' in data ? data : null;
    const label = entity?.label ?? (ins ? entityLabel('inserter', ins.inserterId) : drill ? entityLabel('drill', drill.drillId) : undefined);
    const icon = entity?.iconName ?? drill?.drillType ?? '';
    const role = entity?.entityType === 'belt' ? 'blue' : entity?.entityType === 'chest' ? 'green' : 'orange';
    const color = ins ? tokens.control.border : tokens.role[role].main;
    const snapshot = data.snapshot;
    const stateStyle = snapshot.state ? timelineStateStyle(snapshot.state) : null;
    const width = ins ? ins.enableChip ? INSERTER_NODE_CHIP_WIDTH : INSERTER_NODE_WIDTH : drill ? DRILL_NODE_WIDTH : ENTITY_NODE_WIDTH;
    if (compact) {
        const [kind, id] = data.identity.split(':');
        const short = (kind === 'furnace' ? 'M' : kind.charAt(0).toUpperCase()) + id;
        const border = Math.min(16, Math.ceil(1.5 / Math.max(zoom, MIN_ZOOM)));
        const stateHeight = stateStyle ? Math.min(7 / zoom, 32) : 0;
        const fontSize = Math.min(14 / zoom, (width - 2 * border) * 1.45 / short.length, (NODE_HEIGHT - 2 * border - stateHeight) / 1.1);
        return <>
            <Box title={label} sx={{ width, height: NODE_HEIGHT, boxSizing: 'border-box', bgcolor: tokens.surface.panel,
                border: `${border}px solid ${color}`, borderRadius: 2, display: 'grid', placeItems: 'center', alignContent: 'center', overflow: 'hidden' }}>
                <Box component="b" sx={{ fontSize, lineHeight: 1.1 }}>{short}</Box>
                {stateStyle && <Box aria-hidden sx={{ width: '75%', height: stateHeight, ...timingPaint(stateStyle) }} />}
            </Box>
            <FlowNodeHandles data={data} />
        </>;
    }
    return <>
        <Box title={entity?.entityType === 'belt' ? `${entity.halfTitle ?? entity.label}. Select to highlight all connected inserter routes; physical belt contents are not recorded.` : entity?.halfTitle} sx={{ width, height: NODE_HEIGHT, boxSizing: 'border-box', bgcolor: tokens.surface.page, border: `2px solid ${color}`, borderRadius: 1, p: 1, overflow: 'hidden' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                {ins ? <InserterChipIcon value={ins} size={28} /> : entity?.machineParams?.recipe ? <ItemIcon item={entity.machineParams.recipe} recipe size={28} alt="" />
                    : <FactorioIcon name={icon} size={28} alt="" />}
                <Typography variant="subtitle2" sx={{ fontSize: 13, whiteSpace: 'nowrap', color: ins ? tokens.text.primary : flowNodeTitleColor(tokens, role) }}>{label}</Typography>
            </Box>
            <Typography variant="caption" noWrap component="div" sx={{ height: 15, lineHeight: 1.25 }}>
                {entity?.machineParams?.recipe ? recipeLabel(entity.machineParams.recipe)
                    : entity?.sublabel ?? (entity?.filterIcons ? entity.filterIcons.map((item, index) => <Fragment key={index}>
                        {index > 0 && ', '}<GameName id={item} iconSize={13} />
                    </Fragment>) : drill?.minedItem ? <GameName id={drill.minedItem} iconSize={13} /> : 'Recorded swings')}
            </Typography>
            <Box sx={{ display: 'flex', alignItems: 'start', gap: 0.5, height: 30 }}>
                {stateStyle && <Box aria-hidden sx={{ width: 12, height: 12, mt: 0.5, flexShrink: 0, border: `1px solid ${tokens.control.border}`, ...timingPaint(stateStyle) }} />}
                <Typography variant="caption" title={snapshot.state ? timelineStateLabel(snapshot.state) : undefined} sx={{ fontSize: 12, lineHeight: 1.2, minWidth: 0, display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden' }}>{snapshot.state ? timelineStateLabel(snapshot.state) : entity?.entityType === 'belt' ? 'Belt contents not recorded' : 'Recorded inventory'}</Typography>
            </Box>
            {snapshot.craft !== undefined ? <Box sx={{ height: 23 }}>
                <LinearProgress aria-label={`${label} craft progress`} variant="determinate" value={Math.max(0, Math.min(100, snapshot.craft))} />
                <Typography variant="caption">Craft {number(snapshot.craft)}%</Typography>
            </Box> : <Typography variant="caption" component="div" sx={{ height: 23 }}>{snapshot.enabled === undefined ? '' : snapshot.enabled ? 'Circuit enabled' : 'Circuit disabled'}</Typography>}
            <Box sx={{ height: 34, display: 'flex', gap: 0.5, alignItems: 'start',
                '& img': { flexShrink: 0 },
                '& .MuiTypography-root': { minWidth: 0, lineHeight: 1.25, display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', overflowWrap: 'anywhere' },
            }}>
                {ins ? <Typography variant="caption">
                    <HoldingLabel hand={snapshot.hand} item={snapshot.handItem} />
                </Typography> : snapshot.produced !== undefined ? <Typography variant="caption">{number(snapshot.produced)} made since tick 0</Typography>
                    : <Typography variant="caption">{snapshot.inventory.slice(0, 2).map((stock, index) => <Fragment key={index}>
                        {index > 0 && ' · '}<StockLabel stock={stock} />
                    </Fragment>)}</Typography>}
            </Box>
            <Typography variant="caption" component="div" title={data.effects.map(effect => `${effect.kind}: ${number(effect.amount)} ${effect.item ? nameInSentence(itemLabel(effect.item)) : 'items'}`).join('; ')} sx={{ fontWeight: 700, lineHeight: 1.2, height: 18, display: 'flex', alignItems: 'start', overflow: 'hidden' }}>
                {data.effects.length ? data.effects.slice(0, 2).map((effect, index) => <Box component="span" key={index} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25, mr: 0.5 }}>{effect.item && <ItemIcon item={effect.item} size={14} titled />}{`${effect.kind === 'produce' ? '+' : effect.kind === 'pickup' ? '↑' : '↓'}${number(effect.amount)}`}</Box>) : ' '}
            </Typography>
        </Box>
        <FlowNodeHandles data={data} />
    </>;
}
function HoldingLabel({ hand, item }: { hand: number | undefined; item: ItemRef | null }) {
    if (!hand) return 'Empty hand';
    return <>Holding {number(hand)} {item ? <GameName id={item} iconSize={16} inSentence /> : 'items'}</>;
}

function StockLabel({ stock }: { stock: FlowReplaySnapshot['inventory'][number] }) {
    return <>{isItemRef(stock.value) ? <GameName id={stock.value} iconSize={13} /> : stock.value}{' '}
        {stock.item ? <GameName id={stock.item} iconSize={stock.item.quality === 'normal' ? undefined : 13} /> : stock.unit}</>;
}

const nodeTypes = { entityNode: ReplayNode, inserterNode: ReplayNode, drillNode: ReplayNode };

interface FlowReplayProps {
    config: Config; recording: TimelineRecording; tick: number; inspection: TimelineInspection; cycleTicks: number;
    onTick(tick: number): void; onChange(patch: Partial<TimelineInspection>): void; onInspectActivity(): void;
    fullscreen?: boolean;
    sharedTransport?: boolean;
    graphHeight?: number | string;
    /** Entity keys whose routes are highlighted, such as "inserter:5". */
    highlight?: readonly string[];
}

export function FlowReplay(props: FlowReplayProps) {
    return <ReactFlowProvider><ReplayContent {...props} /></ReactFlowProvider>;
}

function ReplayContent({ config, recording, tick, inspection, cycleTicks, onTick, onChange, onInspectActivity, fullscreen, sharedTransport = false, graphHeight, highlight }: FlowReplayProps) {
    const tokens = themeTokens(useTheme());
    const { itemLabel, recipeLabel } = useGameNames();
    const index = useMemo(() => flowReplayIndex(recording), [recording]);
    const form = useMemo(() => configToFormData(config), [config]);
    const graph = useMemo(() => buildFlowGraph(form.machines, form.inserters, form.belts, form.chests, form.drills?.configs ?? [], undefined, false, { itemLabel, recipeLabel }, NODE_HEIGHT), [form, itemLabel, recipeLabel]);
    const [playingRecording, setPlayingRecording] = useState<TimelineRecording | null>(null);
    const playing = !sharedTransport && playingRecording === recording;
    const speed = inspection.replaySpeed ?? 0.25;
    const cycles = useMemo(() => flowReplayCycles(cycleTicks, recording), [cycleTicks, recording]);
    const cycle = outputCycleAt(cycles, outputCycleIndex(cycles, tick));
    const firstTick = inspection.replayCycleOnly && cycle ? Math.ceil(cycle.start) : 0;
    const lastTick = inspection.replayCycleOnly && cycle ? Math.min(recording.end_tick, Math.ceil(cycle.end) - (cycle.end === cycles?.end ? 0 : 1)) : recording.end_tick;
    const cursor = useRef({ tick, onTick, lastTick });
    useEffect(() => { cursor.current = { tick, onTick, lastTick }; }, [tick, onTick, lastTick]);
    // A new recording starts paused, including when a cached clock is selected again.
    const [previousRecording, setPreviousRecording] = useState(recording);
    if (previousRecording !== recording) {
        setPreviousRecording(recording);
        setPlayingRecording(null);
    }
    useEffect(() => {
        if (!playing) return;
        let frame = 0, previous: number | null = null, position = cursor.current.tick, published = cursor.current.tick;
        const advance = (time: number) => {
            if (cursor.current.tick !== published) { setPlayingRecording(null); return; }
            if (previous === null) previous = time;
            if (time - previous >= 50) {
                position += Math.min(250, time - previous) * 60 * speed / 1000;
                previous = time;
                const next = Math.min(cursor.current.lastTick, Math.floor(position));
                published = next;
                cursor.current.onTick(next);
                if (next >= cursor.current.lastTick) { setPlayingRecording(null); return; }
            }
            frame = requestAnimationFrame(advance);
        };
        frame = requestAnimationFrame(advance);
        return () => cancelAnimationFrame(frame);
    }, [playing, speed]);
    useEffect(() => {
        const pauseWhenHidden = () => { if (document.hidden) setPlayingRecording(null); };
        document.addEventListener('visibilitychange', pauseWhenHidden);
        return () => document.removeEventListener('visibilitychange', pauseWhenHidden);
    }, []);
    const seek = (next: number) => { setPlayingRecording(null); onTick(next); };
    const frame = useMemo(() => flowReplayFrame(index, tick), [index, tick]);
    const effects = frame.events;
    const transferScope = inspection.replayTransferScope ?? 'selection';
    const transferTicks = useMemo(() => flowTransferTicks(index, transferScope === 'selection' ? inspection.entityId : null), [index, transferScope, inspection.entityId]);
    const selectedEntity = index.entities.get(inspection.entityId ?? '')?.entity;
    const selectionLabel = selectedEntity ? `${selectedEntity.type[0].toUpperCase()}${selectedEntity.type.slice(1)} ${selectedEntity.id.split(':')[1]} routes` : 'Selected routes';
    const focus = useMemo(() => flowFocus(graph.nodes, graph.edges, inspection.entityId), [graph, inspection.entityId]);
    const [legendOpen, setLegendOpen] = useState(false);
    const [hovered, setHovered] = useState<string | null>(null);
    const focusedId = inspection.replayFocus ? inspection.entityId : null;
    const detailId = hovered ?? focusedId;
    const detail = detailId ? flowReplaySnapshot(index, detailId, tick) : null;
    const routeFocus = useMemo(() => {
        const base = flowFocus(graph.nodes, graph.edges, hovered ?? focusedId);
        if (!highlight?.length) return base;
        const routes = new Set(base.routes);
        for (const key of highlight) for (const route of flowFocus(graph.nodes, graph.edges, key).routes) routes.add(route);
        return { ...base, routes };
    }, [graph, hovered, focusedId, highlight]);
    const nodeKeys = useMemo(() => new Map(graph.nodes.map(node => [node.id, flowEntityKey(node)])), [graph]);
    // Selection and hover emphasize routes without fading any node labels or values.
    const nodes = useMemo(() => graph.nodes.map(node => {
        const key = flowEntityKey(node);
        return { ...node, selected: focus.same.has(node.id),
            ariaLabel: `${node.ariaLabel}. Press Enter to ${flowEntityKey(node).startsWith('belt:') ? 'highlight all connected inserter routes' : 'select and show tick details'}.`,
            data: { ...node.data, identity: key, snapshot: flowReplaySnapshot(index, key, tick), effects: flowEventSummary(effects, key) } as ReplayData };
    }), [graph, index, tick, effects, focus]);
    const measured = useMeasuredFlowNodes(nodes);
    const routes = useFlowRoutes(graph.nodes, graph.edges, measured.measurements);
    const fitGraph = useFlowFitBounds(graph.nodes, routes, measured.measurements, false);
    const geometry = useStore(state => state.width > 0 && state.height > 0 ? `${state.width}x${state.height}` : '');
    const measuredCount = Object.keys(measured.measurements).length;
    const autoFit = sharedTransport || !inspection.replayViewport;
    const { getViewport } = useReactFlow();
    const automaticViewport = useRef<Viewport | null>(null);
    useEffect(() => {
        if (!autoFit || !geometry || !measuredCount) return;
        void fitGraph().then(fitted => {
            if (fitted) automaticViewport.current = getViewport();
        });
    }, [autoFit, geometry, fitGraph, getViewport, measuredCount]);
    const saveViewport = (event: MouseEvent | TouchEvent | null, viewport: Viewport) => {
        const fitted = automaticViewport.current;
        automaticViewport.current = null;
        // An automatic fit leaves the diagram eligible to refit on the next resize.
        if (!event && fitted && fitted.x === viewport.x && fitted.y === viewport.y && fitted.zoom === viewport.zoom) return;
        onChange({ replayViewport: viewport });
    };
    useFlowPortUpdates(graph.nodes);
    const edges = useMemo(() => graph.edges.map(edge => {
        const from = nodeKeys.get(edge.source)!;
        const to = nodeKeys.get(edge.target)!;
        const onEdge = (event: TimelineEvent) => event.kind === 'pickup' ? event.entity_id === to : event.kind === 'drop' ? event.entity_id === from : false;
        const transfers = effects.filter(onEdge);
        const active = transfers.length > 0;
        const highlighted = routeFocus.routes.has(edge.id);
        const trail = !active && frame.recentTransfers.some(onEdge);
        const amounts = flowTransferAmounts(transfers);
        const action = transfers[0]?.kind === 'pickup' ? 'Pickup' : 'Delivery';
        const route = `${from.replace(':', ' ')} to ${to.replace(':', ' ')}`;
        const description = active
            ? `${action} at tick ${tick}: ${amounts.map(value => `${number(value.amount)} ${value.item ? nameInSentence(itemLabel(value.item)) : 'items'}`).join(', ')}; ${route}`
            : trail ? `Recent swing on ${route} between ticks ${frame.recentStart} and ${tick - 1}; no swing at tick ${tick}` : route;
        const style = flowRouteStyle(tokens, active ? 'transfer' : trail ? 'recent' : highlighted ? 'selected' : 'neutral');
        return { ...edge, type: 'transfer', label: undefined, ariaLabel: description, data: { amounts, description, flowRoute: routes.get(edge.id) },
            markerEnd: { ...(edge.markerEnd as EdgeMarker), color: style.stroke }, style };
    }), [graph, effects, frame.recentTransfers, frame.recentStart, tick, routeFocus, tokens, nodeKeys, itemLabel, routes]);
    const states = useMemo(() => [...new Set(recording.entities.flatMap(entity => entity.signals.filter(signal => signal.id === 'state').flatMap(signal => signal.values.filter((value): value is string => !isItemRef(value) && typeof value === 'string'))))], [recording]);
    const previous = adjacentTransfer({ transferTicks }, tick, -1, firstTick, lastTick), next = adjacentTransfer({ transferTicks }, tick, 1, firstTick, lastTick);
    const showAllRoutes = () => onChange({ replayFocus: false, replayTransferScope: 'all' });
    const legend = <>
        <Box component="ul" aria-label="Connection legend" sx={{ m: 0, mb: 0.5, p: 0, display: 'flex', gap: 2, flexWrap: 'wrap', listStyle: 'none' }}>
            <Box component="li" sx={{ display: 'flex', gap: 0.75, alignItems: 'center' }}><Box aria-hidden sx={{ width: 28, borderTop: `3px dashed ${tokens.role.orange.main}` }} /><Typography variant="caption">Selected or hovered route</Typography></Box>
            <Box component="li" sx={{ display: 'flex', gap: 0.75, alignItems: 'center' }}><Box aria-hidden sx={{ width: 28, borderTop: `4px solid ${tokens.role.green.main}` }} /><Typography variant="caption">Swing at this tick · item and quantity</Typography></Box>
            <Box component="li" sx={{ display: 'flex', gap: 0.75, alignItems: 'center' }}><Box aria-hidden sx={{ width: 28, borderTop: `2px dotted ${tokens.role.green.main}` }} /><Typography variant="caption">Recent activity · no quantity</Typography></Box>
            <Box component="li" sx={{ display: 'flex', gap: 0.75, alignItems: 'center' }}><Box aria-hidden sx={{ width: 12, height: 10, border: `1px solid ${tokens.control.border}`, outline: `2px solid ${tokens.role.orange.main}`, outlineOffset: 2, mr: 0.25 }} /><Typography variant="caption">Selected entity outline</Typography></Box>
        </Box>
        <Typography variant="caption" color="text.secondary" component="p" sx={{ mb: 0.5 }}>Entity states</Typography>
        <Box component="ul" aria-label="Flow replay legend" sx={{ m: 0, mb: 1, p: 0, display: 'flex', gap: 1.5, flexWrap: 'wrap', listStyle: 'none' }}>
            {states.map(state => <Box component="li" key={state} sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}><Box aria-hidden sx={{ width: 18, height: 10, border: '1px solid var(--studio-control)', ...timingPaint(timelineStateStyle(state)) }} /><Typography variant="caption">{timelineStateLabel(state)}</Typography></Box>)}
        </Box>
        <Typography variant="caption" component="p" sx={{ mb: 1 }}>Swing quantities show tick {tick}. ↑ pickup · ↓ delivery. {tick > 0 ? `Dotted trails show recent activity (ticks ${frame.recentStart}–${tick - 1}).` : 'No earlier activity at tick 0.'} Belts show routes, not physical item positions.</Typography>
    </>;
    const chooseNode = (node: Node) => {
        setPlayingRecording(null);
        onChange({ entityId: flowEntityKey(node), replayFocus: true, replayTransferScope: 'selection' });
    };
    return <Box component="section" aria-label="Flow replay" sx={sharedTransport ? {
        flex: 1, display: 'flex', flexDirection: 'column',
        minHeight: 0, '& > *': { flexShrink: 0 },
    } : undefined}>
        <Box sx={sharedTransport ? {
            display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1,
            '& .MuiButton-root': { fontSize: 12, px: 0.5, py: 0.15 },
            '& > div': { mb: 0.25, gap: 0.6 },
        } : undefined}>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', mb: 1 }}>
                {!sharedTransport && <>
                    <Button startIcon={playing ? <Pause /> : <PlayArrow />} variant="contained" color="success" onClick={() => {
                        if (playing) setPlayingRecording(null);
                        else { if (tick >= lastTick) onTick(firstTick); setPlayingRecording(recording); }
                    }}>{playing ? 'Pause' : 'Play'}</Button>
                    <Button color="inherit" size="small" onClick={() => seek(Math.max(firstTick, tick - 1))} disabled={tick <= firstTick}>−1 tick</Button>
                    <Button color="inherit" size="small" onClick={() => seek(Math.min(lastTick, tick + 1))} disabled={tick >= lastTick}>+1 tick</Button>
                </>}
                <SelectField label="Swing scope" value={transferScope} options={['selection', 'all']}
                    render={value => value === 'selection' ? selectionLabel : 'Whole build'} disabled={value => value === 'selection' && !selectedEntity}
                    onChange={value => {
                        setPlayingRecording(null);
                        onChange(value === 'selection' ? { replayTransferScope: 'selection', replayFocus: true } : { replayTransferScope: 'all' });
                    }} sx={{ minWidth: 165 }} />
                <Button color="inherit" size="small" startIcon={<SkipPrevious />} disabled={previous === null} onClick={() => previous !== null && seek(previous)}>Previous swing</Button>
                <Button color="inherit" size="small" endIcon={<SkipNext />} disabled={next === null} onClick={() => next !== null && seek(next)}>Next swing</Button>
                {!sharedTransport && <SelectField label="Playback speed" value={speed} options={[0.25, 0.5, 1, 2, 4, 8]}
                    render={value => `${value}×`} onChange={value => onChange({ replaySpeed: value })} sx={{ minWidth: 130 }} />}
                {sharedTransport ? <Button color="inherit" size="small" onClick={() => setLegendOpen(true)}>Legend</Button>
                    : <Button color="inherit" size="small" onClick={() => { setPlayingRecording(null); onInspectActivity(); }}>Inspect activity</Button>}
                {inspection.replayFocus && <Button color="inherit" size="small" onClick={showAllRoutes}>Show all routes</Button>}
            </Box>
            {transferScope === 'selection' && transferTicks.length === 0 && <Typography variant="caption" component="p" sx={{ mb: 1 }}>No swings were recorded for these routes. Choose Whole build to step through other swings.</Typography>}
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mb: 1 }}>
                {!sharedTransport && <FormControlLabel label="Play one output cycle" control={<Checkbox size="small" disabled={!cycles} checked={inspection.replayCycleOnly === true && Boolean(cycles)} onChange={(_, checked) => { setPlayingRecording(null); onChange({ replayCycleOnly: checked }); }} />} />}
                {cycle && <>
                    <Button size="small" color="inherit" disabled={cycle.start === 0} onClick={() => { const target = outputCycleAt(cycles, outputCycleIndex(cycles, tick) - 1); if (target) seek(Math.ceil(target.start)); }}>Previous output cycle</Button>
                    <Typography variant="caption">Output cycle {outputCycleIndex(cycles, tick) + 1} of {cycles?.count} · {number(cycle.start)}–{number(cycle.end)} ticks</Typography>
                    <Button size="small" color="inherit" disabled={outputCycleIndex(cycles, tick) + 1 === cycles?.count} onClick={() => { const target = outputCycleAt(cycles, outputCycleIndex(cycles, tick) + 1); if (target) seek(Math.ceil(target.start)); }}>Next output cycle</Button>
                </>}
            </Box>
        </Box>
        {!sharedTransport && <>
            {legend}
            <TickScrubberRuler domain={{ start: firstTick, end: lastTick + 1 }} tick={Math.max(firstTick, Math.min(lastTick, tick))}
                onSeek={seek} label="Recording · ticks" />
        </>}
        <Box data-flow-detail="" sx={{ my: 0.5, px: 1, py: 0.45, bgcolor: 'var(--studio-head)', color: 'var(--studio-title)', fontSize: 13, fontWeight: 600 }}>
            {detail && detailId ? [
                detailId.replace(':', ' ').replace(/^./, c => c.toUpperCase()),
                detail.state && timelineStateLabel(detail.state),
                detail.enabled !== undefined && (detail.enabled ? 'Circuit enabled' : 'Circuit disabled'),
                detail.hand !== undefined && <HoldingLabel hand={detail.hand} item={detail.handItem} />,
                detail.craft !== undefined && `Craft ${number(detail.craft)}%`,
                detail.produced !== undefined && `${number(detail.produced)} made`,
                detailId.startsWith('belt:') && 'Belt contents not recorded',
                ...detail.inventory.slice(0, 2).map(stock => <StockLabel stock={stock} />),
            ].filter(Boolean).map((part, index) => <Fragment key={index}>{index > 0 && ' · '}{part}</Fragment>) : 'Select an entity to inspect this tick · Zoom for full labels'}
        </Box>
        {sharedTransport && legendOpen && <AppDialog title="Flow legend" closeButton onClose={() => setLegendOpen(false)}>
            <Typography sx={{ mb: 1 }}>I · Inserter · M · Machine · B · Belt · C · Chest · D · Drill</Typography>
            {legend}
            <Typography variant="caption">One modelled copy. Production totals start at tick 0. Routes are schematic.</Typography>
        </AppDialog>}
        <Box sx={{ height: graphHeight ?? (fullscreen ? 'max(450px, calc(100vh - 440px))' : 600), flex: sharedTransport ? '1 1 0' : undefined, minHeight: sharedTransport ? 130 : graphHeight ? 240 : 400, bgcolor: tokens.surface.inset, border: 1, borderColor: 'divider',
            '--xy-node-color': tokens.text.primary, '--xy-handle-background-color': tokens.control.border,
            '& .react-flow__edge-path': { vectorEffect: 'non-scaling-stroke' },
            '& .react-flow__node.selected > div:first-of-type': { outline: `2px solid ${tokens.role.orange.main}`, outlineOffset: 3 },
            '& .react-flow__node:focus-visible > div:first-of-type': { outline: `2px solid ${tokens.control.focus}`, outlineOffset: 3 },
            '& .react-flow__controls-button': { bgcolor: tokens.surface.panel, color: tokens.text.primary, borderColor: tokens.control.border, '& svg': { fill: 'currentColor' } },
        }}>
            <ReactFlow nodes={measured.nodes} onNodesChange={measured.onNodesChange} edges={edges} nodeTypes={nodeTypes} edgeTypes={FLOW_EDGE_TYPES} nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false} deleteKeyCode={null}
                minZoom={MIN_ZOOM} maxZoom={2} defaultViewport={sharedTransport ? undefined : inspection.replayViewport}
                onMoveEnd={sharedTransport ? undefined : saveViewport}
                onNodeClick={(_, node) => chooseNode(node)} onNodeMouseEnter={(_, node) => setHovered(flowEntityKey(node))} onNodeMouseLeave={() => setHovered(null)}
                onPaneClick={showAllRoutes}
                onKeyDown={event => { const target = event.target as HTMLElement; if (event.key === 'Enter' && target.classList.contains('react-flow__node')) { const node = graph.nodes.find(node => node.id === target.dataset.id); if (node) { event.preventDefault(); chooseNode(node); } } }}
                ariaLabelConfig={{ 'node.a11yDescription.default': 'Press Enter to select and show tick details.', 'node.a11yDescription.keyboardDisabled': 'Press Enter to select and show tick details.' }}
                proOptions={{ hideAttribution: true }}>
                <FlowTileBackground /><Controls showInteractive={false} showFitView={false}><FlowFitButton onFit={fitGraph} /></Controls>
            </ReactFlow>
        </Box>
        {!sharedTransport && <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>Node values describe one modelled copy at the selected tick. Production totals start at tick 0. Swings are schematic, without simulated arm or belt positions. Playback stops at the recorded endpoint.</Typography>}
    </Box>;
}
