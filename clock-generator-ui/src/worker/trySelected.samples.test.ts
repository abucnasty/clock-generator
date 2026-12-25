import { afterEach, describe, expect, it, vi } from 'vitest';
import { generate } from '../test/coreGeneration';
import { core_assets as core } from '../test/coreWasm';
import { generateOnNode } from '../test/lowerCounts';

afterEach(() => { vi.unstubAllGlobals(); });

describe('a search that tries losses only on the clock it selects', () => {
    it.each([
        ['PROCESSING_UNIT_15_CHEST_FED', true], ['STONE_BRICK_120_DRILL_DIRECT_INSERT', true], ['IRON_ORE_VOIDER_400_EXACT_SPEED', true], ['LDS_240', true],
        // its makers decide on each verdict, so every clock is tried
        ['PRODUCTION_SCIENCE_120_TWO_BELTS', false],
    ] as const)('lists, tries and selects the same clocks of %s in the worker and on Node', async (sample, leaves_some) => {
        const { config_paths, loadConfigFromFile } = await import('clock-generator/testing');
        const config = await loadConfigFromFile(config_paths[sample]);
        const { results, listed, untried } = await generate(config, core, 1, undefined, undefined, undefined, true);
        const { selected, order } = results[0].at(-1) as { selected: string | null; order: string[] };

        const node = await generateOnNode(() => import('clock-generator/browser'), config);
        expect(listed[0]).toEqual(node.alternatives.map(it => it.id));
        expect(untried[0]).toEqual(node.alternatives.filter(it => it.untried_losses).map(it => it.id));
        expect(untried[0].length > 0).toBe(leaves_some);
        expect(untried[0]).not.toContain(selected);
        expect(selected).toBe(node.alternatives[node.selected_index].id);
        expect(order).toEqual(node.order.map(index => node.alternatives[index].id));
    }, 900_000);
});
