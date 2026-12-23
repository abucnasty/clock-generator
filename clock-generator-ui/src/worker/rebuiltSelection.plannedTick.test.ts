import plannedTickSample from 'clock-generator/resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-belt-chest.json?raw';
import { afterEach, it, vi } from 'vitest';
import { ConfigSchema } from 'clock-generator/browser';
import { expectRebuiltSelection } from '@/test/simulationWorker';

// Rebuilt-selection worker parity tests split across rebuiltSelection.* files so Vitest schedules them side by side.
afterEach(() => { vi.unstubAllGlobals(); });

it('rebuilds the CLI selection in a fresh worker for planned whole tick', async () => {
    await expectRebuiltSelection(() => import('clock-generator/browser'), ConfigSchema.parse(JSON.parse(plannedTickSample)), 'takt_batches_observed', true);
}, 240_000);
