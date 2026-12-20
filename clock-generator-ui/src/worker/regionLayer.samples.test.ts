import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateClockAlternatives, withoutOutsideSupply } from 'clock-generator';
import { combineClockAlternativeRuns, mergedWindowReplacementOf, tightenSelectedTaskOf } from 'clock-generator/light';
import { config_paths } from '../../../clock-generator/dist/config/config-paths.js';
import { loadConfigFromFile } from '../../../clock-generator/dist/config/loader.js';
import { runPlannedTasks, startWorker } from '../test/coreGeneration';
import { core_assets } from '../test/coreWasm';
import { withDeeperSearch } from '../utils/deeperSearch';

afterEach(() => { vi.unstubAllGlobals(); });

/** Compare one worker's actual Improve pass with native generation. Capture the tightening input separately. */
async function pageAndEngine(file: string) {
    const config = withDeeperSearch(withoutOutsideSupply(await loadConfigFromFile(file)));
    const engine = generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } });
    const send = await startWorker(core_assets);
    try {
        const planning = await send({ type: 'plan', runId: 1, config, streamLogs: false });
        const plan = planning.find(r => r.type === 'planned');
        if (!plan) throw new Error('Missing region plan');
        expect(plan.tasks).toContainEqual(expect.objectContaining({ id: 'region-layer', region_layer: true }));
        const dispatched: string[] = [];
        const { search, runs } = await runPlannedTasks(config, plan, planning, async request => {
            dispatched.push(request.taskId);
            return send(request);
        });
        expect(search.status).toBe('complete');
        expect(search.receipts[0]).toMatchObject({ kind: 'reply', ticket: { id: 'primary' } });
        expect(dispatched.slice(-2)).toEqual(['per-branch', 'region-layer']);
        expect(search.omissions.slice(-2)).toMatchObject([
            { id: 'takt-witness', reason: 'holds' }, { id: 'tighten-selected', reason: 'stage' },
        ]);
        const shipped = combineClockAlternativeRuns(runs, clock => clock.ranking);
        const selected = shipped.alternatives[shipped.selected_index];
        const merged = mergedWindowReplacementOf(runs, selected);
        const tighten = tightenSelectedTaskOf({ tightenInput: selected.tightenInput }, merged?.windowMergeCost);
        const page = combineClockAlternativeRuns(runs, clock => clock.ranking, true);
        return { page: page.alternatives[page.selected_index], engine: engine.alternatives[engine.selected_index], tightenInput: tighten?.input };
    } finally {
        await send({ type: 'core-end' });
    }
}

describe('the page\'s generation of a build with repeated groups of machines', () => {
    it('utility science 320: lists one group\'s clock on both groups and recommends it, as the engine\'s own generation does', async () => {
        const { page, engine, tightenInput } = await pageAndEngine(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
        expect([page.tightenInput?.maker, page.verdict]).toEqual(['region-layer', 'stable']);
        expect([page.id, page.assessment.wake_ups_per_minute, page.deciders]).toEqual([engine.id, engine.assessment.wake_ups_per_minute, engine.deciders]);
        expect(page.clockWindows).toEqual(engine.result.clock_windows);
        expect(page.qualification).toBeDefined();
        expect(page.qualification).toEqual(engine.qualification);
        expect(tightenInput?.id).toBe(page.id);
        await expect(JSON.stringify(tightenInput, null, 2) + '\n').toMatchFileSnapshot('../test/region-layer-tighten-input.json');
    }, 600_000);

    it('grenade 240: moves the other group by the offset of the clock the page recommends before, as the engine\'s own generation does', async () => {
        const { page, engine } = await pageAndEngine(config_paths.GRENADE_240_FILLS_BELT_EXACTLY);
        expect([page.tightenInput?.maker, page.verdict, page.tightenInput?.region_layer?.shift]).toEqual(['region-layer', 'stable', { 'machine:3/region:2': -56 }]);
        expect([page.id, page.assessment.wake_ups_per_minute, page.deciders]).toEqual([engine.id, engine.assessment.wake_ups_per_minute, engine.deciders]);
        expect(page.clockWindows).toEqual(engine.result.clock_windows);
        expect(page.qualification).toBeDefined();
        expect(page.qualification).toEqual(engine.qualification);
    }, 600_000);
});
