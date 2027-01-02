import type { Config } from 'clock-generator/browser';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { drill } from '@/test/fixtures';
import { pastedUnits, SAMPLE_BLUEPRINT } from '@/test/pastedBuild';
import { startWorker, withCoreBackend } from '@/test/simulationWorker';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';
import { buildChangesOf } from './buildChanges';
import { configToFormData, formDataToConfig } from './configForm/configMapping';
import type { ConfigFormData } from './configForm/formData';
import { configKeyOf, generatedForOf, isStale } from './resultsStaleness';

const plain = (config: Config): Config => {
    const build = structuredClone(config);
    delete build.pasted_build;
    for (const row of [...build.machines, ...build.inserters, ...build.belts, ...build.chests ?? [], ...build.drills?.configs ?? []]) delete row.entity_number;
    return build;
};
/** The build on the page, with a drill too */
const form = (): ConfigFormData => ({ ...configToFormData(pastedUnits()), drills: { configs: [drill(1, { entity_number: 501 }), drill(2, { entity_number: 502 })] } });

describe('the same build with and without its pasted blueprint', () => {
    const pasted = () => formDataToConfig(form());

    it('keeps its clocks up to date, and nothing is listed as changed', () => {
        const changed: Config = { ...pasted(), pasted_build: { blueprint: SAMPLE_BLUEPRINT, changed: true } };
        for (const [made_for, shown] of [[pasted(), plain(pasted())], [plain(pasted()), pasted()], [pasted(), changed]]) {
            expect(isStale(generatedForOf(made_for), configKeyOf(shown))).toBe(false);
            expect(buildChangesOf(made_for, shown)).toEqual([]);
        }
    });
});

describe('on the engine', () => {
    let request: (data: WorkerRequest) => Promise<WorkerResponse>;
    beforeAll(async () => {
        request = await startWorker([]);
        vi.unstubAllGlobals();
    });
    async function ask<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
        const response = await request({ type: 'query', requestId: 1, query });
        if (response.type !== 'answer') throw new Error(JSON.stringify(response));
        return response.answer as EngineAnswers[K];
    }

    it.each(['car', 'cargo-wagon', 'buffer-chest'] as const)('a check answers as for the build without the fields, copies included (%s)', async chest => {
        const config = pastedUnits(chest);
        expect(await request({ type: 'validate', requestId: 2, config })).toEqual(await request({ type: 'validate', requestId: 2, config: plain(config) }));
    });

    it('a check names the build by the page\'s key', async () => {
        const source = configToFormData(pastedUnits('buffer-chest'));
        const config = formDataToConfig(source);
        const check = await request({ type: 'validate', requestId: 2, config });
        expect(check).toMatchObject({ recovery: { sourceConfigKey: configKeyOf(config), conversion: { kind: 'available', copies: 4 } } });
    });

    it('a draft that the schema refuses opens without a damaged blueprint, saved or from a file', async () => {
        const { setpoint, machines, inserters, belts, chests, pasted_build } = pastedUnits();
        const draft = { setpoint: { ...setpoint, item: null }, machines, inserters, belts, chests };
        const good = { format: 2, ...draft, pasted_build };
        const damaged = { ...good, pasted_build: { blueprint: `${SAMPLE_BLUEPRINT.slice(0, 300)}!`, changed: true } };
        expect(await ask({ kind: 'saved-config', config: damaged })).toEqual({ problem: null, form: draft });
        expect(await ask({ kind: 'config-file', config: damaged })).not.toHaveProperty('pasted_build');
        expect(await ask({ kind: 'saved-config', config: good })).toMatchObject({ problem: null, form: { pasted_build: { blueprint: SAMPLE_BLUEPRINT } } });
        expect(await ask({ kind: 'config-file', config: good })).toMatchObject({ pasted_build: { blueprint: SAMPLE_BLUEPRINT }, setpoint: { item: null } });
    });

    it('makes the same clock when a caller gives it the fields', async () => {
        const units = pastedUnits();
        const one: Config = { ...units, setpoint: { ...units.setpoint, items_per_second: 0.4 }, machines: units.machines.slice(0, 1), inserters: units.inserters.slice(0, 2), chests: units.chests!.slice(0, 1) };
        const [clock, expected] = await withCoreBackend(() => import('clock-generator/browser'), engine => {
            const logger = { log() {}, warn() {}, error() {}, debug() {} };
            return [one, plain(one)].map(config => engine.generateClockForConfig(engine.ConfigSchema.parse(config) as Config, { logger }));
        });
        expect(clock.blueprint).toEqual(expected.blueprint);
        expect(clock.clock_windows).toEqual(expected.clock_windows);
    });
});
