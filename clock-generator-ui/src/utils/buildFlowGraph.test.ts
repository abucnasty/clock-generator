import { describe, expect, it, vi } from 'vitest';
import { MarkerType, Position, type Node } from '@xyflow/react';
import type { OutputTransferResult as Result, OutputTransferSummary as Summary, OutputTransferSummary } from 'clock-generator/browser';
import { belt as beltRow, build, drill as drillRow, infinityChest, machine as machineRow } from '../test/fixtures';
import { type ConfigFormData, type DrillFormData, type EnableControlOverride, type InserterFormData, type MachineFormData, createDefaultConfig } from './configForm/formData';
import { buildFlowGraph, flowNodeEntity, type InserterNodeData } from './buildFlowGraph';
import { flowNodeRect, routeFlowEdges, type FlowPort } from './flowRouting';
import { describeEnableRule } from './enableRuleLabel';
import { ChestType, itemRef as fixtureItem, type ItemRef } from 'clock-generator/light';
import * as edits from './configForm/edits';
import { tokensFor } from '../theme/tokens';
import { decorateFlowEdge } from './decorateFlowEdge';
import { flowFocus } from './flowFocus';
import type { RecipeLookup } from '../worker/types';

type End = InserterFormData['source'];

const belt = (id: number) => ({ type: 'belt' as const, id });
const chest = (id: number) => ({ type: 'chest' as const, id });
const machine = (id: number) => ({ type: 'machine' as const, id });

const inserter = (id: number, source: End, sink: End, overrides?: InserterFormData['overrides']): InserterFormData =>
    ({ id, _uuid: `inserter-${id}`, source, sink, stack_size: 16, ...(overrides && { overrides }) });

const ids = (count = 0) => Array.from({ length: count }, (_, i) => i + 1);

/**
 * A build with this many machines and drills (into these targets) as the form adds them, with no recipe or resource chosen yet,
 * belts (two lanes), infinity chests (that keep what they are given) and these inserters
 */
function form(counts: { machines: number; belts?: number; chests?: number; drills?: DrillFormData['target'][] }, inserters: InserterFormData[]): ConfigFormData {
    return build({
        machines: ids(counts.machines).map(id => machineRow(id, { recipe: null })),
        belts: ids(counts.belts).map(id => beltRow(id, { lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4 }] })),
        chests: ids(counts.chests).map(id => infinityChest(id, { remove_unfiltered_items: false })),
        drills: { configs: (counts.drills ?? []).map((target, i) => drillRow(i + 1, { mined_item_name: null, target })) },
        inserters,
    });
}

// a recycler whose car is emptied back into it by an inserter: the car both feeds the machine and takes its results
const recycler = (result_target: MachineFormData['result_target'], inserters = [inserter(1, chest(1), machine(1))]) =>
    ({ ...form({ machines: 1, chests: 2 }, inserters), machines: [machineRow(1, { prototype: 'recycler', result_target })] });

interface Drawing { detail?: boolean; labels?: Parameters<typeof buildFlowGraph>[7]; node_height?: number; transfers?: Summary[] }

/** The graph of a build, in detail unless told otherwise */
function graph(config: ConfigFormData, { detail = true, labels, node_height, transfers }: Drawing = {}) {
    return buildFlowGraph(config.machines, config.inserters, config.belts, config.chests, config.drills?.configs ?? [], undefined, detail, labels, node_height, transfers);
}

const x = (nodes: Node[], id: string) => {
    const node = nodes.find(it => it.id === id);
    if (!node) throw new Error(`no node ${id} in ${nodes.map(it => it.id).join(', ')}`);
    return node.position.x;
};

const pairs = <T>(items: T[]) => items.flatMap((a, i) => items.slice(i + 1).map(b => [a, b] as const));

const result = (item_name: string, direct: Result['direct'], coverage: Result['coverage'], inserters: Result['inserters'] = []): Result =>
    ({ item_name: fixtureItem(item_name), direct, inserters, coverage });
/** What the engine says of the recycler's results, placed into chest 2 */
const placed = (status: Summary['status'], results: Result[]): Summary =>
    ({ source: machine(1), physical_target: chest(2), mechanism: 'result-placement', status, results });
