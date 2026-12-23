import { itemRef as fixtureItem } from 'clock-generator/light';
import frontStraightSample from 'clock-generator/resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json?raw';
import { afterEach, it, vi } from 'vitest';
import { ConfigSchema } from 'clock-generator/browser';
import { expectRebuiltSelection } from '@/test/simulationWorker';

// One of three files (rebuiltSelection.*): each generates for about a minute, and Vitest runs files side by side, not the tests of one
afterEach(() => { vi.unstubAllGlobals(); });

it('rebuilds the CLI selection in a fresh worker for accumulator', async () => {
    await expectRebuiltSelection(() => import('clock-generator/browser'), ConfigSchema.parse(JSON.parse(frontStraightSample)), 'coordinated_sources', true);
}, 240_000);

it('rebuilds the CLI selection in a fresh worker for phase-shifted batch', async () => {
    await expectRebuiltSelection(() => import('clock-generator/browser'), ConfigSchema.parse({
        setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 5, copies: 1 },
        machines: [{ id: 1, prototype: 'assembling-machine-3', recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 3.125, productivity: 0 }],
        inserters: [
            { id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1 }, stack_size: 16 },
            { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16 },
        ],
        belts: [{ id: 1, type: 'turbo-transport-belt',
            lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 3 }, { ingredient: null, stack_size: 3 }] }],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 100 }] }],
    }), 'phase_shifted_batch', true);
}, 240_000);
