import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateClockAlternatives, withoutOutsideSupply } from 'clock-generator';
import { config_paths, loadConfigFromFile } from 'clock-generator/testing';
import { selectedBeforeLastStep } from '@/test/lowerCounts';
import { selectedByPage } from '@/test/regionLayer';
import { withDeeperSearch } from '@/utils/deeperSearch';

afterEach(() => { vi.unstubAllGlobals(); });

describe('the page\'s generation of a build with repeated groups of machines', () => {
    it('grenade 240: moves the other group by the offset of the clock the page recommends before, as the engine\'s own generation does', async () => {
        const config = withDeeperSearch(withoutOutsideSupply(await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY)));
        const engine = selectedBeforeLastStep(generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } }));
        const { page } = await selectedByPage(config);
        expect([page.tightenInput?.maker, page.verdict, page.tightenInput?.region_layer?.shift]).toEqual(['region-layer', 'stable', { 'machine:3/region:2': -56 }]);
        expect([page.id, page.assessment.wake_ups_per_minute, page.deciders]).toEqual([engine.id, engine.assessment.wake_ups_per_minute, engine.deciders]);
        expect(page.clockWindows).toEqual(engine.result.clock_windows);
        expect(page.qualification).toBeDefined();
        expect(page.qualification).toEqual(engine.qualification);
    }, 600_000);
});
