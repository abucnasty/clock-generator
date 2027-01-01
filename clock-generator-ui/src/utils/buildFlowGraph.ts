import { loopMembership, compareItems, isItemRef, itemLabel as defaultItemLabel, ItemSet, sameItem, type ItemRef, entityLabel } from "clock-generator/light";
import { effectiveInserterStackSize } from './inserterMetadata';
import dagre from '@dagrejs/dagre';
import { MarkerType, type Node, type Edge } from '@xyflow/react';
import {
    containerItems,
    isBufferChest,
    isInfinityChest,
    beltBufferItemOf,
    type MachineFormData,
    type BeltFormData,
    type ChestFormData,
    type InserterFormData,
    type DrillFormData,
} from '@/utils/configForm/formData';
import type { CraftingMachineData, RecipeLookup } from '../worker/types';
import type { OutputTransferSummary } from 'clock-generator/browser';
import { describeEnableRule } from './enableRuleLabel';
import { chestLabel, entityLabelIn, nameInSentence } from './entityLabel';
import { drillItemsInto, inferInserterItems, machineItemsInto } from './inferInserterItems';
import { usesBlacklist } from './inserterFilters';
import { assignFlowPorts, type FlowMeasurements } from './flowRouting';
import { machineDetailLayout, outputLabelLayout, type FlowOutputItem } from './flowLabelLayout';

// The sizes the nodes are drawn at (the components use the widths) and the layout places them by: the layout's must be
// at least what is drawn, or nodes overlap. Heights measured in the browser with 12px text (item 2.11): a belt, chest or
// machine 50, a machine with its facts 112 to 128 (two inputs; each more adds about 17), an inserter 64, 90 with a
// one-line chip.
export const ENTITY_NODE_WIDTH = 200;
const ENTITY_NODE_HEIGHT = 56;
/** An inserter without an enable chip; one with a chip is wider, so that a 32-character chip takes at most two lines */
export const INSERTER_NODE_WIDTH = 140;
export const INSERTER_NODE_CHIP_WIDTH = 180;
const INSERTER_NODE_HEIGHT = 70;
/** Added to an inserter's height by its enable chip, which may wrap onto two lines */
const INSERTER_CHIP_HEIGHT = 44;
export const DRILL_NODE_WIDTH = 160;
const DRILL_NODE_HEIGHT = 56;

// The arrow fills only part of its marker box: 24 draws it about 6 by 10 px. In px, not stroke widths, so a highlighted
// (thicker) edge keeps the same arrow.
const ARROW = { type: MarkerType.ArrowClosed, width: 24, height: 24, markerUnits: 'userSpaceOnUse' } as const;

export type MachineNodeParams = {
    recipe: MachineFormData['recipe'];
    productivity: number;
    crafting_speed: number;
    prototype?: string;
} & Pick<MachineFormData, 'quality' | 'fuel' | 'energy_consumption_bonus'>;

export type EntityNodeData = {
    entity_type: 'machine' | 'belt' | 'chest';
    entity_id: number;
    label: string;
    icon_name: string;
    sublabel?: string;
    filter_icons?: ItemRef[];
    machine_params?: MachineNodeParams;
    detailed?: boolean;
    node_width?: number;
    /** The machine is in a loop with the machine above or below it: the inserters between them connect to its top and bottom */
    vertical_handles?: boolean;
    /**
     * A belt or chest that feeds the machines and also takes their output is drawn twice: `in` on the left, the side
     * that feeds, and `out` on the right, the side that receives. Both stand for the same entity.
     */
    half?: 'in' | 'out';
    /** For a half, the title of its label: why the entity is drawn twice */
    half_title?: string;
};

export type InserterNodeData = {
    inserter_id: number;
    /** The row's kind and quality, each omitted when the row leaves it out */
    prototype?: string;
    quality?: string;
    stack_size: number;
    filter_icons?: ItemRef[];
    /** The List row's chip text for a rule other than Auto ("Enable: Clocked 0–7 of 192") */
    enable_chip?: string;
    /** The whole rule, for the chip's title */
    enable_summary?: string;
    /** An inserter between two machines of a loop, drawn between them: it carries items down or up */
    vertical?: 'down' | 'up';
};

/** Room left between two machines of a loop for the inserters that go between them */
const LOOP_GAP = 60;

