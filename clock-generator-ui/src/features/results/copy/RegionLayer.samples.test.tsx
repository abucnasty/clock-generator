import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateClockAlternatives, withoutOutsideSupply } from 'clock-generator';
import { mergedWindowReplacementOf, tightenSelectedTaskOf } from 'clock-generator/light';
import { config_paths, loadConfigFromFile } from 'clock-generator/testing';
import { renderToStaticMarkup } from 'react-dom/server';
import { runPlannedTasks, startWorker } from '@/test/coreGeneration';
import { core_assets } from '@/test/coreWasm';
import { withDeeperSearch } from '@/utils/deeperSearch';
import { installFactsOf } from '@/worker/installFacts';
import { WiringList } from './InstallSteps';

afterEach(() => { vi.unstubAllGlobals(); });

type Generated = ReturnType<typeof generateClockAlternatives>;
const generated = new Map<string, Generated>();
/** The engine's own deeper generation of a sample, made once: two tests below read that of utility science 320, and neither changes it */
async function generatedByEngine(file: string) {
    const config = withDeeperSearch(withoutOutsideSupply(await loadConfigFromFile(file)));
    const engine = generated.get(file) ?? generateClockAlternatives(config, { logger: { log() {}, warn() {}, error() {}, debug() {} } });
    generated.set(file, engine);
    return { config, engine };
}

/** Compare one worker's actual Improve pass with native generation. Capture the tightening input separately. */
async function pageAndEngine(file: string) {
    const { config, engine } = await generatedByEngine(file);
    const send = await startWorker(core_assets);
    try {
        const planning = await send({ type: 'plan', runId: 1, config, streamLogs: false });
        const plan = planning.find(r => r.type === 'planned');
        if (!plan) throw new Error('Missing region plan');
        expect(plan.tasks).toContainEqual(expect.objectContaining({ id: 'region-layer', region_layer: true }));
        const dispatched: string[] = [];
        const { search, runs, rank } = await runPlannedTasks(config, plan, planning, async request => {
            dispatched.push(request.taskId);
            return send(request);
        });
        expect(search.request.stage).toBe('improve');
        expect(search.status).toBe('complete');
        expect(search.receipts[0]).toMatchObject({ kind: 'reply', ticket: { id: 'primary' } });
        expect(dispatched.slice(-2)).toEqual(['per-branch', 'region-layer']);
        expect(search.omissions.slice(-2)).toMatchObject([
            { id: 'takt-witness', reason: 'holds' }, { id: 'tighten-selected', reason: 'stage' },
        ]);
        const shipped = rank();
        const selected = shipped.alternatives[shipped.selected_index];
        const merged = mergedWindowReplacementOf(runs, selected);
        const tighten = tightenSelectedTaskOf({ tightenInput: selected.tightenInput }, merged?.windowMergeCost);
        const page = rank(true);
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
        await expect(JSON.stringify(tightenInput, null, 2) + '\n').toMatchFileSnapshot('../../../test/region-layer-tighten-input.json');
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

// The utility science build at 320 a second: its two halves about the cryogenic plant are copies of one another, and each arm
// of one half shares its decider with its turn partner in the other
describe('the controls a player wires for copied regions', () => {
    it('utility science 320: 11 deciders, one wiring row each, a turn pair on one row', async () => {
        const { engine } = await generatedByEngine(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
        const selected = engine.alternatives[engine.selected_index];
        const install = installFactsOf(selected.result);
        expect(selected.deciders).toBe(11);
        expect(install.wiring).toHaveLength(11);
        expect(install.drills).toEqual([]);
        const PARTNERS: [number, number][] = [[1, 11], [2, 12], [3, 20], [4, 18], [5, 14], [6, 16], [9, 17], [10, 21], [13, 19]];
        for (const [a, b] of PARTNERS) {
            expect(install.wiring.filter(ids => ids.includes(a) && ids.includes(b)), `inserters ${a} and ${b}`).toHaveLength(1);
        }
        // each row's description names every arm it switches
        for (const combinator of selected.result.schedule.inserter_combinators) {
            const description = selected.result.blueprint.entities.find(entity => entity.entity_number === combinator.entity_number)?.player_description ?? '';
            const named = description.split('\n').flatMap(line => {
                const match = /^Inserters? (\d+(?:, \d+)*): /.exec(line);
                return match ? match[1].split(', ').map(Number) : [];
            });
            expect(named.sort((x, y) => x - y), description).toEqual([...combinator.inserter_ids].sort((x, y) => x - y));
        }
        const html = renderToStaticMarkup(<WiringList install={install} movesOf={() => ({ items: [], route: '' })} />);
        expect(html.match(/data-wiring-line/g) ?? []).toHaveLength(11);
    }, 300_000);
});