/** What the engine says of drill 1's iron ore, dropped into chest 1 */
const dropped = (status: Summary['status'], direct: Result['direct'], coverage: Result['coverage']): Summary =>
    ({ source: { type: 'drill', id: 1 }, physical_target: chest(1), mechanism: 'mining-drop', status, results: [result('iron-ore', direct, coverage)] });
/** Drill 1 mining iron ore into chest 1 */
const drillIntoChest = () => ({ ...form({ machines: 1, chests: 1 }, []), drills: { configs: [drillRow(1, { target: chest(1) })] } });

const FIXTURES: Record<string, () => ConfigFormData> = {
    // three-inserter logistic science example layout
    'belt in and out': () => form({ machines: 1, belts: 1 }, [
        inserter(1, belt(1), machine(1)), inserter(2, belt(1), machine(1)), inserter(3, machine(1), belt(1)),
    ]),
    'chest in and out': () => form({ machines: 1, chests: 1 }, [inserter(1, chest(1), machine(1)), inserter(2, machine(1), chest(1))]),
    'a chain machine to belt to machine': () => form({ machines: 2, belts: 2 }, [
        inserter(1, belt(1), machine(1)), inserter(2, machine(1), belt(2)), inserter(3, belt(2), machine(2)),
    ]),
    'two input belts and a chest output': () => form({ machines: 1, belts: 2, chests: 1 }, [
        inserter(1, belt(1), machine(1)), inserter(2, belt(2), machine(1)), inserter(3, machine(1), chest(1)),
    ]),
    'a drill feeding a machine with a belt output': () => form({ machines: 1, belts: 1, drills: [machine(1)] }, [inserter(1, machine(1), belt(1))]),
    'a recycler placing its results into a chest': () => recycler(chest(2)),
    'an unused belt': () => form({ machines: 1, belts: 2 }, [inserter(1, belt(1), machine(1))]),
    // two biochambers that feed each other, fed by a belt and giving to a chest, as iron-bacteria-380-cultivation.json
    'a machine loop': () => form({ machines: 2, belts: 1, chests: 1 }, [
        inserter(1, machine(1), machine(2)), inserter(2, machine(2), machine(1)), inserter(3, belt(1), machine(1)),
        inserter(4, belt(1), machine(2)), inserter(5, machine(1), chest(1)), inserter(6, machine(2), chest(1)),
    ]),
    'loop beside an unrelated belt': () => form({ machines: 3, belts: 2, chests: 1 }, [
        inserter(1, machine(1), machine(2)), inserter(2, machine(2), machine(1)), inserter(3, belt(1), machine(1)), inserter(4, belt(1), machine(2)),
        inserter(5, belt(2), machine(3)), inserter(6, machine(1), machine(3)), inserter(7, machine(2), machine(3)), inserter(8, machine(3), chest(1)),
    ]),
    'many reciprocal inserters': () => form({ machines: 2 }, Array.from({ length: 8 }, (_, i) => inserter(i + 1, machine(i % 2 + 1), machine((i + 1) % 2 + 1)))),
    'three machine cycle': () => form({ machines: 3, belts: 1 }, [
        inserter(1, machine(1), machine(2)), inserter(2, machine(2), machine(3)), inserter(3, machine(3), machine(1)), inserter(4, belt(1), machine(2)),
    ]),
    'two loops with a one-way connection': () => form({ machines: 4 }, [
        inserter(1, machine(1), machine(2)), inserter(2, machine(2), machine(1)), inserter(3, machine(2), machine(3)),
        inserter(4, machine(3), machine(4)), inserter(5, machine(4), machine(3)),
    ]),
    'self loop': () => form({ machines: 1 }, [inserter(1, machine(1), machine(1))]),
};

/** The graph of every fixture, with its name */
const graphs = (drawing?: Drawing) => Object.entries(FIXTURES).map(([name, fixture]) => ({ name, ...graph(fixture(), drawing) }));

