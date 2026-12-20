import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClockAlternativesPlan, Config } from 'clock-generator/browser';
import { generate } from '../test/coreGeneration';
import { core_assets } from '../test/coreWasm';
import type { ClockAlternativeRunView } from './resultTypes';

// The engine's plan, with its primary's first clock marked as one with no enable windows, as the engine marks a clock whose
// controls switch nothing (the engine's own test makes such a clock and checks its mark)
const wrapped = vi.hoisted(() => ({ calls: 0 }));
vi.mock('clock-generator/worker-engine', async importOriginal => {
    const actual = await importOriginal<typeof import('clock-generator/worker-engine')>();
    return {
        ...actual,
        planClockAlternatives: (...args: Parameters<typeof actual.planClockAlternatives>): ClockAlternativesPlan => {
            wrapped.calls++;
            const plan = actual.planClockAlternatives(...args);
            if (plan.primary === null) return plan;
            const [first, ...rest] = plan.primary.alternatives;
            return { ...plan, primary: { ...plan.primary, alternatives: [{ ...first, ranking: { ...first.ranking, no_enable_windows: true } }, ...rest] } };
        },
    };
});

afterEach(() => { vi.unstubAllGlobals(); });

/** A gear wheel a second from a belt of iron plates onto a belt, in one assembling machine */
const lane = (name: string, infinite: boolean) => ({ ingredient: { name, quality: 'normal' }, stack_size: 4, ...(infinite ? { lane_end: { kind: 'infinite' } } : {}) });
const GEARS = {
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 }],
    belts: [
        { id: 1, type: 'transport-belt', lanes: [lane('iron-plate', true), lane('iron-plate', true)] },
        { id: 2, type: 'transport-belt', lanes: [lane('iron-gear-wheel', false), lane('iron-gear-wheel', false)] },
    ],
    inserters: [
        { id: 1, source: { type: 'belt', id: 1, near_lane: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16 },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 2 }, stack_size: 16 },
    ],
    chests: [],
} as unknown as Config;

describe('the worker\'s view of a clock with no enable windows', () => {
    it('carries the mark of its ranking to the page', async () => {
        const { results } = await generate(GEARS, core_assets);
        // the setup: the wrapper ran, and the plan has a primary
        expect(wrapped.calls).toBeGreaterThan(0);
        const completed = results[0].find(it => (it as { type?: string }).type === 'primary-completed') as { primary: ClockAlternativeRunView | null } | undefined;
        expect(completed?.primary).not.toBeNull();
        expect(completed!.primary!.alternatives[0].ranking.no_enable_windows).toBe(true);
    }, 120_000);
});
