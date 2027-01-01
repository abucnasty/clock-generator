import { computeMachineTargetRates, FactorioDataService, type Config, type FactorioData } from 'clock-generator/browser';
import advancedCircuit from 'clock-generator/resources/config-samples/intermediates/advanced-circuit/advanced-circuit-240.json';
import data from 'clock-generator/resources/data-filtered.json?raw';
import { beforeAll, expect, it, vi } from 'vitest';
import { askTargetRates } from './machineRates';

vi.mock('@/worker/engineClient', () => ({ askEngine: async ({ config }: { config: Config }) => computeMachineTargetRates(config) }));
beforeAll(() => { FactorioDataService.initialize(JSON.parse(data) as FactorioData); });

it('gives each machine the same share just below and just above what the machines can make together', async () => {
    const at = (items_per_second: number) => ({ ...advancedCircuit, setpoint: { ...advancedCircuit.setpoint, items_per_second } }) as unknown as Config;
    // its plastic is enough for 275.171875 a second
    const low = 275.1718, high = 275.1719;
    expect(() => computeMachineTargetRates(at(high))).toThrow(/No clock can hold/);
    const below = await askTargetRates(at(low)), above = await askTargetRates(at(high));
    expect(below.error).toBeNull();
    expect(above.error).toBeNull();
    expect(below.rates.size).toBe(advancedCircuit.machines.length);
    expect([...above.rates.keys()]).toEqual([...below.rates.keys()]);
    for (const [id, rate] of below.rates) expect(above.rates.get(id)! / high).toBeCloseTo(rate / low, 9);
    // also far above it
    const far = await askTargetRates(at(1_000_000));
    expect(far.error).toBeNull();
    for (const [id, rate] of below.rates) expect(far.rates.get(id)! / 1_000_000).toBeCloseTo(rate / low, 9);
});

it('carries the engine reason when rates at the setpoint fail for a structural problem', async () => {
    const broken = {
        ...advancedCircuit,
        machines: [
            ...advancedCircuit.machines,
            { id: 99, recipe: { name: 'iron-plate', quality: 'normal' }, productivity: 0, crafting_speed: 2, prototype: 'electric-furnace', quality: 'normal' },
        ],
    } as unknown as Config;
    const answer = await askTargetRates(broken);
    expect(answer.rates.size).toBe(0);
    expect(answer.error).toContain('Machine 99');
    expect(answer.error).toContain('missing');
});