/**
 * Inserters between machines that feed each other in a loop, like two biochambers that give each other the item
 * their recipe starts from. A layered layout cannot place a loop: it puts the two machines in different columns and
 * the inserters far from both. These inserters are left out of it and drawn between their machines.
 */
function loopInserterIds(inserters: InserterFormData[]): Set<number> {
    const between_machines = inserters.filter(it => it.source.type === 'machine' && it.sink.type === 'machine');
    const loop = loopMembership(between_machines.map(it => ({ from: String(it.source.id), to: String(it.sink.id) })));
    // A one-way connection between two loops belongs to neither.
    return new Set(between_machines.filter(({ source, sink }) =>
        loop.has(String(source.id)) && loop.get(String(source.id)) === loop.get(String(sink.id))).map(it => it.id));
}

export type DrillNodeData = {
    drill_id: number;
    drill_type: string;
    mined_item: ItemRef | null;
};

type FlowEdge = Edge<{ output_items?: FlowOutputItem[]; [key: string]: unknown }>;

/** The entity of the config a node of the flow graph stands for */
export type FlowNodeEntity = { type: 'machine' | 'belt' | 'chest' | 'inserter' | 'drill'; id: number };

type EntityEnd = Pick<InserterFormData['source'], 'type' | 'id'>;

/** The id of the node of an entity; read the entity back from the node with `flowNodeEntity`, not from this */
function flowNodeId(type: FlowNodeEntity['type'], id: number, half?: 'in' | 'out'): string {
    return half ? `${type}-${id}-${half}` : `${type}-${id}`;
}

export function flowNodeEntity(node: Node): FlowNodeEntity {
    const data = node.data as EntityNodeData | InserterNodeData | DrillNodeData;
    if ('entity_type' in data) return { type: data.entity_type, id: data.entity_id };
    if ('drill_id' in data) return { type: 'drill', id: data.drill_id };
    return { type: 'inserter', id: data.inserter_id };
}

/**
 * The belts and chests on a loop through the inserters (not counting the inserters of a machine loop), by node id: a
 * belt that feeds a machine and takes its output. A layered layout breaks such a loop by turning an inserter around, so
 * these are drawn as two nodes, one on each side. The loop may close with a machine that places its results itself into
 * the chest, and the inserters that take them back.
 */
function splitEntityIds(inserters: InserterFormData[], loop_ids: Set<number>, machines: MachineFormData[]): Set<string> {
    const node = (end: EntityEnd) => flowNodeId(end.type, end.id);
    const arcs = inserters.filter(it => !loop_ids.has(it.id)).map(it => ({ from: node(it.source), to: node(it.sink) }));
    // A machine can put results directly into its container.
    for (const machine of machines) {
        if (machine.result_target) arcs.push({ from: flowNodeId('machine', machine.id), to: node(machine.result_target) });
    }
    const loop = loopMembership(arcs);
    const ends = inserters.flatMap(it => [it.source, it.sink]).filter(end => end.type === 'belt' || end.type === 'chest');
    return new Set(ends.map(node).filter(id => loop.has(id)));
}

/** Every edge has an arrowhead, so the flow reads source, inserter, destination */
function arrowEdge(source: string, target: string, handles?: { sourceHandle: string; targetHandle: string }): Edge {
    return {
        id: `edge-${source}-to-${target}`,
        source,
        target,
        type: 'smoothstep',
        markerEnd: { ...ARROW },
        ...handles,
    };
}

const HALF_SUFFIX: Record<'in' | 'out', string> = { in: ' (in)', out: ' (out)' };
/** What each half is, for its screen-reader name and its label's title */
const HALF_ROLE: Record<'in' | 'out', string> = { in: 'the side inserters take from', out: 'the side inserters put items onto' };
const halfTitle = (label: string, half: 'in' | 'out') =>
    `${label} is drawn twice: inserters ${half === 'in' ? 'take from this side' : 'put items onto this side'}`;

/**
 * "Belt 1 (in), the side inserters take from, carries iron-plate": what a screen reader says for a node. The "Press Enter
 * to edit it" that follows is the diagram's node description, said once for every node.
 */
function nodeAriaLabel(...parts: (string | undefined)[]): string {
    return parts.filter(Boolean).join(', ');
}

function listText(items: ItemRef[] | undefined, label: (item: ItemRef) => string): string | undefined {
    return items && items.length > 0 ? items.map(label).join(' and ') : undefined;
}

