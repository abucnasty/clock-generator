// @vitest-environment happy-dom
import { installRunBackend } from 'clock-generator/browser';
import type { TimelineRecording } from 'clock-generator/browser';
import { NodeChangeset, type ReactFlowProps, type useReactFlowStoreApi } from '@xyflow/react';
import { installBrowserSimulatorForTests } from '@/test/browserSimulator';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import agricultureConfig from 'clock-generator/resources/config-samples/science/agricultural/agricultural-250.json?raw';
import { belt, bufferChest, build, drill, inserter, machine, names, show } from '@/test/fixtures';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import { DEFAULT_INSPECTION, validInspection } from '@/utils/timelineInspection';
import { flowReplayIndex, flowReplaySnapshot } from '@/utils/flowReplay';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { TimingResults } from './TimingResults';
import { useTimelineRecording } from './useTimelineRecording';
import { FlowReplay } from './FlowReplay';

installBrowserSimulatorForTests(installRunBackend);

vi.mock('./useTimelineRecording', () => ({ useTimelineRecording: vi.fn() }));

let flow_props: ReactFlowProps;
let flow_store: ReturnType<typeof useReactFlowStoreApi>['viewportStore'];
let furnace_identity = false;
const fitBounds = vi.fn(async () => true);

vi.mock('@xyflow/react', async importOriginal => {
    const flow = await importOriginal<typeof import('@xyflow/react')>();
    return {
        ...flow,
        useReactFlow: () => ({ ...flow.useReactFlow(), fitBounds }),
        ReactFlow: (props: ReactFlowProps) => {
            flow_store = flow.useReactFlowStoreApi().viewportStore;
            flow_props = props;
            const nodes = furnace_identity ? props.nodes?.map(node => node.data.identity === 'machine:1'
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
    show(<FlowReplay config={config} recording={recording} tick={10} inspection={{ ...DEFAULT_INSPECTION, view: 'flow' }} cycle_ticks={96}
        onTick={() => {}} onChange={() => {}} />);
    expect(screen.getByRole('combobox', { name: 'Transfer scope' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Previous transfer' })).toBeDefined();
    expect(screen.queryByRole('button', { name: /Add Entity/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Legend' }));
    const connections = screen.getByRole('list', { name: 'Connection legend' });
    expect(within(connections).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Selected or hovered route',
        'Transfer at this tick · item and quantity', 'Recent activity · no quantity', 'Selected entity outline']);
    // the routes' legend comes before the states'
    expect(connections.compareDocumentPosition(screen.getByText('Entity states')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Flow replay legend' })).toBeDefined();
    expect(screen.getByText(/Belts show routes, not physical item positions\.$/)).toBeDefined();
    expect(screen.queryByText(/Highlights cover ticks/)).toBeNull();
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
    config={config} recording={recording} tick={0} cycle_ticks={20} inspection={DEFAULT_INSPECTION}
    onTick={() => {}} onChange={() => {}} {...props} />;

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

it('steps through transfers and updates the selected detail, nodes and edges at the supplied tick', () => {
    const onTick = vi.fn();
    const onChange = vi.fn();
    const { container, rerender } = show(replay({ onTick, onChange }), { names: names({ 'iron-plate': 'Iron plate' }) });
    const detail = container.querySelector('[data-flow-detail]')!;
    expect(detail.textContent).toContain('Select an entity');
    expect(getComputedStyle(detail).fontSize).toBe('13px');
    const machine_node = screen.getByLabelText(/^Machine 1, makes/i);
    fireEvent.click(machine_node);
    const selection = { entityId: 'machine:1', replayFocus: true, replayTransferScope: 'selection' } as const;
    expect(onChange).toHaveBeenCalledWith(selection);
    const inspection = { ...DEFAULT_INSPECTION, ...selection };
    rerender(replay({ onTick, onChange, inspection }));
    expect(detail.textContent).toContain('Machine 1 · Waiting for ingredients · Craft 0%');
    expect(flow_props.edges?.some(edge => edge.ariaLabel?.startsWith('Pickup at tick'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Next transfer' }));
    expect(onTick).toHaveBeenCalledWith(10);
    rerender(replay({ onTick, onChange, inspection, tick: 10 }));
    expect(detail.textContent).toContain('Machine 1 · Working · Craft 35% · 3 made · 4 Iron plate');
    expect(within(machine_node).getByText('Craft 35%')).toBeDefined();
    expect(flow_props.edges?.some(edge => edge.ariaLabel?.startsWith('Pickup at tick 10: 2 iron plate'))).toBe(true);

    const inserter_node = screen.getByLabelText(/^Inserter 1,/i);
    fireEvent.mouseEnter(inserter_node);
    expect(detail.textContent).toMatch(/Inserter 1 · Circuit enabled · Holding 2 iron plate/i);
    fireEvent.mouseLeave(inserter_node);
    expect(detail.textContent).toMatch(/^Machine 1/);
    fireEvent.keyDown(inserter_node, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith({ ...selection, entityId: 'inserter:1' });
});

it('shares one playhead across clocks and holds the shorter replay at its last recorded tick', () => {
    const shorter = { ...recording, end_tick: 19, window_cycle_ticks: 20, requested_ticks: 20 };
    vi.mocked(useTimelineRecording).mockImplementation(request => request
        ? { status: 'ready', data: request.window_cycle_ticks === 20 ? shorter : recording, error: null }
        : { status: 'idle', data: null, error: null });
    const clocks = viewsOf(AUTOMATION_240).slice(0, 2).map((clock, index) => {
        const duration = index ? 20 : 40;
        return {
            ...clock, cycleTicks: 20, simulationDurationTicks: duration,
            stateTransitionHistory: { total_duration_ticks: duration, entities: [], reasons: [] },
            clockWindows: { 'inserter:1': [{ start: 0, end: 4 }] },
        };
    });
    show(<TimingResults active config={config} alternatives={clocks} selected_index={0} onSelect={() => {}}
        recommended_index={0} running={false} details={null} search={null} pending={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Compare…' }));
    fireEvent.click(screen.getByRole('menuitem'));
    fireEvent.click(screen.getByRole('button', { name: 'Flow replay' }));
    const [long, short] = screen.getAllByRole('region', { name: 'Flow replay' });
    const ruler = screen.getByRole('slider', { name: 'Playhead tick scrubber' });
    expect(ruler.getAttribute('aria-valuemax')).toBe('39');
    fireEvent.click(within(long).getByRole('button', { name: 'Next part' }));
    expect(ruler.getAttribute('aria-valuenow')).toBe('20');
    expect(screen.getByText('Not recorded at tick 20.').parentElement?.textContent).toContain('ends at tick 19');
    // Programmed windows repeat even when the shorter recording has ended.
    const summaries = document.querySelectorAll('[data-enabled-summary]');
    expect(summaries[0].textContent).toContain('2 enabled · 2 always on');
    expect(summaries[1].textContent).toContain('3 enabled · 2 always on');
    expect(summaries[0].getAttribute('title')).toContain('Inserters 2, drill 1');
    expect(summaries[1].getAttribute('title')).toContain('Inserters 1, 2, drill 1');
    fireEvent.keyDown(ruler, { key: 'ArrowLeft' });
    expect(ruler.getAttribute('aria-valuenow')).toBe('19');
    expect(screen.queryByText(/Not recorded at tick/)).toBeNull();
    fireEvent.click(within(short).getByRole('button', { name: 'Previous transfer' }));
    expect(ruler.getAttribute('aria-valuenow')).toBe('10');
    for (const pane of [long, short]) expect(within(pane).getByText('Craft 35%')).toBeDefined();
});

it.each([
    { rounded: 76, ends: 76, cycle: '0–38 ticks', until: '76 ticks' },
    { rounded: undefined, ends: 77, cycle: '0–38.38 ticks', until: '76.769 ticks' },
] as const)('names the ticks that the recording has with rounded ticks $rounded', ({ rounded, ends, cycle, until }) => {
    vi.mocked(useTimelineRecording).mockImplementation(request => request
        ? { status: 'ready', data: { ...recording, mode: request.mode, end_tick: Math.ceil(request.window_cycle_ticks), window_cycle_ticks: request.window_cycle_ticks }, error: null }
        : { status: 'idle', data: null, error: null });
    const clocks = viewsOf(AUTOMATION_240).slice(0, 2).map((clock, index) => ({
        ...clock, stateTransitionHistory: { total_duration_ticks: 120, entities: [], reasons: [] },
        clockWindows: { 'inserter:1': [{ start: 0, end: 4 }] },
        ...(index ? { cycleTicks: 38.3845, simulationDurationTicks: 76.769, roundedWindowCycleTicks: rounded } : { cycleTicks: 120, simulationDurationTicks: 120 }),
    }));
    show(<TimingResults active config={config} alternatives={clocks} selected_index={0} onSelect={() => {}}
        recommended_index={0} running={false} details={null} search={null} pending={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Compare…' }));
    fireEvent.click(screen.getByRole('menuitem'));
    fireEvent.click(screen.getByRole('button', { name: 'Flow replay' }));
    const short = screen.getAllByRole('region', { name: 'Flow replay' })[1];
    expect(short.textContent).toContain(`Part 1 of 2 of the period · ${cycle}`);
    fireEvent.change(screen.getByLabelText('Tick'), { target: { value: '100' } });
    expect(screen.getByText('Not recorded at tick 100.').parentElement?.textContent).toContain(`ends at tick ${ends} (one period of ${until})`);
});

it('leaves transport to the surrounding pane and opens and closes the flow legend', async () => {
    const { container, user } = show(replay());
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
    act(() => flow_store.setState({ transform: [0, 0, 0.5] }));
    for (const id of ['I1', 'M1', 'B1', 'C1', 'D1']) expect(screen.getAllByText(id).length).toBeGreaterThan(0);
    const machine_id = screen.getByText('M1');
    expect(getComputedStyle(machine_id).fontSize).toBe('28px');
    expect(getComputedStyle(machine_id.parentElement!).overflow).toBe('hidden');
    const node_paint = getComputedStyle(machine_id.nextElementSibling!).background;
    fireEvent.click(screen.getByRole('button', { name: 'Legend' }));
    const legend_state = within(screen.getByRole('list', { name: 'Flow replay legend' })).getByText('Working');
    expect(node_paint).toBeTruthy();
    expect(node_paint).toBe(getComputedStyle(legend_state.previousElementSibling!).background);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    act(() => flow_store.setState({ transform: [0, 0, 0.025] }));
    expect(getComputedStyle(machine_id.parentElement!).borderLeftWidth).toBe('16px');
    furnace_identity = true;
    try {
        rerender(replay({ tick: 11 }));
        expect(screen.getByText('M1')).toBeDefined();
        expect(screen.queryByText('F1')).toBeNull();
    } finally {
        furnace_identity = false;
    }
});

it('refits measured geometry on resize even with a historical saved viewport', () => {
    const saved = { view: 'flow', replayViewport: { x: 3, y: 5, zoom: 1 }, replaySpeed: 8, replayCycleOnly: true };
    const inspection = validInspection(saved);
    expect(inspection).toMatchObject(saved);
    show(replay({ inspection }));
    expect(flow_props.minZoom).toBe(0.025);
    expect(flow_props.defaultViewport).toBeUndefined();
    expect(flow_props.onMoveEnd).toBeUndefined();
    fitBounds.mockClear();
    act(() => flow_store.setState({ width: 800, height: 450 }));
    expect(fitBounds).not.toHaveBeenCalled();
    act(() => flow_props.onNodesChange?.(new NodeChangeset(flow_props.nodes!.map(node => ({
        id: node.id, type: 'dimensions', dimensions: { width: 200, height: 168 },
    })))));
    fitBounds.mockClear();
    act(() => flow_store.setState({ width: 0, height: 450 }));
    expect(fitBounds).not.toHaveBeenCalled();
    act(() => flow_store.setState({ width: 900, height: 500 }));
    expect(fitBounds).toHaveBeenCalledTimes(1);
});

it('says that the drops of a drill and the results of a recycler are not recorded, and only of their routes', () => {
    const shown = (entity_id: string, build_config = config) => {
        const { container, unmount } = show(replay({ config: build_config, recording: { ...recording, events: [] },
            inspection: { ...DEFAULT_INSPECTION, entityId: entity_id, replayTransferScope: 'selection' } }));
        const text = container.textContent;
        unmount();
        return text;
    };
    const not_recorded = 'The drops of a drill and the results of a recycler are not recorded.';
    const none = 'No transfers were recorded for these routes. Choose Whole build to step through other transfers.';
    expect(shown('drill:1')).toContain(not_recorded);
    const recycler = formDataToConfig(build({
        machines: [machine(1, { recipe: { name: 'iron-gear-wheel-recycling', quality: 'normal' }, result_target: { type: 'chest', id: 1 } })],
        inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } })], belts: [belt()], chests: [bufferChest()],
    }));
    expect(shown('machine:1', recycler)).toContain(not_recorded);
    expect(shown('inserter:1', recycler)).toContain(none);
    expect(shown('inserter:2')).toContain(none);
});

it('loops Flow replay playback after exactly one period on a real recording', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    try {
        const engine = await import('clock-generator/browser');
        engine.FactorioDataService.initialize(JSON.parse(factorioData));
        const real_config = engine.parseConfigFromJson(agricultureConfig);
        const period = 120;
        const real_rec = engine.recordSimulationTimeline({
            config: real_config, mode: 'plan', window_cycle_ticks: period, terminal_swing_count: 1, windows: {},
        });
        expect(real_rec.end_tick).toBe(period);
        vi.mocked(useTimelineRecording).mockImplementation(request => request
            ? { status: 'ready', data: real_rec, error: null }
            : { status: 'idle', data: null, error: null });
        const clock = {
            ...viewsOf(AUTOMATION_240)[0],
            cycleTicks: period,
            simulationDurationTicks: period,
            roundedWindowCycleTicks: period,
            stateTransitionHistory: { total_duration_ticks: period, entities: [], reasons: [] },
            clockWindows: { 'inserter:1': [{ start: 0, end: 4 }] },
        };
        show(<TimingResults active config={real_config} alternatives={[clock]} selected_index={0} onSelect={() => {}}
            recommended_index={0} running={false} details={null} search={null} pending={[]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Flow replay' }));
        const tick = () => Number(document.querySelector<HTMLInputElement>('[data-tick-input]')!.value);
        const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
        // Manual stepping still reaches end_tick (120) and readout shows the period (/ 120, not / 121)
        expect(screen.getByRole('slider', { name: 'Playhead tick scrubber' }).getAttribute('aria-valuemax')).toBe(String(period));
        expect(document.querySelector('[data-transport]')?.textContent).toContain(`/ ${period}`);
        expect(document.querySelector('[data-transport]')?.textContent).not.toContain(`/ ${period + 1}`);

        // Playing at 1x (60 ticks/s) wraps at exactly 120 ticks (2000 ms), not 121
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        advance(1984);
        expect(tick()).toBe(period - 1);
        advance(16);
        expect(tick()).toBe(0);
        // After a second full period it lands on tick 0 again with no 1-tick drift
        advance(2000);
        expect(tick()).toBe(0);
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    } finally {
        vi.useRealTimers();
    }
});
