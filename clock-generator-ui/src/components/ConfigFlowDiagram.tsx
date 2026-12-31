import type { EntitySelection, SelectorEntityType } from '../utils/entitySelector';
import type { RecipeLookup } from '../worker/types';
import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef, memo, type FocusEvent, type KeyboardEvent } from 'react';
import {
    ReactFlow,
    ReactFlowProvider,
    Controls,
    Panel,
    useNodesStore,
    useReactFlow,
    useViewportStore,
    type NodeTypes,
    type NodeProps,
    type NodeMouseHandler,
    type Connection,
    type Edge,
    type EdgeChangeset,
    type NodesStore,
    type Viewport,
} from '@xyflow/react';
import { Alert, Box, Button, IconButton, Menu, MenuItem, ToggleButton, Typography } from '@mui/material';
import Add from '@mui/icons-material/Add';
import Fullscreen from '@mui/icons-material/Fullscreen';
import { themeTokens } from '../theme/runtimeTokens';
import { decorateFlowEdge } from '../utils/decorateFlowEdge';
import { useTheme, type Theme } from '@mui/material/styles';
import { retainFlowMeasurements, useFlowMeasurements } from '../hooks/useMeasuredFlowNodes';
import { FIT_PADDING, useFlowFitBounds } from '../hooks/useFlowFitBounds';
import { useCraftingMachines } from '../hooks/useCraftingMachines';
import { useGameNames } from '../hooks/useGameNames';
import type { MachineFormData, BeltFormData, ChestFormData, InserterFormData, DrillFormData } from '@/utils/configForm/formData';
import { buildFlowGraph, flowNodeEntity } from '../utils/buildFlowGraph';
import { EntityFlowNode } from './EntityFlowNode';
import { InserterFlowNode } from './InserterFlowNode';
import { DrillFlowNode } from './DrillFlowNode';
import type { FlowNodeEntity } from '../utils/buildFlowGraph';
import { ENTER_TO_EDIT, hasAutomaticFuel, OPEN_TO_EDIT, useMachineRowFuels, useConfigurationActions, useConfigurationState, useEntityEditDialog } from '@/features/configuration';
import { FLOW_NODE_BOX_CLASS } from './flowNodeStyle';
import { endpointEditProblem, endpointUpdate } from '../utils/inserterMetadata';
import { entityLabelIn } from '../utils/entityLabel';
import { entityLabel } from 'clock-generator/light';
import { flowFocus, flowEntityKey } from '../utils/flowFocus';
import { FlowTileBackground } from './FlowTileBackground';
import { FlowFitButton } from './FlowFitButton';
import { FLOW_EDGE_TYPES } from '../utils/flowEdgeTypes';
import { useFlowRoutes } from '../hooks/useFlowRoutes';
import { useFlowPortUpdates } from '../hooks/useFlowPortUpdates';
import type { OutputTransferSummary } from 'clock-generator/browser';

/**
 * A node draws only its data, so it renders again only when that changes: React Flow passes a new width and height when
 * it measures the nodes, and a hover or selection gives each node a new object with the same data.
 */
const sameData = (before: NodeProps, after: NodeProps) => before.data === after.data;
const node_types: NodeTypes = {
    entityNode: memo(EntityFlowNode, sameData),
    inserterNode: memo(InserterFlowNode, sameData),
    drillNode: memo(DrillFlowNode, sameData),
};

/** The edges of a hovered node, and their arrowheads */

/** The canvas's size as one value, so the diagram re-renders only when it changes */
const canvasSizeSelector = (s: { width: number; height: number }) => `${s.width}x${s.height}`;

/** The drawn size of all the nodes as one value: it changes when the machine facts are shown, hidden or loaded */
const nodeSizesSelector = (s: NodesStore) => {
    let total = 0;
    for (const node of s.nodeLookup.values()) total += (node.measured.width ?? 0) + (node.measured.height ?? 0);
    return total;
};

