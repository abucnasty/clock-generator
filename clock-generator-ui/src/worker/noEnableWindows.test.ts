import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClockAlternativesPlan, Config } from 'clock-generator/browser';
import { generate } from '../test/coreGeneration';
import { coreAssets } from '../test/coreWasm';
import type { ClockAlternativeRunView } from './types';

// The engine's plan, with its primary's first clock marked as one with no enable windows, as the engine marks a clock whose
// controls switch nothing (the engine's own test makes such a clock and checks its mark)
const wrapped = vi.hoisted(() => ({ calls: 0 }));
vi.mock('clock-generator/browser', async importOriginal => {
    const actual = await importOriginal<typeof import('clock-generator/browser')>();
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

/** A gear wheel a second from an iron plate belt into a chest */
const GEARS = {
    setpoint: { item: 'iron-gear-wheel', items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: 'iron-gear-wheel', crafting_speed: 1, productivity: 0 }],
    belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: 'iron-plate', stack_size: 2, lane_end: { kind: 'infinite' } }] }],
    inserters: [
        { id: 1, source: { type: 'belt', id: 1, pickup_length: 1 }, sink: { type: 'machine', id: 1 } },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } },
    ],
    chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
} as unknown as Config;

describe('the worker\'s view of a clock with no enable windows', () => {
    it('carries the mark of its ranking to the page', async () => {
        const { results } = await generate(GEARS, coreAssets);
        // the setup: the wrapper ran, and the plan has a primary
        expect(wrapped.calls).toBeGreaterThan(0);
        const completed = results[0].find(it => (it as { type?: string }).type === 'primary-completed') as { primary: ClockAlternativeRunView | null } | undefined;
        expect(completed?.primary).not.toBeNull();
        expect(completed!.primary!.alternatives[0].ranking.no_enable_windows).toBe(true);
    }, 120_000);
});