describe('buildFlowGraph', () => {
    it('lays out the configured result names and passes the quality settings to the machine node', () => {
        const configured = machineRow(1, { recipe: fixtureItem('jellynut-processing', 'uncommon'), prototype: 'biochamber', quality: 'rare' });
        const itemLabel = vi.fn((item: string | ItemRef) => typeof item === 'string' ? item : item.name);
        const getRecipeInfo: RecipeLookup = ({ quality }) => {
            return { ingredients: [fixtureItem('jellynut', quality)], results: [fixtureItem('jelly', quality), fixtureItem('jellynut-seed', quality)] };
        };

        const { nodes } = buildFlowGraph([configured], [], [], [], [], getRecipeInfo, true, { itemLabel, recipeLabel: id => id.name });
        expect(itemLabel.mock.calls.map(([item]) => item)).toEqual(['jelly', 'jellynut-seed']);
        expect(nodes[0].data.machine_params).toMatchObject({ recipe: configured.recipe, prototype: 'biochamber', quality: 'rare' });
    });

    it('shows the carried item and names it in the label for a belt pickup with a blacklist', () => {
        const config = form({ machines: 1, belts: 1 }, [{
            ...inserter(1, { ...belt(1), near_lane: 2 }, machine(1)), filters: [{ name: "copper-plate", quality: "normal" }], filter_mode: 'blacklist',
        }]);
        config.machines[0] = machineRow(1, { recipe: { name: 'iron-gear-wheel', quality: 'normal' as const } });
        const { nodes } = graph(config);
        const node = nodes.find(candidate => candidate.id === 'inserter-1');
        expect(node?.data.filter_icons).toEqual([fixtureItem('iron-plate')]);
        expect(node?.ariaLabel).toContain('takes iron-plate');
    });
    it('says the game names in the nodes\' aria-labels while the data keeps the ids', () => {
        const label = (id: string) => `<${id}>`;
        const config = { ...form({ machines: 1, belts: 1 }, []), machines: [machineRow(1, { recipe: { name: 'iron-gear-wheel', quality: 'normal' as const } })] };
        const { nodes } = graph(config, { detail: false, labels: { itemLabel: item => label(typeof item === 'string' ? item : item.name), recipeLabel: id => label(id.name) } });
        const aria = nodes.map(n => n.ariaLabel ?? '');
        expect(aria.some(a => a.includes('makes <iron-gear-wheel>'))).toBe(true);
        expect(aria.some(a => a.includes('carries <iron-plate> and <copper-plate>'))).toBe(true);
        expect(JSON.stringify(nodes.map(n => n.data))).toContain('iron-gear-wheel');
    });

    it('gives every edge an arrowhead, loop and drill edges included', () => {
        for (const { name, edges } of graphs()) {
            expect(edges.length, name).toBeGreaterThan(0);
            for (const edge of edges) {
                if (/^output-transfer-(unknown|none|drill-unknown)-/.test(edge.id)) {
                    expect(edge.markerEnd, `${name}: ${edge.id}`).toBeUndefined();
                    expect(edge.style?.strokeDasharray, `${name}: ${edge.id}`).toBe('5 4');
                } else {
                    expect((edge.markerEnd as { type: MarkerType }).type, `${name}: ${edge.id}`).toBe(MarkerType.ArrowClosed);
                }
            }
        }
    });

    it('draws a drill into a chest as an edge to the chest', () => {
        const { edges } = graph(form({ machines: 1, belts: 1, chests: 1, drills: [chest(1)] }, [inserter(1, chest(1), machine(1)), inserter(2, machine(1), belt(1))]));
        expect(edges.some(edge => edge.source === 'drill-1' && edge.target === 'chest-1')).toBe(true);
        expect(edges.some(edge => edge.source === 'drill-1' && edge.target.startsWith('machine'))).toBe(false);
    });

    it('shows a drill\'s known accepted result as an active drop', () => {
        const { edges } = graph(drillIntoChest(), { detail: false, transfers: [dropped('known', 'accepted', 'covered')] });
        const edge = edges.find(candidate => candidate.id.startsWith('output-transfer-drill-1-'))!;
        expect((edge.markerEnd as { type: MarkerType }).type).toBe(MarkerType.ArrowClosed);
        expect(edge.data?.output_items).toEqual([{ name: { name: "iron-ore", quality: "normal" }, label: 'iron-ore' }]);
    });

    it('shows non-transfer routes as dashed references without arrows', () => {
        const cases = [
            ['a machine\'s selected target that accepts none of its results', recycler(chest(2)),
                placed('known', [result('advanced-circuit', 'rejected', 'missing')]), 'output-transfer-none-1-', 'No direct transfer'],
            // an unavailable result-less source, kept distinct from a known zero-transfer target
            ['a machine\'s unavailable results', recycler(chest(2)), placed('unavailable', []), 'output-transfer-none-1-', 'Output routes unavailable'],
            ['a drill\'s known rejected result', drillIntoChest(), dropped('known', 'rejected', 'missing'), 'output-transfer-drill-none-1-', 'No direct transfer'],
            ['a drill\'s unavailable result, visibly unknown', drillIntoChest(), dropped('unavailable', 'unknown', 'unknown'),
                'output-transfer-drill-unknown-1-', 'Output routes unavailable'],
        ] satisfies [unknown, unknown, unknown, unknown, unknown, ...unknown[]][];
        for (const [, config, summary, id, label_text] of cases) {
            const edge = graph(config, { detail: false, transfers: [summary] }).edges.find(candidate => candidate.id.startsWith(id))!;
            expect(edge.markerEnd).toBeUndefined();
            expect(edge.style?.strokeDasharray).toBe('5 4');
            expect(edge.data?.label_text).toBe(label_text);
        }
    });

    describe('a machine that places its results itself', () => {
        it('draws its results into its result target as an edge to the container, as a drill\'s drop is', () => {
            // the engine has said nothing of them yet; the fixture of a recycler checks the arrowheads of this graph
            const { edges } = graph(recycler(chest(2)));
            expect(edges.find(edge => edge.source === 'machine-1' && edge.target === 'chest-2')?.id).toMatch(/^output-transfer-unknown-/);
        });

        it('draws no edge for a machine without a result target, or whose container is deleted', () => {
            expect(graph(recycler(undefined)).edges.some(edge => edge.source === 'machine-1' && edge.target.startsWith('chest'))).toBe(false);
            expect(graph(recycler(chest(0))).edges.some(edge => edge.source === 'machine-1' && edge.target.startsWith('chest'))).toBe(false);
        });

        it('draws the container twice, in and out, when inserters take the results back into the machine', () => {
            const { nodes, edges } = graph(recycler(chest(1)));
            expect(nodes.map(node => node.id)).toEqual(expect.arrayContaining(['chest-1-in', 'chest-1-out']));
            expect(edges.some(edge => edge.source === 'machine-1' && edge.target === 'chest-1-out')).toBe(true);
            expect(edges.some(edge => edge.source === 'chest-1-in' && edge.target === 'inserter-1')).toBe(true);
            expect(x(nodes, 'chest-1-in')).toBeLessThan(x(nodes, 'inserter-1'));
            expect(x(nodes, 'inserter-1')).toBeLessThan(x(nodes, 'machine-1'));
            expect(x(nodes, 'machine-1')).toBeLessThan(x(nodes, 'chest-1-out'));
        });

        it('draws the container once when nothing takes the results back', () => {
            const { nodes } = graph(recycler(chest(2)));
            expect(nodes.some(node => node.id === 'chest-2')).toBe(true);
            expect(nodes.some(node => node.id.startsWith('chest-2-'))).toBe(false);
        });

        it('groups accepted product labels on one physical target edge and reads inserter items from shared output facts', () => {
            const { nodes, edges } = graph(recycler(chest(2), [inserter(9, machine(1), belt(1))]), {
                detail: false, labels: { itemLabel: item => (typeof item === 'string' ? item : item.name) === 'electronic-circuit' ? 'Electronic circuit' : 'Advanced circuit', recipeLabel: name => name.name },
                transfers: [placed('known', [
                    result('electronic-circuit', 'accepted', 'covered'), result('advanced-circuit', 'accepted', 'covered', [{ inserter_id: 9, target: belt(1) }]),
                ])],
            });
            expect(edges.filter(edge => edge.id.startsWith('output-transfer-machine-1-')).map(edge => edge.data?.output_items)).toEqual([[
                { name: { name: "advanced-circuit", quality: "normal" }, label: 'Advanced circuit' }, { name: { name: "electronic-circuit", quality: "normal" }, label: 'Electronic circuit' },
            ]]);
            expect(nodes.find(node => node.id === 'inserter-9')?.data.filter_icons).toEqual([fixtureItem('advanced-circuit')]);
            expect(nodes.filter(node => node.id === 'machine-1')).toHaveLength(1);
        });

        it('says in the node\'s name where the results go', () => {
            const { nodes } = graph(recycler(chest(1)), { detail: false });
            expect(nodes.find(node => node.id === 'machine-1')?.ariaLabel).toContain('puts its results into Chest 1');
        });
    });

    it('places the sources, then the machine, then the outputs', () => {
        const { nodes } = graph(FIXTURES['belt in and out']());
        expect(x(nodes, 'belt-1-in')).toBeLessThan(x(nodes, 'inserter-1'));
        expect(x(nodes, 'belt-1-in')).toBeLessThan(x(nodes, 'inserter-2'));
        expect(Math.max(x(nodes, 'inserter-1'), x(nodes, 'inserter-2'))).toBeLessThan(x(nodes, 'machine-1'));
        expect(x(nodes, 'machine-1')).toBeLessThan(x(nodes, 'inserter-3'));
        expect(x(nodes, 'inserter-3')).toBeLessThan(x(nodes, 'belt-1-out'));
    });

    it('points every edge to the right, except those that connect a machine loop from above or below', () => {
        for (const { name, nodes, edges } of graphs()) {
            const rightward = edges.filter(edge => (nodes.find(node => node.id === edge.source)!.data.routePorts as FlowPort[])
                .find(port => port.id === edge.sourceHandle)?.position === Position.Right);
            for (const edge of rightward) expect(x(nodes, edge.source), `${name}: ${edge.id}`).toBeLessThan(x(nodes, edge.target));
        }
    });

    it('draws a belt or chest that feeds a machine and takes its output as two halves, and any other as one node', () => {
        const nodeIds = (fixture: string) => graph(FIXTURES[fixture]()).nodes.map(it => it.id);
        const halves = graph(FIXTURES['belt in and out']()).nodes.filter(it => it.id.startsWith('belt-1'));
        expect(halves.map(it => ({ id: it.id, entity: flowNodeEntity(it), label: it.data.label }))).toEqual([
            { id: 'belt-1-in', entity: { type: 'belt', id: 1 }, label: 'Belt 1 (in)' },
            { id: 'belt-1-out', entity: { type: 'belt', id: 1 }, label: 'Belt 1 (out)' },
        ]);
        expect(nodeIds('a chain machine to belt to machine')).toContain('belt-2');
        expect(nodeIds('two input belts and a chest output')).toEqual(expect.arrayContaining(['belt-1', 'belt-2', 'chest-1']));
        expect(nodeIds('chest in and out')).toEqual(expect.arrayContaining(['chest-1-in', 'chest-1-out']));
    });

    it('keeps its edges between nodes it has, with unique ids and none into the in half or out of the out half', () => {
        for (const { name, nodes, edges } of graphs()) {
            const node_ids = nodes.map(it => it.id);
            expect(new Set(node_ids).size, name).toBe(node_ids.length);
            expect(new Set(edges.map(it => it.id)).size, name).toBe(edges.length);
            for (const edge of edges) expect(node_ids, `${name}: ${edge.id}`).toEqual(expect.arrayContaining([edge.source, edge.target]));
            expect(edges.filter(it => it.target.endsWith('-in') && !it.target.startsWith('inserter')), name).toEqual([]);
            expect(edges.filter(it => it.source.endsWith('-out')), name).toEqual([]);
        }
    });

    it('keeps the vertical placement of a machine loop', () => {
        const { nodes, edges } = graph(FIXTURES['a machine loop']());
        expect(nodes.filter(it => it.id === 'inserter-1' || it.id === 'inserter-2').map(it => it.data.vertical).sort()).toEqual(['down', 'up']);
        const bridge = graph(FIXTURES['two loops with a one-way connection']()).nodes;
        expect(bridge.find(it => it.id === 'inserter-3')!.data.vertical).toBeUndefined();
        expect(x(bridge, 'machine-2')).toBeLessThan(x(bridge, 'machine-3'));
        const handles = edges.filter(it => it.sourceHandle).flatMap(it => [it.sourceHandle, it.targetHandle]);
        for (const side of ['top-', 'bottom-']) expect(handles.some(it => it?.startsWith(side)), side).toBe(true);
    });

    it('puts the List row\'s chip text on an inserter with a rule, and none on Auto', () => {
        const clocked: EnableControlOverride = { mode: 'CLOCKED', ranges: [{ start: 0, end: 7 }], window_cycle_ticks: 192 };
        const { nodes } = graph(form({ machines: 1, belts: 1 }, [
            inserter(1, belt(1), machine(1), { enable_control: clocked }),
            inserter(2, belt(1), machine(1), { enable_control: { mode: 'AUTO' } }),
            inserter(3, machine(1), belt(1)),
        ]));
        const data = (id: string) => nodes.find(it => it.id === id)!.data as InserterNodeData;
        expect(data('inserter-1')).toMatchObject({ enable_chip: describeEnableRule(clocked).chip, enable_summary: describeEnableRule(clocked).summary });
        expect(data('inserter-2').enable_chip).toBeUndefined();
        expect([data('inserter-3').enable_chip, data('inserter-3').enable_summary]).toEqual([undefined, undefined]);
    });

    it('lists the nodes left to right, then top to bottom, which is the order Tab takes', () => {
        for (const { name, nodes } of graphs()) {
            for (let i = 1; i < nodes.length; i++) {
                const [a, b] = [nodes[i - 1].position, nodes[i].position];
                expect(Math.round(a.x) < Math.round(b.x) || (Math.round(a.x) === Math.round(b.x) && a.y <= b.y), `${name}: node ${i}`).toBe(true);
            }
        }
    });

    it('says which side each half of a belt drawn twice is, in its name and its label\'s title', () => {
        const { nodes } = graph(FIXTURES['belt in and out']());
        const half = (id: string) => nodes.find(it => it.id === id)!;
        expect(half('belt-1-in').ariaLabel).toBe('Belt 1 (in), the side inserters take from, carries iron-plate and copper-plate');
        expect(half('belt-1-out').ariaLabel).toBe('Belt 1 (out), the side inserters put items onto, carries iron-plate and copper-plate');
        expect(half('belt-1-in').data.half_title).toBe('Belt 1 is drawn twice: inserters take from this side');
        expect(half('belt-1-out').data.half_title).toBe('Belt 1 is drawn twice: inserters put items onto this side');
    });

    it('names every node for assistive technology, starting with its label', () => {
        for (const { name, nodes } of graphs()) {
            for (const node of nodes) {
                const label = 'label' in node.data ? String(node.data.label)
                    : node.id.replace(/^(\w)(\w*)-(\d+)$/, (_, a: string, b: string, n: string) => `${a.toUpperCase()}${b} ${n}`);
                expect(node.ariaLabel, `${name}: ${node.id}`).toBeTruthy();
                expect(node.ariaLabel!.startsWith(label), `${name}: ${node.ariaLabel} starts with ${label}`).toBe(true);
            }
        }
    });

    it('reserves stable replay node geometry for chains and machine loops', () => {
        for (const { name, nodes, edges } of graphs({ detail: false, node_height: 210 })) {
            expect(nodes.length, name).toBeGreaterThan(0);
            for (const node of nodes) expect([node.position.x, node.position.y].every(Number.isFinite), `${name}: ${node.id}`).toBe(true);
            for (const edge of edges) expect(nodes.map(node => node.id), `${name}: ${edge.id}`).toEqual(expect.arrayContaining([edge.source, edge.target]));
            // Nodes in the same column must have room for their fixed replay readout.
            for (const [a, b] of pairs(nodes)) {
                if (Math.abs(a.position.x - b.position.x) < 1) expect(Math.abs(a.position.y - b.position.y), `${name}: ${a.id} and ${b.id}`).toBeGreaterThanOrEqual(210);
            }
        }
    });

    it('maintains clear routes at supported node heights', () => {
        for (const node_height of [0, 168, 210]) {
            for (const { name, nodes, edges } of graphs({ node_height })) {
                const rectangles = nodes.map(node => ({ ...flowNodeRect(node), id: node.id }));
                for (const [a, b] of pairs(rectangles)) {
                    expect(a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height, `${name}: ${a.id} overlaps ${b.id}`).toBe(true);
                }
                const routes = routeFlowEdges(nodes, edges);
                expect(routes.size, name).toBe(edges.length);
                for (const edge of edges) {
                    const route = routes.get(edge.id)!;
                    for (let i = 1; i < route.points.length; i++) {
                        const a = route.points[i - 1], b = route.points[i];
                        expect(a.x === b.x || a.y === b.y, `${name}: diagonal ${edge.id}`).toBe(true);
                        for (const rect of rectangles) {
                            const crosses = a.x === b.x
                                ? a.x > rect.x && a.x < rect.x + rect.width && Math.max(a.y, b.y) > rect.y && Math.min(a.y, b.y) < rect.y + rect.height
                                : a.y > rect.y && a.y < rect.y + rect.height && Math.max(a.x, b.x) > rect.x && Math.min(a.x, b.x) < rect.x + rect.width;
                            expect(crosses, `${name}: ${edge.id} crosses ${rect.id}`).toBe(false);
                        }
                    }
                }
            }
        }
    });
});

