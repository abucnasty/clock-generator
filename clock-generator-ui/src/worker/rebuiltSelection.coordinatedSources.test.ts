import advancedCircuitSample from 'clock-generator/resources/config-samples/intermediates/advanced-circuit/advanced-circuit-240.json?raw';
import { afterEach, it, vi } from 'vitest';
import { ConfigSchema } from 'clock-generator/browser';
import { expectRebuiltSelection } from '@/test/simulationWorker';

// One of three files (rebuiltSelection.*): each generates for about a minute, and Vitest runs files side by side, not the tests of one
afterEach(() => { vi.unstubAllGlobals(); });

// Advanced Circuit keeps its earlier clock to preserve shared-copy recovery time.
it('rebuilds the CLI selection in a fresh worker for Coordinated Sources', async () => {
    await expectRebuiltSelection(() => import('clock-generator/browser'), ConfigSchema.parse(JSON.parse(advancedCircuitSample)), 'coordinated_sources', false);
}, 240_000);
