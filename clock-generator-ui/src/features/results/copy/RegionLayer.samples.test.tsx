import { afterEach, describe, expect, it, vi } from 'vitest';
import { withoutOutsideSupply, type generateClockAlternatives } from 'clock-generator';
import { config_paths, loadConfigFromFile } from 'clock-generator/testing';
import { renderToStaticMarkup } from 'react-dom/server';
import { selectedByPage } from '@/test/regionLayer';
import { withDeeperSearch } from '@/utils/deeperSearch';
import { installFactsOf } from '@/worker/installFacts';
import { WiringList } from './InstallSteps';

afterEach(() => { vi.unstubAllGlobals(); });

type EngineClock = ReturnType<typeof generateClockAlternatives>['alternatives'][number];
type Thread = {
    once(event: 'message', take: (clock: EngineClock) => void): Thread;
    once(event: 'error', take: (error: Error) => void): Thread;
    once(event: 'exit', take: (code: number) => void): Thread;
};
const { process } = globalThis as unknown as {
    process: {
        getBuiltinModule(name: 'node:module'): { createRequire(url: string): { resolve(file: string): string } };
        getBuiltinModule(name: 'node:worker_threads'): Record<'Worker', new (code: string, options: object) => Thread>;
    };
};
const thread_class = process.getBuiltinModule('node:worker_threads').Worker;
const engine_file = process.getBuiltinModule('node:module').createRequire(import.meta.url).resolve('clock-generator');

// The engine's own generation on the native simulator, in a thread of its own: the page's worker generates the same build meanwhile
const ENGINE_THREAD = `
    const { parentPort, workerData: { engine_file, config } } = require('node:worker_threads');
    const logger = { log() {}, warn() {}, error() {}, debug() {} };
    const { alternatives, order } = require(engine_file).generateClockAlternatives(config, { logger });
    parentPort.postMessage(order.map(index => alternatives[index]).find(({ id }) => !id.startsWith('backward_scheduling')));
`;

const utilityConfig = async () => withDeeperSearch(withoutOutsideSupply(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS)));
let engine_clock: Promise<EngineClock> | undefined;
/** The clock the engine's own deeper generation of utility science 320 selects before Backward Scheduling: made once for two tests, each given a copy of its own */
async function selectedByEngine(): Promise<EngineClock> {
    if (engine_clock === undefined) {
        engine_clock = utilityConfig().then(config => new Promise((resolve, reject) => {
            new thread_class(ENGINE_THREAD, { eval: true, execArgv: [], workerData: { engine_file, config } })
                .once('message', resolve).once('error', reject)
                .once('exit', code => reject(new Error(`The engine's thread ended with code ${code} and no clock`)));
        }));
    }
    return structuredClone(await engine_clock);
}

describe('the page\'s generation of a build with repeated groups of machines', () => {
    it('utility science 320: lists one group\'s clock on both groups and recommends it, as the engine\'s own generation does', async () => {
        const generating = selectedByEngine();
        // a failure of the engine is told where the clock is awaited, after the page's generation
        generating.catch(() => {});
        const { page, tightenInput } = await selectedByPage(await utilityConfig());
        const engine = await generating;
        expect([page.tightenInput?.maker, page.verdict]).toEqual(['region-layer', 'stable']);
        expect([page.id, page.assessment.wake_ups_per_minute, page.deciders]).toEqual([engine.id, engine.assessment.wake_ups_per_minute, engine.deciders]);
        expect(page.clockWindows).toEqual(engine.result.clock_windows);
        expect(page.qualification).toBeDefined();
        expect(page.qualification).toEqual(engine.qualification);
        expect(tightenInput?.id).toBe(page.id);
        await expect(JSON.stringify(tightenInput, null, 2) + '\n').toMatchFileSnapshot('../../../test/region-layer-tighten-input.json');
    }, 600_000);
});

// The utility science build at 320 a second: its two halves about the cryogenic plant are copies of one another, and each arm
// of one half shares its decider with its turn partner in the other
describe('the controls a player wires for copied regions', () => {
    it('utility science 320: 11 deciders, one wiring row each, a turn pair on one row', async () => {
        const selected = await selectedByEngine();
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