const spacedName = (name: string) => name.replaceAll('-', ' ');
const getEdge = (summary: OutputTransferSummary) => {
    let config = createDefaultConfig();
    config = edits.addChest(config, ChestType.INFINITY_CHEST);
    const machine = { ...config.machines[0], recipe: fixtureItem('iron-gear-wheel'), prototype: 'recycler', result_target: { type: 'chest' as const, id: 1 } };
    const graph = buildFlowGraph([machine], [] as InserterFormData[], config.belts, config.chests, [], undefined, false,
        { itemLabel: item => spacedName(typeof item === 'string' ? item : item.name), recipeLabel: recipe => spacedName(recipe.name) }, 0, [summary]);
    const edge = graph.edges.find(candidate => candidate.id.startsWith('output-transfer-'));
    if (!edge) throw new Error('buildFlowGraph did not create an output transfer edge');
    return edge;
};

const summary = (status: OutputTransferSummary['status'], results: OutputTransferSummary['results']): OutputTransferSummary => ({
    source: { type: 'machine', id: 1 }, physical_target: { type: 'chest', id: 1 }, mechanism: 'result-placement', status, results,
});

describe('decorateFlowEdge', () => {
    it('keeps accepted result labels and descriptions when selected or neutral', () => {
        const original = getEdge(summary('known', [
            { item_name: { name: "iron-gear-wheel", quality: "normal" }, direct: 'accepted', inserters: [], coverage: 'covered' },
            { item_name: { name: "copper-cable", quality: "normal" }, direct: 'accepted', inserters: [], coverage: 'covered' },
        ]));
        for (const selected of [true, false]) {
            const decorated = decorateFlowEdge(original, tokensFor('dark'), false, selected);
            expect(decorated.selected).toBe(selected);
            expect(decorated.data).toMatchObject({
                output_items: [
                    { name: fixtureItem('copper-cable'), label: 'copper cable' },
                    { name: fixtureItem('iron-gear-wheel'), label: 'iron gear wheel' },
                ],
                description: expect.stringContaining('Direct:'),
            });
            expect((decorated.markerEnd as { type: MarkerType }).type).toBe(MarkerType.ArrowClosed);
            expect(decorated.style?.strokeDasharray).toBeUndefined();
        }
    });

    it('keeps selected references dashed and marker-free', () => {
        const cases = [
            ['known zero transfer', summary('known', [{ item_name: { name: "iron-gear-wheel", quality: "normal" }, direct: 'rejected', inserters: [], coverage: 'missing' }]), 'No direct transfer'],
            ['unknown transfer', summary('unavailable', [{ item_name: { name: "iron-gear-wheel", quality: "normal" }, direct: 'unknown', inserters: [], coverage: 'unknown' }]), 'Output routes unavailable'],
        ] as const;
        for (const [, dto, label_text] of cases) {
            const original = getEdge(dto);
            expect(original.markerEnd).toBeUndefined();
            const decorated = decorateFlowEdge(original, tokensFor('dark'), true, true);
            expect(decorated.selected).toBe(true);
            expect(decorated.markerEnd).toBeUndefined();
            expect(decorated.style?.strokeDasharray).toBe('5 4');
            expect(decorated.data).toMatchObject({ label_text, description: label_text });
        }
    });
});

