import electricFurnaceSample from 'clock-generator/resources/config-samples/intermediates/electric-furnace/electric-furnace-20.json?raw';
import { afterEach, it, vi } from 'vitest';
import { ConfigSchema } from 'clock-generator/browser';
import { expectRebuiltSelection } from '@/test/simulationWorker';

// One of three files (rebuiltSelection.*): each generates for about a minute, and Vitest runs files side by side, not the tests of one
afterEach(() => { vi.unstubAllGlobals(); });

it('rebuilds the CLI selection in a fresh worker for planned whole tick', async () => {
    await expectRebuiltSelection(() => import('clock-generator/browser'), ConfigSchema.parse(JSON.parse(electricFurnaceSample)), 'takt_batches_observed', true);
}, 240_000);