const FIT_VIEW_OPTIONS = { padding: FIT_PADDING } as const;
/**
 * Low enough that the whole of any build fits the canvas, the half-width one included (React Flow's default, 0.5, left
 * half of a large build outside it). The text of a big build is then small on screen; zoom in to read it.
 */
const MIN_ZOOM = 0.1;
/** How long after the diagram opens or the facts are toggled a change in the nodes' sizes still refits the view */
const REFIT_WINDOW_MS = 2000;

const ENTER_TO_SELECT = 'Press Enter to select it.';

/** What screen readers say after a node's or an edge's name (React Flow's own words mention delete and dragging, both off) */
const ARIA_LABEL_CONFIG = {
    'node.a11yDescription.default': ENTER_TO_EDIT,
    'node.a11yDescription.keyboardDisabled': ENTER_TO_EDIT,
    'edge.a11yDescription.default': 'A link from an entity to an inserter or from an inserter to an entity. Press Enter or Space to select it.',
};

const READ_ONLY_LABELS = { ...ARIA_LABEL_CONFIG, 'node.a11yDescription.default': ENTER_TO_SELECT, 'node.a11yDescription.keyboardDisabled': ENTER_TO_SELECT };

/** The class React Flow gets for the twin of the hovered or focused half */
const TWIN_CLASS = 'flow-node-twin';

const ENTITY_TYPES = new Set<FlowNodeEntity['type']>(['machine', 'belt', 'chest']);

function isInserterEntityConnection(src: FlowNodeEntity | null, tgt: FlowNodeEntity | null): boolean {
    if (!src || !tgt) return false;
    return (
        (src.type === 'inserter' && ENTITY_TYPES.has(tgt.type)) ||
        (ENTITY_TYPES.has(src.type) && tgt.type === 'inserter')
    );
}

function isValidFlowConnection(src: FlowNodeEntity | null, tgt: FlowNodeEntity | null): boolean {
    if (!src || !tgt) return false;
    if (isInserterEntityConnection(src, tgt)) return true;
    // entity → entity: will auto-create an inserter, but not from an entity to itself (one half of a belt to the other)
    return ENTITY_TYPES.has(src.type) && ENTITY_TYPES.has(tgt.type) && !(src.type === tgt.type && src.id === tgt.id);
}

/**
 * The build it draws and the edits it makes are the Configuration provider's, as for the editable layout; the caller gives
 * the entity selected, which the layout shares, and where the diagram sits
 */
interface ConfigFlowDiagramProps {
    selection: EntitySelection | null;
    onSelectionChange(selection: EntitySelection | null): void;
    onRequestFullscreen?: () => void;
    height?: number | string;
    /** To look and to select only, for a build that is edited on its layout */
    read_only?: boolean;
    /** Where it opens, for an owner that keeps the place while another view is open; it fits the canvas without one */
    kept_view?: Viewport | null;
    /** Told the place it is left at */
    onLeave?: (view: Viewport) => void;
}

interface FlowContentProps {
    selection: EntitySelection | null;
    detailed_mode: boolean;
    onDetailedModeChange(detailed: boolean): void;
    machines: MachineFormData[];
    inserters: InserterFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    drills: DrillFormData[];
    output_transfers?: readonly OutputTransferSummary[] | null;
    getRecipeInfo?: RecipeLookup;
    row_fuels?: Parameters<typeof buildFlowGraph>[12];
    read_only: boolean;
    kept_view: Viewport | null;
    onLeave?: (view: Viewport) => void;
    onNodeSelect: (type: SelectorEntityType, id: number) => void;
    onUpdateInserter?: (index: number, updates: Partial<InserterFormData>) => void;
    onAddMachine?: () => void;
    onAddInserter?: () => void;
    onAddBelt?: () => void;
    onAddChest?: () => void;
    onAddDrill?: () => void;
    onRequestFullscreen?: () => void;
}