const nodes = [
    { id: 'belt-in', data: { entity_type: 'belt', entity_id: 1 } },
    { id: 'belt-out', data: { entity_type: 'belt', entity_id: 1 } },
    { id: 'ins1', data: { inserter_id: 1 } }, { id: 'ins2', data: { inserter_id: 2 } },
    { id: 'machine', data: { entity_type: 'machine', entity_id: 1 } },
    { id: 'other', data: { entity_type: 'machine', entity_id: 2 } },
].map(node => ({ ...node, position: { x: 0, y: 0 } })) as Node[];
const edges = [ ['belt-in', 'ins1'], ['ins1', 'machine'], ['machine', 'ins2'], ['ins2', 'belt-out'], ['other', 'machine'] ].map(([source, target], id) => ({ id: String(id), source, target }));
describe('flow focus', () => {
    it('highlights both halves and the complete routes through their inserters', () => {
        const focus = flowFocus(nodes, edges, 'belt:1');
        expect([...focus.same]).toEqual(['belt-in', 'belt-out']);
        expect([...focus.routes]).toEqual(['0', '1', '2', '3']);
        expect(focus.related.has('other')).toBe(false);
    });
    it('highlights both ends when inspecting an inserter without spreading to the other inserter', () => {
        expect([...flowFocus(nodes, edges, 'inserter:1').routes]).toEqual(['0', '1']);
    });
});

