// @vitest-environment happy-dom
import { installRunBackend } from 'clock-generator/browser';
import type { TimelineRecording } from 'clock-generator/browser';
import type { ReactFlowProps, useStoreApi } from '@xyflow/react';
import { installBrowserSimulatorForTests } from '../test/browserSimulator';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import agricultureConfig from '../../../clock-generator/resources/config-samples/science/agricultural/agricultural-250.json?raw';
import { belt, bufferChest, build, drill, inserter, names, show } from '../test/fixtures';
import { formDataToConfig } from '../utils/configForm/configMapping';
import { DEFAULT_INSPECTION } from '../utils/timelineInspection';
import { flowReplayIndex, flowReplaySnapshot } from '../utils/flowReplay';
import { FlowReplay } from './FlowReplay';

installBrowserSimulatorForTests(installRunBackend);

let flowProps: ReactFlowProps;
let flowStore: ReturnType<typeof useStoreApi>;
let furnaceIdentity = false;
const fitBounds = vi.fn(async () => true);

vi.mock('@xyflow/react', async importOriginal => {
    const flow = await importOriginal<typeof import('@xyflow/react')>();
    return {
        ...flow,
        useReactFlow: () => ({ ...flow.useReactFlow(), fitBounds }),
        ReactFlow: (props: ReactFlowProps) => {
            flowStore = flow.useStoreApi();
            flowProps = props;
            const nodes = furnaceIdentity ? props.nodes?.map(node => node.data.identity === 'machine:1'
                ? { ...node, data: { ...node.data, identity: 'furnace:1' } }
                : node) : props.nodes;
            return <flow.ReactFlow {...props} nodes={nodes} />;
        },
    };
});