function FlowContent({
    selection,
    detailed_mode,
    onDetailedModeChange: setDetailedMode,
    machines,
    inserters,
    belts,
    chests,
    drills,
    output_transfers,
    getRecipeInfo,
    row_fuels,
    read_only,
    kept_view,
    onLeave,
    onNodeSelect,
    onUpdateInserter,
    onAddMachine,
    onAddInserter,
    onAddBelt,
    onAddChest,
    onAddDrill,
    onRequestFullscreen,
}: FlowContentProps) {
    const tokens = themeTokens(useTheme());
    const [add_menu_anchor, setAddMenuAnchor] = useState<HTMLElement | null>(null);
    const [selected_edge_ids, setSelectedEdgeIds] = useState<Set<string>>(new Set());
    const [hovered_node_id, setHoveredNodeId] = useState<string | null>(null);
    const [focused_node_id, setFocusedNodeId] = useState<string | null>(null);
    const [connection_problem, setConnectionProblem] = useState<string | null>(null);
    const measured = useFlowMeasurements();
    const { itemLabel, recipeLabel } = useGameNames();
    const crafting_machines = useCraftingMachines();
    const { nodes: graph_nodes, edges } = useMemo(
        () => buildFlowGraph(machines, inserters, belts, chests, drills, getRecipeInfo, detailed_mode, { itemLabel, recipeLabel }, 0, output_transfers, measured.measurements, crafting_machines, row_fuels),
        [machines, inserters, belts, chests, drills, getRecipeInfo, detailed_mode, itemLabel, recipeLabel, output_transfers, measured.measurements, crafting_machines, row_fuels],
    );
    const active_node = graph_nodes.find(node => node.id === (hovered_node_id ?? focused_node_id));
    const focus_key = active_node ? flowEntityKey(active_node) : selection ? `${selection.kind}:${selection.id}` : null;
    const focus = useMemo(() => flowFocus(graph_nodes, edges, focus_key), [graph_nodes, edges, focus_key]);
    // Route emphasis must leave node text opaque; dimming the wrapper breaks its theme contrast.
    const active_node_id = active_node?.id;
    const nodes = useMemo(() => graph_nodes.map(node => ({
        ...node,
        selected: flowEntityKey(node) === (selection ? `${selection.kind}:${selection.id}` : null),
        className: active_node_id && focus.same.has(node.id) && node.id !== active_node_id ? TWIN_CLASS : undefined,
    })), [graph_nodes, focus, selection, active_node_id]);
    const measured_nodes = useMemo(() => retainFlowMeasurements(nodes, measured.measurements), [nodes, measured.measurements]);
    const routes = useFlowRoutes(graph_nodes, edges, measured.measurements);
    // where it opened: a view that was kept stays, also while the canvas and the nodes find their size
    const [opened_at] = useState(kept_view);
    const fitGraph = useFlowFitBounds(graph_nodes, routes, measured.measurements, opened_at === null);
    const fit_view_options = FIT_VIEW_OPTIONS;

    // Fit the graph again when the canvas changes size (the fullscreen dialog opening, a window resize), since the first
    // fit can run before the canvas has its final size. Never on an edit, which would move the map while you work on it.
    const canvas_size = useViewportStore(canvasSizeSelector);
    const { getViewport } = useReactFlow();
    // when it is left and not at the end of each move: React Flow tells that end late, and a view can change before it
    useLayoutEffect(() => () => {
        const view = getViewport();
        const was_shown = view.x !== 0 || view.y !== 0 || view.zoom !== 1;
        if (was_shown) onLeave?.(view);
    }, [getViewport, onLeave]);
    const compact = useViewportStore(state => state.transform[2] < 0.65);
    const fitted_size = useRef<string | null>(null);
    const kept_until = useRef(0);
    useEffect(() => {
        const previous = fitted_size.current;
        fitted_size.current = canvas_size;
        if (Date.now() >= kept_until.current && previous !== null && previous !== canvas_size && !canvas_size.startsWith('0x') && !canvas_size.endsWith('x0')) {
            void fitGraph();
        }
    }, [canvas_size, fitGraph, fit_view_options]);

    // Fit again when the nodes change size soon after the diagram opens (the machine facts load after the first fit) or
    // after the facts are shown or hidden; an edit later on leaves the view where it is.
    const node_sizes = useNodesStore(nodeSizesSelector);
    const refit_until = useRef(0);
    const toggleDetailedMode = () => {
        refit_until.current = Date.now() + REFIT_WINDOW_MS;
        setDetailedMode(!detailed_mode);
    };
    // declared before the effect below, so it has run when that one first does
    useEffect(() => {
        (opened_at === null ? refit_until : kept_until).current = Date.now() + REFIT_WINDOW_MS;
    }, [opened_at]);
    useEffect(() => {
        if (node_sizes > 0 && Date.now() < refit_until.current) {
            void fitGraph();
        }
    }, [node_sizes, fitGraph, fit_view_options]);

    useFlowPortUpdates(graph_nodes);
    const node_entities = useMemo(() => new Map(nodes.map(node => [node.id, flowNodeEntity(node)])), [nodes]);
    const entityOf = useCallback((id: string | null | undefined) => (id ? node_entities.get(id) : undefined) ?? null, [node_entities]);
    const edges_with_selection = useMemo(() => edges.map(edge => {
        const highlighted = focus.routes.has(edge.id) || selected_edge_ids.has(edge.id);
        return decorateFlowEdge(edge, tokens, highlighted, selected_edge_ids.has(edge.id), routes.get(edge.id));
    }), [edges, focus, selected_edge_ids, tokens, routes]);

    const handleEdgesChange = useCallback((changes: EdgeChangeset<Edge>) => {
        setSelectedEdgeIds(prev => {
            const next = new Set(prev);
            let changed = false;
            for (const change of changes) {
                if (change.type === 'select') {
                    if (change.selected) { next.add(change.id); changed = true; }
                    else if (next.delete(change.id)) { changed = true; }
                }
            }
            return changed ? next : prev;
        });
    }, []);

    const applyInserterConnection = useCallback((source: string | null, target: string | null) => {
        const src = entityOf(source);
        const tgt = entityOf(target);
        if (!src || !tgt) return;
        const updateEndpoint = (index: number, side: 'source' | 'sink', endpoint: { type: InserterFormData['source']['type']; id: number }) => {
            const inserter = inserters[index];
            const problem = endpointEditProblem(inserter, side, endpoint);
            if (problem) {
                setConnectionProblem(`${entityLabel('inserter', inserter.id)}: ${problem}`);
                return;
            }
            setConnectionProblem(null);
            const updates = endpointUpdate(inserter, side, endpoint);
            if (Object.keys(updates).length > 0) onUpdateInserter?.(index, updates);
        };
        if (tgt.type === 'inserter' && ENTITY_TYPES.has(src.type)) {
            if (!onUpdateInserter) return;
            const idx = inserters.findIndex(i => i.id === tgt.id);
            if (idx !== -1) updateEndpoint(idx, 'source', { type: src.type as 'machine' | 'belt' | 'chest', id: src.id });
        } else if (src.type === 'inserter' && ENTITY_TYPES.has(tgt.type)) {
            if (!onUpdateInserter) return;
            const idx = inserters.findIndex(i => i.id === src.id);
            if (idx !== -1) updateEndpoint(idx, 'sink', { type: tgt.type as 'machine' | 'belt' | 'chest', id: tgt.id });
        } else if (ENTITY_TYPES.has(src.type) && ENTITY_TYPES.has(tgt.type)) {
            if (!onAddInserter || !onUpdateInserter) return;
            setConnectionProblem(null);
            const new_index = inserters.length;
            onAddInserter();
            onUpdateInserter(new_index, {
                source: { type: src.type as 'machine' | 'belt' | 'chest', id: src.id },
                sink: { type: tgt.type as 'machine' | 'belt' | 'chest', id: tgt.id },
            });
        }
    }, [inserters, onUpdateInserter, onAddInserter, entityOf]);

    const handleConnect = useCallback(
        (connection: Connection) => applyInserterConnection(connection.source, connection.target),
        [applyInserterConnection],
    );

    const handleReconnect = useCallback(
        (_old_edge: Edge, new_connection: Connection) => applyInserterConnection(new_connection.source, new_connection.target),
        [applyInserterConnection],
    );

    const isValidConnection = useCallback(
        (connection: Connection | Edge) => isValidFlowConnection(entityOf(connection.source), entityOf(connection.target)),
        [entityOf],
    );

    const has_entities = machines.length > 0 || belts.length > 0 || chests.length > 0 || drills.length > 0;

    const handleNodeClick: NodeMouseHandler = (_event, node) => {
        const entity = flowNodeEntity(node);
        onNodeSelect(entity.type, entity.id);
    };

    // Enter on a focused node opens it, as a click does (React Flow only selects it). Only on the node itself, so Enter
    // on a handle, a Controls button or the Add button keeps its own meaning. The dialog gives focus back to the node.
    const handleFocus = (event: FocusEvent<HTMLDivElement>) => {
        const target = event.target;
        setFocusedNodeId(target instanceof HTMLElement && target.classList.contains('react-flow__node') ? target.dataset.id ?? null : null);
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const target = event.target;
        if (event.key !== 'Enter' || !(target instanceof HTMLElement) || !target.classList.contains('react-flow__node')) return;
        const node = nodes.find(it => it.id === target.dataset.id);
        if (!node) return;
        event.preventDefault();
        const entity = flowNodeEntity(node);
        onNodeSelect(entity.type, entity.id);
    };

    const hasAddCallbacks = onAddMachine || onAddInserter || onAddBelt || onAddChest || onAddDrill;

    if (!has_entities) {
        return (
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    height: '100%',
                    color: 'text.secondary',
                    position: 'relative',
                }}
            >
                <Typography variant="body2" sx={{ fontStyle: 'italic' }}>
                    Configure machines, belts, or chests to see the flow diagram.
                </Typography>
                {hasAddCallbacks && (
                    <Box sx={{ position: 'absolute', bottom: 12, right: 12 }}>
                        <Button
                            variant="outlined"
                            size="small"
                            color="inherit" startIcon={<Add />}
                            onClick={(e) => setAddMenuAnchor(e.currentTarget)}
                            sx={{ borderRadius: 0 }}
                        >
                            Add Entity
                        </Button>
                    </Box>
                )}
            </Box>
        );
    }

    return (
        <ReactFlow
            className={compact ? 'flow-compact' : undefined}
            nodes={measured_nodes}
            onNodesChange={measured.onNodesChange}
            edges={edges_with_selection}
            nodeTypes={node_types}
            edgeTypes={FLOW_EDGE_TYPES}
            onNodeClick={handleNodeClick}
            onKeyDown={handleKeyDown}
            onFocus={handleFocus}
            onBlur={() => setFocusedNodeId(null)}
            ariaLabelConfig={read_only ? READ_ONLY_LABELS : ARIA_LABEL_CONFIG}
            minZoom={MIN_ZOOM}
            onNodeMouseEnter={(_e, node) => setHoveredNodeId(node.id)}
            onNodeMouseLeave={() => setHoveredNodeId(null)}
            onEdgesChange={handleEdgesChange}
            nodesDraggable={false}
            nodesConnectable={!read_only}
            elementsSelectable={true}
            edgesReconnectable={!read_only}
            elevateEdgesOnSelect={false}
            // our tokens color the diagram in both themes, over React Flow's light defaults
            forceColorMode="light"
            onConnect={handleConnect}
            onReconnect={handleReconnect}
            // no key deletes anything: an edge stands for an inserter, which Backspace used to remove without a word
            deleteKeyCode={null}
            isValidConnection={isValidConnection}
            {...(opened_at !== null && { defaultViewport: opened_at })}
            fitViewOptions={fit_view_options}
            proOptions={{ hideAttribution: true }}
        >
            <FlowTileBackground />
            <Controls showInteractive={false} showFitView={false}>
                <FlowFitButton onFit={fitGraph} />
            </Controls>
            {connection_problem && <Panel position="bottom-center" style={{ width: 'max-content', maxWidth: 'calc(100% - 24px)' }}>
                <Alert role="alert" severity="warning" sx={{ overflowWrap: 'anywhere' }} data-geometry-connection-problem>{connection_problem}</Alert>
            </Panel>}
            <Panel position="top-left">
                <Box sx={{ display: 'flex', gap: 0.5 }}>
                    {/* a toggle with its words, not an (i): it shows the machines' rates on the nodes, it is not help */}
                    <ToggleButton
                        value="rates"
                        size="small"
                        selected={detailed_mode}
                        onChange={toggleDetailedMode}
                        sx={{ py: 0.25, bgcolor: (theme: Theme) => themeTokens(theme).surface.panel, textTransform: 'none' }}
                    >
                        Show rates
                    </ToggleButton>
                    {onRequestFullscreen && (
                        <IconButton
                            size="small"
                            onClick={onRequestFullscreen}
                            aria-label="Fullscreen"
                            sx={{
                                bgcolor: tokens.surface.panel,
                                border: `1px solid ${tokens.control.border}`,
                                borderRadius: 0,
                                color: tokens.text.primary,
                                '&:hover': { bgcolor: tokens.hover.panel, borderColor: tokens.control.border },
                            }}
                        >
                            <Fullscreen fontSize="small" />
                        </IconButton>
                    )}
                </Box>
                {compact && <Typography variant="caption" sx={{ bgcolor: tokens.surface.panel, px: 0.5 }}>Zoom in for details</Typography>}
            </Panel>
            {hasAddCallbacks && (
                <Panel position="top-right">
                    <Button
                        variant="outlined"
                        size="small"
                        color="inherit" startIcon={<Add />}
                        onClick={(e) => setAddMenuAnchor(e.currentTarget)}
                        sx={{
                            borderRadius: 0,
                            bgcolor: tokens.surface.panel,
                            borderColor: tokens.control.border,
                            color: tokens.text.primary,
                            '&:hover': { bgcolor: tokens.hover.panel, borderColor: tokens.control.border },
                        }}
                    >
                        Add Entity
                    </Button>
                </Panel>
            )}
            <Menu
                anchorEl={add_menu_anchor}
                open={Boolean(add_menu_anchor)}
                onClose={() => setAddMenuAnchor(null)}
            >
                {onAddMachine && (
                    <MenuItem onClick={() => { onAddMachine(); setAddMenuAnchor(null); }}>
                        Machine
                    </MenuItem>
                )}
                {onAddInserter && (
                    <MenuItem onClick={() => { onAddInserter(); setAddMenuAnchor(null); }}>
                        Inserter
                    </MenuItem>
                )}
                {onAddBelt && (
                    <MenuItem onClick={() => { onAddBelt(); setAddMenuAnchor(null); }}>
                        Belt
                    </MenuItem>
                )}
                {onAddChest && (
                    <MenuItem onClick={() => { onAddChest(); setAddMenuAnchor(null); }}>
                        Chest
                    </MenuItem>
                )}
                {onAddDrill && (
                    <MenuItem onClick={() => { onAddDrill(); setAddMenuAnchor(null); }}>
                        Mining Drill
                    </MenuItem>
                )}
            </Menu>
        </ReactFlow>
    );
}