/** The game names the screen-reader labels say; the ids when no names are known */
interface FlowLabels {
    itemLabel: (item: ItemRef | string) => string;
    recipeLabel: (recipe: NonNullable<MachineFormData['recipe']>) => string;
}

const ID_LABELS: FlowLabels = { itemLabel: item => isItemRef(item) ? defaultItemLabel(item) : item, recipeLabel: defaultItemLabel };

export function buildFlowGraph(
    machines: MachineFormData[],
    inserters: InserterFormData[],
    belts: BeltFormData[],
    chests: ChestFormData[],
    drills?: DrillFormData[],
    getRecipeInfo?: RecipeLookup,
    detail_mode?: boolean,
    { itemLabel, recipeLabel }: FlowLabels = ID_LABELS,
    node_height = 0,
    output_transfers?: readonly OutputTransferSummary[] | null,
    measurements: FlowMeasurements = {},
    crafting_machines?: CraftingMachineData,
    /** The engine's automatic fuels by machine; without them the inserters' own estimate stands in */
    row_fuels: Partial<Record<number, ItemRef>> = {},
): { nodes: Node[], edges: FlowEdge[] } {
    // an item in the spoken sentences of a node, as a sentence writes its game name
    const inSentence = (item: ItemRef) => nameInSentence(itemLabel(item));
    const g = new dagre.graphlib.Graph();
    g.setDefaultEdgeLabel(() => ({}));
    // Leave a corridor between columns for separate routes and replay quantities.
    const layout_options = { rankdir: 'LR', nodesep: 40, ranksep: 112, ranker: 'longest-path' };

    const nodes: Node[] = [];
    const edges: FlowEdge[] = [];
    /** The size each node is drawn at, which places it at the centre dagre gives it */
    const drawn = new Map<string, { w: number; h: number }>();
    const loop_ids = loopInserterIds(inserters);
    const loop_inserters = inserters.filter(it => loop_ids.has(it.id));
    const transfer_by_source = new Map((output_transfers ?? []).map(summary => [`${summary.source.type}:${summary.source.id}`, summary]));
    const loop_machine_ids = new Set(loop_inserters.flatMap(it => [it.source.id, it.sink.id]));
    const split_ids = splitEntityIds(inserters, loop_ids, machines);

    // Only for what the inserters bring: a node keeps the fuel that its machine names.
    const fuelled_machines = machines.map(machine => ({ ...machine, fuel: machine.fuel ?? row_fuels[machine.id] }));

    /** The node an inserter takes from (the `in` half of a split entity) or gives to (the `out` half) */
    const endNodeId = (end: EntityEnd, half: 'in' | 'out') => {
        const id = flowNodeId(end.type, end.id);
        return split_ids.has(id) ? flowNodeId(end.type, end.id, half) : id;
    };

    /** A belt or a chest: one node, or two when it is on a loop */
    const pushEntityNode = (data: EntityNodeData, contents: string | undefined) => {
        const base_label = data.label;
        const id = flowNodeId(data.entity_type, data.entity_id);
        const halves: ('in' | 'out' | undefined)[] = split_ids.has(id) ? ['in', 'out'] : [undefined];
        for (const half of halves) {
            const node_id = flowNodeId(data.entity_type, data.entity_id, half);
            const label = half ? `${data.label}${HALF_SUFFIX[half]}` : data.label;
            const height = Math.max(node_height, data.sublabel ? 76 : ENTITY_NODE_HEIGHT, measurements[node_id]?.height ?? 0);
            g.setNode(node_id, { width: ENTITY_NODE_WIDTH, height });
            drawn.set(node_id, { w: ENTITY_NODE_WIDTH, h: height });
            nodes.push({
                id: node_id,
                type: 'entityNode',
                position: { x: 0, y: 0 },
                ariaLabel: nodeAriaLabel(label, half && HALF_ROLE[half], contents),
                data: { ...data, label, ...(half && { half, half_title: halfTitle(base_label, half) }) } satisfies EntityNodeData,
            });
        }
    };

    // --- Entity nodes ---
    machines.forEach(machine => {
        const id = flowNodeId('machine', machine.id);
        const recipe = machine.recipe ? getRecipeInfo?.(machine.recipe) : null;
        const output_names = transfer_by_source.get(`machine:${machine.id}`)?.results.map(result => result.item_name) ?? recipe?.results ?? [];
        const details = machineDetailLayout(output_names.map(item => itemLabel(item.name)), recipe?.ingredients.length ?? 5);
        const machine_width = detail_mode ? details.width : ENTITY_NODE_WIDTH;
        const machine_height = Math.max(node_height, detail_mode ? details.height : ENTITY_NODE_HEIGHT, measurements[id]?.height ?? 0);
        const in_loop = loop_machine_ids.has(machine.id);
        g.setNode(id, { width: machine_width, height: machine_height });
        drawn.set(id, { w: machine_width, h: machine_height });
        const label = entityLabel('machine', machine.id);
        nodes.push({
            id,
            type: 'entityNode',
            position: { x: 0, y: 0 },
            ariaLabel: nodeAriaLabel(label, machine.recipe ? `makes ${nameInSentence(recipeLabel(machine.recipe))}` : 'no recipe',
                machine.result_target && machine.result_target.id !== 0 ? `puts its results into ${entityLabelIn(chests, machine.result_target.type, machine.result_target.id)}` : undefined),
            data: {
                entity_type: 'machine',
                entity_id: machine.id,
                label,
                icon_name: machine.recipe?.name ?? 'assembling-machine-3',
                sublabel: machine.recipe ? recipeLabel(machine.recipe) : undefined,
                machine_params: {
                    recipe: machine.recipe,
                    productivity: machine.productivity,
                    crafting_speed: machine.crafting_speed,
                    prototype: machine.prototype,
                    quality: machine.quality,
                    energy_consumption_bonus: machine.energy_consumption_bonus,
                    fuel: machine.fuel,
                },
                detailed: detail_mode,
                node_width: machine_width,
                vertical_handles: in_loop,
            } satisfies EntityNodeData,
        });
    });

    belts.forEach(belt => {
        const filter_icons = belt.lanes.map(l => l.ingredient).filter(isItemRef);
        pushEntityNode({
            entity_type: 'belt',
            entity_id: belt.id,
            label: entityLabel('belt', belt.id),
            icon_name: belt.type,
            filter_icons: filter_icons.length > 0 ? filter_icons : undefined,
        }, filter_icons.length > 0 ? `carries ${listText(filter_icons, inSentence)}` : undefined);
    });

    chests.forEach(chest => {
        let icon_name: string;
        let filter_icons: ItemRef[] | undefined;
        // a row of 0 names an item that the chest removes: it is a row of the filter, but no icon and no "holds"
        let has_rows = false;
        if (isBufferChest(chest)) {
            icon_name = chest.prototype ?? 'steel-chest';
            filter_icons = chest.item_filter ? [chest.item_filter] : undefined;
        } else if (isInfinityChest(chest)) {
            icon_name = 'infinity-chest';
            // an empty one that a belt pickup fills holds the belt's one item
            const held = beltBufferItemOf(chest, { inserters, belts });
            has_rows = held !== null || chest.item_filter.some(filter => isItemRef(filter.item_name));
            const items = held ? [held] : chest.item_filter.filter(filter => filter.request_count > 0).map(f => f.item_name).filter(isItemRef);
            filter_icons = items.length > 0 ? items : undefined;
        } else {
            icon_name = chest.type;
            const items = [...new ItemSet([...containerItems(chest), ...drillItemsInto(chest.id, drills), ...machineItemsInto(chest.id, machines, getRecipeInfo)])];
            filter_icons = items.length > 0 ? items : undefined;
        }
        pushEntityNode({
            entity_type: 'chest',
            entity_id: chest.id,
            label: chestLabel(chest),
            icon_name,
            filter_icons,
            ...(isInfinityChest(chest) && chest.remove_unfiltered_items && { sublabel: has_rows ? 'Removes unfiltered items' : 'Removes all incoming items' }),
        }, isInfinityChest(chest) && chest.remove_unfiltered_items ? 'removes unfiltered incoming items' : filter_icons ? `holds ${listText(filter_icons, inSentence)}` : undefined);
    });

    // --- Inserter nodes + edges ---
    inserters.forEach(inserter => {
        const inserter_node_id = flowNodeId('inserter', inserter.id);
        const source_node_id = endNodeId(inserter.source, 'in');
        const sink_node_id = endNodeId(inserter.sink, 'out');
        const in_loop = loop_ids.has(inserter.id);
        // Machine output-route labels come from the engine's shared facts, not a second UI acceptance calculation.
        // Other sources retain the existing graph inference because they are outside this output-transfer slice.
        const machine_output = inserter.source.type === 'machine' ? transfer_by_source.get(`machine:${inserter.source.id}`) : undefined;
        const inferredFromRoute = () => inferInserterItems(inserter, fuelled_machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills);
        const filters = inserter.filters ?? [];
        const inferred = machine_output
            ? machine_output.results.filter(result => result.inserters.some(route => route.inserter_id === inserter.id)).map(result => result.item_name)
            : inserter.source.type === 'machine'
                ? []
                : usesBlacklist(inserter)
                    ? inserter.source.type === 'belt'
                        ? [...new ItemSet(inferredFromRoute().filter(item => !filters.some(entry => sameItem(entry, item))))]
                        : []
                    : filters.length > 0 ? filters : inferredFromRoute();
        // the fuel keeps a place among the three items that fit
        const fuel = inserter.sink.type === 'machine' ? fuelled_machines.find(machine => machine.id === inserter.sink.id)?.fuel : undefined;
        const fuel_index = inferred.findIndex(item => sameItem(item, fuel));
        const fitting = fuel_index > 2 ? [...inferred.slice(0, 2), inferred[fuel_index]] : inferred.slice(0, 3);
        const filter_icons = inferred.length > 0 ? (machine_output ? inferred : fitting) : undefined;
        const rule = describeEnableRule(inserter.overrides?.enable_control);
        const height = Math.max(node_height, INSERTER_NODE_HEIGHT + (rule.quiet ? 0 : INSERTER_CHIP_HEIGHT), measurements[inserter_node_id]?.height ?? 0);
        const width = rule.quiet ? INSERTER_NODE_WIDTH : INSERTER_NODE_CHIP_WIDTH;
        if (!in_loop) {
            g.setNode(inserter_node_id, { width, height });
        }
        drawn.set(inserter_node_id, { w: width, h: height });
        const label = entityLabel('inserter', inserter.id);
        const items = listText(filter_icons, inSentence);
        const route = `from ${entityLabelIn(chests, inserter.source.type, inserter.source.id)} to ${entityLabelIn(chests, inserter.sink.type, inserter.sink.id)}`;
        nodes.push({
            id: inserter_node_id,
            type: 'inserterNode',
            position: { x: 0, y: 0 },
            ariaLabel: nodeAriaLabel(label, `${items ? `takes ${items} ` : ''}${route}`, rule.quiet ? undefined : `Enable: ${rule.summary}`),
            data: {
                inserter_id: inserter.id,
                prototype: inserter.prototype,
                quality: inserter.quality,
                stack_size: effectiveInserterStackSize(inserter),
                filter_icons,
                ...(!rule.quiet && { enable_chip: rule.chip, enable_summary: rule.summary }),
            } satisfies InserterNodeData,
        });

        if (in_loop) {
            // connected once its machines have a place
            return;
        }

        if (g.hasNode(source_node_id)) {
            g.setEdge(source_node_id, inserter_node_id);
            edges.push(arrowEdge(source_node_id, inserter_node_id));
        }

        if (g.hasNode(sink_node_id)) {
            g.setEdge(inserter_node_id, sink_node_id);
            edges.push(arrowEdge(inserter_node_id, sink_node_id));
        }
    });

    // --- Drill nodes + edges ---
    (drills ?? []).forEach(drill => {
        const drill_node_id = flowNodeId('drill', drill.id);
        // The receiving half when the target is split in the diagram.
        const target_node_id = endNodeId(drill.target, 'out');
        const height = Math.max(node_height, DRILL_NODE_HEIGHT, measurements[drill_node_id]?.height ?? 0);
        g.setNode(drill_node_id, { width: DRILL_NODE_WIDTH, height });
        drawn.set(drill_node_id, { w: DRILL_NODE_WIDTH, h: height });
        nodes.push({
            id: drill_node_id,
            type: 'drillNode',
            position: { x: 0, y: 0 },
            ariaLabel: nodeAriaLabel(entityLabel('drill', drill.id), drill.mined_item_name ? `mines ${nameInSentence(itemLabel(drill.mined_item_name))}` : 'no resource'),
            data: {
                drill_id: drill.id,
                drill_type: drill.type,
                mined_item: drill.mined_item_name,
            } satisfies DrillNodeData,
        });

        if (g.hasNode(target_node_id)) {
            g.setEdge(drill_node_id, target_node_id);
            const transfer = transfer_by_source.get(`drill:${drill.id}`);
            const edge = arrowEdge(drill_node_id, target_node_id);
            const result = transfer?.results[0];
            if (result?.direct === 'accepted') {
                const item = result.item_name;
                edges.push({ ...edge, id: `output-transfer-drill-${drill.id}-${drill.target.type}-${drill.target.id}`, type: 'transfer',
                    data: { output_items: [{ name: item, label: itemLabel(item.name) }], description: `Drop: ${itemLabel(item)}` } });
            } else {
                const label_text = transfer?.status === 'known' && result?.direct === 'rejected' ? 'No direct transfer' : 'Output routes unavailable';
                edges.push({ ...edge, id: `output-transfer-drill-${label_text === 'No direct transfer' ? 'none' : 'unknown'}-${drill.id}-${drill.target.type}-${drill.target.id}`, type: 'transfer',
                    markerEnd: undefined, style: { stroke: 'var(--xy-edge-stroke)', strokeDasharray: '5 4' }, data: { label_text, description: label_text } });
            }
        }
    });

    // --- Result-placement edges from the engine-derived per-item transfer summary ---
    machines.forEach(machine => {
        if (machine.result_target === undefined) return;
        const machine_node_id = flowNodeId('machine', machine.id);
        const target_node_id = endNodeId(machine.result_target, 'out');
        if (g.hasNode(target_node_id)) {
            g.setEdge(machine_node_id, target_node_id);
            const transfer = transfer_by_source.get(`machine:${machine.id}`);
            const direct_items = transfer?.results.filter(result => result.direct === 'accepted').map(result => result.item_name) ?? [];
            const edge = arrowEdge(machine_node_id, target_node_id);
            if (!transfer) {
                edges.push({ ...edge, id: `output-transfer-unknown-${machine.id}-${machine.result_target.type}-${machine.result_target.id}`, type: 'transfer',
                    markerEnd: undefined, style: { stroke: 'var(--xy-edge-stroke)', strokeDasharray: '5 4' }, data: { label_text: 'Output routes unavailable', description: 'Output routes unavailable' } });
            } else if (direct_items.length > 0) {
                const items = [...new ItemSet(direct_items)].sort(compareItems);
                edges.push({ ...edge, id: `output-transfer-machine-${machine.id}-${machine.result_target.type}-${machine.result_target.id}`, type: 'transfer',
                    data: { output_items: items.map(name => ({ name, label: itemLabel(name.name) })), description: `Direct: ${items.map(itemLabel).join(', ')}` } });
            } else if (transfer.mechanism === 'result-placement') {
                const established_zero = transfer.status === 'known' && transfer.results.length > 0
                    && transfer.results.every(result => result.direct === 'rejected');
                const label_text = established_zero ? 'No direct transfer' : 'Output routes unavailable';
                edges.push({ ...edge, id: `output-transfer-none-${machine.id}-${machine.result_target.type}-${machine.result_target.id}`, type: 'transfer',
                    markerEnd: undefined, style: { stroke: 'var(--xy-edge-stroke)', strokeDasharray: '5 4' }, data: { label_text, description: label_text } });
            }
        }
    });

    // Reserve each machine loop as a single block before the outer layout. Placing its inserters
    // afterwards used to put them on unrelated belts, machines, or other loop rows.
    const groups: Set<number>[] = [];
    for (const inserter of loop_inserters) {
        if (!g.hasNode(flowNodeId('machine', inserter.source.id)) || !g.hasNode(flowNodeId('machine', inserter.sink.id))) continue;
        const touching = groups.filter(group => group.has(inserter.source.id) || group.has(inserter.sink.id));
        const merged = new Set([inserter.source.id, inserter.sink.id, ...touching.flatMap(group => [...group])]);
        touching.forEach(group => groups.splice(groups.indexOf(group), 1));
        groups.push(merged);
    }
    const layout = new dagre.graphlib.Graph();
    layout.setDefaultEdgeLabel(() => ({}));
    layout.setGraph(layout_options);
    const block_of = new Map<string, string>();
    const local = new Map<string, { x: number; y: number }>();
    const vertical = new Map<string, 'up' | 'down'>();
    for (const group of groups) {
        const ids = [...group].sort((a, b) => a - b);
        const block = `loop-${ids.join('-')}`;
        const rows = ids.map((_, index) => loop_inserters.filter(inserter =>
            group.has(inserter.source.id) && group.has(inserter.sink.id) &&
            Math.min(ids.indexOf(inserter.source.id), ids.indexOf(inserter.sink.id)) === index)
            .sort((a, b) => Number(ids.indexOf(a.source.id) > ids.indexOf(a.sink.id)) - Number(ids.indexOf(b.source.id) > ids.indexOf(b.sink.id)) || a.id - b.id));
        const rowWidth = (row: InserterFormData[]) => row.reduce((sum, it) => sum + drawn.get(flowNodeId('inserter', it.id))!.w, 0) + Math.max(0, row.length - 1) * 24;
        const width = Math.max(...ids.map(id => drawn.get(flowNodeId('machine', id))!.w), ...rows.map(rowWidth)) + 48;
        let y = 24;
        ids.forEach((id, index) => {
            const machine_id = flowNodeId('machine', id);
            block_of.set(machine_id, block);
            const size = drawn.get(machine_id)!;
            local.set(machine_id, { x: (width - size.w) / 2, y });
            y += size.h;
            const row = rows[index];
            if (row.length) {
                y += LOOP_GAP / 2;
                let x = (width - rowWidth(row)) / 2;
                for (const inserter of row) {
                    const node_id = flowNodeId('inserter', inserter.id);
                    const size = drawn.get(node_id)!;
                    block_of.set(node_id, block);
                    local.set(node_id, { x, y });
                    vertical.set(node_id, ids.indexOf(inserter.source.id) <= ids.indexOf(inserter.sink.id) ? 'down' : 'up');
                    x += size.w + 24;
                }
                y += Math.max(...row.map(it => drawn.get(flowNodeId('inserter', it.id))!.h)) + LOOP_GAP / 2;
            } else if (index < ids.length - 1) y += LOOP_GAP;
        });
        layout.setNode(block, { width, height: y + 24 });
    }
    for (const id of g.nodes()) if (!block_of.has(id)) layout.setNode(id, g.node(id));
    for (const edge of g.edges()) {
        const source = block_of.get(edge.v) ?? edge.v, target = block_of.get(edge.w) ?? edge.w;
        if (source !== target) {
            const output_items = edges.find(candidate => candidate.source === edge.v && candidate.target === edge.w)?.data?.output_items;
            const card = output_items?.length ? outputLabelLayout(output_items) : null;
            // Only a named result card needs this extra corridor; ordinary gaps stay unchanged.
            layout.setEdge(source, target, card ? { width: card.width + 24, height: card.height + 24, labelpos: 'c' } : {});
        }
    }
    dagre.layout(layout);
    const positioned_nodes = nodes.flatMap(node => {
        const block = block_of.get(node.id);
        const position = layout.node(block ?? node.id);
        if (!position) return [];
        const size = drawn.get(node.id)!;
        const offset = block ? local.get(node.id)! : { x: 0, y: 0 };
        return [{ ...node, initialWidth: size.w, initialHeight: size.h,
            ...(vertical.has(node.id) && { data: { ...node.data, vertical: vertical.get(node.id) } }),
            position: { x: position.x - (block ? position.width : size.w) / 2 + offset.x,
                y: position.y - (block ? position.height : size.h) / 2 + offset.y } }];
    });
    for (const inserter of loop_inserters) {
        const node_id = flowNodeId('inserter', inserter.id);
        if (!vertical.has(node_id)) continue;
        const down = vertical.get(node_id) === 'down';
        edges.push(arrowEdge(flowNodeId('machine', inserter.source.id), node_id, { sourceHandle: down ? 'bottom-out' : 'top-out', targetHandle: 'in' }));
        edges.push(arrowEdge(node_id, flowNodeId('machine', inserter.sink.id), { sourceHandle: 'out', targetHandle: down ? 'top-in' : 'bottom-in' }));
    }

    // Tab goes through the nodes in the order they are drawn: the flow, left to right, then top to bottom
    positioned_nodes.sort((a, b) => Math.round(a.position.x) - Math.round(b.position.x) || a.position.y - b.position.y);

    return assignFlowPorts(positioned_nodes, edges);
}
