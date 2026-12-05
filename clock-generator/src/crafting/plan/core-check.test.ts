import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../../config';
import { loadConfigFromFile } from '../../config/loader';
import { ConfigPaths } from '../../config/config-paths';
import { SimulationContext } from '../sequence/simulation-context';
import { PrepareStep } from '../runner/steps/prepare-step';
import { decodeCorpus } from './run-corpus';
import { installRunBackend, type RunBackend } from './run-backend';
import { craftsOfContext } from './unclocked-run';
import { prepareOnlyCounts } from './core-check';
import { validateConfig } from './validate-config';

/**
 * A stand-in for the core that answers a prepare-only request with TypeScript's own prepare of the config it is sent,
 * read back from the request's codec text: the route of the Check through the core, with no add-on.
 */
function preparingCore(requests: string[]): RunBackend['core'] {
    return {
        run: (text: string) => {
            requests.push(text);
            const request = JSON.parse(text) as { kind: string; config: string };
            const context = SimulationContext.fromConfig(decodeCorpus(request.config) as Config);
            new PrepareStep(context).execute();
            return JSON.stringify({ ok: true, kind: 'prepare_only', ticks: context.tick_provider.getCurrentTick(), crafts: [...craftsOfContext(context)] });
        },
    };
}

const refusingCore = (refused: string): RunBackend['core'] => ({ run: () => JSON.stringify({ ok: false, refused, panic: false }) });

afterEach(() => installRunBackend(undefined));

describe('the Check with a run backend installed in core mode', () => {
    it.each([
        ['automation science 240', ConfigPaths.AUTOMATION_SCIENCE_240],
        ['electromagnetic science 240, recycler belt fed', ConfigPaths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED],
    ])('%s: the prepare is asked of the core, and the check is the same as TypeScript alone', async (_name, file) => {
        const config = await loadConfigFromFile(file);
        const typescript = validateConfig(config);
        const requests: string[] = [];
        installRunBackend({ mode: 'core', core: preparingCore(requests), log: () => {} });
        expect(validateConfig(config)).toEqual(typescript);
        expect(prepareOnlyCounts()).toMatchObject({ asked: requests.length, answered: requests.length, fallback: {} });
        expect(requests.length).toBeGreaterThan(0);
        expect(requests.every(text => (JSON.parse(text) as { kind: string }).kind === 'prepare_only')).toBe(true);
    });

    it('a refusal of the core leaves the prepare to TypeScript, counted by reason, and the check is the same', async () => {
        const config = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        const typescript = validateConfig(config);
        installRunBackend({ mode: 'core', core: refusingCore('chest:1: not ported'), log: () => {} });
        expect(validateConfig(config)).toEqual(typescript);
        expect(prepareOnlyCounts()).toMatchObject({ answered: 0, fallback: { 'core refused: chest:1: not ported': 1 } });
    });

    it("a refusal of the core with an error of TypeScript's prepare is left to TypeScript too, which answers the config", async () => {
        const config = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        const typescript = validateConfig(config);
        const text = 'Simulation exceeded 1,000,000 ticks without reaching ready state';
        installRunBackend({ mode: 'core', core: refusingCore(text), log: () => {} });
        expect(validateConfig(config)).toEqual(typescript);
        expect(prepareOnlyCounts()).toMatchObject({ asked: 1, answered: 0, fallback: { [`core refused: ${text}`]: 1 } });
    });

    it('with no backend installed, the counts are none', () => {
        expect(prepareOnlyCounts()).toBeUndefined();
    });
});