function ConfigFlowDiagramComponent({ selection, onSelectionChange, onRequestFullscreen, height = 520, read_only = false, kept_view = null, onLeave }: ConfigFlowDiagramProps) {
    const tokens = themeTokens(useTheme());
    const editing = useEntityEditDialog(onSelectionChange);
    const { config, engine_config, drill_configs, output_transfers, getRecipeInfo, diagram_detailed } = useConfigurationState();
    const { setDiagramDetailed, updateInserter, addMachine, addInserter, addBelt, addChest, addDrill } = useConfigurationActions();
    const crafting_machines = useCraftingMachines();
    const row_fuels = useMachineRowFuels(engine_config, config.machines.some(machine => hasAutomaticFuel(machine, crafting_machines)));

    return (
        <>
            {selection && !read_only && <Typography variant="body2" sx={{ mb: 0.5 }}>Selected: {entityLabelIn(config.chests, selection.kind, selection.id)}. {OPEN_TO_EDIT}</Typography>}
            <Box
                sx={{
                    height,
                    bgcolor: tokens.surface.inset,
                    '--xy-background-color': tokens.surface.inset,
                    '--xy-edge-stroke': tokens.control.border,
                    '--xy-node-color': tokens.text.primary,
                    '--xy-handle-background-color': tokens.control.border,
                    '--xy-handle-border-color': tokens.surface.inset,
                    borderRadius: 1,
                    overflow: 'hidden',
                    border: '1px solid',
                    borderColor: 'divider',
                    '& .flow-node-title': { lineHeight: '20px' },
                    '& .flow-compact .flow-node-title': { fontSize: '1.1rem', whiteSpace: 'nowrap' },
                    '& .flow-compact .flow-node-detail': { visibility: 'hidden' },
                    '& .flow-compact .react-flow__node.selected .flow-node-detail, & .flow-compact .react-flow__node:focus-visible .flow-node-detail': { visibility: 'visible' },
                    '& .react-flow__controls': {
                        background: tokens.surface.panel,
                        border: `1px solid ${tokens.control.border}`,
                        borderRadius: 1,
                        overflow: 'hidden',
                    },
                    '& .react-flow__controls-button': {
                        background: tokens.surface.panel,
                        borderBottom: `1px solid ${tokens.control.border}`,
                        color: tokens.text.primary,
                        '&:hover': { background: tokens.hover.panel },
                        '& svg': { fill: tokens.text.primary },
                    },
                    '& .react-flow__controls-button:last-child': {
                        borderBottom: 'none',
                    },
                    [`& .react-flow__node.selected > .${FLOW_NODE_BOX_CLASS}`]: { outline: `2px solid ${tokens.role.orange.main}`, outlineOffset: 3 },
                    // React Flow removes the wrapper's focus outline; restore the resolved mode's focus token.
                    [`& .react-flow__node:focus-visible > .${FLOW_NODE_BOX_CLASS}`]: {
                        outline: `2px solid ${tokens.control.focus}`,
                        outlineOffset: 2,
                    },
                    // the other half of a belt or chest drawn twice, while one half is hovered or focused: dashed grey,
                    // distinguished from the solid focus and selection outlines
                    [`& .react-flow__node.${TWIN_CLASS}:not(:focus-visible) > .${FLOW_NODE_BOX_CLASS}`]: {
                        outline: `2px dashed ${tokens.text.secondary}`,
                        outlineOffset: 2,
                    },
                }}
            >
                <ReactFlowProvider>
                    <FlowContent
                        selection={selection}
                        detailed_mode={diagram_detailed}
                        onDetailedModeChange={setDiagramDetailed}
                        machines={config.machines}
                        inserters={config.inserters}
                        belts={config.belts}
                        chests={config.chests}
                        drills={drill_configs}
                        output_transfers={output_transfers}
                        getRecipeInfo={getRecipeInfo}
                        row_fuels={row_fuels?.fuels}
                        read_only={read_only}
                        kept_view={kept_view}
                        onLeave={onLeave}
                        onNodeSelect={read_only ? (kind, id) => onSelectionChange({ kind, id }) : editing.open}
                        {...(!read_only && { onUpdateInserter: updateInserter, onAddMachine: addMachine, onAddInserter: addInserter, onAddBelt: addBelt, onAddChest: addChest, onAddDrill: addDrill })}
                        onRequestFullscreen={onRequestFullscreen}
                    />
                </ReactFlowProvider>
            </Box>

            {editing.dialog}
        </>
    );
}

export const ConfigFlowDiagram = memo(ConfigFlowDiagramComponent);