it('renders replay controls using an agricultural build with recorded fuel and machine loops', async () => {
    const engine = await import('clock-generator/browser');
    engine.FactorioDataService.initialize(JSON.parse(factorioData));
    const config = engine.parseConfigFromJson(agricultureConfig);
    const recording = engine.recordSimulationTimeline({ config, mode: 'plan', window_cycle_ticks: 600, terminal_swing_count: 1, windows: {} });
    const machine = recording.entities.find(entity => entity.recipe === 'agricultural-science-pack')!;
    const snapshot = flowReplaySnapshot(flowReplayIndex(recording), machine.id, 10);
    expect(snapshot.inventory.some(value => value.unit === 'MJ' && Number(value.value) > 0)).toBe(true);
    show(<FlowReplay config={config} recording={recording} tick={10} inspection={{ ...DEFAULT_INSPECTION, view: 'flow' }} cycleTicks={96}
        onTick={() => {}} onChange={() => {}} onInspectActivity={() => {}} />);
    const connections = screen.getByRole('list', { name: 'Connection legend' });
    expect(within(connections).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Selected or hovered route',
        'Swing at this tick · item and quantity', 'Recent activity · no quantity', 'Selected entity outline']);
    // the routes' legend comes before the states'
    expect(connections.compareDocumentPosition(screen.getByText('Entity states')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Flow replay legend' })).toBeDefined();
    expect(screen.getByRole('combobox', { name: 'Swing scope' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Previous swing' })).toBeDefined();
    expect(screen.getByRole('checkbox', { name: 'Play one output cycle' })).toBeDefined();
    expect(screen.getByText(/Belts show routes, not physical item positions\.$/)).toBeDefined();
    expect(screen.queryByText(/Highlights cover ticks/)).toBeNull();
    // a replay, not an editor
    expect(screen.queryByRole('button', { name: /Add Entity/i })).toBeNull();
    expect(screen.queryByText(/Add Entity/)).toBeNull();
});

const config = formDataToConfig(build({
    inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }),
        inserter(2, { sink: { type: 'chest', id: 1 } })],
    belts: [belt()], chests: [bufferChest()], drills: { configs: [drill()] },
}));
const recording: TimelineRecording = {
    version: 1, mode: 'clock', start_tick: 0, end_tick: 39, window_cycle_ticks: 40, requested_ticks: 40,
    ticks_before_recording: 100, ticks_per_second: 60, copies: 1, truncated: false,
    entities: [
        { id: 'machine:1', type: 'machine', items: [], signals: [
            { id: 'state', label: 'State', group: 'state', unit: 'state', ticks: [0, 10], values: ['item_ingredient_shortage', 'working'] },
            { id: 'craft', label: 'Craft', group: 'progress', unit: '%', ticks: [0, 10], values: [0, 35] },
            { id: 'produced', label: 'Made', group: 'production', unit: 'items', ticks: [0, 10], values: [0, 3] },
            { id: 'input:iron-plate', label: 'Stock', group: 'inventory', unit: 'items', item: { name: "iron-plate", quality: "normal" }, ticks: [0, 10], values: [0, 4] },
        ] },
        { id: 'inserter:1', type: 'inserter', items: [], signals: [
            { id: 'enabled', label: 'Circuit', group: 'state', unit: 'enabled', ticks: [0, 10], values: [0, 1] },
            { id: 'hand', label: 'Hand', group: 'hand', unit: 'items', ticks: [0, 10], values: [0, 2] },
            { id: 'hand-item', label: 'Item', group: 'hand', unit: 'items', ticks: [0], values: [{ name: 'iron-plate', quality: 'normal' }] },
        ] },
    ],
    events: [{ tick: 10, kind: 'pickup', entity_id: 'inserter:1', source: 'belt:1', sink: 'machine:1', item: { name: "iron-plate", quality: "normal" }, amount: 2 }],
};

const replay = (props: Partial<Parameters<typeof FlowReplay>[0]> = {}) => <FlowReplay
    config={config} recording={recording} tick={0} cycleTicks={20} inspection={DEFAULT_INSPECTION}
    onTick={() => {}} onChange={() => {}} onInspectActivity={() => {}} {...props} />;

it('uses a pip and plain name for the drill ore caption', () => {
    const qualified = formDataToConfig(build({ drills: { configs: [drill(1, {
        mined_item_name: { name: 'iron-ore', quality: 'uncommon' },
    })] } }));
    show(replay({ config: qualified }), { names: names({ 'iron-ore': 'Iron ore' }) });
    const caption = screen.getByText('Drill 1').parentElement?.nextElementSibling as HTMLElement;
    expect.soft(caption.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
    expect.soft(within(caption).queryByText('Iron ore')?.getAttribute('aria-hidden')).toBe('true');
    expect.soft(within(caption).queryByTitle('Uncommon iron ore (iron-ore)')).not.toBeNull();
});

it('scrubs standalone and updates the selected detail, nodes and edges at the supplied tick', () => {
    const onTick = vi.fn();
    const onChange = vi.fn();
    const { container, rerender } = show(replay({ onTick, onChange }), { names: names({ 'iron-plate': 'Iron plate' }) });
    const detail = container.querySelector('[data-flow-detail]')!;
    expect(detail.textContent).toContain('Select an entity');
    expect(getComputedStyle(detail).fontSize).toBe('13px');
    const machineNode = screen.getByLabelText(/^Machine 1, makes/i);
    fireEvent.click(machineNode);
    const selection = { entityId: 'machine:1', replayFocus: true, replayTransferScope: 'selection' } as const;
    expect(onChange).toHaveBeenCalledWith(selection);
    const inspection = { ...DEFAULT_INSPECTION, ...selection };
    rerender(replay({ onTick, inspection }));
    expect(detail.textContent).toContain('Machine 1 · Waiting for ingredients · Craft 0%');
    expect(flowProps.edges?.some(edge => edge.ariaLabel?.startsWith('Pickup at tick'))).toBe(false);

    rerender(replay({ onTick, inspection, tick: 10 }));
    expect(detail.textContent).toContain('Machine 1 · Working · Craft 35% · 3 made · 4 Iron plate');
    expect(within(machineNode).getByText('Craft 35%')).toBeDefined();
    expect(flowProps.edges?.some(edge => edge.ariaLabel?.startsWith('Pickup at tick 10: 2 iron plate'))).toBe(true);

    const inserterNode = screen.getByLabelText(/^Inserter 1,/i);
    fireEvent.mouseEnter(inserterNode);
    expect(detail.textContent).toMatch(/Inserter 1 · Circuit enabled · Holding 2 iron plate/i);
    fireEvent.mouseLeave(inserterNode);
    expect(detail.textContent).toMatch(/^Machine 1/);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Playhead tick scrubber' }), { key: 'ArrowRight' });
    expect(onTick).toHaveBeenCalledWith(11);
});

it('uses the selected output cycle as the scrubber domain', () => {
    const onTick = vi.fn();
    show(replay({ tick: 22, onTick, inspection: { ...DEFAULT_INSPECTION, replayCycleOnly: true } }));
    const ruler = screen.getByRole('slider', { name: 'Playhead tick scrubber' });
    expect(ruler.getAttribute('aria-valuemin')).toBe('20');
    expect(ruler.getAttribute('aria-valuemax')).toBe('39');
    fireEvent.keyDown(ruler, { key: 'Home' });
    expect(onTick).toHaveBeenCalledWith(20);
});

it('leaves transport to the surrounding pane and opens and closes the flow legend', async () => {
    const { container, user } = show(replay({ sharedTransport: true }));
    for (const name of ['Play', '−1 tick', '+1 tick']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Play one output cycle' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Playback speed' })).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Flow replay legend' })).toBeNull();
    expect(container.querySelector('[data-flow-detail]')?.textContent).toContain('Select an entity');
    await user.click(screen.getByRole('button', { name: 'Legend' }));
    const legend = screen.getByRole('dialog', { name: 'Flow legend' });
    expect(within(legend).getByRole('list', { name: 'Connection legend' })).toBeDefined();
    expect(within(legend).getByRole('list', { name: 'Flow replay legend' }).textContent).toContain('Working');
    await user.click(within(legend).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Flow legend' })).toBeNull();
});

it('shows contained, inverse-scaled node IDs with the same state paint as the legend', () => {
    const { rerender } = show(replay({ tick: 10 }));
    act(() => flowStore.setState({ transform: [0, 0, 0.5] }));
    for (const id of ['I1', 'M1', 'B1', 'C1', 'D1']) expect(screen.getAllByText(id).length).toBeGreaterThan(0);
    const machineId = screen.getByText('M1');
    expect(getComputedStyle(machineId).fontSize).toBe('28px');
    expect(getComputedStyle(machineId.parentElement!).overflow).toBe('hidden');
    const nodePaint = getComputedStyle(machineId.nextElementSibling!).background;
    const legendState = within(screen.getByRole('list', { name: 'Flow replay legend' })).getByText('Working');
    expect(nodePaint).toBeTruthy();
    expect(nodePaint).toBe(getComputedStyle(legendState.previousElementSibling!).background);
    act(() => flowStore.setState({ transform: [0, 0, 0.025] }));
    expect(getComputedStyle(machineId.parentElement!).borderLeftWidth).toBe('16px');
    furnaceIdentity = true;
    try {
        rerender(replay({ tick: 11 }));
        expect(screen.getByText('M1')).toBeDefined();
        expect(screen.queryByText('F1')).toBeNull();
    } finally {
        furnaceIdentity = false;
    }
});

it.each([
    { sharedTransport: true, saved: true, refits: true },
    { sharedTransport: false, saved: false, refits: true },
    { sharedTransport: false, saved: true, refits: false },
])('refits valid geometry when shared=$sharedTransport and a saved viewport exists=$saved', ({ sharedTransport, saved, refits }) => {
    const replayViewport = saved ? { x: 3, y: 5, zoom: 1 } : undefined;
    show(replay({ sharedTransport, inspection: { ...DEFAULT_INSPECTION, replayViewport } }));
    expect(flowProps.minZoom).toBe(0.025);
    expect(flowProps.defaultViewport).toBe(sharedTransport ? undefined : replayViewport);
    if (sharedTransport) expect(flowProps.onMoveEnd).toBeUndefined();
    fitBounds.mockClear();
    act(() => flowStore.setState({ width: 800, height: 450 }));
    expect(fitBounds).not.toHaveBeenCalled();
    act(() => flowProps.onNodesChange?.(flowProps.nodes!.map(node => ({
        id: node.id, type: 'dimensions', dimensions: { width: 200, height: 168 },
    }))));
    fitBounds.mockClear();
    act(() => flowStore.setState({ width: 0, height: 450 }));
    expect(fitBounds).not.toHaveBeenCalled();
    act(() => flowStore.setState({ width: 900, height: 500 }));
    expect(fitBounds).toHaveBeenCalledTimes(refits ? 1 : 0);
});
