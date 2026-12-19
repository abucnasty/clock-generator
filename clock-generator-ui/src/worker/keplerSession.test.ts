import { expect, it, vi } from 'vitest';
import * as generator from 'clock-generator/browser';
import sample from '../../../clock-generator/resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json?raw';
import type { Config } from 'clock-generator/browser';
import { verifyComparison, type KeplerOpen } from './keplerSession';
import type { WorkerClockGenerator } from './workerViews';

it.each(['rate', 'invalid', 'stale'])('opens no comparison job on %s', async reason => {
    const expected = { runId: 1, requestId: 'r', ordinaryRevision: 'a', inputKey: 'k' };
    const session = { expected, factorio_data: '{}' } as KeplerOpen;
    const engine = {
        ConfigSchema: { safeParse: () => ({ success: reason !== 'invalid', data: {} }) },
        keplerInputKey: () => reason === 'stale' ? 'old' : 'k',
        proposeChest: () => ({ kind: 'abstain', reason: 'rate' }),
    } as unknown as WorkerClockGenerator;
    const open = vi.fn(() => { throw Error('unexpected job'); });
    const reply = await verifyComparison(engine, session, { ...expected, type: 'kepler-compare', config: {} as Config }, open);
    expect(open).not.toHaveBeenCalled();
    expect(reply.outcome).toMatchObject({ reason: reason === 'invalid' ? 'unsupported' : reason });
});

it('rejects unreduced rates and applies loader defaults before testing support', () => {
    const raw = JSON.parse(sample);
    delete raw.chests[1].item_filter;
    delete raw.inserters[0].source.pickup_length;
    raw.setpoint.items_per_second = { numerator: 4, denominator: 2 };
    expect(generator.ConfigSchema.safeParse(raw).success).toBe(false);
    raw.setpoint.items_per_second = { denominator: 1, numerator: 2 };
    const parsed = generator.ConfigSchema.parse(raw);
    expect(parsed.chests?.[1]).toMatchObject({ item_filter: [] });
    expect(parsed.inserters[0].source).toMatchObject({ pickup_length: 1 });
    expect(parsed.setpoint.items_per_second).toEqual({ numerator: 2, denominator: 1 });
});
