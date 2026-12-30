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
    expect(below.size).toBe(advancedCircuit.machines.length);
    expect([...above.keys()]).toEqual([...below.keys()]);
    for (const [id, rate] of below) expect(above.get(id)! / high).toBeCloseTo(rate / low, 9);
    // also far above it
    const far = await askTargetRates(at(1_000_000));
    for (const [id, rate] of below) expect(far.get(id)! / 1_000_000).toBeCloseTo(rate / low, 9);
});
