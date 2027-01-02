// @vitest-environment happy-dom
import { act } from '@testing-library/react';
import { NodeChangeset, type ReactFlowProps, type useReactFlowStoreApi } from '@xyflow/react';
import { useEffect } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { FIT_PADDING } from '@/hooks/useFlowFitBounds';
import { configured } from '@/test/configured';
import { belt, build, infinityChest, inserter, machine, show } from '@/test/fixtures';
import { ConfigFlowDiagram } from './ConfigFlowDiagram';

const fitBounds = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true));
const flow_bridge: {
    props: ReactFlowProps | null;
    viewport_store: ReturnType<typeof useReactFlowStoreApi>['viewportStore'] | null;
} = vi.hoisted(() => ({ props: null, viewport_store: null }));

vi.mock('@xyflow/react', async importOriginal => {
    const flow = await importOriginal<typeof import('@xyflow/react')>();
    function MockReactFlow(props: ReactFlowProps) {
        const viewport_store = flow.useReactFlowStoreApi().viewportStore;
        useEffect(() => {
            flow_bridge.viewport_store = viewport_store;
            flow_bridge.props = props;
        });
        return <flow.ReactFlow {...props} />;
    }
    return {
        ...flow,
        useReactFlow: () => ({ ...flow.useReactFlow(), fitBounds }),
        ReactFlow: MockReactFlow,
    };
});

beforeEach(() => {
    fitBounds.mockClear();
    flow_bridge.props = null;
    flow_bridge.viewport_store = null;
});

const simple_build = build({
    machines: [machine(1)],
    belts: [belt(1)],
    chests: [infinityChest(1)],
    inserters: [
        inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }),
        inserter(2, { source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } }),
    ],
});

it('fits measured bounds again when the build diagram canvas resizes and ignores collapsed sizes', () => {
    show(configured(<ConfigFlowDiagram selection={null} onSelectionChange={vi.fn()} />, { config: simple_build }));
    const viewport_store = flow_bridge.viewport_store!;
    const props = flow_bridge.props!;
    expect(viewport_store).not.toBeNull();
    expect(props.nodes?.length).toBeGreaterThan(0);

    // Measure cards so useFlowFitBounds fits actual measured bounds on open
    fitBounds.mockClear();
    act(() => {
        flow_bridge.props?.onNodesChange?.(new NodeChangeset(props.nodes!.map(node => ({
            id: node.id,
            type: 'dimensions',
            dimensions: { width: 200, height: 168 },
        }))));
    });
    expect(fitBounds).toHaveBeenCalledWith(
        expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }),
        { padding: FIT_PADDING },
    );
    const measured_bounds = fitBounds.mock.calls.at(-1)![0];

    // Establish an initial non-zero canvas size, then collapse to zero width: collapsed size must not refit
    act(() => { viewport_store.setState({ width: 800, height: 450 }); });
    fitBounds.mockClear();
    act(() => { viewport_store.setState({ width: 0, height: 450 }); });
    expect(fitBounds).not.toHaveBeenCalled();

    // Resizing to a new non-zero canvas size fits the measured graph bounds again
    act(() => { viewport_store.setState({ width: 900, height: 500 }); });
    expect(fitBounds).toHaveBeenCalledTimes(1);
    expect(fitBounds).toHaveBeenCalledWith(measured_bounds, { padding: FIT_PADDING });
});