it('keeps every supplying branch highlighted when selecting a belt with two output inserters', () => {
    const nodes: Node[] = [
        { id: 'belt-3', data: { entity_type: 'belt', entity_id: 3 }, position: { x: 0, y: 0 } },
        ...[7, 8].map(inserter_id => ({ id: `ins-${inserter_id}`, data: { inserter_id }, position: { x: 0, y: 0 } })),
        ...[3, 4].map(entity_id => ({ id: `machine-${entity_id}`, data: { entity_type: 'machine', entity_id }, position: { x: 0, y: 0 } })),
    ];
    const edges = [['machine-3', 'ins-7'], ['ins-7', 'belt-3'], ['machine-4', 'ins-8'], ['ins-8', 'belt-3']].map(([source, target], i) => ({ id: String(i), source, target }));
    const belt_focus = flowFocus(nodes, edges, 'belt:3');
    expect([...belt_focus.same]).toEqual(['belt-3']);
    expect([...belt_focus.routes]).toEqual(['0', '1', '2', '3']);
    expect([...belt_focus.related].sort()).toEqual(nodes.map(node => node.id).sort());
});

describe('an infinity chest with a filter of count 0', () => {
    const removing = (remove_unfiltered_items: boolean, rows: [string, number][]) => ({
        ...form({ machines: 0 }, []),
        chests: [infinityChest(1, { remove_unfiltered_items, item_filter: rows.map(([name, request_count]) => ({ item_name: fixtureItem(name), request_count })) })],
    });

    it('shows no icon and no held item for a chest whose only filter removes its item', () => {
        const { nodes } = graph(removing(false, [['iron-gear-wheel', 0]]));
        const node = nodes.find(candidate => candidate.id === 'chest-1');
        expect(node?.data.filter_icons).toBeUndefined();
        expect(node?.ariaLabel).not.toContain('iron-gear-wheel');
        expect(node?.ariaLabel).not.toContain('holds');
    });

    it('keeps "Removes unfiltered items" for a removing chest whose only filter is 0', () => {
        const { nodes } = graph(removing(true, [['iron-gear-wheel', 0]]));
        const node = nodes.find(candidate => candidate.id === 'chest-1');
        expect(node?.data.filter_icons).toBeUndefined();
        expect(node?.data.sublabel).toBe('Removes unfiltered items');
    });

    it('shows only the item that a chest supplies when it also removes another item', () => {
        const { nodes } = graph(removing(false, [['iron-gear-wheel', 0], ['iron-plate', 100]]));
        const node = nodes.find(candidate => candidate.id === 'chest-1');
        expect(node?.data.filter_icons).toEqual([fixtureItem('iron-plate')]);
        expect(node?.ariaLabel).toContain('iron-plate');
        expect(node?.ariaLabel).not.toContain('iron-gear-wheel');
    });
});
