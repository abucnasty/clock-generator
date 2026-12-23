import frontStraightSample from 'clock-generator/resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json?raw';
import { afterEach, it, vi } from 'vitest';
import { ConfigSchema } from 'clock-generator/browser';
import { expectRebuiltSelection } from '@/test/simulationWorker';

afterEach(() => { vi.unstubAllGlobals(); });

it('rebuilds the CLI selection in a fresh worker when tightening keeps the earlier clock', async () => {
    const base = JSON.parse(frontStraightSample);
    const config = ConfigSchema.parse({
        ...base,
        inserters: base.inserters.map((ins: { id: number }) => ins.id === 3 ? { ...ins, stack_size: 3 } : ins),
    });
    await expectRebuiltSelection(() => import('clock-generator/browser'), config, 'time_study_windows', false);
}, 120_000);
