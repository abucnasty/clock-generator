import type { Config } from 'clock-generator/browser';
import { ChestType } from 'clock-generator/light';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { drill } from '@/test/fixtures';
import { entityNumbers, pastedUnits, SAMPLE_BLUEPRINT } from '@/test/pastedBuild';
import { startWorker, withCoreBackend } from '@/test/simulationWorker';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';
import { buildChangesOf } from './buildChanges';
import { configToFormData, formDataToConfig } from './configForm/configMapping';
import * as edits from './configForm/edits';
import type { ConfigFormData } from './configForm/formData';
import { applyRepeatedUnitConversion } from './configForm/repeatedUnitConversion';
import { configKeyOf, generatedForOf, isStale } from './resultsStaleness';
import { encodeShareLink } from './shareLink';

const plain = (config: Config): Config => {
    const build = structuredClone(config);
    delete build.pasted_build;
    for (const row of [...build.machines, ...build.inserters, ...build.belts, ...build.chests ?? [], ...build.drills?.configs ?? []]) delete row.entity_number;
    return build;
};
/** The build on the page, with a drill too */
const form = (): ConfigFormData => ({ ...configToFormData(pastedUnits()), drills: { configs: [drill(1, { entity_number: 501 }), drill(2, { entity_number: 502 })] } });
const numbers = (config: ConfigFormData) => entityNumbers(formDataToConfig(config));

describe('editing a build with entity numbers', () => {
    const kinds = ['machines', 'inserters', 'belts', 'chests', 'drills'] as const;

    it('each row keeps its number when rows are moved, removed or changed to another chest', () => {
        const before = numbers(form());
        expect(numbers(edits.reorderMachines(form(), 3, 0)).machines).toEqual([104, ...before.machines.slice(0, 3)]);
        expect(numbers(edits.reorderChests(form(), 0, 3)).chests).toEqual([...before.chests.slice(1), 401]);
        expect(numbers(edits.removeMachine(form(), 0)).machines).toEqual(before.machines.slice(1));
        expect(numbers(edits.removeInserter(form(), 1)).inserters).toEqual(before.inserters.filter((_, index) => index !== 1));
        expect(numbers(edits.removeDrill(form(), 0)).drills).toEqual([502]);
        for (const type of [ChestType.BUFFER_CHEST, ChestType.INFINITY_CHEST, ChestType.TANK]) {
            expect(numbers(edits.switchChestType(form(), 0, type))).toEqual(before);
        }
        expect(edits.removeMachine(form(), 0).pasted_build).toEqual({ blueprint: SAMPLE_BLUEPRINT });
    });

    it.each(kinds)('a duplicated row of the %s has no number', kind => {
        const before = numbers(form());
        const after = numbers(edits.duplicateEntity(form(), kind, 0));
        expect(after).toEqual({ ...before, [kind]: [...before[kind], undefined] });
    });
});

describe('the same build with and without its pasted blueprint', () => {
    const pasted = () => formDataToConfig(form());

    it('gives the same share link', async () => {
        const link = await encodeShareLink({ name: 'Gears', config: pasted() }, 'https://example.org/');
        expect(link).toBe(await encodeShareLink({ name: 'Gears', config: plain(pasted()) }, 'https://example.org/'));
    });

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

    it('a check and the conversion name the build by the page\'s key, and the kept rows keep their numbers', async () => {
        const source = configToFormData(pastedUnits('buffer-chest'));
        const config = formDataToConfig(source);
        const check = await request({ type: 'validate', requestId: 2, config });
        expect(check).toMatchObject({ recovery: { sourceConfigKey: configKeyOf(config), conversion: { kind: 'available', copies: 4 } } });
        const conversion = await ask({ kind: 'repeated-unit-conversion', config });
        if (conversion.kind !== 'available') throw new Error(conversion.reason.message);
        expect(conversion.plan.sourceConfigKey).toBe(configKeyOf(config));
        const applied = applyRepeatedUnitConversion(source, conversion.plan)!;
        expect(numbers(applied)).toEqual({ machines: [101], inserters: [201, 301], belts: [7], chests: [401], drills: [] });
        expect(applied.pasted_build).toEqual({ blueprint: SAMPLE_BLUEPRINT });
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
