import { ChestType, ORDINARY_MODEL_VERSION, ItemSet, itemRef as fixtureItem, researchTemplateOf as templateOf, Option, tightenSelectedTaskOf, type TightenSelectedInput } from 'clock-generator/light';
import { core_assets } from '@/test/coreWasm';
import { applyRepeatedUnitConversion } from '@/utils/configForm/repeatedUnitConversion';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import automationSample from 'clock-generator/resources/config-samples/science/automation/automation-240.json?raw';
import grenadeSample from 'clock-generator/resources/config-samples/intermediates/grenade/grenade-240-fills-belt-exactly.json?raw';
import utilityMeteredSample from 'clock-generator/resources/config-samples/science/utility/utility-320-metered-takers.json?raw';
import utilityRegionSelection from '@/test/region-layer-tighten-result.json';
import militarySample from 'clock-generator/resources/config-samples/science/military/military-240.json?raw';
import ironScaffold from 'clock-generator/resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.scaffold?raw';
import ironSample from 'clock-generator/resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.json?raw';
import longHandedSample from 'clock-generator/resources/config-samples/intermediates/electronic-circuit/electronic-circuit-long-handed.json?raw';
import steelChestSample from 'clock-generator/resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-belt-chest.json?raw';
import ironLines from 'clock-generator/test-data/belt-join/converted-output-lines/iron-plate-80-car-chest.json?raw';
import madeScaffold from 'clock-generator/test-data/import/parts/chemical-blade.scaffold?raw';
import allResearchJson from 'clock-generator/test-data/import/parts/all-research.json?raw';
import chestChainScaffold from 'clock-generator/resources/config-samples/intermediates/productivity-module/productivity-module-80-chest-chain.scaffold?raw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyResearch, BeltConfigSchema, decodeBlueprintFileBrowser, encodeBlueprintFileBrowser, ChestConfigSchema, ConfigSchema, importBlueprint, InserterConfigSchema, MachineConfigurationSchema, MiningDrillConfigSchema, researchDifferences,
    type Config, type FactorioData, type ImportInputs, type NotMadeClock } from 'clock-generator/browser';
import { proofClocksOf, REFUSED_CONFIG_ERRORS, refusedConfigOf, type EngineAnswers, type EngineQuery, type LiveCoverage, type PrimaryCompletedResponse, type ValidationFailedResponse, type WorkerRequest, type WorkerResponse } from './types';
import { readConfigFile } from '@/utils/configForm/formConfig';
import { readSavedConfig, serializeConfig } from '@/features/configuration/build/savedBuild';
import { readSavedBuild } from '@/test/savedBuild';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import { createDefaultConfig, laneFieldUpdate, type ConfigFormData } from '@/utils/configForm/formData';
import { addBelt, duplicateEntity, enableChestRemoval, removeInserter, switchChestType } from '@/utils/configForm/edits';
import { updateInserter, updateSetpoint } from '@/features/configuration/editor';
import { applyPaste } from '@/utils/pastePreview';
import { targetToFill } from '@/utils/pasteTarget';
import { effectiveInserterStackSize } from '@/utils/inserterMetadata';
import { withPickupType } from '@/utils/pickupGeometry';
import { encodeShareLink } from '@/test/shareLink';
import { decodeShareLink, readShareHash } from '@/utils/shareLink';
import { outputChestIssues } from '@/utils/outputChestIssues';
import { problemsOf } from '@/utils/firstProblem';
import { buildValidationIssues, refusedInserterIdsOf, type ValidationDiagnostic } from '@/utils/buildValidation';
import { timelineRequestFor } from '@/utils/timelineRequest';
import { furnaceBuild } from '@/test/furnaceBuild';
import { withDeeperSearch } from '@/utils/deeperSearch';
import { generate } from '@/test/coreGeneration';
import { selectedClockView } from '@/test/lowerCounts';
import { generatedClocks, rebuildSelection, startWorker, withCoreBackend } from '@/test/simulationWorker';
import { automationRow, mergeable_automation_period, mergeable_automation_row, mergeableAutomationWindows, separatedAutomationWindows } from 'clock-generator/test-data';
import { engineSeams } from 'clock-generator/testing';
import regionLayerTightenInput from '@/test/region-layer-tighten-input.json?raw';
import { mixedEndsPickup, straightTurboPickup } from '@/test/straightTurboPickup';
import type { LaneRoleOfLane, PastedEntities, PlannedResponse, TaskCompletedResponse } from './types';
import { suppliedBeltConfig } from '../test/suppliedBelt';
import { byProductForm } from '../test/byProductBuild';
import type { ClockAlternativeView } from './resultTypes';
import { partOf } from '@/test/testPart';

const part = partOf('simulation.worker', 'generate', 'tighten');

/** Every response the worker posted in this test, in order */
let posted: WorkerResponse[];
/** Hands the worker a request and gives the last response it posted */
let send: (data: WorkerRequest) => Promise<WorkerResponse>;
/** Hands the current test's worker a request and gives every response it posted, cloned as across a thread boundary */
async function sendAll(data: WorkerRequest): Promise<WorkerResponse[]> {
    const from = posted.length;
    await send(structuredClone(data));
    return posted.slice(from).map(response => structuredClone(response));
}
const SHARED_PLAN = 'the five-copy military plan';

function ticketFor(run: number, id = 'primary', slot = 0, pass = 0) {
    return { run: String(run), attempt: 1, pass, stage: 'default', slot, id, try: 1, kind: 'execute' } as const;
}

if (part === 'main') it('retains a validation refusal before admission and accounts for the failed dispatch', async () => {
    const engine = await import('clock-generator/worker-engine');
    const choose = vi.spyOn(engine, 'admitBrowser');
    const construct = vi.spyOn(engine, 'planClockAlternatives');
    const config = {} as Config;
    const ticket = { ...ticketFor(70), dispatch: 1 };
    try {
        const error = await send({ type: 'plan', config, runId: 70, ticket, streamLogs: false,
            binding: { original: config, model: ORDINARY_MODEL_VERSION } });
        expect(error).toMatchObject({ type: 'error', ticket, message: expect.any(String) });
        expect(choose).not.toHaveBeenCalled();
        expect(construct).not.toHaveBeenCalled();
        expect(posted.filter(row => row.type === 'core-counts')).toMatchObject([{ ticket, work: { unknown: true } }]);
    } finally {
        vi.restoreAllMocks();
        await send({ type: 'core-end' });
    }
});

if (part === 'main') it.each([true, false])('admits the prepared plan before construction (supported %s)', async supported => {
    const engine = await import('clock-generator/worker-engine');
    const strip = vi.spyOn(engine, 'withoutOutsideSupply');
    const limit = vi.spyOn(engine, 'outputSwingLimitOf');
    const choose = vi.spyOn(engine, 'admitBrowser');
    const construct = vi.spyOn(engine, 'planClockAlternatives');
    const config = sampleConfig(steelChestSample);
    const ticket = { ...ticketFor(71), dispatch: 1 };
    try {
        const result = await send({ type: 'plan', config, runId: 71, ticket, streamLogs: false,
            binding: { original: config, model: supported ? ORDINARY_MODEL_VERSION : 'obsolete' } });
        expect(strip).toHaveBeenCalledOnce();
        expect(limit).toHaveBeenCalledOnce();
        expect(choose).toHaveBeenCalledOnce();
        expect(strip.mock.invocationCallOrder[0]).toBeLessThan(limit.mock.invocationCallOrder[0]);
        expect(limit.mock.invocationCallOrder[0]).toBeLessThan(choose.mock.invocationCallOrder[0]);
        expect(choose.mock.calls[0][0].normalized).toBe(strip.mock.results[0].value);
        const receipts = posted.filter(row => row.type === 'core-counts');
        expect(receipts).toHaveLength(1);
        expect(receipts[0].work?.unknown).toBe(true);
        if (supported) {
            expect(construct).toHaveBeenCalledOnce();
            expect(choose.mock.invocationCallOrder[0]).toBeLessThan(construct.mock.invocationCallOrder[0]);
            expect(posted.find(row => row.type === 'planned')?.admission).toEqual(choose.mock.results[0].value);
            expect(result.type).toBe('primary-completed');
            const continuing = choose.mock.results[0].value.owner;
            const changed = await send({ type: 'plan', config, runId: 71, streamLogs: false,
                ticket: { ...ticket, pass: 1, dispatch: 2 }, outputSwingWait: null,
                binding: { original: { ...config, overrides: { terminal_swing_count: 9 } }, model: ORDINARY_MODEL_VERSION, continuing } });
            expect(changed.type).toBe('error');
            expect(choose).toHaveBeenCalledOnce();
            expect(construct).toHaveBeenCalledOnce();
        } else {
            expect(construct).not.toHaveBeenCalled();
            expect(posted.some(row => row.type === 'planned')).toBe(false);
            expect(result).toMatchObject({ type: 'error', message: expect.stringContaining('Wrong ordinary model') });
        }
    } finally {
        vi.restoreAllMocks();
        await send({ type: 'core-end' });
    }
}, 60_000);

if (part === 'main') it('scopes plan, streams, counts and completion to an unrestricted pass', async () => {
    const config = sampleConfig(steelChestSample);
    const ticket = { ...ticketFor(67, 'primary', 0, 2), dispatch: 1 };
    const offset = posted.length;
    await withCoreSession(send, async () => {
        const response = await send({ type: 'plan', config, runId: 67, ticket, binding: { original: config, model: ORDINARY_MODEL_VERSION }, streamLogs: true,
            streamFills: true, keepProofReplay: true, outputSwingWait: null });
        const messages = posted.slice(offset);
        expect(messages.map(message => message.type)).toEqual(expect.arrayContaining(['planned', 'core-counts', 'fill-report']));
        for (const message of messages) expect(message).toMatchObject({ runId: 67, ticket });
        const receipts = messages.filter(message => message.type === 'core-counts');
        expect(receipts).toHaveLength(1);
        expect(receipts[0]).toMatchObject({ work: { unknown: true, calls: expect.any(Number), members: expect.any(Number) } });
        expect((receipts[0] as unknown as { work: { calls: number } }).work.calls).toBeGreaterThan(0);
        expect(response).toMatchObject({ type: 'primary-completed', resumeEvidence: { saved: { wait: null } } });
        const duplicate = { type: 'plan' as const, config, runId: 67, ticket, streamLogs: false };
        await expect(send(duplicate)).rejects.toThrow('No worker response for plan');
        await send({ type: 'core-end' });
        await expect(send({ ...duplicate, ticket: Object.assign({}, ticket, { dispatch: 2 }) }))
            .rejects.toThrow('No worker response for plan');
    });
}, 60_000);

if (part === 'main') it('echoes each request on a fresh worker whose initialization failed', async () => {
    const config = sampleConfig(automationSample);
    const request = await startWorker([], '{');
    for (const run_id of [71, 72]) {
        const ticket = ticketFor(run_id);
        expect(await request({ type: 'plan', config, runId: run_id, ticket, streamLogs: false }))
            .toMatchObject({ type: 'error', runId: run_id, ticket });
    }
});

if (part === 'main') it('forwards simulator fill reports only for requests with a subscriber', async () => {
    const config = sampleConfig(steelChestSample);
    await withCoreSession(send, async () => {
        const planned = await send({ type: 'plan', config, runId: 58, streamLogs: false, streamFills: true });
        expect(planned.type).toBe('primary-completed');
        const reports = posted.filter(response => response.type === 'fill-report');
        expect(reports.length).toBeGreaterThan(0);
        for (const response of reports) {
            expect(response.runId).toBe(58);
            expect(response.report).toMatchObject({ window_cycle_ticks: expect.any(Number), held_off: expect.any(Number) });
        }

        const unobserved = await send({ type: 'plan', config, runId: 59, streamLogs: false });
        expect(unobserved.type).toBe('primary-completed');
        expect(posted.filter(response => response.type === 'fill-report')).toEqual(reports);
    });
}, 60_000);

// The pasted supercapacitor blueprint, split into lines for the source file.
const supercapacitor_paste =
    '0eNrtXVFzo7oO/i95bnZs2cZmH87fuA9ndjokYbvMISSXkJ7b2el/v4akhSYYJKXTc0gysw8boJ+QLEuyLJnfs0W+T7dlVlSz779' +
    'n2XJT7Gbf//w922VPRZLX14pknc6+zxZp4m/OHmb/3Sd5Vr34S3n6lBarpHyZvT7MsmKV/m/2Xb7+eJilRZVVWXpAan68PBb79SI' +
    't/QMPb4hZ8TMr/K358le6qzzydrPzf+aJeKo11DfzMPN05hB9Mw2Fw/OPu7SqsuJpVz9XpuvNc/q49/fyKi3T1WNWpWt/62eS79K' +
    'H2eHy4U2OdNM8XVblpsiW82VWLvdZTXu52dciACEeZuvNqn4uqeZ5mjRv1jL3+vpwxhK8s7SrkuVf86zYpaWnOsSSaVjql+UZAfV' +
    'OoNqXi828KpNit92U1XyR5oOS0w2ZVVZ6lpv7ugdeM95fnQI7NDeGoQHwqRqwSCp/6eXCYY/QfMBUNNmiNQF4muyImgw0TY5P4Pe' +
    'e2/Kp9BJZBQioAQIPs+plexjf7b7qY0cKtA7od0L2U3Vgudlu03K+zZMqbUdfckZfSvTw6xONRg6/BOL46xM1Gxl/qRgcaL4pk5o' +
    'x/upTx98P/K7yBmCRlJcOvyHPHjMwPIjZExG1wb2RU9HZmPXhWza+QeE7Nr5G4cdsfIXBB8HGBxS+ZONLFD6w8QUKX3HxIUbhaza' +
    '+Q+EbNr5F4bPnL6DmL7DnL6DmL7DnL6DmL5zO33yTrPp8UYurzjzRmBFV+BCkJSMZLqgq92mf21A9K7pttk3P6cdv9PVACHSEyrO' +
    'nX9V8k+U1TFouPdHkKW2Wj/51/JXEizQ96Pipo+t9y9ZW1C83rzbzg2cbes1aS/uwWrvwvioOYuhgfOQFcJCsd+bZqsP7bpumq7n' +
    'nap+nczWw5D78uf/r4jErnv1bbvyNBq795QXWhEKz76JmpfdOExD86ONUM6SG8g3KMJBlYDwicuAShz19HaMeJ91mX4VmnaW/Ps7' +
    'pK8dAVgHBxBcIRrAEowX99XHeUssPyEN4rl8cGrCWSop3nXOjpuq4Cs9fmgXYkLGSSGOlFVqInTe1Aa41Bww1ibUZGZIOYGDu6oj' +
    'zdiIAZhlguGmpHZrV0GzUMeftoB/MCAbYedgooQ9bcrBRIZ0BtBibGK4PgjA55Af1Q3CuGdjni61+7NHJIj+E330QER4iELsYi4c' +
    'IDYAjexUpMWm2sFcx8WjEJeE6Qq5IEFhVbtKsSgqrZtKsAoHVYzw0VVYJ9hnCCYdeGxppDrbBYdPTnxIu2j2IqPkTqWnxWWT5BFA' +
    'ZuIjhCvSHKI6a7ohaT7BbJ3k+z5P1dojKMVW83OSbsslvNEr85FX7m3ARWG0kSP9Pi8gYI62xTtZJhUX9hNJS2kg7IYx2xigdRTa' +
    'OnPX3k3oK9G2hiQtE0pN3RnhHK9nDjAt+LcJ66ZPc8EStl1UEVmHSPsnqcVbNdQRVlmHbTdjWojIhNiKId9qBnLUXiHcwAxf0A9b' +
    'hi1ZM2NrVpPzQ1Ombx0X6K3nODl7iMKyPRVr9vSn/OibGV+/7sE9lmhbHX7VzORRfPKZFssjrx+pceXvZE1i9v9DPrNxVj2151ZH' +
    'R56ys/PDNWq6aJ+ZJ8VL9yoqnWePDCs9rvb8r6h/rbVImVf2+sz/qNBJ209rGBMWcdizqBIXVSTsuRw4CoqEZ2EcB6LM8whQIhG2' +
    'oQ3hjexKyTnX8qJvBLeO4aghn+ASQCkLfh+nQEBw34AgZXxtOg/bVEjnHlhdu+9nFfAK4arjW+h33KNbJk3dp2bIuFyv6KLi3lKZ' +
    'HX2dlWXuXozPr8ZJlmqxq71Z5wru3B5uL3mN5f5m114MT03OQNWO829dbJ8k2WWa1U3u789j+WbEp142LDEzmbennsZfHc72x80l' +
    'zWgfntO7M6dAdCN5RwTs6ZCFiRLrMXUe8HgOB1WnHzjG5uHugCq7XLMeE+m43mIm4tUg5Ziwb3YUb6HHEGC24j5aXnGXPJKQ/dQS' +
    'rNO3VREyvHJExKmEyUEtPLUdtKSItoRSSTyKwGyoFof1noLrGYQKua56+UihquFoXMB8CeoYse4JXbJDqBefjzHuQ2juK1HUsiCG' +
    '70UvC4NuUxEl24PZmVcQQ1vum2a0Jy7KVF5kjkcJxxqNve/nW3UU8UskEo0V0UuKr6DpoMoQmGWi4XJGUgOa2CWZ7McazqSCvI4E' +
    'gpSYHsB3eeTt+UuKL2mGgNLG3s1ES7LgcyAzfvN2QliPIQ7x+66JzDP1Gdu7KUXMuRw0cCIKBm/YCXXaaK7GrJTjqcnxu2+65/n/' +
    'ZMgpG/T2MtVbIs/5VhA+Ey/bjJOCTzQDhBiCcTl61se10775Bzj3cIiuSw5wJi9Nhy1x2hwd2H//fzIr2pIDel8O37cBAkW+vJ+i' +
    '0/Q6VeMLpqSpfVuIpwaEnZ6iJQkKMxwj5O0WvNQV1YZa20+77s6bTGPYgEaVGA9ARV/Frk6+z/fr9gJMr9xQhf6DggqFmbkVJhS/' +
    'lb4khy+2l0hdwxGsjkspgO0BBE5rV33R0t8n3DcbntIFKRbCyeqxrXXZ6loPRsb6S5b8iHzSlqVloFfNJhCK2Tvf0oOs77aH4Ote' +
    'nJUMlFarBW2rgYLuQLPFnQXXQ7D3ReiZIzRkW3AlN2nAG6Z6MqUUXse0PrtxBaorDmHg6pdPfj02nmODm8z1/8o/nTzS9gAXM0Gk' +
    'BmPCycyjDqDUz9xx92LYZyRBkbxHcrQuSekReR5w4J2EIYVYUPj/wFhuxpCHXykThExL7R8dwRkfcq0m96AiL74i42WXoDZMdGqy' +
    'Tig09wLH9+0XuXk/3hYEM4ugbsFeStYkI8dNp99uNO/qIWtncESDqqA8ZAZ+CQFnFk5NjhhCD2yqEE2LAjm6wdM6EGZ98E18Bk0+' +
    'jAUdNmUaE0ht364W70egm48dGsF6MmCFwdaMCt4I9AZAGzo53cMLpGd9TNSedM4Ow8Wb8VuyMWxoSMmrH67XS1kpzvHb8ide6/wT' +
    '16Z6bI4S0ltryCjHV01jG5nKMSv+FV1iWUP0bh7fGAgxFHHBkW5y17AFB5iGs41MIHPYrEefYtCjTPqpLIg6yUeJKVoHkk2wUuYO' +
    'McZSNEpfuDjjF5gs5y5y+gC1mwaczBM2c+BLJUZdISpI1c3zPtQU9VitMVpz4VrgOz3Cv0DgTZMzWS2TyJxZ8CgKn+YjjbVrQiS+' +
    'OYob/ufAIdRnTuwEUXNoRF4+fMdohIqY9qIbAq5p2jBaTPSGMNuPG9gIFPdoxhEY6VImlOm2E+boSS8bZK+q0F2IsbAPyYStqtKU' +
    'ByKerqNEWBxDjJ4EpdR0LHxCKwOu0Q2kQCMegryPOBWEovMpp8xoReJ12FAcCf/ioisIJP92L7TjYEQ6b4WDsZclR6PtSdv+2Vkv' +
    'qKKqv/EwkSMl4z+gf+EYckL+lrRzxa1hA+Jx2B1zwv6cNhA9qtxSH9ITxRe3jWBXZcn5c8Lcf1gbOh7VBGjxX7S7E534nfJFU/tL' +
    'LxazgjyFRp7s2aCWgbkeomKzZjsPGRZodM3TgX6/ZQO9A1vKyDmQAiZakPv0o3GdJcpt78XgxLpKyFaHkiRB/fmSHHUWaUeQvmWs' +
    'gJq6BcPCDhoGvTBGYMhw9EJ+qB8vN1rvu9+Z0vCL8OESotWHO9+m2zJqKiGcP37y1iSA2GowQYIV0r6//BwGH3dM=';

if (part === 'main') it('records clock and plan timelines for the pasted supercapacitor build at 960/11', async () => {
    const all = templateOf('all-finite-research')!;
    const research = { profile: all.name, template: all.id, bonuses: all.bonuses };
    const pasted = await ask({ kind: 'pasted-blueprint', text: supercapacitor_paste, inputs: { research, answers: {} } });
    if (pasted.kind !== 'build' || !Option.isSome(pasted.suggested_target)) throw new Error('The paste did not yield a target build.');
    const selections = { machines: true, drills: true, inserters: true, belts: true, chests: true, target: true };
    const form = applyPaste(createDefaultConfig(), pasted, selections, targetToFill(pasted.suggested_target.value),
        { research: pasted.research, copy_offset: pasted.copy_offset });
    const config = formDataToConfig(updateSetpoint(form, 'items_per_second', { numerator: 960, denominator: 11 }));
    expect(config.setpoint).toMatchObject({ item: fixtureItem("supercapacitor"), copies: 1, items_per_second: { numerator: 960, denominator: 11 } });
    expect(config.output_lines).toBeDefined();
    expect(config.fluid_topology).toBeDefined();

    for (const mode of ['clock', 'plan'] as const) {
        const window_cycle_ticks = 10648;
        const recording = await ask({ kind: 'timeline-recording', request: {
            config, mode, window_cycle_ticks, terminal_swing_count: 1, windows: {},
        } });
        expect(recording).toMatchObject({ mode, window_cycle_ticks, end_tick: window_cycle_ticks, truncated: false });
        expect(recording.entities.filter(entity => entity.type === 'machine')).toHaveLength(7);
        expect(recording.events.some(event => event.kind === 'craft-complete')).toBe(true);
    }
});

if (part === 'main') describe('Check for a blacklisted steel chest feeder', () => {
    const blacklisted = (filters: string[]) => {
        const sample = sampleConfig(steelChestSample);
        return ConfigSchema.parse({ ...sample, inserters: sample.inserters.map(arm => arm.id === 1
            ? { ...arm, filter_mode: 'blacklist', filters: filters.map(name => fixtureItem(name)) } : arm) });
    };

    it('names the feeder and the blacklist before preparation', async () => {
        const message = "Inserter 1 takes from Belt 1 and drops into Chest 1. Its blacklist excludes every item on Belt 1. "
            + "Remove iron plate from Inserter 1's blacklist.";
        expect(await validate(331, blacklisted(['iron-plate']))).toMatchObject({
            type: 'validation-failed', requestId: 331, message, diagnostics: [{ kind: 'inserters', ids: [1], message }],
        });
    });

    it('passes when the blacklist allows the input or has no entries', async () => {
        const cases = [
            { name: 'the blacklist permits iron plate', filters: ['copper-plate'] },
            { name: 'iron plate is removed from the blacklist', filters: [] },
        ];
        for (const { name, filters } of cases) {
            expect(await validate(332, blacklisted(filters)), name).toMatchObject({ type: 'validated' });
        }
    });

    it('passes when a steel chest has no feeder and the machine has its own iron plate supply', async () => {
        const sample = blacklisted(['iron-plate']);
        const config = ConfigSchema.parse({
            ...sample,
            chests: [...sample.chests!, { id: 4, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 100 }] }],
            inserters: [...sample.inserters.filter(arm => arm.id !== 1),
                { id: 5, source: { type: 'chest', id: 4 }, sink: { type: 'machine', id: 1 } }],
        });
        expect(await validate(333, config)).toMatchObject({ type: 'validated' });
    });
});

async function withCoreSession<T>(request: typeof send, action: () => Promise<T>) {
    try {
        return await action();
    } finally {
        await request({ type: 'core-end' });
    }
}

// Independent cases get a fresh worker before the test installs any spies on its imports.
beforeEach(async ({ task }) => {
    if (task.suite?.name === SHARED_PLAN) return;
    posted = [];
    send = await startWorker(posted);
});
afterEach(() => { vi.unstubAllGlobals(); });

const validate = (request_id: number, config: Config) => send({ type: 'validate', requestId: request_id, config });
async function refusalOf(request_id: number, config: Config) {
    const response = await validate(request_id, config);
    expect(response.type).toBe('validation-failed');
    return response as ValidationFailedResponse;
}

const queryWorker = (request_id: number, query: EngineQuery) => send({ type: 'query', requestId: request_id, query });

/** The engine's answer to a query, which must be an answer */
async function ask<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = await queryWorker(90, query);
    expect(response.type).toBe('answer');
    return (response as unknown as { answer: EngineAnswers[K] }).answer;
}

const sampleConfig = (text: string) => ConfigSchema.parse(JSON.parse(text));
const openFile = (config: unknown) => ask({ kind: 'config-file', config });
const openSaved = (config: unknown) => ask({ kind: 'saved-config', config });

/** What the editor asks of the build live, before any Check (the 'inserter-coverage' query of useInserterValidation) */
const coverageOf = (config: Config) => ask({ kind: 'inserter-coverage', config });

function gearAssembler(prototype?: 'assembling-machine-3') {
    const machine = prototype ? { prototype, crafting_speed: 1.25 } : { crafting_speed: 1 };
    return {
        setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, ...machine, productivity: 0 }],
    };
}

if (part === 'main') describe('belt-fed rocket cargo', () => {
    const silo = (recipe_quality: 'normal' | 'rare', item = 'rocket-fuel') => ConfigSchema.parse({
        setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1 },
        machines: [],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem(item), stack_size: 4, lane_end: { kind: 'dead_end' } }, { ingredient: null, stack_size: 4 }] }],
        inserters: [{ id: 7, source: { type: 'belt', id: 1, pickup_length: 1, near_lane: 1, pickup_layout: 'side-straight' },
            sink: { type: 'chest', id: 3 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 }],
        chests: [{ id: 3, type: 'rocket-silo', recipe_quality }],
    });
    const recipe_message = "This inserter feeds the rocket silo's recipe. Only cargo loading from a belt is clocked.";

    it('names only the matching recipe feed in paste refusals', async () => {
        const normal = silo('normal');
        const both = { ...normal,
            belts: [...normal.belts, { ...normal.belts[0], id: 2, lanes: silo('normal', 'iron-plate').belts[0].lanes }],
            inserters: [...normal.inserters, { ...normal.inserters[0], id: 8, source: { ...normal.inserters[0].source, id: 2 } }],
        };
        expect(await ask({ kind: 'paste-refusals', config: both })).toEqual([
            { kind: 'scope', inserter_ids: [7], text: expect.stringContaining(recipe_message) },
        ]);
    });

    it('checks a build whose belt has an empty lane beside the silo', async () => {
        const lane = (name: string) => ({ ingredient: name ? fixtureItem(name) : null, stack_size: 4, lane_end: { kind: 'dead_end' } });
        const config = ConfigSchema.parse({
            ...gearAssembler('assembling-machine-3'),
            belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [lane('iron-plate'), lane('')] }],
            inserters: [
                { id: 1, source: { type: 'belt', id: 1, pickup_length: 1, near_lane: 1, pickup_layout: 'side-straight' },
                    sink: { type: 'machine', id: 1 }, prototype: 'fast-inserter', stack_size: 2 },
                { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 3 }, prototype: 'fast-inserter', stack_size: 1 },
            ],
            chests: [{ id: 3, type: 'rocket-silo', recipe_quality: 'normal' }],
        });
        expect(await validate(334, config)).toMatchObject({ type: 'validated' });
    });

    it('names an unknown item and its quality when a buffer chest is filtered to it', async () => {
        const config = ConfigSchema.parse({
            setpoint: { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 },
            machines: [],
            belts: [],
            chests: [
                { id: 1, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 100 }] },
                { id: 2, type: 'buffer-chest', storage_size: 1, item_filter: fixtureItem("my-mod-item", "uncommon"), prototype: 'steel-chest' },
            ],
            inserters: [{ id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'chest', id: 2 }, stack_size: 1 }],
        });
        expect(await validate(335, config)).toMatchObject({
            type: 'validation-failed', message: expect.stringContaining('"my-mod-item" (uncommon quality)'),
        });
    });

    it('accepts plate in live coverage', async () => {
        expect(await coverageOf(silo('normal', 'iron-plate'))).toMatchObject({ refusal: null, refusal_inserters: [] });
    });

    it('adds and clears the live refusal after editing only the silo recipe quality', async () => {
        const config = silo('rare');
        const matched = { ...config, chests: silo('normal').chests };
        expect(await coverageOf(config)).toMatchObject({ refusal: null, refusal_inserters: [] });
        expect(await coverageOf(matched)).toMatchObject({ refusal: expect.stringContaining(recipe_message), refusal_inserters: [7] });
        expect(await coverageOf(config)).toMatchObject({ refusal: null, refusal_inserters: [] });
    });
});

if (part === 'main') describe('a machine that drops straight into a rocket silo beside a drill', () => {
    const text = encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [
        { entity_number: 1, name: 'rocket-silo', position: { x: 0.5, y: 0.5 }, recipe: 'rocket-part' },
        { entity_number: 10, name: 'recycler', position: { x: 1, y: 7 }, direction: 0 },
        { entity_number: 11, name: 'stack-inserter', position: { x: 0.5, y: 9.5 }, direction: 8, quality: 'legendary' },
        { entity_number: 12, name: 'infinity-chest', position: { x: 0.5, y: 10.5 }, infinity_settings: { filters: [{ index: 1, name: 'scrap', count: 50, mode: 'at-least' }] } },
        { entity_number: 30, name: 'electric-mining-drill', position: { x: 6.5, y: 0.5 }, direction: 12 },
    ] } } as unknown as Parameters<typeof encodeBlueprintFileBrowser>[0]);
    const says = 'Machine 1 drops straight into rocket silo 1. The clock generator cannot clock that yet.';
    const imported = async () => {
        const build = await ask({ kind: 'pasted-blueprint', text, inputs: { research: JSON.parse(allResearchJson), answers: { 'drill-ore:30': fixtureItem('iron-ore') } } });
        if (build.kind !== 'build') throw new Error('Expected the imported build');
        const { machines, drills, inserters, belts, chests } = build;
        return ConfigSchema.parse({ setpoint: { item: fixtureItem('iron-plate'), items_per_second: 1, copies: 1 }, machines, drills: { configs: drills }, inserters, belts, chests });
    };

    it('is named alone in the live editor, at Build check and at Generate, in one error and with no highest setpoint', async () => {
        const config = await imported();
        const live = await coverageOf(config);
        expect(live).toMatchObject({ issues: [], refusal: says, refusal_inserters: [] });
        const failure = await refusalOf(336, config);
        expect(failure.message).toBe(says);
        expect(listed(live, config.machines, failure).filter(issue => issue.blocks_generation).map(issue => issue.text)).toEqual([says]);
        expect(await send({ type: 'plan', runId: 337, config, streamLogs: false })).toMatchObject({ type: 'error', message: says });
        expect(await ask({ kind: 'target-rate-max', config })).toBeNull();
    });

    it('names no inserter for a text that begins with it, where the build also has an inserter from a belt onto a belt', async () => {
        const config = await imported();
        const lanes = [{ ingredient: fixtureItem('scrap'), stack_size: 4 }, { ingredient: null, stack_size: 4 }];
        const both = ConfigSchema.parse({ ...config, belts: [1, 2].map(id => ({ id, type: 'turbo-transport-belt', lanes })),
            inserters: [...config.inserters, { id: 7, source: { type: 'belt', id: 1 }, sink: { type: 'belt', id: 2 }, stack_size: 16 }] });
        expect(await coverageOf(both)).toMatchObject({ refusal: expect.stringContaining(`${says} Inserter 7 takes from Belt 1`), refusal_inserters: [] });
    });
});

if (part === 'main') it('refuses no inserter beside an underground belt with its item on one lane', async () => {
    const base = gearAssembler();
    const config = ConfigSchema.parse({ ...base,
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
        inserters: [{ id: 10, source: { type: 'belt', id: 1, pickup_length: 0.5, near_lane: 1, pickup_layout: 'side-exit' }, sink: { type: 'machine', id: 1 }, prototype: 'bulk-inserter', quality: 'legendary' },
            { id: 11, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } }],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }] });
    expect((await coverageOf(config))?.refusal ?? null).toBeNull();
});

async function rowFuelFacts(config: Config) {
    const fuels = await ask({ kind: 'machine-row-fuels', config });
    const machine = config.machines[0];
    return ask({ kind: 'machine-facts', params: { ...machine, fuel: machine.fuel ?? fuels[1] } });
}

if (part === 'main') describe('machine row fuel', () => {
    it('matches explicit coal and follows stock and filter edits independently', async () => {
        const coal = furnaceBuild(['iron-ore', 'coal']);
        const explicit = furnaceBuild(['iron-ore', 'coal'], 'coal');
        const explicit_facts = await ask({ kind: 'machine-facts', params: explicit.machines[0] });
        expect(explicit_facts?.fuel?.item_name).toEqual(fixtureItem("coal"));
        expect(await rowFuelFacts(coal)).toEqual(explicit_facts);

        const with_wood = { ...coal, chests: furnaceBuild(['iron-ore', 'coal', 'wood']).chests };
        expect((await rowFuelFacts(with_wood))?.fuel?.item_name).toEqual(fixtureItem("wood"));
        const filtered = { ...with_wood, inserters: with_wood.inserters.map(inserter => inserter.id === 1
            ? { ...inserter, filters: [fixtureItem('iron-ore'), fixtureItem('coal')] } : inserter) };
        expect(await rowFuelFacts(filtered)).toEqual(explicit_facts);
        for (const config of [coal, with_wood, filtered]) {
            expect(await rowFuelFacts({ ...config, machines: explicit.machines })).toEqual(explicit_facts);
        }
    });

    it('keeps the default and coverage diagnostic when there is no fuel supply', async () => {
        const ore = furnaceBuild(['iron-ore']);
        const default_facts = await ask({ kind: 'machine-facts', params: ore.machines[0] });
        expect(default_facts?.fuel?.item_name).toEqual(fixtureItem("wood"));
        expect(await rowFuelFacts(ore)).toEqual(default_facts);
        expect((await coverageOf(ore)).issues).toContainEqual(expect.objectContaining({
            kind: 'missing_input_inserter', machine_id: 1, item_name: { name: "wood", quality: "normal" }, is_fuel: true,
        }));
    });

    it('keeps facts unavailable for a named fuel the furnace cannot burn', async () => {
        expect(await rowFuelFacts(furnaceBuild(['iron-ore', 'coal'], 'iron-ore'))).toBeNull();
    });
});

/** A live answer with nothing to say */
const nothing_live: LiveCoverage = { issues: [], refusal: null, refusal_inserters: [], pickupsNotTested: [], laneSharedByCopies: null, laneSharedByCopiesInserters: [],
    sideLoadedDrops: [], lanesExactlyFull: null, lanesExactlyFullInserters: [], copyGapNeeded: null, dropRoom: null, machinePrototypes: [] };

/** The issues the App lists for a live answer, folded in as App.tsx does it, for a build with no field problems or chest issues */
const listed = (live: LiveCoverage, machines: { id: number }[], failure?: { message: string; diagnostics?: ValidationDiagnostic[] }) => buildValidationIssues({
    field_problems: [], chests: [], inserters: [], chest_issues: [], machines, failure,
    coverage: live.issues, scope_refusal: live.refusal, scope_refusal_inserters: live.refusal_inserters, pickups_not_tested: live.pickupsNotTested,
    lane_shared_by_copies: live.laneSharedByCopies, lane_shared_by_copies_inserters: live.laneSharedByCopiesInserters,
    side_overfilled: live.sideOverfilled, side_loaded_drops: live.sideLoadedDrops, output_line_fallbacks: live.outputLineFallbacks,
    lanes_exactly_full: live.lanesExactlyFull, lanes_exactly_full_inserters: live.lanesExactlyFullInserters, copy_gap_needed: live.copyGapNeeded,
    machine_prototypes: live.machinePrototypes, coverageText: issue => `${issue.kind} ${issue.item_name}`,
});

if (part === 'main') it('names every machine with an unknown recipe in Check and Generate, each once with its live problem', async () => {
    const sample = sampleConfig(utilityMeteredSample);
    // heavy-oil is a fluid with a game name, and no recipe; the mod's recipe looks like the key of a belt
    const names: Record<number, string> = { 3: 'belt:03', 7: 'heavy-oil' };
    const config = { ...sample, machines: sample.machines.map(machine => names[machine.id] ? { ...machine, recipe: fixtureItem(names[machine.id], 'rare') } : machine) };
    const texts = Object.entries(names).map(([id, name]) => `Machine ${id} recipe: ${name} is not in the game data. Choose another recipe.`);
    const refused = await send({ type: 'validate', requestId: 1, config });
    if (refused.type !== 'validation-failed') throw new Error('The check passed.');
    expect(refused).toMatchObject({ message: texts.join('\n'), internal: undefined });
    const live = await ask({ kind: 'inserter-coverage', config });
    expect(listed(live, config.machines)).toEqual([]);
    const field_problems = problemsOf({ setpoint: config.setpoint, machines: config.machines, isUnknownRecipe: recipe => Object.values(names).includes(recipe.name) });
    for (const problems of [[], field_problems]) {
        const issues = buildValidationIssues({ field_problems: problems, chests: [], inserters: [], chest_issues: [], coverage: live.issues, machines: config.machines,
            coverageText: issue => issue.kind, failure: refused });
        expect(issues.map(issue => [issue.text, issue.field_target])).toEqual(texts.map((text, index) => [text, { kind: 'machine-recipe', machine_id: [3, 7][index] }]));
    }
    expect(await send({ type: 'plan', runId: 1, config, streamLogs: false })).toMatchObject({ type: 'error', message: texts.join('\n') });
});

/** Plans a generation of the config; the last response the worker posts for it is the primary clock */
async function primaryOf(config: Config, stream_logs = false, request = send) {
    const completed = await request({ type: 'plan', runId: 1, config, streamLogs: stream_logs });
    expect(completed, completed.type === 'error' ? completed.message : undefined).toMatchObject({ type: 'primary-completed', runId: 1 });
    return completed as PrimaryCompletedResponse;
}

if (part === 'main') it('replays a priced proof from a real deeper-search worker task', async () => {
    const config = withDeeperSearch(sampleConfig(steelChestSample));
    const run_id = 1;
    await withCoreSession(send, async () => {
        await primaryOf(config);
        const plan = posted.find((message): message is PlannedResponse => message.type === 'planned' && message.runId === run_id);
        expect(plan).toBeDefined();
        expect(plan!.tasks).toContainEqual(expect.objectContaining({ id: 'derived' }));
        const completed = await send({ type: 'task', runId: run_id, config, streamLogs: false, taskId: 'derived', context: plan!.context });
        if (completed.type !== 'task-completed') throw new Error('The Time Study task did not complete.');
        const clock = completed.run?.alternatives.find(alternative => alternative.id === 'time_study_windows');
        const { hasPricedProof } = await import('clock-generator/browser');
        expect(hasPricedProof(clock?.assessment.proof_ledger)).toBe(true);
        const identity = clock?.proofIdentity;
        expect(identity).toBeDefined();
        const priced = await send({ type: 'priced-proof', runId: run_id, identity: identity! });
        expect(priced).toMatchObject({ type: 'priced-proof-completed', runId: run_id, identity,
            proof: { priced_proof: { rerun_ticks: expect.any(Number) } } });
        if (priced.type !== 'priced-proof-completed') throw new Error('The worker did not price the proof.');
        expect(priced.proof?.priced_proof).not.toHaveProperty('credited_ticks');
    });
}, 240_000);

if (part === 'main') it('keeps unpriced proof recipes from a real default run for Search deeper', async () => {
    const config = sampleConfig(steelChestSample);
    const generateSlots = async (run_id: number, keep_proof_replay?: true) => {
        const offset = posted.length;
        const request = { runId: run_id, config, streamLogs: false, ...(keep_proof_replay && { keepProofReplay: keep_proof_replay }) };
        return withCoreSession(send, async () => {
            const primary = await send({ type: 'plan', ...request, ticket: ticketFor(run_id) });
            if (primary.type !== 'primary-completed') throw new Error('The primary clock did not complete.');
            const plan = posted.find((response): response is PlannedResponse => response.type === 'planned' && response.runId === run_id);
            expect(plan?.tasks.map(task => task.id)).toContain('derived');
            const completed = await send({ type: 'task', ...request, taskId: 'derived', context: plan!.context,
                ticket: ticketFor(run_id, 'derived', 1) });
            expect(completed).toMatchObject({ ticket: ticketFor(run_id, 'derived', 1) });
            if (completed.type !== 'task-completed') throw new Error('The Time Study task did not complete.');
            const ticks = posted.slice(offset).flatMap(response => response.type === 'core-counts' ? [response.counts.ticks] : []);
            expect(ticks).toHaveLength(2);
            expect(ticks.every(tally => tally !== undefined && tally.judged > 0)).toBe(true);
            return { primary, completed, ticks };
        });
    };

    const ordinary = await generateSlots(1);
    const captured = await generateSlots(2, true);
    expect(ordinary.primary.proofReplays).toBeUndefined();
    expect(ordinary.completed.proofReplays).toBeUndefined();
    expect(captured.primary.primary).toEqual(ordinary.primary.primary);
    expect(captured.completed.run).toEqual(ordinary.completed.run);
    expect(captured.ticks).toEqual(ordinary.ticks);
    expect(ordinary.primary).not.toHaveProperty('resumeEvidence');
    const primary = captured.primary.resumeEvidence;
    const { ORDINARY_MODEL_VERSION: current_model, RANKING_MODEL } = await import('clock-generator/light');
    expect(primary?.saved.model).toBe(RANKING_MODEL.short_name);
    expect(primary?.saved.model).toBe(current_model);
    expect(primary?.saved.model).not.toBe('ordinary-v1');
    expect(primary?.saved.rows[0]).toMatchObject({ required: true, priceable: false, proof: expect.any(String) });
    expect(primary?.deeper).toStrictEqual(primary?.saved);
    const evidence = captured.completed.resumeEvidence;
    const all = [...proofClocksOf(captured.completed.run), ...proofClocksOf(captured.completed.smallerTimeStudy?.run ?? null)];
    expect(evidence?.saved.rows).toHaveLength(all.length);
    expect(structuredClone(evidence)?.deeper).toStrictEqual(evidence?.saved);
    for (const [index, clock] of all.entries()) {
        const row = evidence!.saved.rows[index];
        expect(row.required).toBe(clock.assessment.proof_ledger !== undefined);
        expect(row.priceable).toBe(captured.completed.proofReplays?.[index] !== undefined);
        expect(row.lineage.length).toBeGreaterThan(0);
        expect(row.controls.length).toBeGreaterThan(0);
        expect(row.plan.length).toBeGreaterThan(0);
    }
    for (const clock of [...proofClocksOf(captured.primary.primary), ...proofClocksOf(captured.completed.run)]) {
        expect(clock.proofIdentity).toBeUndefined();
        expect(clock.assessment.priced_proof).toBeUndefined();
    }
    // The primary clock is already proved. Only the sampled Time Study clock needs replay recipes.
    expect(captured.primary.proofReplays).toBeUndefined();
    const clocks = proofClocksOf(captured.completed.run);
    const slot = clocks.findIndex(clock => clock.id === 'time_study_windows');
    const replay = captured.completed.proofReplays?.[slot];
    const ledger = clocks[slot]?.assessment.proof_ledger;
    // the digest: the recipes themselves are in proofReplays, and a clock with a long period has tens of megabytes of them
    expect(evidence?.saved.rows[slot]).toMatchObject({ priceable: true, required: true, proof: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(replay?.recipes.some(recipe => recipe !== null)).toBe(true);
    expect(replay?.recipes).toHaveLength(ledger!.length);

    const fresh = await startWorker([]);
    await withCoreSession(fresh, async () => {
        const { identity, recipes } = replay!;
        const priced = await fresh({ type: 'priced-proof', runId: 3, identity, replay: structuredClone({ ledger: ledger!, recipes }) });
        expect(priced).toMatchObject({ type: 'priced-proof-completed', runId: 3, identity });
        if (priced.type !== 'priced-proof-completed') throw new Error('Pricing the saved proof did not complete.');
        expect(priced.proof?.priced_proof.rerun_ticks).toBeGreaterThan(0);
    });
}, 60_000);

const mergeable_clocks = new Map<boolean, Promise<[ReturnType<ReturnType<typeof engineSeams>['plan']['clockFromWindows']>, ReturnType<ReturnType<typeof engineSeams>['plan']['clockFromWindows']>]>>();

if (part === 'tighten') it.each([
    { searchDeeper: false, keepProofReplay: false },
    { searchDeeper: false, keepProofReplay: true },
    { searchDeeper: true, keepProofReplay: false },
])('posts verified merge cost and refuses a Slice 3 cut (deeper: $searchDeeper, capture: $keepProofReplay)', async ({ searchDeeper, keepProofReplay }) => {
    // The worker loads the built engine. Supply the maker's clock and the verified cut at that boundary.
    const { trial, plan, generator, tightener, proof, checks } = engineSeams();
    const config = searchDeeper ? withDeeperSearch(mergeable_automation_row) : mergeable_automation_row;
    const quiet = { log() {}, warn() {}, error() {}, debug() {} };
    let pair = mergeable_clocks.get(searchDeeper);
    if (!pair) {
        pair = withCoreBackend(() => import('clock-generator/browser'), () =>
            [mergeableAutomationWindows(2), separatedAutomationWindows()].map(windows =>
                plan.clockFromWindows(config, windows, mergeable_automation_period, quiet)) as [
                ReturnType<typeof plan.clockFromWindows>, ReturnType<typeof plan.clockFromWindows>,
            ]);
        mergeable_clocks.set(searchDeeper, pair);
    }
    const [original, edited] = await pair;
    const baseline = original.stability_check.as_built!;
    const wake_ups = baseline.wake_ups!;
    const tightened = { ...edited, stability_check: { ...edited.stability_check, as_built: {
        ...edited.stability_check.as_built!, wake_ups: { ...wake_ups, wake_ups_per_minute: wake_ups.wake_ups_per_minute - 1 },
    } } };
    const verify = checks.verifiedCheck;
    const primary = vi.spyOn(generator, 'generateClockWithSwingBackoff').mockReturnValueOnce(original);
    const starts = vi.spyOn(trial, 'wakeUpsFromStartsOf').mockReturnValue(null);
    const mergeCheck = vi.spyOn(checks, 'verifiedCheck').mockImplementation((...args) => {
        const checked = verify(...args);
        if (args[0] !== 'merge') return checked;
        if (checked === null) throw new Error('Expected a verified merge');
        return { ...checked, check: { ...checked.check, wake_ups } };
    });
    const passes = vi.spyOn(tightener, 'tightenInPasses').mockImplementation(({ selected }, accept) =>
        accept(tightened, selected, baseline.counters, true));
    const canPrice = vi.spyOn(proof, 'hasPricedProof').mockReturnValue(true);
    const named = vi.spyOn(await import('clock-generator/worker-engine'), 'clockHash');
    try {
        const { primary: run, proofReplays } = await primaryOf(config, false, request =>
            send(request.type === 'plan' && keepProofReplay ? { ...request, keepProofReplay: true } : request));
        const listed = run!.alternatives[0];
        const merged = run!.merged_windows?.[0];
        expect(merged?.deciders).toBe(2);
        const bindingOf = (clock: ClockAlternativeView) => {
            expect(clock.output_binding).toEqual(expect.any(String));
            const binding = JSON.parse(clock.output_binding!);
            expect(binding.windows).toEqual(clock.clockWindows);
            expect(binding.always_on).toEqual(clock.alwaysOnReasons);
            expect(binding.schedule.inserter_combinators).toBeInstanceOf(Array);
            expect(binding.routes.length).toBeGreaterThan(0);
            expect(binding.cycle_ticks).toBe(clock.cycleTicks);
            return binding;
        };
        expect(bindingOf(merged!)).not.toEqual(bindingOf(listed));
        const identity = { id: merged?.id, clock_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) };
        if (searchDeeper) {
            expect(merged?.proofIdentity).toEqual(identity);
            // the page names a clock with the generator's own hash
            expect(named).toHaveReturnedWith(merged?.proofIdentity?.clock_sha256);
        } else {
            expect(merged?.proofIdentity).toBeUndefined();
        }
        if (keepProofReplay) {
            const slot = proofClocksOf(run).indexOf(merged!);
            expect(proofReplays?.[slot]).toEqual({ identity, recipes: expect.any(Array) });
        } else {
            expect(proofReplays).toBeUndefined();
            if (!searchDeeper) expect(canPrice).not.toHaveBeenCalled();
        }
        const tighten = async (input: TightenSelectedInput) => {
            const response = await send({ type: 'tighten-selected', runId: 1, config, streamLogs: false, input: structuredClone(input) });
            expect(response.type).toBe('task-completed');
            return (response as TaskCompletedResponse).run;
        };
        const tightened_view = (await tighten(tightenSelectedTaskOf(listed)!.input))!.alternatives[0];
        expect(tightened_view.deciders).toBe(3);
        expect(bindingOf(tightened_view)).not.toEqual(bindingOf(merged!));
        expect(await tighten(tightenSelectedTaskOf(listed, merged?.windowMergeCost)!.input)).toBeNull();
        expect(merged?.windowMergeCost).toMatchObject({
            deciders: 2, plain_count: expect.any(Number), export_count: expect.any(Number),
            wake_ups_per_minute: merged?.assessment.wake_ups_per_minute, signals_per_minute: merged?.assessment.signals_per_minute,
            inserter_signals_per_minute: expect.any(Number), groups: expect.arrayContaining([expect.arrayContaining(['inserter:2', 'inserter:4', 'inserter:6'])]),
        });
        expect(listed.windowMergeCost).toBeUndefined();
    } finally {
        for (const mock of [named, canPrice, passes, mergeCheck, starts, primary]) mock.mockRestore();
        await send({ type: 'core-end' });
    }
}, 15_000);

if (part === 'tighten') it.each([false, true])('emits proofReplays for neighbour-clocks only when keepProofReplay is %s', async (keep_proof_replay) => {
    const { proof } = engineSeams();
    const worker_engine = await import('clock-generator/worker-engine');
    const config = sampleConfig(steelChestSample);
    const quiet = { log() {}, warn() {}, error() {}, debug() {} };
    const { primary } = await withCoreBackend(() => import('clock-generator/browser'), () =>
        worker_engine.planClockAlternatives(config, { logger: quiet }));
    const neighbour_run = { ...primary!, signature: 'neighbour-0' };
    const runSpy = vi.spyOn(worker_engine, 'runNeighbourClocksTask').mockReturnValue([neighbour_run]);
    const canPrice = vi.spyOn(proof, 'hasPricedProof').mockReturnValue(true);
    try {
        const response = await send({
            type: 'neighbour-clocks', runId: 91, config, streamLogs: false,
            input: { end: {} as never, selected_wake_ups: 10_000, beside: {} },
            ...(keep_proof_replay && { keepProofReplay: true }),
        });
        expect(response.type).toBe('task-completed');
        const completed = response as TaskCompletedResponse;
        expect(completed.neighbours).toHaveLength(1);
        const clock = completed.neighbours![0].alternatives[0];
        if (keep_proof_replay) {
            expect(clock.proofIdentity).toBeUndefined();
            expect(completed.proofReplays?.[0]).toEqual({
                identity: { id: clock.id, clock_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
                recipes: expect.any(Array),
            });
        } else {
            expect(completed.proofReplays).toBeUndefined();
        }
    } finally {
        canPrice.mockRestore();
        runSpy.mockRestore();
        await send({ type: 'core-end' });
    }
}, 15_000);

if (part === 'tighten') it('rebuilds the deeper Region Layer selection in a fresh worker', async () => {
    // The full deeper sample verifies the request before tightening. This fixture pins the verified result after tightening.
    const config = withDeeperSearch(sampleConfig(utilityMeteredSample));
    const input: TightenSelectedInput = JSON.parse(regionLayerTightenInput);
    const selected = utilityRegionSelection;
    expect(input).toMatchObject({ id: selected.id, maker: 'region-layer' });

    await withCoreSession(send, async () => {
        const rebuilt = (await rebuildSelection(config, input, send))?.alternatives[0];
        if (rebuilt === undefined) throw new Error('The worker did not rebuild the Region Layer clock');
        expect(rebuilt).toMatchObject({ id: selected.id, verdict: 'stable', simulationDurationTicks: selected.window_cycle_ticks });
        const windows = Object.fromEntries(Object.entries(rebuilt.clockWindows).map(([id, ranges]) =>
            [id, ranges.map(({ start, end }) => `${start}-${end}`).join(',')]));
        expect(windows).toEqual(selected.windows);
        expect(rebuilt.assessment.wake_ups_per_minute!).toBeCloseTo(selected.wake_ups, 3);
        expect(rebuilt.assessment.wake_ups_per_minute!).toBeLessThan(input.wake_ups);
    });
}, 60_000);

const mixedQualityGears = (target_quality: 'normal' | 'uncommon') => ConfigSchema.parse({
    setpoint: { item: fixtureItem('iron-gear-wheel', target_quality), items_per_second: 1, copies: 1 },
    machines: [false, true].map((qualified, index) => ({
        id: index + 1, recipe: fixtureItem('iron-gear-wheel', qualified ? 'uncommon' : 'normal'), prototype: 'assembling-machine-3', crafting_speed: 1, productivity: 0,
    })),
    belts: [],
    chests: [false, true].flatMap((qualified, index) => {
        const quality = qualified ? 'uncommon' : 'normal';
        return [
            { id: 2 * index + 1, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem('iron-plate', quality), request_count: 100 }] },
            { id: 2 * index + 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
        ];
    }),
    inserters: [false, true].flatMap((qualified, index) => {
        const id = index + 1;
        const quality = qualified ? 'uncommon' : 'normal';
        const is_target = qualified === (target_quality === 'uncommon');
        const control = is_target ? {} : { overrides: { enable_control: { mode: 'ALWAYS' } } };
        return [
            { id: 2 * id - 1, source: { type: 'chest', id: 2 * id - 1 }, sink: { type: 'machine', id },
                prototype: 'fast-inserter', stack_size: 2, filters: [fixtureItem('iron-plate', quality)], ...control },
            { id: 2 * id, source: { type: 'machine', id }, sink: { type: 'chest', id: 2 * id },
                prototype: 'fast-inserter', stack_size: 1, ...control },
        ];
    }),
    overrides: { terminal_swing_count: 1 },
});

if (part === 'generate') it('carries "copy membership assumed" on the copies verdict of the worker view', async () => {
    // two assemblers at 1.5 copies whose takers on the lanes the copies share have no positions: the partial copy's
    // takers follow the config's array order (FIO-6)
    const row = automationRow({ machines: 2, pitch: 9, copies: 1.5, copy_offset: { x: 18, y: 0 }, items_per_second: 80 });
    const config = { ...row, inserters: row.inserters.map((inserter, index) => ({ id: index + 1, ...inserter, position: undefined })) };
    const { results: [generation] } = await generate(config, core_assets, 1, undefined, undefined, sendAll);
    const clocks = generatedClocks(generation);
    const on_copies = clocks.flatMap(clock => clock.assessment.disturbance_trial?.on_copies ?? []);
    expect(on_copies.length).toBeGreaterThan(0);
    expect(on_copies.map(verdict => verdict.copy_membership_assumed)).toEqual(on_copies.map(() => true));
}, 30_000);

if (part === 'main') it('counts each selected gear quality and writes its game signal', async () => {
    for (const quality of ['normal', 'uncommon'] as const) {
        const config = mixedQualityGears(quality);
        const { primary } = await primaryOf(config);
        const clock = primary!.alternatives[0];
        const output = (id: number) => clock.transferHistory.entities.find(entity => entity.entity_id === `inserter:${id}`)!.transfers;
        // Each target output swing carries one gear, and the clock requests one gear per second.
        expect(clock.expectedOutputItems).toBe(1);
        expect(clock.assessment.items_per_second).toBe(1);
        expect(output(2)).toEqual(expect.arrayContaining([expect.objectContaining({ item_name: { name: "iron-gear-wheel", quality: "normal" }, amount: 1 })]));
        expect(output(4)).toEqual(expect.arrayContaining([expect.objectContaining({ item_name: { name: "iron-gear-wheel", quality: "uncommon" }, amount: 1 })]));

        const file = decodeBlueprintFileBrowser(clock.blueprintString);
        const blueprints = file.blueprint ? [file.blueprint] : file.blueprint_book!.blueprints.map(entry => entry.blueprint);
        for (const blueprint of blueprints) {
            const signals = blueprint.entities.flatMap(entity => entity.control_behavior?.decider_conditions?.outputs?.map(output => output.signal) ?? []);
            expect(signals).toContainEqual({ name: 'iron-gear-wheel', type: 'item', ...(quality === 'uncommon' && { quality }) });
            expect(JSON.stringify(blueprint)).not.toMatch(/"name":"(?:iron-gear-wheel|iron-plate)\/uncommon"|\[item=(?:iron-gear-wheel|iron-plate)\/uncommon/);
        }
    }
});

if (part === 'main') it('names the qualified item in a Check refusal while keeping the coverage issue key', async () => {
    const config = mixedQualityGears('uncommon');
    const missing_output = { ...config, inserters: config.inserters.filter(inserter => inserter.id !== 4) };
    const response = await validate(62, missing_output);
    expect(response).toMatchObject({
        type: 'validation-failed',
        diagnostics: [{ kind: 'coverage', issue: { kind: 'missing_output_inserter', item_name: { name: "iron-gear-wheel", quality: "uncommon" } } }],
    });
    expect((response as ValidationFailedResponse).message).toContain("missing output inserter for 'Uncommon Iron gear wheel'");
});

if (part === 'main') it('reopens a mixed-quality build with its normal and uncommon recipes', async () => {
    const config = mixedQualityGears('uncommon');
    const form = configToFormData(config);
    const reopened = readSavedConfig(serializeConfig(form));
    expect(reopened).not.toBeNull();
    const mapped = formDataToConfig(reopened!);
    expect(mapped.setpoint.item).toEqual(fixtureItem("iron-gear-wheel", "uncommon"));
    expect(mapped.machines.map(machine => machine.recipe)).toEqual([
        fixtureItem('iron-gear-wheel'), fixtureItem('iron-gear-wheel', 'uncommon'),
    ]);
    expect(mapped.inserters.map(inserter => inserter.filters)).toEqual([[{ name: "iron-plate", quality: "normal" }], undefined, [{ name: "iron-plate", quality: "uncommon" }], undefined]);
    expect(mapped.chests).toEqual(config.chests);
    expect(await validate(324, mapped)).toMatchObject({ type: 'validated' });
});

if (part === 'main') it('answers output-transfer queries from the engine for both recycler products and their actual separate routes', async () => {
    const config: Config = {
        setpoint: { item: fixtureItem("supercapacitor"), items_per_second: 1, copies: 1 },
        machines: [
            { id: 1, recipe: { name: 'processing-unit-recycling', quality: 'normal' as const }, crafting_speed: 1, productivity: 0, prototype: 'recycler', result_target: { type: 'machine', id: 2 } },
            { id: 2, recipe: { name: 'supercapacitor', quality: 'normal' as const }, crafting_speed: 1, productivity: 0, prototype: 'electromagnetic-plant' },
        ],
        inserters: [{ id: 7, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 3 }, filters: [fixtureItem("advanced-circuit")], stack_size: 1 }],
        belts: [{ id: 3, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4 }, { ingredient: fixtureItem("iron-plate"), stack_size: 4 }] }],
        chests: [],
    } as Config;
    const answer = await queryWorker(701, { kind: 'output-transfers', config });
    expect(answer).toMatchObject({ type: 'answer', requestId: 701, answer: {
        generation_issues: [],
        transfers: expect.arrayContaining([
            { source: { type: 'machine', id: 1 }, physical_target: { type: 'machine', id: 2 }, mechanism: 'result-placement', status: 'known', results: [
                { item_name: { name: "electronic-circuit", quality: "normal" }, direct: 'accepted', inserters: [], coverage: 'covered' },
                { item_name: { name: "advanced-circuit", quality: "normal" }, direct: 'rejected', inserters: [{ inserter_id: 7, target: { type: 'belt', id: 3 } }], coverage: 'covered' },
            ] },
        ]),
    } });
});

if (part === 'main') it('answers a region-orbits query with the finder\'s plain data, which a copy between threads keeps', async () => {
    const config = JSON.parse(grenadeSample) as Config;
    const found = await ask({ kind: 'region-orbits', config });
    expect(found).not.toBeNull();
    expect(structuredClone(found)).toEqual(found);
    const orbit = found![0].kind === 'orbit' ? found![0].orbit : null;
    expect(orbit?.anchor[0]).toBe('machine:3');
    expect(orbit?.regions.map(region => region.nodes.filter(node => node.startsWith('machine:')).sort())).toEqual([['machine:1', 'machine:2'], ['machine:4', 'machine:5']]);
    // a build with one machine has no copies of a region
    expect(await ask({ kind: 'region-orbits', config: { ...config, machines: config.machines.slice(0, 1), inserters: [], belts: [], chests: [], drills: undefined } as Config })).toBeNull();
});

if (part === 'main') describe('repeated units: Check clocks them as given and offers the recomputed conversion; query failure', () => {
    /**
     * Eight gear assemblers between the same two belts, eight repeated units set as half a copy; as 4 copies they take 7
     * plates a second from the plate lane they share, of the 7.5 it gets
     */
    const source: Config = {
        setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 3.5, copies: 0.5 },
        machines: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 })),
        inserters: Array.from({ length: 8 }, (_, i) => [
            { id: 2 * i + 1, source: { type: 'belt' as const, id: 1 }, sink: { type: 'machine' as const, id: i + 1 }, stack_size: 1, filters: [fixtureItem("iron-plate")] },
            { id: 2 * i + 2, source: { type: 'machine' as const, id: i + 1 }, sink: { type: 'belt' as const, id: 2 }, stack_size: 1, filters: [fixtureItem("iron-gear-wheel")] },
        ]).flat(),
        belts: [
            { id: 1, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 1, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 1 }] },
            { id: 2, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 1 }, { ingredient: fixtureItem("iron-gear-wheel"), stack_size: 1 }] },
        ], chests: [],
    } as Config;
    const excessive: Config = { ...source, setpoint: { ...source.setpoint, items_per_second: 100 } };
    /** Each output inserter drops at a set place on its lane */
    const unsupported: Config = { ...source, inserters: source.inserters.map((inserter, i) => i % 2 === 1
        ? { ...inserter, sink: { type: 'belt', id: 2, drop: { lane: 1, position: 0 } } } : inserter) };
    const unknown: Config = { ...source, machines: source.machines.map(machine => ({ ...machine, recipe: fixtureItem('not-a-real-recipe') })) };
    const invalid_prototype: Config = { ...source, inserters: source.inserters.map(inserter => ({ ...inserter, prototype: 'not-an-inserter' })) };
    /** One unit, its gears dropped into an infinity chest with no filter */
    const empty_output: Config = { ...source, machines: [source.machines[0]],
        inserters: [source.inserters[0], { ...source.inserters[1], sink: { type: 'chest', id: 7 } }],
        chests: [{ id: 7, type: 'infinity-chest', item_filter: [] }] };

    /** The 8 units as one copy, as an export of all of them gives it: 3.5 a second of the 7.5 plates the lane brings */
    const whole: Config = { ...source, setpoint: { ...source.setpoint, copies: 1 } };

    // a build of 8 repeated units passes Check: it is clocked as given, and the copies come with the one copy that can be offered
    it('Check passes on 8 units and offers them as 8 copies, and leaves the config as it was', async () => {
        const before = structuredClone(whole);
        expect(await validate(6, whole)).toMatchObject({ type: 'validated', requestId: 6, recovery: { kind: 'repeated-units',
            sourceConfigKey: JSON.stringify(whole), detectedCopies: 8, configuredCopies: 1, conversion: { kind: 'available', multiplicity: 8, copies: 8 } } });
        expect(whole).toEqual(before);
    });

    // as given at half a copy, the 8 units ask 14 plates a second of the 7.5: Check refuses the target, not the copies
    it('Check refuses 8 units at half a copy for their target, as one copy of them', async () => {
        expect(await validate(7, source)).toMatchObject({ type: 'validation-failed', requestId: 7,
            message: expect.stringContaining("No clock can hold this build's setpoint of 3.5 a second over 0.5 copies") });
    });

    it('returns structural and coverage diagnostics without mutating the build', async () => {
        const cases = [
            { why: 'the message for an unknown inserter', config: invalid_prototype,
                failure: { message: expect.stringContaining('not-an-inserter') } },
            { why: 'a field diagnostic on the chest filter', config: empty_output,
                failure: { diagnostics: [{ kind: 'field', path: ['chests', 0, 'item_filter'], message: expect.stringContaining('Remove unfiltered items') }] } },
            { why: 'a coverage diagnostic for no outputs', config: { ...source, inserters: [] },
                failure: { diagnostics: expect.arrayContaining([{ kind: 'coverage', issue: expect.objectContaining({ kind: 'missing_output_inserter' }) }]) } },
        ];
        for (const { why, config, failure } of cases) {
            const before = structuredClone(config);
            expect(await validate(6, config), why).toMatchObject({ type: 'validation-failed', requestId: 6, ...failure });
            expect(config).toEqual(before);
        }
    });

    it('reports conversion plans and failures without mutating the build', async () => {
        const cases = [
            { why: 'gives 4 copies of one unit', config: source, response: { type: 'answer', answer: { kind: 'available',
                plan: { copies: 4, candidate: { machines: [source.machines[0]], setpoint: { ...source.setpoint, copies: 4 } } } } } },
            { why: 'is refused at Check for a high target', config: excessive, response: { type: 'answer', answer: { kind: 'unavailable',
                stage: 'check', repeatedGroups: 8, reason: { code: 'candidate-check-failed', message: expect.stringContaining("No clock can hold this build's setpoint") } } } },
            { why: 'is refused at the proof for lane drops', config: unsupported, response: { type: 'answer',
                answer: { kind: 'unavailable', stage: 'proof', repeatedGroups: 8, reason: { code: 'unsupported-boundary' } } } },
            // The engine uses untyped errors for an unknown recipe; the worker must not misdiagnose one as a proved candidate refusal.
            { why: 'fails as a query for an unknown recipe', config: unknown,
                response: { type: 'query-failed', message: expect.stringContaining('not-a-real-recipe') } },
        ];
        for (const { why, config, response } of cases) {
            const before = structuredClone(config);
            expect(await queryWorker(2, { kind: 'repeated-unit-conversion', config }), why).toMatchObject({ requestId: 2, ...response });
            expect(config).toEqual(before);
        }
    });

    it('answers each split of the copies found: every divisor above the whole build, each with its plan and Check', async () => {
        const answer = await queryWorker(3, { kind: 'repeated-unit-conversion', config: source });
        expect(answer).toMatchObject({ type: 'answer', answer: { kind: 'available', plan: { split: 8, copies: 4 }, splits: [
            { split: 2, kind: 'available', plan: { split: 2, copies: 1, candidate: { machines: source.machines.slice(0, 4) } }, validation: expect.anything() },
            { split: 4, kind: 'available', plan: { split: 4, copies: 2, candidate: { machines: source.machines.slice(0, 2) } }, validation: expect.anything() },
            { split: 8, kind: 'available', plan: { split: 8, copies: 4 } },
        ] } });
    });

    it('keeps two complete units in a composite proof of multiplicity two', async () => {
        const composite = { ...source, setpoint: { ...source.setpoint, items_per_second: 1, copies: 2 },
            machines: source.machines.slice(0, 4).map((machine, index) => ({ ...machine, crafting_speed: index < 2 ? 1 : 2 })),
            inserters: source.inserters.slice(0, 8) };
        const checked = await ask({ kind: 'repeated-unit-conversion', config: composite });
        expect(checked.kind).toBe('available');
        if (checked.kind !== 'available') return;
        expect(checked.plan.multiplicity).toBe(2);
        expect(checked.plan.copies).toBe(4);
        expect(checked.plan.units.filter(unit => unit.kept).map(unit => unit.machines)).toEqual([[1], [3]]);
        expect(checked.plan.candidate.machines.map(machine => machine.crafting_speed)).toEqual([1, 2]);
    });

    it('passes the proof unit number and belt ids to a paste refusal, even without a repeated-group gcd', async () => {
        const near = structuredClone(source);
        near.belts[0].lanes[1] = { ...near.belts[0].lanes[0] };
        near.inserters[4].source = { type: 'belt', id: 1, near_lane: 2 };
        expect(await queryWorker(63, { kind: 'repeated-unit-conversion', config: near })).toMatchObject({
            type: 'answer', answer: { kind: 'unavailable', stage: 'proof', repeatedGroups: 1,
                reason: { code: 'near-lane-differs', units: [{ number: 3, machines: [3] }] } },
        });
        const fed = structuredClone(source);
        fed.belts.push({ id: 3, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 1 }, { ingredient: fixtureItem("iron-plate"), stack_size: 1 }] });
        fed.chests = [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 100 }] }];
        fed.inserters.push({ id: 17, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 3 } });
        expect(await queryWorker(64, { kind: 'repeated-unit-conversion', config: fed })).toMatchObject({
            type: 'answer', answer: { kind: 'unavailable', stage: 'proof', reason: { code: 'unassigned-entities', belts: [3] } },
        });
    });

    // a target no clock can hold is a refusal of the build: the engine's opening once and each problem in its own words
    it('Check hands over the opening and each problem when no clock can hold the target', async () => {
        const unheld: Config = { ...source, setpoint: { ...source.setpoint, items_per_second: 100, copies: 1 }, machines: [source.machines[0]], inserters: source.inserters.slice(0, 2) };
        const no_clock = expect.stringContaining("No clock can hold this build's setpoint");
        const response = await validate(9, unheld);
        expect(response).toMatchObject({ type: 'validation-failed', message: no_clock,
            diagnostics: [{ kind: 'refusal', opening: "No clock can hold this build's setpoint:", problems: expect.any(Array) }] });
        const [refusal] = (response as { diagnostics: { opening: string; problems: string[] }[] }).diagnostics;
        expect(refusal.problems.length).toBeGreaterThan(0);
        expect((response as { message: string }).message).toBe(`${refusal.opening} ${refusal.problems.join(' ')}`);
    });
});

if (part === 'main') it('replays detailed activity through the real worker query without changing the saved config', async () => {
    const config = {
        ...gearAssembler(),
        inserters: [
            { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 1 },
            { source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 1 },
        ], belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 1, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 1 }] }],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("iron-gear-wheel"), request_count: 1 }] }],
    } as Config;
    const before = JSON.stringify(config);
    expect(await queryWorker(40, { kind: 'timeline-recording', request: { config, mode: 'plan', window_cycle_ticks: 240, terminal_swing_count: 1, windows: {} } }))
        .toMatchObject({ type: 'answer', requestId: 40, answer: { mode: 'plan', start_tick: 0, end_tick: 240, entities: expect.arrayContaining([expect.objectContaining({ id: 'machine:1', recipe: 'iron-gear-wheel' })]) } });
    expect(JSON.stringify(config)).toBe(before);
});

if (part === 'main') describe('a captured inserter kind, quality and filter mode', () => {
    // A build file with a Sidecar-captured pickup: a legendary stack inserter picks up from a straight belt, a normal fast inserter empties the machine
    const pickup = { type: 'belt', id: 1, near_lane: 1, pickup_length: 1, pickup_layout: 'side-straight', pickup_capture: { status: 'supported',
        entity_type: 'transport-belt', entity_name: 'turbo-transport-belt', model: 'belt', model_version: 2 } };
    const exported = (input: object = {}, output: object = {}) => ({
        format: 2, ...gearAssembler(),
        inserters: [
            { source: pickup, sink: { type: 'machine', id: 1 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, ...input },
            { source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, prototype: 'fast-inserter', quality: 'normal', stack_size: 4, ...output },
        ],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 4 }] }],
        chests: [{ id: 1, type: 'infinity-chest', remove_unfiltered_items: true }],
    });
    /** Open the file, save the build and reload it the way the page does */
    const openedSavedReloaded = async (file: ReturnType<typeof exported>) => {
        const opened = await openFile(file);
        const text = serializeConfig(configToFormData(opened));
        const reloaded = await openSaved(readSavedBuild(text));
        expect(reloaded.problem).toBeNull();
        return formDataToConfig(reloaded.form as ConfigFormData);
    };
    // read as a whitelist, the blacklist would leave the gears without an output inserter and offer a new belt for them
    const blacklist = { filters: [fixtureItem("iron-plate")], filter_mode: 'blacklist' };

    it('round-trips captured inserters and reports only out-of-scope cases', async () => {
        const cases = [
            { name: 'the stack and fast inserters exported', refusal: null,
                kept: [{ prototype: 'stack-inserter', quality: 'legendary' }, { prototype: 'fast-inserter', quality: 'normal' }] },
            { name: 'a normal long-handed belt pickup', input: { prototype: 'long-handed-inserter', quality: 'normal', stack_size: 4 },
                kept: [{ prototype: 'long-handed-inserter', quality: 'normal' }, {}], refusal: null },
            { name: 'an epic long-handed belt pickup', input: { prototype: 'long-handed-inserter', quality: 'epic', stack_size: 4 },
                kept: [{ prototype: 'long-handed-inserter', quality: 'epic' }, {}], refusal: null },
            { name: 'a blacklist on the output inserter', output: blacklist, kept: [{}, blacklist],
                refusal: 'Inserter 2: `filter_mode` "blacklist" is refused' },
        ];
        for (const { name, input, output, kept, refusal } of cases) {
            const config = await openedSavedReloaded(exported(input, output));
            expect(config.inserters, name).toMatchObject(kept);
            const blocking = listed(await coverageOf(config), config.machines).filter(issue => issue.blocks_generation);
            expect(blocking.map(({ source, text }) => ({ source, text }))).toEqual(refusal ? [{ source: 'engine', text: expect.stringContaining(refusal) }] : []);
            expect(await validate(52, config))
                .toMatchObject(refusal ? { type: 'validation-failed', message: expect.stringContaining(refusal) } : { type: 'validated' });
        }
    });

    it('lists the refused blacklist once when a Check stopped at the same refusal', async () => {
        const config = await openedSavedReloaded(exported({}, blacklist));
        const checked = await refusalOf(54, config);
        expect(listed(await coverageOf(config), config.machines, { message: checked.message })).toHaveLength(1);
    });

    it('Check shows the refused blacklist as a refusal, not as an internal error', async () => {
        const config = await openedSavedReloaded(exported({}, blacklist));
        const checked = await refusalOf(55, config);
        expect(checked.message).toContain('`filter_mode` "blacklist" is refused');
        expect(checked.internal).toBeUndefined();
    });
});

if (part === 'main') describe('a build from before a right bend named its physical lines', () => {
    const capture = { status: 'supported', model: 'belt', model_version: 3, entity_type: 'transport-belt', entity_name: 'turbo-transport-belt' };
    const plates = { ingredient: fixtureItem('iron-plate'), lane_end: { kind: 'infinite' } };
    /** Lanes of 2 and 3 plates a stack and a hand of 12: other bend pickups run neither */
    const older = (extra: object = {}) => ({
        format: 2, ...gearAssembler(),
        inserters: [
            { id: 1, source: { type: 'belt', id: 1, near_lane: 1, pickup_length: 1, pickup_layout: 'bend-right-upstream', pickup_capture: capture }, sink: { type: 'machine', id: 1 },
                prototype: 'stack-inserter', quality: 'legendary', stack_size: 12 },
            { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 },
        ],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ...plates, stack_size: 2 }, { ...plates, stack_size: 3 }] }],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
        ...extra,
    });
    const named = { pickup_layout: 'bend-right-upstream', near_lane: 1, pickup_lane_lines: [1, 2], pickup_capture: { ...capture, model_version: 4 } };

    it('opens saved, as a file and from a share link with the lines, and passes Check', async () => {
        const saved = await openSaved(readSavedBuild(JSON.stringify(older())));
        expect(saved.problem).toBeNull();
        const link = await encodeShareLink({ name: 'Bend', config: older() as unknown as Config }, 'https://example.test/');
        const shared = await decodeShareLink(readShareHash(link.slice(link.indexOf('#'))) as { version: string; data: string });
        if (!('config' in shared)) throw new Error('Expected the shared build');
        const forms = { saved: saved.form as ConfigFormData, file: configToFormData(await openFile(older())), link: configToFormData(await openFile(shared.config)) };
        for (const [way, form] of Object.entries(forms)) {
            expect(form.inserters[0].source, way).toMatchObject(named);
            const config = formDataToConfig(form);
            expect(listed(await coverageOf(config), config.machines).filter(issue => issue.blocks_generation), way).toEqual([]);
            expect(await validate(56, config), way).toMatchObject({ type: 'validated' });
        }
    });

    it('names the lines in a draft that is not ready for Check', async () => {
        const draft = older({ belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ...plates, stack_size: 0 }, { ...plates, stack_size: 3 }] }] });
        const saved = await openSaved(readSavedBuild(JSON.stringify(draft)));
        expect(saved.problem).toBeNull();
        expect((saved.form as ConfigFormData).inserters[0].source).toMatchObject(named);
        expect((await openFile(draft)).inserters[0].source).toMatchObject(named);
    });

    it('records the timing of a saved result', async () => {
        const { format: _format, ...config } = older();
        void _format;
        expect(await queryWorker(57, { kind: 'timeline-recording', request: { config: config as unknown as Config, mode: 'plan', window_cycle_ticks: 240, terminal_swing_count: 1, windows: {} } }))
            .toMatchObject({ type: 'answer', answer: { mode: 'plan', end_tick: 240 } });
    });
});

if (part === 'main') describe('engine verdicts for the editor pickup fixtures', () => {
    const lines = async (config: Config) => listed(await coverageOf(config), config.machines).map(({ text, blocks_generation }) => ({ text, blocks_generation: blocks_generation }));
    const refusal = 'Inserter 1: picking up from a belt with a normal inserter (hand 4, belt stack 4, turbo-transport-belt) is not supported yet';

    it('refuses a Normal inserter where one lane moves and the other is backed up, and allows Automatic', async () => {
        const automatic = mixedEndsPickup();
        expect([automatic.inserters[0].prototype, automatic.inserters[0].quality]).toEqual([undefined, undefined]);
        expect(await lines(automatic)).toEqual([]);
        expect(await lines(straightTurboPickup(2, { prototype: 'inserter', quality: 'normal' }))).toEqual([]);
        const refused = mixedEndsPickup({ prototype: 'inserter', quality: 'normal' });
        expect(refused.inserters[0]).toMatchObject({ prototype: 'inserter', quality: 'normal' });
        expect(refused.inserters[0].stack_size).toBeUndefined();
        expect(await lines(refused)).toEqual([{ text: expect.stringContaining(refusal), blocks_generation: true }]);
        expect(await validate(70, refused)).toMatchObject({ type: 'validation-failed', message: expect.stringContaining(refusal) });
    });

    it('warns of a Normal bulk hand of 11 on two full lanes of equal stacks and allows Check', async () => {
        expect(await lines(straightTurboPickup(2))).toEqual([]);
        const bulk = { prototype: 'bulk-inserter', quality: 'normal' } as const;
        const untested = straightTurboPickup(2, { ...bulk, stack_size: 11 });
        expect(await lines(untested)).toEqual([{ text: 'Belt pickup not tested', blocks_generation: false }]);
        expect((await coverageOf(untested)).pickupsNotTested).toMatchObject([{ inserter_id: 1, hand_size: 11 }]);
        expect(await validate(71, untested)).toMatchObject({ type: 'validated' });
        expect(await lines(straightTurboPickup(2, bulk))).toEqual([]);
    });
});

if (part === 'main') describe('inserter kind changes in a build with captured research', () => {
    // A build with its research: no research, so a stack inserter's own hand is 1 and a hand of 5 was set by hand or by the blueprint
    const researched = (base: object[], rows: object[]) => configToFormData(ConfigSchema.parse({
        ...gearAssembler(),
        inserters: rows.map((row, index) => ({ id: index + 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, ...row })).concat(
            [{ id: rows.length + 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 } }]),
        belts: [],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 100 }] }, { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
        research: { profile: 'No research', template: 'no-research',
            bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} },
            base: { machines: [], drills: [], silos: [], inserters: base, belts: [] } },
    }));
    const stack5 = { prototype: 'stack-inserter', stack_size: 5 };

    it('preserves hand overrides and research through an inserter kind change', async () => {
        const cases = [
            { name: 'an imported Stack hand of 5', form: () => researched([{ id: 1 }], [stack5]) },
            { name: 'a captured blueprint override of 5', form: () => researched([{ id: 1, stack_size: 5 }], [stack5]) },
            { name: 'a hand of 5 whose row is missing from the base', form: () => researched([], [stack5]) },
            // inserter 2's manual hand takes captured inserter 1's number when inserter 1 is deleted
            { name: 'a manual Stack hand of 5 renumbered onto a captured row', form: () => removeInserter(researched([{ id: 1 }], [{ prototype: 'stack-inserter' }, stack5]), 0) },
        ];
        for (const { name, form } of cases) {
            const before = form();
            expect(before.inserters[0], name).toMatchObject({ id: 1, prototype: 'stack-inserter', stack_size: 5 });
            const after = updateInserter(before, 0, { prototype: 'fast-inserter' });
            expect(after.inserters[0]).toMatchObject({ id: 1, prototype: 'fast-inserter', stack_size: 5 });
            expect(after.research).toStrictEqual(before.research);
            const config = formDataToConfig(after);
            expect(JSON.parse(JSON.stringify(config)).research).toStrictEqual(JSON.parse(JSON.stringify(before.research)));
            expect((await coverageOf(config)).refusal).toBeNull();
            expect(await validate(72, config)).toMatchObject({ type: 'validated' });
        }
    });

    it('follows the kind with an omitted hand in a build with its research', () => {
        const after = updateInserter(researched([{ id: 1 }], [{}]), 0, { prototype: 'fast-inserter' });
        expect([after.inserters[0].stack_size, effectiveInserterStackSize(after.inserters[0])]).toEqual([undefined, 4]);
    });
});

if (part === 'main') describe('an infinity chest that a belt pickup fills', () => {
    it('reopens from a saved build without item filters, and refuses a saved item filter that is no list, as before', async () => {
        const saved = (chest: object) => JSON.stringify({ format: 2,
            ...gearAssembler(),
            inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 16 }],
            belts: [], chests: [{ type: 'infinity-chest', id: 1, remove_unfiltered_items: true, ...chest }],
        });
        const absent = await openSaved(readSavedBuild(saved({})));
        expect(absent.problem).toBeNull();
        const malformed = await openSaved(readSavedBuild(saved({ item_filter: 'iron-plate' })));
        expect(malformed.problem).not.toBeNull();
    });

    const lane = { ingredient: fixtureItem("iron-plate"), stack_size: 4, lane_end: { kind: 'dead_end' } };
    const legendary = { prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 };
    const build = (remove_unfiltered_items: boolean) => ({
        ...gearAssembler('assembling-machine-3'),
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [lane, lane] }],
        inserters: [
            { id: 1, source: { type: 'belt', id: 1, near_lane: 1, pickup_length: 1, pickup_layout: 'side-straight' }, sink: { type: 'chest', id: 1 }, ...legendary },
            { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, ...legendary },
            { id: 3, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, ...legendary },
        ],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items },
            { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
    } as unknown as Config);
    const removes = 'Inserter 1 takes from Belt 1 and drops into Chest 1, an infinity chest that removes unfiltered items. A belt pickup '
        + 'can drop into an infinity chest only when the chest keeps the items, so this build cannot be clocked. '
        + 'Turn off "Remove unfiltered items" on Chest 1.';

    it('names the idle belt pickup live and in Check, and Check passes after removing it', async () => {
        const working = build(false);
        const [feed, take, output] = working.inserters;
        const [buffer, sink] = working.chests!;
        const gear = {
            ...working,
            inserters: [
                { ...feed, sink: { type: 'chest' as const, id: 2 } },
                { ...take, source: { type: 'chest' as const, id: 2 } },
                { ...output, sink: { type: 'chest' as const, id: 1 } },
            ],
            chests: [{ ...sink, id: 1 }, { ...buffer, id: 2 }],
        };
        const config = {
            ...gear,
            belts: [...gear.belts, { ...gear.belts[0], id: 2 }],
            inserters: [...gear.inserters, { ...feed, id: 6, source: { ...feed.source, id: 2 },
                sink: { type: 'chest' as const, id: 1 }, filters: [fixtureItem("copper-plate")] }],
        };
        const message = 'Inserter 6 picks up nothing: its filters leave out every item on Belt 2. '
            + 'Chest 1 removes unfiltered items, so this build cannot be clocked. Remove Inserter 6.';
        expect.soft(await coverageOf(config)).toMatchObject({ refusal: message, refusal_inserters: [6] });
        expect.soft(await validate(43, config)).toMatchObject({
            type: 'validation-failed', message, diagnostics: [{ kind: 'inserters', ids: [6], message }],
        });
        expect(await validate(44, { ...config, inserters: gear.inserters })).toMatchObject({ type: 'validated' });
    });

    it('is refused live while it removes unfiltered items, and is a chest of the belt\'s item once removal is off', async () => {
        expect(await coverageOf(build(true))).toMatchObject({ refusal: removes, refusal_inserters: [1] });
        const kept = await coverageOf(build(false));
        expect(kept.refusal).toBeNull();
        expect(kept.issues.filter(issue => issue.item_name.name === 'iron-plate' && issue.item_name.quality === 'normal')).toEqual([]);
    });

    it('is recorded in a plan and in a clock', async () => {
        const config = build(false);
        const plan = await queryWorker(41, { kind: 'timeline-recording', request: { config, mode: 'plan', window_cycle_ticks: 240, terminal_swing_count: 1, windows: {} } });
        expect(plan).toMatchObject({ type: 'answer', requestId: 41, answer: { mode: 'plan' } });
        const windows = { 'inserter:1': [{ start: 0, end: 59 }], 'inserter:2': [{ start: 60, end: 119 }], 'inserter:3': [{ start: 120, end: 179 }] };
        const clock = await queryWorker(42, { kind: 'timeline-recording', request: { config, mode: 'clock', window_cycle_ticks: 240, terminal_swing_count: 1, windows } });
        expect(clock).toMatchObject({ type: 'answer', requestId: 42, answer: { mode: 'clock' } });
    });
});

if (part === 'generate') describe('a belt pickup into a chest moves one item', () => {
    const lane = (name: string) => ({ ingredient: name ? fixtureItem(name) : null, stack_size: 4, lane_end: { kind: 'dead_end' } });
    const legendary = { prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 };
    /** A machine fed from a belt through chest 1, as written (not parsed) */
    const build = (chest: object, filters: string[]) => ({
        setpoint: { item: fixtureItem("electronic-circuit"), items_per_second: 2, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'electronic-circuit', quality: 'normal' as const }, prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 }],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [lane('iron-plate'), lane('iron-plate')] }],
        inserters: [
            { id: 1, source: { type: 'belt', id: 1, near_lane: 1, pickup_length: 1, pickup_layout: 'side-straight' }, sink: { type: 'chest', id: 1 }, ...legendary, filters: filters.map(name => fixtureItem(name)) },
            { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, ...legendary },
            { id: 3, source: { type: 'chest', id: 2 }, sink: { type: 'machine', id: 1 }, ...legendary, stack_size: 6, filters: [fixtureItem("copper-cable")] },
            { id: 4, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 3 }, ...legendary, filters: [fixtureItem("electronic-circuit")] },
        ],
        chests: [{ id: 1, ...chest },
            { id: 2, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("copper-cable"), request_count: 192 }] },
            { id: 3, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
    } as unknown as Config);
    const moves_one = 'A belt pickup into a chest moves one item, so this build cannot be clocked.';

    it('refuses live a whitelist of two items into a plain chest, with the filters to set', async () => {
        const config = build({ type: 'buffer-chest', storage_size: 48, item_filter: fixtureItem("iron-plate"), prototype: 'steel-chest' }, ['iron-plate', 'copper-plate']);
        expect(await coverageOf(config)).toMatchObject({ refusal: 'Inserter 1 takes from Belt 1 and drops into Chest 1, which holds iron plate. '
            + `${moves_one} Set the filters of Inserter 1 to iron plate only.`, refusal_inserters: [1] });
    });

    describe('every fix of the text, followed, leaves the panel nothing to show (review round 4)', () => {
        const pickup = (id: number, belt: number, chest: number, filters?: string[]) => ({ id, source: { type: 'belt', id: belt, near_lane: 1,
            pickup_length: 1, pickup_layout: 'side-straight' }, sink: { type: 'chest', id: chest }, ...legendary, ...(filters && { filters: filters.map(name => fixtureItem(name)) }) });
        const removes = { type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true };
        const kept = { type: 'infinity-chest', item_filter: [], remove_unfiltered_items: false };
        const steel = { type: 'buffer-chest', storage_size: 48, item_filter: fixtureItem("iron-plate"), prototype: 'steel-chest' };
        /** Inserters 5 and 6 off a copper belt: 5 into Chest 4 of iron plate, 6 into Chest 5 */
        const sharedBelt = (arm5: object, chest5: object) => {
            const base = build(steel, ['iron-plate']) as unknown as { belts: object[]; inserters: object[]; chests: object[] };
            return { ...base, belts: [...base.belts, { id: 2, type: 'turbo-transport-belt', lanes: [lane('copper-plate'), lane('copper-plate')] }],
                inserters: [...base.inserters, arm5, pickup(6, 2, 5)], chests: [...base.chests, { id: 4, ...steel }, { id: 5, ...chest5 }] } as unknown as Config;
        };

        it('names no supply fix that would give an arm on the same belt a second item, and the move clears it', async () => {
            expect(await coverageOf(sharedBelt(pickup(5, 2, 4), removes))).toMatchObject({ refusal_inserters: [5, 6],
                refusal: expect.stringContaining('Turn off "Remove unfiltered items" on Chest 5. Move Inserter 5 to a belt that carries iron plate, '
                    + 'and set the filters of Inserter 5 to iron plate only; or remove Inserter 5.') });
            expect(await coverageOf(sharedBelt(pickup(5, 1, 4, ['iron-plate']), kept))).toMatchObject({ refusal: null, refusal_inserters: [], issues: [] });
        });

        it('names the item a gear assembler takes from the chest, and that fix clears it', async () => {
            const gears = (chest: object, filters?: string[]) => ({
                ...gearAssembler('assembling-machine-3'),
                belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [lane('iron-plate'), lane('copper-plate')] }],
                inserters: [pickup(1, 1, 1, filters), { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, ...legendary },
                    { id: 3, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, ...legendary, filters: [fixtureItem("iron-gear-wheel")] }],
                chests: [{ id: 1, ...chest }, { id: 2, ...removes }],
            } as unknown as Config);
            expect(await coverageOf(gears(removes))).toMatchObject({ refusal_inserters: [1],
                refusal: expect.stringMatching(/Turn off "Remove unfiltered items" on Chest 1\. Set the filters of Inserter 1 to iron plate only\.$/) });
            expect(await coverageOf(gears(kept, ['iron-plate']))).toMatchObject({ refusal: null, refusal_inserters: [], issues: [] });
        });
    });

    describe('an arm whose filters give an empty infinity chest no item', () => {
        const config = build({ type: 'infinity-chest', item_filter: [] }, ['copper-plate', 'stone']);
        const says = 'Inserter 1 takes from Belt 1 and drops into Chest 1, which gets no item: the filters of Inserter 1 name copper plate and '
            + `stone, and Belt 1 carries iron plate. ${moves_one} Set the filters of Inserter 1 to iron plate only.`;

        it('is named live', async () => {
            expect(await coverageOf(config)).toMatchObject({ refusal: says, refusal_inserters: [1] });
        });

        it('is named in Check, never with the removal advice', async () => {
            const checked = JSON.stringify(await validate(61, config));
            expect(checked).toContain(says);
            expect(checked).not.toContain('enable Remove unfiltered items');
        });

        it('is named in a plan, never with the removal advice', async () => {
            const planned = JSON.stringify(await send({ type: 'plan', runId: 62, config, streamLogs: false }));
            expect(planned).toContain(says);
            expect(planned).not.toContain('enable Remove unfiltered items');
        });
    });

    it('clocks a rocket silo that gets an ingredient of rocket parts once the button of its warning is pressed, as an infinity chest', async () => {
        const structure = fixtureItem('low-density-structure');
        const stock = (id: number, name: string) => ({ type: 'infinity-chest', id, item_filter: [{ item_name: fixtureItem(name), request_count: 1000 }] });
        const form = configToFormData(ConfigSchema.parse({
            setpoint: { item: structure, items_per_second: 0.1, copies: 1 },
            machines: [{ id: 1, recipe: structure, crafting_speed: 5, productivity: 0, prototype: 'assembling-machine-3' }],
            belts: [],
            inserters: [...[1, 2, 3].map(id => ({ id, source: { type: 'chest', id }, sink: { type: 'machine', id: 1 }, ...legendary })),
                { id: 4, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 4 }, ...legendary, filters: [structure] }],
            chests: [stock(1, 'steel-plate'), stock(2, 'copper-plate'), stock(3, 'plastic-bar'), { type: 'rocket-silo', id: 4 }],
        }));
        const { recipeVariants } = await ask({ kind: 'lookups' });
        const issues = outputChestIssues(form.chests, form.inserters, form.belts, { ...form, drills: [],
            getRecipeInfo: ({ name, quality }) => recipeVariants.get(name)?.get(quality) ?? null });
        expect(issues).toEqual([{ kind: 'finite', chest: form.chests[3], index: 3 }]);
        // the cargo removal is no way out: the engine refuses it for this silo
        expect(await validate(63, formDataToConfig(enableChestRemoval(form, 3)))).toMatchObject({
            message: expect.stringContaining('Rocket silo 4 uses Low density structure for rocket parts') });
        const { results: [messages], selections: [selected] } = await generate(formDataToConfig(switchChestType(form, 3, ChestType.INFINITY_CHEST, true)),
            core_assets, 1, undefined, undefined, sendAll);
        expect(selectedClockView(messages, selected).verdict).toBe('stable');
    }, 60_000);

    describe('a belt pickup whose whitelist names an item absent from the belt', () => {
        const keeping = { type: 'infinity-chest', item_filter: [] };
        const withPickup = (item: string, sink: 'chest' | 'machine', sink_id: number, filters?: string[]): Config => {
            const base = build(keeping, ['iron-plate']);
            return ConfigSchema.parse({
                ...base,
                belts: [...base.belts!, { id: 2, type: 'turbo-transport-belt', lanes: [lane(item), lane(item)] }],
                inserters: [...base.inserters, {
                    id: 5, source: { type: 'belt', id: 2, near_lane: 1, pickup_length: 1, pickup_layout: 'side-straight' },
                    sink: { type: sink, id: sink_id }, ...legendary, filters: filters?.map(name => fixtureItem(name)),
                }],
                chests: [...base.chests!, ...(sink_id === 4 ? [
                    { id: 4, type: 'buffer-chest', prototype: 'steel-chest', storage_size: 48, item_filter: fixtureItem("iron-plate") },
                ] : [])],
            });
        };
        const keepingChest = () => withPickup('copper-plate', 'chest', 1, ['iron-plate']);

        async function check(config: Config) {
            expect(await coverageOf(config)).toMatchObject({ refusal: null, refusal_inserters: [], issues: [] });
            const response = await validate(61, config);
            if (response.type !== 'validated') throw new Error(JSON.stringify(response));
            return response.validation.transfer_plan;
        }

        it('checks the keeping chest with no transfer for the idle pickup', async () => {
            const plan = await check(keepingChest());
            expect(plan.entities.find(row => row.entity_id === 'inserter:5')).toBeUndefined();
        });

        it('checks a partial whitelist with the same cable transfer as the cable-only filter', async () => {
            const plan = await check(withPickup('copper-cable', 'machine', 1, ['iron-plate', 'copper-cable']));
            const cable_only = await check(withPickup('copper-cable', 'machine', 1, ['copper-cable']));
            expect(plan).toEqual(cable_only);
            expect(plan.entities.find(row => row.entity_id === 'inserter:5')?.item_transfers).toMatchObject([
                { item_name: fixtureItem("copper-cable"), numerator: 3, denominator: 2 },
            ]);
        });

        async function selectedClock(config: Config) {
            const { results: [messages], selections: [selected] } = await generate(config, core_assets, 1, undefined, undefined, sendAll);
            return selectedClockView(messages, selected);
        }

        async function stableClock(config: Config) {
            const clock = await selectedClock(config);
            expect(clock.verdict).toBe('stable');
            return clock;
        }

        it('moves only iron into the keeping chest', async () => {
            const clock = await stableClock(keepingChest());
            const into_chest = clock.transferHistory.entities.filter(row => row.sink?.entity_id === 'chest:1');
            const moved_items = new ItemSet(into_chest.flatMap(row => row.transfers.map(transfer => transfer.item_name)));
            expect(moved_items).toEqual(new ItemSet([fixtureItem('iron-plate')]));
            expect(into_chest.find(row => row.entity_id === 'inserter:5')).toBeUndefined();
        }, 60_000);

        it('keeps the pickup idle when the machine can use the copper plate on its belt', async () => {
            const base = withPickup('copper-plate', 'machine', 1, ['iron-plate']);
            const config = ConfigSchema.parse({
                ...base,
                setpoint: { ...base.setpoint, item: fixtureItem("shotgun-shell"), items_per_second: 0.2 },
                machines: base.machines.map(machine => ({ ...machine, recipe: fixtureItem('shotgun-shell') })),
                inserters: base.inserters.map(arm => arm.id === 3 ? { ...arm, filters: [fixtureItem('copper-plate')] }
                    : arm.id === 4 ? { ...arm, filters: [fixtureItem('shotgun-shell')] } : arm),
                chests: base.chests!.map(chest => chest.id === 2
                    ? { ...chest, item_filter: [{ item_name: fixtureItem("copper-plate"), request_count: 192 }] } : chest),
            });
            const clock = await selectedClock(config);
            const transfers = clock.transferHistory.entities;
            expect(transfers.find(row => row.entity_id === 'inserter:5')?.transfers ?? []).toEqual([]);
            expect(transfers.find(row => row.entity_id === 'inserter:3')?.transfers).toContainEqual(
                expect.objectContaining({ item_name: { name: "copper-plate", quality: "normal" } }),
            );
            expect(clock.verdict).toBe('stable');
        }, 60_000);

        it('generates stable clocks with idle filtered and unfiltered pickups', async () => {
            const cases = [
                ['whitelisted pickup into the machine', 'machine', 1, ['iron-plate']],
                ['unfiltered pickup into the machine', 'machine', 1, undefined],
                ['whitelisted pickup into an unused steel chest', 'chest', 4, ['iron-plate']],
            ] as const;
            for (const [name, sink, id, filters] of cases) {
                const clock = await stableClock(withPickup('copper-plate', sink, id, filters && [...filters]));
                const moved = clock.transferHistory.entities.find(row => row.entity_id === 'inserter:5');
                expect(moved?.transfers ?? [], name).toEqual([]);
            }
        }, 60_000);
    });
});

/** A gear assembler fed by a legendary stack inserter with its full hand, from a belt of the given stack size */
const gears = ({ stack_size = 4, ...target }: { stack_size?: number } & Partial<Config['setpoint']> = {}) => ({
    setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1, ...target },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
    inserters: [
        { id: 1, source: { type: 'belt', id: 1, pickup_length: 1 }, sink: { type: 'machine', id: 1 } },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } },
    ],
    belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size }] }],
    chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
} as Config);
/** gears() on 2-item belt stacks with a hand of 12, which the game recordings do not hold */
const untestedPickup = (target: Partial<Config['setpoint']> = {}): Config => {
    const { inserters: [feeder, ...others], ...config } = gears({ stack_size: 2, ...target });
    return { ...config, inserters: [{ ...feeder, stack_size: 12 }, ...others] };
};

if (part === 'main') describe('inserters that take from a belt into chests (#650)', () => {
    // the shape of the build in the issue: belts fill two chests by inserter (3 and 5), and a machine takes from one of them
    const base = gears();
    const config = {
        ...base,
        inserters: [
            ...base.inserters,
            { id: 3, source: { type: 'belt', id: 2, pickup_length: 1 }, sink: { type: 'chest', id: 2 } },
            { id: 4, source: { type: 'chest', id: 2 }, sink: { type: 'machine', id: 1 } },
            { id: 5, source: { type: 'belt', id: 3, pickup_length: 1 }, sink: { type: 'chest', id: 3 } },
        ],
        belts: [
            ...base.belts,
            { id: 2, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("steel-plate"), stack_size: 4, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 4 }] },
            { id: 3, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("stone"), stack_size: 4, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 4 }] },
        ],
        chests: [
            ...base.chests!,
            { id: 2, type: 'buffer-chest', storage_size: 1, item_filter: fixtureItem("steel-plate"), prototype: 'linked-chest' },
            { id: 3, type: 'buffer-chest', storage_size: 1, item_filter: fixtureItem("stone"), prototype: 'linked-chest' },
        ],
    } as unknown as Config;
    const says = 'Inserters 3 and 5 take from a belt and drop into something a belt pickup cannot drop into: '
        + 'Inserter 3 takes from Belt 2 and drops into Chest 2; Inserter 5 takes from Belt 3 and drops into Chest 3. '
        + 'A belt pickup can drop into a machine or into a plain chest, and nowhere else, so this build cannot be clocked. '
        + 'Make each of them drop into a machine or into a plain chest.';

    it('names inserters 3 and 5 live, in the one error the Build validation lists', async () => {
        const response = await queryWorker(55, { kind: 'inserter-coverage', config });
        const live = { ...nothing_live, refusal: says, refusal_inserters: [3, 5] };
        expect(response).toStrictEqual({ type: 'answer', requestId: 55, answer: live });
        const blocking = listed(live, config.machines).filter(issue => issue.blocks_generation);
        expect(blocking).toHaveLength(1);
        expect(blocking[0]).toMatchObject({ source: 'engine', id: 'inserter-scope', inserters: [3, 5], text: says });
    });

    it('outlines rows 3 and 5 only while they take from a belt into a chest: none once they drop into a machine', async () => {
        const outlined = async (build: Config) => [...refusedInserterIdsOf(listed(await coverageOf(build), build.machines))];
        expect(await outlined(config)).toEqual([3, 5]);
        const fixed = { ...config, inserters: config.inserters.map(inserter => inserter.id === 3 || inserter.id === 5
            ? { ...inserter, sink: { type: 'machine', id: 1 } } : inserter) } as Config;
        expect(await outlined(fixed)).toEqual([]);
        // an advisory or a problem that names no inserter outlines nothing
        expect([...refusedInserterIdsOf([{ blocks_generation: false, inserters: [3] }, { blocks_generation: true }])]).toEqual([]);
    });

    it('Check refuses it with structured IDs, folding once beside the live refusal or by itself', async () => {
        const checked = await refusalOf(56, config);
        const live = await coverageOf(config);
        const failure = { message: checked.message, diagnostics: checked.diagnostics };
        const with_check = listed(live, config.machines, failure);
        expect(with_check).toHaveLength(1);
        expect(with_check).toEqual(listed(live, config.machines));
        expect(with_check).toEqual(listed(nothing_live, config.machines, failure));
        expect(checked).toStrictEqual({ type: 'validation-failed', requestId: 56, message: says, internal: undefined,
            diagnostics: [{ kind: 'inserters', ids: [3, 5], message: says }] });
    });

    it('returns the same text with the at-target preview failure shape', async () => {
        expect(await queryWorker(57, { kind: 'machine-target-rates', config }))
            .toStrictEqual({ type: 'query-failed', requestId: 57, message: says });
    });

    it('still sends the refused plan as one run error with its class in the stack', async () => {
        const offset = posted.length;
        const error = await send({ type: 'plan', runId: 56, config, ticket: ticketFor(56), streamLogs: true });
        expect(posted.slice(offset).map(response => response.type)).toEqual(['core-counts', 'error']);
        expect(error).toStrictEqual({ type: 'error', runId: 56, ticket: ticketFor(56), message: says, stack: expect.any(String) });
        if (error.type !== 'error') throw new Error('Expected the run failure');
        expect(error.stack?.split('\n')[0]).toBe(`BeltPickupSinkError: ${says}`);
    });

    it('folds a diagnostic-free Check only when its text equals a live refusal', async () => {
        const live = await coverageOf(config);
        expect(live.refusal).toBeTypeOf('string');
        const same = { message: live.refusal! };
        const live_only = listed(live, config.machines);
        expect(live_only).toHaveLength(1);
        expect(listed(live, config.machines, same)).toEqual(live_only);
        expect(listed(live, config.machines, { ...same, diagnostics: [] })).toEqual(live_only);
        expect([...refusedInserterIdsOf(live_only)]).toEqual([3, 5]);

        const check_only = listed(nothing_live, config.machines, same);
        expect(check_only).toHaveLength(1);
        expect(check_only[0]).toMatchObject({ id: 'engine-check', source: 'engine', blocks_generation: true, text: same.message });
        expect(check_only[0].inserters).toBeUndefined();
        expect([...refusedInserterIdsOf(check_only)]).toEqual([]);

        const both = listed(live, config.machines, { message: 'The check failed.' });
        expect(both).toMatchObject([live_only[0], { id: 'engine-check', source: 'engine', blocks_generation: true, text: 'The check failed.' }]);
        expect(both[1].inserters).toBeUndefined();
        expect([...refusedInserterIdsOf(both)]).toEqual([3, 5]);
    });
});

if (part === 'main') describe('the shared hand of a recycler that places its results in a cargo wagon', () => {
    const config = ConfigSchema.parse({
        setpoint: { item: fixtureItem("electronic-circuit"), items_per_second: 0.1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'processing-unit-recycling', quality: 'normal' as const }, prototype: 'recycler', crafting_speed: 1,
            productivity: 0, result_target: { type: 'chest', id: 14 } }],
        belts: [],
        chests: [
            { id: 11, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("processing-unit"), request_count: 100 }], remove_unfiltered_items: true },
            { id: 14, type: 'cargo-wagon' },
            { id: 15, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [
            { id: 2, source: { type: 'chest', id: 11 }, sink: { type: 'machine', id: 1 }, prototype: 'stack-inserter' },
            { id: 7, source: { type: 'chest', id: 14 }, sink: { type: 'chest', id: 15 }, prototype: 'stack-inserter',
                filters: [fixtureItem("electronic-circuit"), fixtureItem("advanced-circuit")] },
        ],
    });
    const opening = "No clock can hold this build's setpoint:";
    const problem = 'Inserter 7 takes electronic circuit and advanced circuit out of the cargo wagon. '
        + 'An inserter that holds part of a hand of one of them takes only more of that one, so the others pile up in '
        + 'the cargo wagon, and once it is full the one it waits for cannot come in: the build stops for good. Give each result an '
        + 'inserter of its own. An inserter whose filters the clock sets by signal would not wait; such a clock is not planned yet.';
    const message = `${opening} ${problem}`;

    it('sends the ordered problems in Check and lists one blocking issue for each', async () => {
        const checked = await refusalOf(58, config);
        expect(checked).toStrictEqual({ type: 'validation-failed', requestId: 58, message, internal: undefined,
            diagnostics: [{ kind: 'refusal', opening, problems: [problem] }] });
        const issues = listed(nothing_live, config.machines, checked);
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({ id: 'refusal:0', text: problem, blocks_generation: true, source: 'refusal', lead: opening });
        expect([...refusedInserterIdsOf(issues)]).toEqual([]);
    });

    it('sends only the query ID and entire refusal in the at-target preview failure', async () => {
        expect(await queryWorker(58, { kind: 'machine-target-rates', config }))
            .toStrictEqual({ type: 'query-failed', requestId: 58, message });
    });

    it('refuses repeated-unit conversion at proof before it can check the candidate', async () => {
        expect(await queryWorker(59, { kind: 'repeated-unit-conversion', config })).toStrictEqual({
            type: 'answer', requestId: 59, answer: { kind: 'unavailable', stage: 'proof', repeatedGroups: 1, reason: {
                code: 'unsupported-boundary', message: 'A machine that places its results into a container is not supported in repeated copies.',
            } },
        });
    });

    describe('of a target that counts the items destroyed', () => {
        const destroying = (prototype: 'stack-inserter' | 'bulk-inserter', items_per_second: number): Config => ({
            ...config,
            setpoint: { ...config.setpoint, item: fixtureItem("processing-unit"), counts: 'destroyed', items_per_second },
            inserters: config.inserters.map(inserter => inserter.id === 7 ? { ...inserter, prototype } : inserter),
        });
        /** What Check, the at-target preview and Generate answer, with the types of the generation's responses in order */
        async function answersOf(build: Config) {
            const checked = await validate(67, build);
            const preview = await queryWorker(69, { kind: 'machine-target-rates', config: build });
            const offset = posted.length;
            const plan = await send({ type: 'plan', runId: 68, config: build, streamLogs: true });
            return { checked, preview, plan, stream: posted.slice(offset).map(response => response.type) };
        }
        const ratesOf = (crafts_per_second: number) => [{
            machine_id: 1, output_rate_per_second: expect.closeTo(5 * crafts_per_second), crafting_share: expect.closeTo(crafts_per_second / 1.6),
            outputs: [
                { item_name: fixtureItem("electronic-circuit"), rate_per_second: expect.closeTo(5 * crafts_per_second) },
                { item_name: fixtureItem("advanced-circuit"), rate_per_second: expect.closeTo(crafts_per_second / 2) },
            ],
        }];
        const expectAccepted = async (build: Config, checked: WorkerResponse, cycles: { cycle_ticks: number; window_cycle_ticks: number }) => {
            expect.soft(checked).toMatchObject({ type: 'validated', requestId: 67, validation: { counts: 'destroyed', ...cycles } });
            expect.soft(listed(await coverageOf(build), build.machines).filter(issue => issue.blocks_generation)).toEqual([]);
        };

        it('refuses a stack inserter with the ordered problems in every request', async () => {
            const build = destroying('stack-inserter', 0.1);
            const { checked, preview, plan, stream } = await answersOf(build);
            expect.soft(checked).toStrictEqual({ type: 'validation-failed', requestId: 67, message, internal: undefined,
                diagnostics: [{ kind: 'refusal', opening, problems: [problem] }] });
            expect.soft(preview).toStrictEqual({ type: 'query-failed', requestId: 69, message });
            expect.soft(plan).toMatchObject({ type: 'error', runId: 68, message });
            expect.soft(stream).toEqual(['core-counts', 'error']);
        });

        it('gives a bulk inserter, which does not wait for a full hand, a clock that holds', async () => {
            const build = destroying('bulk-inserter', 0.5);
            const { checked, preview, plan, stream } = await answersOf(build);
            await expectAccepted(build, checked, { cycle_ticks: 1920, window_cycle_ticks: 5760 });
            expect.soft(preview).toStrictEqual({ type: 'answer', requestId: 69, answer: ratesOf(0.5) });
            expect.soft(stream).not.toContain('error');
            expect(plan, plan.type === 'error' ? plan.message : undefined).toMatchObject({ type: 'primary-completed', runId: 68 });
            expect((plan as PrimaryCompletedResponse).primary!.alternatives).toMatchObject([{
                verdict: 'stable', assessment: { holds: true, disturbance_trial: { survives: true }, items_per_second: expect.closeTo(0.5) },
                clockWindows: { 'inserter:7': expect.arrayContaining([{ start: expect.any(Number), end: expect.any(Number) }]) },
            }]);
        });

        it.each([
            ['one bulk inserter for both results', (build: Config) => build],
            ['one bulk inserter for each result', (build: Config): Config => ({ ...build, inserters: build.inserters.flatMap(inserter =>
                inserter.id !== 7 ? [inserter] : ["electronic-circuit", "advanced-circuit"].map((name, index) => ({ ...inserter, id: 7 + index, filters: [fixtureItem(name)] }))) })],
        ] as const)('refuses results that come too slowly for whole hands in Check and in Generate, with %s', async (_name, buildOf) => {
            const build = buildOf(destroying('bulk-inserter', 0.1));
            const too_slow = "Machine 1 makes some of its results too slowly to fill an inserter's hand in each part of the period. The clock generator cannot clock that yet.";
            const { checked, preview, plan, stream } = await answersOf(build);
            expect.soft(checked).toStrictEqual({ type: 'validation-failed', requestId: 67, message: too_slow, internal: undefined, diagnostics: undefined });
            expect.soft(preview).toStrictEqual({ type: 'answer', requestId: 69, answer: ratesOf(0.1) });
            expect.soft(stream).toEqual(['core-counts', 'error']);
            expect.soft(plan).toStrictEqual({ type: 'error', runId: 68, message: too_slow, stack: expect.any(String) });
        });

        it('names entities as the page does in what Generate refuses and in the reason of a clock not made, for the page and for a caller of the engine', async () => {
            const build = destroying('bulk-inserter', 0.5);
            const refused = ConfigSchema.parse({ ...build, inserters: [...build.inserters, { ...build.inserters[1], id: 8, stack_size: 2 }] });
            const says = 'Machine 1: the inserters that take its results out of cargo wagon 14 have different hands or swing times';
            expect.soft(await send({ type: 'plan', runId: 68, config: refused, streamLogs: false })).toMatchObject({ type: 'error', message: says });
            const made = sampleConfig(longHandedSample);
            await primaryOf(made);
            const { context } = posted.find(message => message.type === 'planned')!;
            const reason = expect.stringMatching(/^Takt output allowance, .* First excess drop at tick 32 on inserter 3\.$/);
            expect.soft(await send({ type: 'task', runId: 1, config: made, streamLogs: false, taskId: 'swings-1', context }))
                .toMatchObject({ type: 'task-completed', notMade: [{ id: 'swings-1', reason }] });
            await send({ type: 'core-end' });
            await withCoreBackend(() => import('clock-generator/browser'), engine => {
                const logger = { log() {}, warn() {}, error() {}, debug() {} }, told: NotMadeClock[] = [];
                expect.soft(() => engine.generateClockAlternatives(refused, { logger })).toThrow(new Error(says));
                const { not_made } = engine.generateClockAlternatives(made, { logger, onNotMade: clock => told.push(clock) });
                expect.soft(not_made).toContainEqual(expect.objectContaining({ id: 'swings-1', reason }));
                expect.soft(told).toEqual(not_made);
            });
        });

        it.each([
            ['infinity chest', { type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
            ['buffer chest', { type: 'buffer-chest', storage_size: 10, item_filter: fixtureItem("electronic-circuit") }],
        ])('refuses results placed into chest 14 of the kind %s in Check and in Generate, whichever way the target counts', async (name, chest) => {
            const says = `Machine 1 places its results into ${name} 14. The clock generator cannot clock that yet.`;
            for (const setpoint of [destroying('bulk-inserter', 0.5).setpoint, config.setpoint]) {
                const { inserters, ...rest } = destroying('bulk-inserter', 0.5);
                const build = ConfigSchema.parse({ ...rest, setpoint, chests: config.chests!.map(it => it.id === 14 ? { id: 14, ...chest } : it),
                    inserters: [...inserters, ...["electronic-circuit", "advanced-circuit"].map((result, index) => ({ id: 8 + index, prototype: 'bulk-inserter',
                        source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 15 }, filters: [fixtureItem(result)] }))] });
                const { checked, plan, stream } = await answersOf(build);
                expect.soft(checked).toStrictEqual({ type: 'validation-failed', requestId: 67, message: says, internal: undefined, diagnostics: undefined });
                expect.soft(stream).toEqual(['core-counts', 'error']);
                expect.soft(plan).toStrictEqual({ type: 'error', runId: 68, message: says, stack: expect.any(String) });
            }
        });
    });
});

if (part === 'main') describe('live advice on a gear assembler, which does not block', () => {
    it('keeps a qualified pickup in check evidence and names it in the generated clock', async () => {
        const config = ConfigSchema.parse({
            ...untestedPickup({ item: fixtureItem("iron-gear-wheel", "uncommon") }),
            machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'uncommon' },   crafting_speed: 1, productivity: 0 }],
            belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate", "uncommon"), stack_size: 2, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 2 }] }],
        });
        expect(await coverageOf(config)).toMatchObject({ pickupsNotTested: [{ item: { name: "iron-plate", quality: "uncommon" } }] });
        expect(await validate(64, config)).toMatchObject({ type: 'validated' });
        const { primary } = await primaryOf(config, true);
        const clock = primary!.alternatives[0];
        const note = clock.insights.find(insight => insight.id === 'belt-pickup-not-tested');
        expect(note?.what).toMatch(/uncommon iron plate/i);
        const warnings = posted.flatMap(response => response.type === 'log' ? response.messages : []).filter(message => message.level === 'warn');
        expect(warnings.map(message => message.message).join('\n')).toMatch(/uncommon iron plate/i);
        expect(JSON.stringify({ note, warnings })).not.toContain('iron-plate/uncommon');
        expect(clock).toMatchObject({ verdict: 'stable', assessment: { items_per_second: 1 } });
    });

    /** The engine's warning for untestedPickup() in the generation log */
    const pickup_not_tested = 'Not tested: The inserter (inserter 1) that takes iron plate picks up iron plate from the iron plate belt (belt 1) in 2-item belt stacks with a 12-item hand. The clock may not match the game.';

    it('warns live of a belt pickup of untested timing with the engine\'s data, which the site words, and Check goes on', async () => {
        const config = untestedPickup();
        const live = await coverageOf(config);
        const pickups = [{ inserter_id: 1, belt_id: 1, item: fixtureItem('iron-plate'), lane_stack_sizes: [2], hand_size: 12, item_stack_size: null }];
        expect(live).toEqual({ ...nothing_live, pickupsNotTested: pickups });
        expect(listed(live, config.machines).map(({ source, severity, blocks_generation, text, advisory }) => ({ source, severity, blocks_generation: blocks_generation, text, advisory })))
            .toEqual([{ source: 'calibration', severity: 'warning', blocks_generation: false, text: 'Belt pickup not tested', advisory: { kind: 'pickup-not-tested', pickups } }]);
        expect(await validate(61, config)).toMatchObject({ type: 'validated' });
    });

    it('refuses at Check the copies taking more from a lane they share than it gets, and warns of nothing live', async () => {
        // 100 copies of a gear assembler, each taking 1.5 iron plates a second, from a lane they share that gets 120
        const config = gears({ items_per_second: 75, copies: 100 });
        expect(await coverageOf(config)).toEqual(nothing_live);
        expect(await validate(62, config)).toMatchObject({ type: 'validation-failed',
            message: expect.stringContaining('The 100 copies share lane 1 of belt 1. Together they take 100 × 1.5 = 150 a second from it. '
                + 'Its supply rate is 120 a second. Set the lane to per copy if the copies do not share it. If they share it, use a smaller number of copies.') });
    });

    it('warns live, and does not block, of drops over one side of a belt that have room on the other side', async () => {
        // 130 gears a second from the right side of a belt that runs north, onto a lane that carries 120
        const fed = gears({ items_per_second: 130 });
        const config = { ...fed, machines: [{ ...fed.machines[0], crafting_speed: 1000 }], chests: [],
            inserters: [fed.inserters[0], { ...fed.inserters[1], direction: 4, sink: { type: 'belt', id: 2, belt_direction: 0, drop: { position: 1 } } }],
            belts: [...fed.belts, { id: 2, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }] } as Config;
        const live = await coverageOf(config);
        expect(live.laneSharedByCopies).toBeNull();
        expect(listed(live, config.machines).filter(issue => issue.source === 'lanes')).toEqual([expect.objectContaining({
            text: 'Inserters drop more than one side of a belt carries', severity: 'warning', blocks_generation: false,
            advisory: { kind: 'side-overfilled', inserters: [2], text: 'The inserters drop 1.08 times what the iron gear wheel lane (lane 1 of belt 2) carries '
                + '(130 a second, of 120). This is only a warning. Put some of them on the other side of the belt.' } })]);
    });

    it('says nothing of a pickup from 4-item belt stacks, and notes a drop the Sidecar marked as side-loading', async () => {
        expect(await coverageOf(gears())).toEqual(nothing_live);
        // the live answer carries the engine's data, which the site words; it blocks nothing
        const fed = gears();
        const marked = { ...fed, inserters: [fed.inserters[0], { ...fed.inserters[1], sink: { type: 'belt', id: 2, drop_capture: { status: 'side-loaded', tiles: 3 } } }],
            belts: [...fed.belts, { id: 2, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4 }, { ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4 }] }] } as Config;
        const live = await coverageOf(marked);
        expect(live.sideLoadedDrops).toEqual([{ inserter_id: 2, tiles: 3 }]);
        expect(listed(live, marked.machines).map(({ text, blocks_generation }) => ({ text, blocks_generation: blocks_generation })))
            .toEqual([{ text: 'Drops onto a belt that side-loads', blocks_generation: false }]);
    });

    it.each([
        ['another item', 'It drops copper plate onto a belt that side-loads, and the site read only the output lines of iron plate.', 'output-line-fallback', 'info', 'other-item'],
        ['a shut lane', "The underground's hood shuts lane 1. No item passes.", 'output-line-blocked', 'warning', 'shut-lane'],
    ])('reports the %s fallback in Build check for a saved config', async (_case, reason, issue_kind, severity, reason_kind) => {
        const fed = gears();
        const marked = { ...fed, inserters: [fed.inserters[0], { ...fed.inserters[1], sink: { type: 'belt', id: 2, drop_capture: { status: 'side-loaded', tiles: 3 } } }],
            belts: [...fed.belts, { id: 2, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4 }, { ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4 }] }],
            output_lines: { fallbacks: [{ inserter: 2, copy: 1, entity: null, rule: 'drop-no-rule', reason }] } } as Config;
        const live = await coverageOf(marked);
        expect(live.sideLoadedDrops).toEqual([]);
        const advisories = listed(live, marked.machines);
        expect(advisories.find(issue => issue.advisory?.kind === 'side-loaded-drop')).toBeUndefined();
        expect(advisories.find(issue => issue.advisory?.kind === issue_kind)).toMatchObject({ severity, blocks_generation: false,
            advisory: { groups: [{ kind: reason_kind, drops: [{ inserter: 2, copy: 1 }] }] } });
    });

    it('logs the untested belt pickup in generation, as it warns of it live, and makes the clock with it as an insight', async () => {
        const { primary } = await primaryOf(untestedPickup(), true);
        expect(primary?.alternatives[0].insights.filter(insight => insight.id === 'belt-pickup-not-tested')).toHaveLength(1);
        const warned = posted.flatMap(response => response.type === 'log' ? response.messages : []).filter(message => message.level === 'warn');
        expect(warned.map(message => message.message)).toEqual([pickup_not_tested]);
    });
});

if (part === 'main') it('gives the crafting machines, and warns live of a machine that cannot make its recipe', async () => {
    const lookups = await ask({ kind: 'lookups' });
    expect(lookups.craftingMachines.machines.map(machine => machine.name)).toContain('cryogenic-plant');
    expect(lookups.craftingMachines.recipeCategories['lithium-plate']).toEqual(['smelting']);
    expect(Object.fromEntries(lookups.craftingMachines.machines.flatMap(machine => machine.burner_fuels ? [[machine.name, machine.burner_fuels.slice(0, 2)]] : [])))
        .toEqual({ 'stone-furnace': ['wood', 'coal'], 'steel-furnace': ['wood', 'coal'], 'captive-biter-spawner': ['bioflux'], biochamber: ['nutrients'] });

    const furnace = { id: 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, crafting_speed: 2, productivity: 0, prototype: 'electric-furnace' };
    const config = {
        setpoint: { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 },
        machines: [furnace], inserters: [], belts: [],
    };
    const live = await coverageOf({ ...config, machines: [{ ...furnace, prototype: 'cryogenic-plant' }] } as Config);
    expect(live.machinePrototypes.map(issue => issue.kind)).toEqual(['recipe-not-made']);
    expect(listed({ ...nothing_live, machinePrototypes: live.machinePrototypes }, [{ id: 1 }])
        .map(({ source, severity, blocks_generation, advisory }) => ({ source, severity, blocks_generation: blocks_generation, advisory })))
        .toEqual([{ source: 'machine', severity: 'warning', blocks_generation: false,
            advisory: { kind: 'machine-prototype', problem: 'recipe-not-made', machines: [{ machine_id: 1, message: live.machinePrototypes[0].message }] } }]);
});

if (part === 'main') it('says live whether the copies\' drops fit at the gap given, for the period estimated from the settings', async () => {
    const live = (copy_offset: { x: number; y: number } | undefined) => {
        const grenade = JSON.parse(grenadeSample) as Config;
        return coverageOf({ ...grenade, setpoint: { ...grenade.setpoint, copy_offset } });
    };
    const lead = "At about 112 ticks a period (estimated from the setpoint: one output hand at the machine's rate), the hands of the 7 copies";
    expect((await live({ x: 12, y: 0 })).dropRoom).toBe(`${lead} fit between each other on the grenade belt (belt 1), if the inserters of a copy start together. `
        + 'They would also fit with the copies 16, 18, 20, 22 or 24 tiles apart, and at any of these plus 14. This assumes every copy drops onto the belt the way this one does.');
    expect((await live({ x: 13, y: 0 })).dropRoom).toBe(`${lead} land on each other on the grenade belt (belt 1), if the inserters of a copy start together, and some of them wait for room. `
        + 'They would fit with the copies 12, 16, 18, 20, 22 or 24 tiles apart, and at any of these plus 14, or 13 tiles apart with the inserters of a copy 7 tiles apart. This assumes every copy drops onto the belt the way this one does.');
    const without = await live(undefined);
    expect(without.dropRoom).toBeNull();
    expect(without.copyGapNeeded).not.toBeNull();
    // the note on the lanes the copies fill exactly comes with the inserters it is about, the chips of its line: the four
    // that drop onto the grenade belt
    expect({ note: without.lanesExactlyFull !== null, inserters: without.lanesExactlyFullInserters }).toEqual({ note: true, inserters: [1, 2, 7, 8] });
});

if (part === 'main') describe(SHARED_PLAN, () => {
    const config = JSON.parse(militarySample) as Config;
    let primary: PrimaryCompletedResponse['primary'];
    // Five copies are needed for the shared-windows clock. Both cases read the same posted response.
    beforeAll(async () => {
        try {
            const request = await startWorker([]);
            ({ primary } = await primaryOf(config, false, request));
        } finally {
            vi.unstubAllGlobals();
        }
    }, 30_000);

    it('passes on the clock made with shared windows after the clock it shares, with each clock\'s decider count', () => {
        const direct = primary!.alternatives[0].output_binding;
        const shared = primary!.also![0].alternatives[0].output_binding;
        expect(direct).toEqual(expect.any(String));
        expect(shared).toEqual(expect.any(String));
        expect(direct).not.toEqual(shared);
        expect(primary?.alternatives.map(it => [it.id, it.deciders])).toEqual([['round_robin_polling', 5]]);
        expect(primary?.also?.flatMap(run => run.alternatives.map(it => [it.id, it.deciders, it.verdict]))).toEqual([['round_robin_polling_shared', 4, 'stable']]);
    });

    it('passes on what was checked on the shared lanes of each clock, and every lane of the build', () => {
        const [clock] = primary!.alternatives;
        expect(clock.checkedLanes?.line).toMatchObject({ run_with_copies: true, copies: 5, plain_output_belts: 2 });
        expect(clock.checkedLanes?.rows.map(row => [row.belt_id, row.lane, row.state.kind])).toEqual([
            [1, 1, 'rate_fits'], [1, 2, 'rate_fits'], [2, 1, 'rate_fits'], [2, 2, 'rate_fits'], [3, 1, 'holds'], [3, 2, 'holds'], [4, 1, 'holds'], [4, 2, 'holds']]);
        // the coal lanes are one per copy: in the list of lanes, with no row
        expect(clock.assumptions.lanes?.map(lane => [lane.belt_id, lane.lane, lane.role, lane.sharing])).toEqual([
            [1, 1, 'output', 'shared'], [1, 2, 'output', 'shared'], [2, 1, 'output', 'shared'], [2, 2, 'output', 'shared'], [3, 1, 'input', 'shared'], [3, 2, 'input', 'shared'], [4, 1, 'input', 'shared'],
            [4, 2, 'input', 'shared'], [5, 1, 'input', 'per_copy'], [5, 2, 'input', 'per_copy'], [6, 1, 'input', 'per_copy'], [6, 2, 'input', 'per_copy']]);
        // the machine each inserter that puts into one puts into, by the inserter's number: what a build of one copy names its inserters with
        const expected = config.inserters.flatMap((inserter, index) => inserter.sink.type === 'machine' ? [[inserter.id ?? index + 1, inserter.sink.id]] : []);
        expect(expected.length).toBeGreaterThan(0);
        expect(Object.entries(clock.assumptions.machineOfInserter ?? {}).map(([id, machine]) => [Number(id), machine])).toEqual(expected);
    });
});

if (part === 'main') describe('a build that states no lane end', () => {
    it('reads as backed up, loaded and generated', async () => {
        const sample = straightTurboPickup(1);
        const [belt] = sample.belts;
        const lane = { ...belt.lanes[0] };
        delete lane.lane_end;
        const unstated: Config = { ...sample, belts: [{ ...belt, lanes: [lane, belt.lanes[1]] }] };
        const loaded = formDataToConfig(readSavedConfig(serializeConfig(configToFormData(unstated)))!);
        const { primary } = await primaryOf(loaded);
        expect(primary?.alternatives.map(it => [it.beltLabel, it.backedUpBelts, it.replayReadsConfig])).toEqual([['backed-up', true, true]]);
    }, 30_000);
});

if (part === 'main') describe("a clock's replay", () => {
    // one input lane states an infinite end, another input lane and the output lane state nothing
    const mixed = {
        setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }, { id: 2, recipe: { name: 'copper-cable', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
        inserters: [
            { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } },
            { source: { type: 'belt', id: 2 }, sink: { type: 'machine', id: 2 } },
            { source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 3 } },
        ],
        belts: [
            { id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 4 }] },
            { id: 2, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("copper-plate"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] },
            { id: 3, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4 }, { ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4 }] },
        ],
    } as Config;
    const clock = { simulationDurationTicks: 100, terminalSwingCount: 2, clockWindows: {}, fuelView: null } as unknown as ClockAlternativeView;
    const endsOf = async (config: Config) => {
        const { laneFactsOfConfig } = await import('clock-generator/browser');
        const facts = laneFactsOfConfig(config);
        return config.belts.map(belt => facts.lanesOf(belt.id).map(lane => lane.lane_end.kind));
    };

    it('gives each lane of a clock of this engine the end its generation gave it, whatever belt the clock was made for', async () => {
        const generation = await endsOf(mixed);
        expect(generation).toEqual([['infinite', 'infinite'], ['dead_end', 'dead_end'], ['infinite', 'infinite']]);
        for (const made_for of [{ beltLabel: 'moving', backedUpBelts: false }, { beltLabel: 'backed-up', backedUpBelts: true }]) {
            const request = timelineRequestFor(mixed, { ...clock, ...made_for, replayReadsConfig: true }, 'clock');
            expect(await endsOf(request!.config)).toEqual(generation);
        }
    });

    it('gives a clock kept before the belt it was made for on every lane, a lane that states its end too', async () => {
        const request = timelineRequestFor(mixed, { ...clock, beltLabel: 'backed-up', backedUpBelts: true }, 'clock');
        expect(await endsOf(request!.config)).toEqual([['dead_end', 'dead_end'], ['dead_end', 'dead_end'], ['dead_end', 'dead_end']]);
    });
});

if (part === 'main') it('posts the state transitions in columns with their own reasons, which a structured clone carries and which read back the same', async () => {
    const completed = await primaryOf(JSON.parse(grenadeSample) as Config);
    const alternative = completed.primary!.alternatives[0];
    const history = alternative.stateTransitionHistory;
    expect(history.entities.length).toBeGreaterThan(0);
    expect(history.entities[0].columns.tick).toBeInstanceOf(Int32Array);
    expect(new Set(history.entities.flatMap(entity => Array.from(entity.columns.reason))).size).toBe(history.reasons.length);
    const { expandStateTransitionHistory } = await import('clock-generator/light');
    const expanded = expandStateTransitionHistory(history);
    expect(expanded.entities.some(entity => entity.transitions.length > 0 && entity.transitions.every(it => it.reason.length > 0))).toBe(true);
    // what the page receives
    const received = structuredClone(completed);
    expect(expandStateTransitionHistory(received.primary!.alternatives[0].stateTransitionHistory)).toEqual(expanded);
    expect(alternative).not.toHaveProperty('clockOnlyStateTransitionHistory');
}, 30_000);

if (part === 'main') describe('fluid refusal wording', () => {
    const config = JSON.parse(militarySample) as Config;

    it('reports fluid refusal text as a field diagnostic for each code', async () => {
        const cases = [
            ['InvalidPeriod', 'The fluid rate needs a different period.'],
            ['InvalidOpening', 'The starting fluid stock is outside the storage limits.'],
            ['ConflictingVolume', 'The fluid storage volumes disagree.'],
            ['UnsupportedPath', 'This fluid path is unsupported.'],
            ['UnsupportedRecipe', 'This fluid path uses an unsupported recipe.'],
            ['InfeasibleQuota', 'The foundries and inserters cannot sustain this fluid rate.'],
            ['SharedLanes', 'Give each copy its own belt lanes and set Sharing to Per copy on them: a fluid setpoint cannot use lanes that copies share.'],
            ['Precision', 'Use a fluid rate with fewer decimal places.'],
            ['Unsolved', 'Check could not balance fluid stock over the period.'],
        ] as const;
        for (const [code, message] of cases) {
            const engine = await import('clock-generator/worker-engine');
            const spy = vi.spyOn(engine, 'validateConfig').mockImplementationOnce(() => { throw new engine.FluidModelError(code); });
            try {
                expect(await validate(30, config), code).toStrictEqual({
                    type: 'validation-failed', requestId: 30, message, internal: undefined,
                    diagnostics: [{ kind: 'field', path: ['fluid_topology'], message }],
                });
            } finally {
                spy.mockRestore();
            }
        }
    });
});

if (part === 'main') describe('an unexpected error in the check is not an engine refusal', () => {
    const config = JSON.parse(militarySample) as Config;

    it('refusals carry no internal error', async () => {
        const response = await validate(31, { ...config, machines: 'none' as unknown as Config['machines'] });
        expect(response).toMatchObject({ type: 'validation-failed' });
        expect((response as ValidationFailedResponse).internal).toBeUndefined();
    });

    async function validationThrow(request_id: number, error: unknown) {
        const engine = await import('clock-generator/worker-engine');
        const spy = vi.spyOn(engine, 'validateConfig').mockImplementation(() => { throw error; });
        try {
            return await validate(request_id, config) as ValidationFailedResponse;
        } finally {
            spy.mockRestore();
        }
    }

    it('an error the engine does not own is internal, with its stack', async () => {
        const response = await validationThrow(32, new TypeError('Cannot convert undefined or null to object'));
        expect(response.type).toBe('validation-failed');
        expect(response.internal).toMatchObject({ message: 'Cannot convert undefined or null to object', dataMismatch: false });
        expect(response.internal?.stack).toContain('TypeError');
    });

    it('a plain Error from a planning refusal is a refusal', async () => {
        const response = await validationThrow(34, new Error('Machine 1: the target is not made'));
        expect(response).toMatchObject({ type: 'validation-failed', message: 'Machine 1: the target is not made' });
        expect(response.internal).toBeUndefined();
    });

    it('a thrown value that is not an Error is internal', async () => {
        const response = await validationThrow(35, 'oops');
        expect(response.internal).toMatchObject({ message: 'oops' });
    });

    it('says the data does not match when the loaded game data lacks a section the engine reads', async () => {
        const older = JSON.parse(factorioData);
        delete older.quality_inventory;
        expect(await send({ type: 'initialize', factorioData: JSON.stringify(older), core: core_assets })).toEqual({ type: 'initialized' });
        const response = await validationThrow(33, new TypeError('x'));
        expect(response.internal).toMatchObject({ dataMismatch: true });
    });
});

if (part === 'main') describe('the item in a format-2 setpoint', () => {
    /** One biochamber on jellynut-processing, which makes jelly, with an inserter for each ingredient and each result */
    const jellynut = (item_name: string) => {
        const supply = (id: number, ingredient: string) => ({ id, type: 'transport-belt', flow_direction: 0,
            lanes: [{ ingredient: fixtureItem(ingredient), stack_size: 1, lane_end: { kind: 'unknown' } }, { ingredient: fixtureItem(ingredient), stack_size: 1, lane_end: { kind: 'unknown' } }] });
        return { setpoint: { item: fixtureItem(item_name), items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: 'jellynut-processing', quality: 'normal' as const }, productivity: 0, crafting_speed: 2, prototype: 'biochamber' }],
            inserters: [
                { id: 1, source: { type: 'belt', id: 3, pickup_length: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 1 },
                { id: 2, source: { type: 'belt', id: 4, pickup_length: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 1 },
                { id: 3, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1 }, stack_size: 1, filters: [fixtureItem("jelly")] },
                { id: 4, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 2 }, stack_size: 1, filters: [fixtureItem("jellynut-seed")] },
            ],
            belts: [
                { id: 1, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("jelly"), stack_size: 1 }, { ingredient: fixtureItem("jelly"), stack_size: 1 }] },
                { id: 2, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("jellynut-seed"), stack_size: 1 }, { ingredient: fixtureItem("jellynut-seed"), stack_size: 1 }] },
                supply(3, 'jellynut'), supply(4, 'nutrients'),
            ],
            chests: [] } as unknown as Config;
    };

    it('Check accepts the item and refuses the recipe name', async () => {
        const named = jellynut('jellynut-processing');
        const before = structuredClone(named);
        expect(await validate(31, jellynut('jelly'))).toMatchObject({ type: 'validated' });
        expect(await validate(32, named)).toMatchObject({
            type: 'validation-failed', diagnostics: [{ kind: 'field', path: ['setpoint', 'item'], reason: { code: 'not-an-item-or-fluid', name: 'jellynut-processing' } }],
        });
        expect(named).toEqual(before);
    });

    it('offers conversion of the same item at decimal and fractional rates', async () => {
        for (const fractional of [false, true]) {
            const one = jellynut('jelly');
            // two units that share the belts, as 2 units set as one copy
            const repeated: Config = { ...one,
                machines: [one.machines[0], { ...one.machines[0], id: 2 }],
                inserters: [...one.inserters, ...one.inserters.map(inserter => ({ ...inserter, id: (inserter.id ?? 0) + 4,
                    source: inserter.source.type === 'machine' ? { ...inserter.source, id: 2 } : inserter.source,
                    sink: inserter.sink.type === 'machine' ? { ...inserter.sink, id: 2 } : inserter.sink }))] };
            const form = configToFormData(repeated);
            const named = formDataToConfig(form);
            if (fractional) named.setpoint.items_per_second = { denominator: 7, numerator: 16 };
            const canonical = { ...named, setpoint: { ...named.setpoint,
                items_per_second: fractional ? { numerator: 16, denominator: 7 } : named.setpoint.items_per_second } };
            const response = await validate(33, named);
            expect(response).toMatchObject({ type: 'validated', recovery: { kind: 'repeated-units', sourceConfigKey: JSON.stringify(canonical), detectedCopies: 2 } });
            const conversion = await ask({ kind: 'repeated-unit-conversion', config: named });
            expect(conversion).toMatchObject({ kind: 'available' });
            if (conversion.kind === 'available') {
                expect(conversion.plan.sourceConfigKey).toBe(JSON.stringify(canonical));
                form.setpoint.items_per_second = named.setpoint.items_per_second;
                const applied = applyRepeatedUnitConversion(form, conversion.plan);
                expect(applied?.setpoint).toMatchObject({ item: fixtureItem("jelly"), items_per_second: canonical.setpoint.items_per_second, copies: 2 });
                expect(conversion.plan.candidate.setpoint).toMatchObject({ item: fixtureItem("jelly"), items_per_second: canonical.setpoint.items_per_second });
            }
        }
    });

    it('keeps a known item in queries, saved forms and imported files', async () => {
        const named = jellynut('jelly');
        expect(await ask({ kind: 'target-rate-max', config: named })).toMatchObject({ cut: 'C3 jelly', per_copy: { numerator: 15, denominator: 2 } });
        expect((await openFile({ format: 2, ...named })).setpoint.item).toEqual(fixtureItem("jelly"));
        const saved = await openSaved({ format: 2, ...named });
        expect(saved.problem).toBeNull();
        expect((saved.form as Config).setpoint.item).toEqual(fixtureItem("jelly"));
    });

    it('keeps an unknown item for editing and refuses it by its name in Check and Generate', async () => {
        for (const item of [fixtureItem('foobar'), fixtureItem('belt:03'), fixtureItem('Belt:3'), fixtureItem('foobar', 'uncommon'), fixtureItem('fluorine-vent')]) {
            const unknown = { format: 2, ...jellynut('jelly'), setpoint: { item, items_per_second: 1, copies: 1 } };
            const saved = await openSaved(unknown);
            expect(saved.problem).toBeNull();
            expect((saved.form as Config).setpoint.item).toEqual(item);
            expect((await openFile(unknown)).setpoint.item).toEqual(item);
            expect(await validate(34, unknown)).toMatchObject({
                type: 'validation-failed', diagnostics: [{ kind: 'field', path: ['setpoint', 'item'], reason: { code: 'not-an-item-or-fluid', name: item.name } }],
            });
            expect(await send({ type: 'plan', runId: 35, config: unknown as unknown as Config, streamLogs: false }))
                .toMatchObject({ type: 'error', message: expect.stringContaining(`"${item.name === 'fluorine-vent' ? 'Fluorine vent' : item.name}"`) });
        }
        for (const item of [fixtureItem('jelly', 'uncommon'), fixtureItem('molten-iron')]) {
            const known = { format: 2, ...jellynut('jelly'), setpoint: { item, items_per_second: 1, copies: 1 } };
            expect(((await openSaved(known)).form as Config).setpoint.item).toEqual(item);
            expect((await openFile(known)).setpoint.item).toEqual(item);
        }
    });

    it('restores a saved fluid counted as destroyed with an empty Item field, as switching Counts does', async () => {
        const destroyed = { format: 2, ...jellynut('jelly'), setpoint: { item: fixtureItem('molten-iron'), items_per_second: 1, copies: 1, counts: 'destroyed' } };
        const saved = await openSaved(destroyed);
        expect(saved.problem).toBeNull();
        expect((saved.form as Config).setpoint).toMatchObject({ item: null, counts: 'destroyed' });
        expect((await openFile(destroyed)).setpoint).toMatchObject({ item: null, counts: 'destroyed' });
    });

    const seed_reason = { code: 'not-counted-yet', item: fixtureItem('jellynut-seed'), choice: fixtureItem('jelly') };
    const technical = 'not-counted-yet: Item "Jellynut seed" (normal quality) choice=Item "Jelly" (normal quality)';

    it('Check refuses an output the engine does not count yet, with the code in the field diagnostic and the technical string as the message', async () => {
        const response = await refusalOf(41, jellynut('jellynut-seed'));
        expect(response.message).toContain(technical);
        expect(response.diagnostics).toEqual([{ kind: 'field', path: ['setpoint', 'item'], message: technical, reason: seed_reason }]);
        expect(await validate(42, jellynut('jelly'))).toMatchObject({ type: 'validated' });
    });

    it('a run of a refused build answers an error with the technical string', async () => {
        const response = await send({ type: 'plan', runId: 7, config: jellynut('jellynut-seed'), streamLogs: false });
        expect(response).toMatchObject({ type: 'error', runId: 7, message: expect.stringContaining(technical) });
        expect(response).not.toHaveProperty('diagnostics');
    });

    it('Check refuses a fluid whose recipe has no countable output', async () => {
        const config: Config = { ...jellynut('sulfuric-acid'), belts: [], inserters: [],
            machines: [{ id: 1, recipe: { name: 'sulfuric-acid', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }] };
        const response = await refusalOf(43, config);
        expect(response.diagnostics).toEqual([{ kind: 'field', path: ['setpoint', 'item'], message: expect.stringContaining('unsupported-fluid-output:'),
            reason: { code: 'unsupported-fluid-output', recipe: 'sulfuric-acid', item: { name: 'sulfuric-acid', quality: 'normal' } } }]);
    });

    it('a saved form and an imported file that hold such a setpoint open as they are, for Check to refuse', async () => {
        const form = { format: 2, ...jellynut('jellynut-seed'), chests: [] };
        expect((await openSaved(form)).problem).toBeNull();
        expect((await openFile(form)).setpoint.item).toEqual(fixtureItem("jellynut-seed"));
    });

    it('carries, in the lookups, what each recipe offers as the setpoint output', async () => {
        const { recipeVariants, noQualityRecipes } = await ask({ kind: 'lookups' });
        expect(noQualityRecipes).toContain('advanced-oil-processing');
        expect(recipeVariants.get('jellynut-processing')?.get('normal')?.output).toEqual({ kind: 'output', item: { name: "jelly", quality: "normal" }, choices: [{ name: "jellynut-seed", quality: "normal" }, { name: "jelly", quality: "normal" }] });
        expect(recipeVariants.get('iron-bacteria')?.get('normal')?.output).toEqual({ kind: 'output', item: { name: "spoilage", quality: "normal" }, choices: [{ name: "iron-bacteria", quality: "normal" }, { name: "spoilage", quality: "normal" }] });
        expect(recipeVariants.get('kovarex-enrichment-process')?.get('normal')?.output).toEqual({ kind: 'output', item: { name: "uranium-235", quality: "normal" }, choices: [] });
        expect(recipeVariants.get('sulfuric-acid')?.get('normal')?.output).toEqual({ kind: 'none' });
    });
});

if (part === 'main') it('keeps a pair on saved and file reads, then refuses both strict actions until Copies is corrected', async () => {
    const config: Config = JSON.parse(grenadeSample);
    config.setpoint = { ...config.setpoint, copies: 2, items_per_second: { denominator: 100000000000000, numerator: 1 } };
    const saved = await openSaved(config);
    expect(saved.problem).toBeNull();
    for (const opened of [saved.form as Config, await openFile(config)]) {
        expect(JSON.stringify(opened.setpoint.items_per_second)).toBe('{"numerator":1,"denominator":100000000000000}');
        expect(opened.setpoint.copies).toBe(2);
    }
    expect(await validate(320, config)).toMatchObject({ type: 'validation-failed', message: expect.stringMatching(/precision/i) });
    expect(await send({ type: 'plan', runId: 321, config, streamLogs: false }))
        .toMatchObject({ type: 'error', message: expect.stringMatching(/precision/i) });
});

if (part === 'main') it('checks and plans the exact entered rate after a structured-clone handoff', async () => {
    const config = structuredClone({
        setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: { denominator: 7, numerator: 16 }, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, prototype: 'assembling-machine-3', productivity: 0, crafting_speed: 4 }],
        inserters: [
            { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 2 },
            { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, stack_size: 1 },
        ], belts: [],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 100 }] },
            { id: 2, type: 'buffer-chest', prototype: 'steel-chest', item_filter: fixtureItem("iron-gear-wheel"), storage_size: 4800 }],
        overrides: { terminal_swing_count: 1 },
    } satisfies Config);
    expect(await validate(323, config)).toMatchObject({ type: 'validated' });
    const { primary } = await primaryOf(config);
    expect(primary?.alternatives.length).toBeGreaterThan(0);
    const received = await openFile({ format: 2, ...config });
    expect(JSON.stringify(received.setpoint.items_per_second)).toBe('{"numerator":16,"denominator":7}');
});

if (part === 'main') describe('a pasted blueprint', () => {
    const data = JSON.parse(factorioData) as FactorioData;
    const iron = ironScaffold.trim();
    const no_research: ImportInputs['research'] = { profile: 'No research', template: 'no-research',
        bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} } };
    const pastedOf = (text: string, answers: ImportInputs['answers'] = {}) => ask({ kind: 'pasted-blueprint', text, inputs: { research: no_research, answers } });
    /** A blueprint string of the JSON, as the game writes it */
    const pack = (json: unknown) => encodeBlueprintFileBrowser(json as Parameters<typeof encodeBlueprintFileBrowser>[0]);
    const unpack = (text: string) => decodeBlueprintFileBrowser(text.trim()) as unknown as { blueprint: { entities: Record<string, unknown>[] } };
    type BuildLists = Pick<PastedEntities, 'machines' | 'drills' | 'inserters' | 'belts' | 'chests'>;
    const listsOf = ({ machines, drills, inserters, belts, chests }: BuildLists) => ({ machines, drills, inserters, belts, chests });
    const parsed = <T,>(schema: { parse: (row: unknown) => T }, rows: readonly unknown[]) => rows.map(row => schema.parse(row));
    function expectValidLists(build: BuildLists) {
        const schemas = [
            [MachineConfigurationSchema, build.machines], [MiningDrillConfigSchema, build.drills],
            [InserterConfigSchema, build.inserters], [BeltConfigSchema, build.belts], [ChestConfigSchema, build.chests],
        ] as const;
        for (const [schema, list] of schemas) for (const row of list) expect(schema.safeParse(row).success).toBe(true);
    }

    it('clears only the recorded bend arm from the paste refusals', async () => {
        const bend = (offset: number, belt: string) => {
            const tile = (id: number, name: string, x: number, y: number, direction = 0, fields = {}) => ({
                entity_number: id + offset, name, position: { x: x + offset + 0.5, y: y + 0.5 }, direction, ...fields,
            });
            return [
                tile(1, belt, 0, 0, 8), tile(2, belt, 1, 0, 12), tile(3, belt, 2, 0, 12),
                tile(4, belt, 0, 1, 8), tile(5, belt, 0, 2, 8),
                tile(6, 'stack-inserter', -1, 0, 4, { quality: 'legendary' }),
                tile(7, 'steel-chest', -2, 0),
                tile(8, 'infinity-chest', 2, 2, 0, {
                    infinity_settings: { filters: [{ index: 1, name: 'iron-plate', mode: 'at-least', count: 100 }] },
                }),
                tile(9, 'stack-inserter', 2, 1, 8, { quality: 'legendary' }),
                tile(10, 'steel-chest', 3, 0),
            ];
        };
        const text = pack({ blueprint: { item: 'blueprint', version: 562949954076673,
            entities: [...bend(0, 'turbo-transport-belt'), ...bend(20, 'express-transport-belt')],
        } });
        const pasted = await ask({ kind: 'pasted-blueprint', text,
            inputs: { research: JSON.parse(allResearchJson), answers: {} } });
        if (pasted.kind !== 'build') throw new Error('Expected the imported builds');
        const supported = pasted.entities.find(entity => entity.entity_number === 6)?.row;
        const refused = pasted.entities.find(entity => entity.entity_number === 26)?.row;
        expect(supported?.id).toEqual(expect.any(Number));
        expect(refused?.id).toEqual(expect.any(Number));
        const config = ConfigSchema.parse({
            setpoint: { item: fixtureItem("iron-plate"), items_per_second: 4, copies: 1 },
            ...listsOf(pasted), drills: undefined,
        });
        expect(await ask({ kind: 'paste-refusals', config })).toEqual([
            { kind: 'capture', inserter_ids: [refused?.id], text: expect.stringContaining('Pickup captured as unsupported (transport-belt: bend)') },
        ]);
        expect(pasted.notes.filter(note => note.code === 'pickup:bend').map(note => note.entity_number)).toEqual([26]);

        const reopened = readSavedConfig(serializeConfig(configToFormData(config)));
        const source = reopened?.inserters.find(arm => arm.id === supported?.id)?.source;
        expect(source).toMatchObject({ pickup_layout: 'bend-left-open-side', pickup_lane_lines: [1, 2], near_lane: 1 });
        if (!source) throw new Error('The saved bend source is missing');
        expect(withPickupType(source, 'side-straight').pickup_lane_lines).toBeUndefined();
        const stale = reopened?.inserters.find(arm => arm.id === refused?.id)?.source;
        if (!stale) throw new Error('The saved refused source is missing');
        expect(withPickupType(stale, 'side-straight')).toBe(stale);
    });

    it('first asks the drill\'s ore with short lists that each schema takes, then gives the import\'s own lists once it is answered', async () => {
        const first = await pastedOf(iron);
        if (first.kind !== 'build') throw new Error('no build');
        expect(first.questions.map(question => question.kind)).toEqual(['drill-ore']);
        expectValidLists(first);
        // a short list: what waits on the answer is not in it yet
        expect(first.drills).toEqual([]);
        expect(first.guidance).toEqual(Option.none);

        const answers = { [first.questions[0].key]: fixtureItem('iron-ore') };
        const second = await pastedOf(iron, answers);
        if (second.kind !== 'build') throw new Error('no build');
        expect(second.questions).toEqual([]);
        const direct = importBlueprint(iron, { research: no_research, answers }, data);
        if (direct.kind !== 'build') throw new Error('no build');
        // the import's lists as each schema reads them, with its defaults
        expect(listsOf(second)).toEqual({ machines: parsed(MachineConfigurationSchema, direct.machines), drills: parsed(MiningDrillConfigSchema, direct.drills),
            inserters: parsed(InserterConfigSchema, direct.inserters), belts: parsed(BeltConfigSchema, direct.belts), chests: parsed(ChestConfigSchema, direct.chests) });
        expect(second.drills.map(drill => drill.mined_item_name)).toEqual([{ name: "iron-ore", quality: "normal" }]);
        expect(second.suggested_target).toEqual(Option.fromNullable(direct.suggested_target));
        expect({ notes: second.notes, research: second.research, read: second.read, ignored: second.ignored, copy_offset: second.copy_offset, entities: second.entities, speeds: second.speeds })
            .toEqual({ notes: direct.notes, research: direct.research, read: direct.read, ignored: direct.ignored, copy_offset: direct.copy_offset, entities: direct.entities, speeds: direct.speeds });
        expect(second.guidance).toEqual(Option.none);
    });

    it('gives the blueprint to store of a cut, and fails for one that a saved build could not be read back with', async () => {
        const text = madeScaffold.trim();
        const cut = await ask({ kind: 'pasted-blueprint', text, inputs: { research: JSON.parse(allResearchJson), answers: {}, selection: [100] } });
        if (cut.kind !== 'build') throw new Error('no build');
        const numbersOf = (blueprint: string) => decodeBlueprintFileBrowser(blueprint).blueprint!.entities.map(entity => entity.entity_number);
        const stored = await ask({ kind: 'stored-blueprint', text, removed_entities: cut.removed_entities });
        expect(cut.removed_entities.length).toBeGreaterThan(0);
        expect(numbersOf(stored)).toEqual(numbersOf(text).filter(number => !cut.removed_entities.includes(number)));

        const { blueprint } = decodeBlueprintFileBrowser(text);
        const huge = pack({ blueprint: { ...blueprint, description: ' '.repeat(4_000_000) } });
        expect(await queryWorker(91, { kind: 'stored-blueprint', text: huge, removed_entities: [] })).toMatchObject({ type: 'query-failed', message: expect.stringContaining('cannot be read back') });
    });

    it('carries the output lines of each view, each walked on its own entities: the cut\'s and the whole paste\'s', async () => {
        // two units of gears, each dropping onto a tile of belt and a curve that side-load onto its own output line into a voiding loader
        const unit = (dy: number, first: number, recipe = 'iron-gear-wheel', input = 'iron-plate') => [
            ...[0, 1, 2, 3, 4].map(k => ({ entity_number: first + k, name: 'turbo-transport-belt', position: { x: k + 0.5, y: dy + 0.5 }, direction: 4 })),
            { entity_number: first + 5, name: 'turbo-loader', position: { x: 6, y: dy + 0.5 }, direction: 4, type: 'input' },
            { entity_number: first + 6, name: 'infinity-chest', position: { x: 7.5, y: dy + 0.5 }, infinity_settings: { remove_unfiltered_items: true } },
            { entity_number: first + 7, name: 'turbo-transport-belt', position: { x: 2.5, y: dy + 1.5 }, direction: 0 },
            { entity_number: first + 8, name: 'stack-inserter', position: { x: 1.5, y: dy + 2.5 }, direction: 8 },
            { entity_number: first + 9, name: 'assembling-machine-3', position: { x: 1.5, y: dy + 4.5 }, recipe },
            { entity_number: first + 10, name: 'fast-inserter', position: { x: 1.5, y: dy + 6.5 }, direction: 8 },
            { entity_number: first + 11, name: 'infinity-chest', position: { x: 1.5, y: dy + 7.5 }, infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: input, count: 50, mode: 'exactly' }] } },
            { entity_number: first + 12, name: 'turbo-transport-belt', position: { x: 1.5, y: dy + 1.5 }, direction: 4 },
        ];
        const text = pack({ blueprint: { item: 'blueprint', entities: [...unit(0, 1), ...unit(10, 14)], version: 562949954076673 } });
        const research = { ...no_research, bonuses: { ...no_research.bonuses, belt_stack_size_bonus: 3 } };
        const whole = await ask({ kind: 'pasted-blueprint', text, inputs: { research, answers: {} } });
        const cut = await ask({ kind: 'pasted-blueprint', text, inputs: { research, answers: {}, selection: [10] } });
        if (whole.kind !== 'build' || cut.kind !== 'build') throw new Error('no build');
        const dropsOf = (lines: unknown) => (lines as { drops: { entity: number }[] }).drops.map(drop => drop.entity);
        expect([dropsOf(whole.output_lines), whole.output_lines_item]).toEqual([[9, 22], fixtureItem('iron-gear-wheel')]);
        expect([dropsOf(cut.output_lines), cut.output_lines_item]).toEqual([[9], fixtureItem('iron-gear-wheel')]);
        expect([dropsOf(cut.whole?.output_lines), cut.whole?.output_lines_item]).toEqual([[9, 22], fixtureItem('iron-gear-wheel')]);

        const mixed = pack({ blueprint: { item: 'blueprint', entities: [...unit(0, 1), ...unit(10, 14, 'copper-cable', 'copper-plate')], version: 562949954076673 } });
        const unpicked = await ask({ kind: 'pasted-blueprint', text: mixed, inputs: { research, answers: {} } });
        const copper = await ask({ kind: 'pasted-blueprint', text: mixed, inputs: { research, answers: {}, product: fixtureItem("copper-cable") } });
        expect(unpicked).toMatchObject({ products: [{ item: { name: "copper-cable", quality: "normal" }, units: [23] }, { item: { name: "iron-gear-wheel", quality: "normal" }, units: [10] }],
            selection: null, suggested_target: Option.none });
        expect(copper).toMatchObject({ selection: { product: { name: "copper-cable", quality: "normal" }, units: [23] }, output_lines_item: { name: "copper-cable", quality: "normal" },
            output_lines: { drops: [{ entity: 22 }] } });
    });

    it('passes through layout.route_pieces, layout.unpaired_output_entrances and omitRouteGeometry on whole and cut imports', async () => {
        const unit = (dy: number, first: number) => [
            { entity_number: first, name: 'turbo-transport-belt', position: { x: 0.5, y: dy + 0.5 }, direction: 4 },
            { entity_number: first + 1, name: 'turbo-transport-belt', position: { x: 1.5, y: dy + 0.5 }, direction: 4 },
            { entity_number: first + 2, name: 'turbo-transport-belt', position: { x: 2.5, y: dy + 0.5 }, direction: 4 },
            { entity_number: first + 3, name: 'turbo-underground-belt', position: { x: 3.5, y: dy + 0.5 }, direction: 4, type: 'input' },
            { entity_number: first + 4, name: 'turbo-transport-belt', position: { x: 1.5, y: dy + 1.5 }, direction: 0 },
            { entity_number: first + 5, name: 'stack-inserter', position: { x: 0.5, y: dy + 1.5 }, direction: 12 },
            { entity_number: first + 6, name: 'assembling-machine-3', position: { x: -1.5, y: dy + 1.5 }, recipe: 'iron-gear-wheel' },
            { entity_number: first + 7, name: 'fast-inserter', position: { x: -3.5, y: dy + 1.5 }, direction: 12 },
            { entity_number: first + 8, name: 'infinity-chest', position: { x: -4.5, y: dy + 1.5 },
                infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', count: 50, mode: 'exactly' }] } },
        ];
        const text = pack({ blueprint: { item: 'blueprint', entities: [...unit(0, 1), ...unit(10, 20)], version: 562949954076673 } });
        const research = { ...no_research, bonuses: { ...no_research.bonuses, belt_stack_size_bonus: 3 } };

        const whole = await ask({ kind: 'pasted-blueprint', text, inputs: { research, answers: {} } });
        const recheck = await ask({ kind: 'pasted-blueprint', text, inputs: { research, answers: { 'output-end:4': 'shut' }, omitRouteGeometry: true } });
        const cut = await ask({ kind: 'pasted-blueprint', text, inputs: { research, answers: {}, selection: [7] } });
        if (whole.kind !== 'build' || recheck.kind !== 'build' || cut.kind !== 'build') throw new Error('no build');

        expect(whole.layout.route_pieces?.map(piece => piece.entity_number)).toEqual([1, 2, 3, 4, 5, 20, 21, 22, 23, 24]);
        expect(whole.layout.unpaired_output_entrances).toEqual([4, 23]);

        expect(recheck.layout.route_pieces).toBeUndefined();
        expect(recheck.layout.unpaired_output_entrances).toEqual([4, 23]);

        expect(cut.layout.route_pieces).toBeUndefined();
        expect(cut.whole?.layout.route_pieces).toEqual(whole.layout.route_pieces);
        expect(cut.layout.unpaired_output_entrances).toEqual([4]);
        expect(cut.whole?.layout.unpaired_output_entrances).toEqual([4, 23]);
    });

    it('plans the output lines from the core module it was given: every drop of the iron plate lines eligible', async () => {
        // the engine module the worker loaded (a fresh one per test), whose planning reads the preflight the worker registered
        const engine = await import('clock-generator/browser');
        // the sample with its hand section left out
        const without = JSON.parse(ironSample);
        delete without.output_belt;
        const config = ConfigSchema.parse({ ...without, output_lines: JSON.parse(ironLines) });
        const eligibility = engine.outputLinesEligibilityOf(config);
        expect(eligibility?.map(row => row.eligible)).toEqual(['graph', 'graph']);
        expect(engine.plannedOutputLinesOf(config)?.evidence).toBe('preflight');
    });

    it('plans the output lines for a config file round-tripped through the form with undefined members', async () => {
        const engine = await import('clock-generator/browser');
        const without = JSON.parse(ironSample);
        delete without.output_belt;
        const file_config = await openFile({ ...without, output_lines: JSON.parse(ironLines) });
        const from_form = formDataToConfig(configToFormData(file_config));
        // Confirm the form path produces undefined object members that triggered the refusal.
        expect(Object.hasOwn(from_form.machines[0], 'energy_consumption_bonus')).toBe(true);
        expect(from_form.machines[0].energy_consumption_bonus).toBeUndefined();
        const through_json = engine.outputLinesEligibilityOf(JSON.parse(JSON.stringify(from_form)));
        expect(engine.outputLinesEligibilityOf(from_form)).toEqual(through_json);
        expect(through_json?.map(row => row.eligible)).toEqual(['graph', 'graph']);
        expect(engine.plannedOutputLinesOf(from_form)?.evidence).toBe('preflight');
    });

    it('gives the units, the parts, the selection and the whole paste of a selection, its lists checked as the cut\'s are', async () => {
        const research = JSON.parse(allResearchJson) as ImportInputs['research'];
        const answers = {};
        const whole = await ask({ kind: 'pasted-blueprint', text: madeScaffold.trim(), inputs: { research, answers } });
        const cut = await ask({ kind: 'pasted-blueprint', text: madeScaffold.trim(), inputs: { research, answers, selection: [100, 105, 110] } });
        if (whole.kind !== 'build' || cut.kind !== 'build') throw new Error('no build');
        expect(whole.parts.map(part => part.key)).toEqual([63, 100]);
        expect(whole.units.map(unit => unit.key)).toEqual([63, 68, 73, 78, 100, 105, 110]);
        expect(whole.selection).toBeNull();
        expect(whole.whole).toBeNull();
        expect(cut.selection?.units).toEqual([100, 105, 110]);
        expect(cut.selection?.parts).toEqual([100]);
        expect(cut.units).toEqual(whole.units);
        expect(cut.machines.length).toBe(3);
        // the whole paste's lists are the whole's, and each row is read by its schema
        expect(cut.whole?.machines.length).toBe(whole.machines.length);
        expect(cut.whole?.layout).toEqual(whole.layout);
        expect(cut.whole?.entities).toEqual(whole.entities);
        expectValidLists(cut.whole!);
        expect(cut.whole!.inserters).toEqual(whole.inserters);
        // the whole's lists as each schema reads them, with its defaults, as the cut's are
        const direct = importBlueprint(madeScaffold.trim(), { research, answers, selection: [100, 105, 110] }, data);
        if (direct.kind !== 'build' || direct.whole === null) throw new Error('no cut');
        expect(cut.whole!.machines).toEqual(parsed(MachineConfigurationSchema, direct.whole.machines));
        expect(cut.whole!.inserters).toEqual(parsed(InserterConfigSchema, direct.whole.inserters));
        expect(cut.whole!.belts).toEqual(parsed(BeltConfigSchema, direct.whole.belts));
    });

    it('reports a pasted book and malformed input as problems', async () => {
        const cases = [
            ['book', pack({ blueprint_book: { blueprints: [{ index: 0, blueprint: { item: 'blueprint', entities: [] } }], item: 'blueprint-book', version: 562949954076673 } })],
            ['not-a-blueprint', '0notablueprint'],
        ] as const;
        for (const [problem, text] of cases) {
            expect(await pastedOf(text)).toEqual({ kind: 'problem', problem });
        }
    });

    it('goes on past a chest whose limit leaves it no slot: the chest and the inserters at it are left out, each with a note', async () => {
        const json = unpack(chestChainScaffold);
        const chest = json.blueprint.entities.find(entity => typeof entity.name === 'string' && /-chest$/.test(entity.name) && entity.name !== 'infinity-chest')!;
        chest.bar = 0;
        const pasted = await pastedOf(pack(json));
        if (pasted.kind !== 'build') throw new Error('no build');
        expect(pasted.notes).toContainEqual(expect.objectContaining({ code: 'chest:no-slots', entity_number: chest.entity_number }));
        expect(pasted.chests.map(row => row.position)).not.toContainEqual(chest.position);
    });

    it('imports the iron build with All research: drills at base plus 30000, lists each schema takes, and a build the worker\'s check takes', async () => {
        const all = templateOf('all-finite-research')!;
        const research: ImportInputs['research'] = { profile: all.name, template: all.id, bonuses: all.bonuses };
        const answers = { 'drill-ore:1': fixtureItem("iron-ore") };
        const none = await pastedOf(iron, answers);
        const pasted = await ask({ kind: 'pasted-blueprint', text: iron, inputs: { research, answers } });
        if (none.kind !== 'build' || pasted.kind !== 'build') throw new Error('no build');
        expect(pasted.drills.length).toBeGreaterThan(0);
        pasted.drills.forEach((drill, index) => expect(drill.productivity).toBeCloseTo(none.drills[index].productivity + 30000, 6));
        expectValidLists(pasted);
        const config = { setpoint: { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 }, machines: pasted.machines, drills: { configs: pasted.drills },
            inserters: pasted.inserters, belts: pasted.belts, chests: pasted.chests } as unknown as Config;
        expect(await validate(330, config)).toMatchObject({ type: 'validated' });
    });

    it('puts another profile on a build from its block, and finds the values changed by hand', async () => {
        const answers = { 'drill-ore:1': fixtureItem("iron-ore") };
        const direct = importBlueprint(iron, { research: no_research, answers }, data);
        if (direct.kind !== 'build') throw new Error('no build');
        const build = { machines: direct.machines, drills: { configs: direct.drills }, inserters: direct.inserters, belts: direct.belts, chests: direct.chests };
        const choice = { profile: 'Mine', template: null, bonuses: { ...no_research.bonuses, mining_drill_productivity_bonus: 100, belt_stack_size_bonus: 3 } };
        const applied = await ask({ kind: 'apply-research', build, base: direct.research.base, choice });
        expect(applied).toEqual(applyResearch(build, direct.research.base, choice, data));
        expect(applied.build.drills!.configs.map(drill => drill.productivity)).toEqual(direct.drills.map(drill => drill.productivity + 100));
        const edited = { ...applied.build, research: applied.block, machines: applied.build.machines.map((machine, i) => i === 0 ? { ...machine, productivity: machine.productivity + 7 } : machine) };
        const differences = await ask({ kind: 'research-differences', build: edited });
        expect(differences).toEqual(researchDifferences(edited, data));
        expect(differences.recorded && differences.edited.map(edit => edit.kind)).toEqual(['machine']);
        expect(await ask({ kind: 'research-differences', build })).toEqual({ recorded: false });
    });
});

if (part === 'main') describe("the format key at the site's doors", () => {
    const build = { ...gearAssembler(), inserters: [], belts: [], chests: [] };
    const queryFailure = async (request_id: number, query: EngineQuery, label?: string) => {
        const response = await queryWorker(request_id, query);
        expect(response.type, label).toBe('query-failed');
        return (response as { message: string }).message;
    };
    const failed = async (query: EngineQuery) => refusedConfigOf(new Error(await queryFailure(91, query)));

    it('opens a build file of this format, and refuses one without the key, a draft or a newer format before any check', async () => {
        expect((await openFile({ format: 2, ...build })).setpoint.item).toEqual(fixtureItem("iron-gear-wheel"));
        expect(await failed({ kind: 'config-file', config: build })).toBe('old');
        expect(await failed({ kind: 'config-file', config: { format: 3, ...build } })).toBe('draft');
        for (const format of [4, '3.1']) expect(await failed({ kind: 'config-file', config: { format, ...build } }), String(format)).toBe('newer');
        // an old file the schema would refuse anyway is still refused for its format
        expect(await failed({ kind: 'config-file', config: { target_output: { recipe: 'iron-gear-wheel' } } })).toBe('old');
        expect(REFUSED_CONFIG_ERRORS.old).not.toBe(REFUSED_CONFIG_ERRORS.newer);
    });

    it('refuses a build file of this format that states a belt setting of the overrides, and says to state the end of each lane', async () => {
        for (const overrides of [{ backed_up_belts: true }, { backed_up_belts: false }, { non_moving_belts: true }]) {
            const key = Object.keys(overrides)[0];
            const message = await queryFailure(92, { kind: 'config-file', config: { format: 2, ...build, overrides } }, key);
            expect(message, key).toContain(`\`overrides.${key}\` is not read. State the end of each lane instead`);
        }
    });

    const retired_overrides = [
        [{ lcm: 3 }, 'LCM Override'],
        [{ ignored_lcm_ingredients: [fixtureItem('coal')] }, 'Exclude from LCM'],
        [{ ignored_lcm_ingredients: [] }, 'Exclude from LCM'],
    ] as const;
    const retiredMessage = (name: string) => `This build uses the ${name} setting, which this version removed. Remove it from the file to load the build.`;

    it('refuses a build file of this format that states a retired period setting, in one sentence naming the setting', async () => {
        for (const [overrides, name] of retired_overrides) {
            const message = await queryFailure(93, { kind: 'config-file', config: { format: 2, ...build, overrides } }, name);
            expect(message, name).toBe(retiredMessage(name));
        }
    });

    it('refuses Check and Generate of a build that carries a retired period setting: no hidden field reaches the planner', async () => {
        for (const [overrides, name] of retired_overrides.slice(0, 2)) {
            const config = { ...build, overrides } as unknown as Config;
            const checked = await validate(94, config);
            expect(checked.type, name).not.toBe('validated');
            expect(JSON.stringify(checked), name).toContain(retiredMessage(name));
            const planned = await send({ type: 'plan', runId: 95, config, streamLogs: false });
            expect(planned.type, name).toBe('error');
            expect((planned as { message: string }).message, name).toContain(retiredMessage(name));
        }
    });

    it('answers a saved build of this format that states a retired period setting with the setting\'s message', async () => {
        for (const [overrides, name] of retired_overrides.slice(0, 2)) {
            const answer = await openSaved({ format: 2, ...build, overrides });
            // the site refuses it before it asks (savedFormatProblem); the worker refuses it too
            expect(answer.problem, name).toContain(retiredMessage(name));
        }
    });

    it('loads a saved build of this format, and refuses one without the key, a draft or a newer format', async () => {
        expect(await openSaved({ format: 2, ...build })).toMatchObject({ problem: null });
        expect(await openSaved(build)).toMatchObject({ refused: 'old', form: build });
        expect(await openSaved({ format: 3, ...build })).toMatchObject({ refused: 'draft' });
        for (const format of [4, '3.1']) expect(await openSaved({ format, ...build }), String(format)).toMatchObject({ refused: 'newer' });
    });

    it('names the allowed values of a wrong type in a file, as the file has to state them', async () => {
        const inserter = { source: { type: 'machine', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 1 };
        for (const [more, path, allowed] of [
            [{ chests: [{ id: 1, type: 'wooden-chest' }] }, 'chests[0].type', 'buffer-chest, infinity-chest, car, tank, cargo-wagon, rocket-silo'],
            [{ inserters: [{ ...inserter, source: { type: 'lab', id: 1 } }] }, 'inserters[0].source.type', 'belt, machine, chest'],
            [{ inserters: [{ ...inserter, sink: { type: 'lab', id: 1 } }] }, 'inserters[0].sink.type', 'belt, machine, chest'],
            [{ inserters: [{ ...inserter, overrides: { enable_control: { mode: 'NEVER' } } }] },
                'inserters[0].overrides.enable_control.mode', 'AUTO, ALWAYS, CLOCKED, CONDITIONAL'],
        ] as const) {
            expect(await queryFailure(92, { kind: 'config-file', config: { format: 2, ...build, ...more } }))
                .toBe(`Configuration check failed at '${path}': Expected one of: ${allowed}`);
        }
    });

    it('fills in normal quality when saved item references omit it', async () => {
        const saved = { ...build, format: 2, setpoint: { ...build.setpoint, item: { name: 'iron-gear-wheel' } } };
        const opened = await openSaved(saved);
        expect(opened).toMatchObject({ problem: null, form: { setpoint: { item: fixtureItem("iron-gear-wheel") } } });
    });

    it('opens what the save, the file export and the share link write: their round trips', async () => {
        const form = createDefaultConfig();
        form.setpoint = { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1 };
        form.machines[0].recipe = fixtureItem('iron-gear-wheel', 'uncommon');
        const reloaded = readSavedBuild(serializeConfig(form));
        expect(await openSaved(reloaded)).toMatchObject({
            problem: null, form: { machines: [expect.objectContaining({ recipe: form.machines[0].recipe })] },
        });
        const exported = JSON.stringify({ format: 2, ...formDataToConfig(form) }, null, 2);
        expect((await openFile(readConfigFile(exported))).setpoint.item).toEqual(fixtureItem("iron-gear-wheel"));
        const link = await encodeShareLink({ name: 'Gears', config: formDataToConfig(form) }, 'https://example.test/');
        const decoded = await decodeShareLink(readShareHash(link.slice(link.indexOf('#'))) as { version: string; data: string });
        expect(decoded.kind).toBe('build');
        const shared = (decoded as { config: unknown }).config;
        expect(Object.keys(shared as object)[0]).toBe('format');
        expect((await openFile(readConfigFile(JSON.stringify(shared)))).setpoint.item).toEqual(fixtureItem("iron-gear-wheel"));
    });

    it('opens and saves a build with a Conditional rule unchanged, and refuses it in Check and Generate', async () => {
        const enable_control = { mode: 'CONDITIONAL' as const, rule_set: { operator: 'AND' as const, rules: [
            { left: { type: 'CONSTANT' as const, value: 1 }, operator: '>' as const, right: { type: 'CONSTANT' as const, value: 0 } }] } };
        const form = automationForm();
        form.inserters[1].overrides = { enable_control };
        const saved = await openSaved(readSavedBuild(serializeConfig(form)));
        expect(saved).toMatchObject({ problem: null });
        const reopened = formDataToConfig(saved.form as ConfigFormData);
        expect(reopened.inserters[1].overrides?.enable_control).toEqual(enable_control);
        const file = await openFile(readConfigFile(JSON.stringify({ format: 2, ...reopened })));
        expect(file.inserters[1].overrides?.enable_control).toEqual(enable_control);
        const config = formDataToConfig(configToFormData(file));
        expect(config.inserters[1].overrides?.enable_control).toEqual(enable_control);
        // an inserter without an id is named by its place
        const unnumbered = { ...config, inserters: config.inserters.map(inserter => ({ ...inserter, id: undefined })) };
        const message = 'Choose another mode for inserter 2: it uses a Conditional rule. The clock generator cannot clock that yet.';
        for (const build of [config, unnumbered]) {
            expect.soft(await validate(96, build)).toMatchObject({ type: 'validation-failed', message });
            expect.soft(await send({ type: 'plan', runId: 97, config: build, streamLogs: false })).toMatchObject({ type: 'error', message });
        }
    });
});

const automationForm = () => configToFormData(JSON.parse(automationSample) as Config);
/** The form with lane `lane` of belt 1 edited by the form's own update */
const withLane = (form: ConfigFormData, lane: 0 | 1, edit: (it: ConfigFormData['belts'][number]['lanes'][number]) => ConfigFormData['belts'][number]['lanes'][number]): ConfigFormData => {
    const lanes = [...form.belts[0].lanes] as ConfigFormData['belts'][number]['lanes'];
    lanes[lane] = edit(lanes[lane]!);
    return { ...form, belts: [{ ...form.belts[0], lanes }, ...form.belts.slice(1)] };
};

if (part === 'main') describe('the lane roles query', () => {
    it('gives each lane the engine\'s role', async () => {
        expect(await queryWorker(7, { kind: 'lane-roles', config: formDataToConfig(automationForm()) })).toMatchObject({ type: 'answer', answer: [
            { belt_id: 1, lane: 1, role: 'input' }, { belt_id: 1, lane: 2, role: 'input' }, { belt_id: 2, lane: 1, role: 'output' },
            { belt_id: 2, lane: 2, role: 'output' }] });
    });

    it('tells the lane of a by-product, as the setpoint makes it one', async () => {
        const byProductsOf = async (setpoint: string) => {
            const response = await queryWorker(7, { kind: 'lane-roles', config: formDataToConfig(byProductForm(fixtureItem(setpoint))) });
            if (response.type !== 'answer') throw new Error(JSON.stringify(response));
            return (response.answer as LaneRoleOfLane[]).filter(lane => lane.by_product).map(lane => [lane.belt_id, lane.lane]);
        };
        expect(await byProductsOf('jelly')).toEqual([[4, 1]]);
        expect(await byProductsOf('jellynut-seed')).toEqual([]);
    });

    it('tells the lanes of a belt whose drop spacing reads their sharing, as the note on it changes with them', async () => {
        const answersOf = async (config: Config) => {
            const roles = await queryWorker(7, { kind: 'lane-roles', config });
            const coverage = await queryWorker(8, { kind: 'inserter-coverage', config });
            if (roles.type !== 'answer' || coverage.type !== 'answer') throw new Error(JSON.stringify([roles, coverage]));
            return { read: (roles.answer as LaneRoleOfLane[]).map(lane => lane.drop_spacing), note: (coverage.answer as LiveCoverage).dropRoom };
        };
        const unstated = await answersOf(suppliedBeltConfig());
        expect(unstated.note).toContain('the hands of the 2 copies fit between each other on the iron plate belt (belt 1)');
        expect(unstated.read).toEqual([true, true]);
        expect(await answersOf(suppliedBeltConfig({ empty_sharing: 'per_copy' }))).toEqual({ read: [true, true], note: null });
        // no straight drop, and copies that stand across the belt: the sharing of the empty lane changes nothing
        for (const fields of [{ supplied: false }, { copy_offset: { x: 0, y: 9 } }]) {
            const answers = await answersOf(suppliedBeltConfig(fields));
            expect(answers).toEqual({ read: [undefined, undefined], note: null });
            expect(await answersOf(suppliedBeltConfig({ ...fields, empty_sharing: 'per_copy' }))).toEqual(answers);
        }
    });

    it('fails, so that the page shows no role, where a machine has no recipe yet', async () => {
        const form = automationForm();
        form.machines.push({ ...form.machines[0], id: 9, _uuid: 'm9', recipe: null });
        expect(await queryWorker(7, { kind: 'lane-roles', config: formDataToConfig(form) })).toMatchObject({ type: 'query-failed' });
    });
});

if (part === 'main') describe('a draft with a negative productivity on one of its machines', () => {
    // machines 1, 2, 4 and 5 make grenades at 8.8 a second each, and machine 3 makes their iron plates; machine 4 is at -10 %
    const draft = () => {
        const config = JSON.parse(grenadeSample) as Config;
        config.machines.find(machine => machine.id === 4)!.productivity = -10;
        return config;
    };

    it('keeps the roles of the lanes', async () => {
        expect(await ask({ kind: 'lane-roles', config: draft() }))
            .toMatchObject([{ belt_id: 1, lane: 1, role: 'output' }, { belt_id: 1, lane: 2, role: 'output' }]);
    });

    it('keeps the rates of every machine at the setpoint', async () => {
        const rates = await ask({ kind: 'machine-target-rates', config: draft() });
        // 240 a second for 7 copies is 34.29 of the 34.32 that the machines of one copy make
        expect(rates.map(rate => [rate.machine_id, Number(rate.crafting_share.toFixed(3))])).toEqual([[1, 0.999], [2, 0.999], [3, 0.783], [4, 0.999], [5, 0.999]]);
    });

    it('counts that machine in the most of the setpoint', async () => {
        expect((await ask({ kind: 'target-rate-max', config: draft() }))?.per_copy_per_second).toBeCloseTo(3 * 8.8 + 0.9 * 8.8, 1);
    });
});

if (part === 'main') describe('the engine\'s refusals reach the user at Check', () => {
    // the engine names the lane by its number and its belt's (errors.ts describeLanes); its texts are not this page's to change
    it('refuses a supply rate under what the copies take from a shared lane, with the engine\'s message', async () => {
        const config = formDataToConfig(withLane(automationForm(), 0, lane => laneFieldUpdate(lane, 'supply_rate', 5)));
        expect((await refusalOf(8, config)).message).toBe('The 9 copies share lane 1 of belt 1. Together they take 9 × 13.33 = 120 a second from it. Its supply rate is 5 a second. '
            + 'Set the lane to per copy if the copies do not share it. If they share it, use a smaller number of copies.');
    });

    it('refuses a flow direction across the copy spacing on a shared lane, with the engine\'s message', async () => {
        const form = automationForm();
        const config = formDataToConfig({ ...form, belts: [{ ...form.belts[0], flow_direction: 0 }, ...form.belts.slice(1)] });
        expect((await refusalOf(8, config)).message).toMatch(/^Belt 1 states flow_direction 0 \(north\), and the copies share both lanes of belt 1\. That is across the copy spacing/);
    });
});

if (part === 'main') describe('the supply length of a lane, which has no field on the page', () => {
    const start = () => configToFormData(sampleConfig(automationSample));
    const supplies = (config: Pick<Config, 'belts'>) => config.belts.map(belt => belt.lanes.map(lane => lane.supply_tiles));
    /** All that Check answers to a form, as text */
    const checked = async (form: ConfigFormData) => JSON.stringify(await validate(94, formDataToConfig(form)));

    it('is not copied with a belt, nor are the underground entrances, so Check asks nothing about them', async () => {
        const before = start();
        const after = duplicateEntity(before, 'belts', 0);
        expect(await checked(after)).not.toContain('supply_tiles');
        const { belts } = formDataToConfig(after);
        expect(belts[0]).toEqual(sampleConfig(automationSample).belts[0]);
        for (const lane of belts[2].lanes) {
            expect(lane).not.toHaveProperty('supply_tiles');
            expect(lane).not.toHaveProperty('underground_entrances');
        }
        expect(belts[2].lanes.map(lane => lane.ingredient)).toEqual(belts[0].lanes.map(lane => lane.ingredient));
    });

    it('is left out for Check while no inserter takes from the lane, and counts again when one does', async () => {
        const before = addBelt(start());
        const to = (form: ConfigFormData, id: number) => updateInserter(form, 0, { source: { type: 'belt', id } });
        const moved = to(before, 3);
        const copper_only = updateInserter(before, 0, { filters: [fixtureItem('copper-plate')] });
        for (const [form, left] of [[removeInserter(before, 0), [undefined, undefined]], [moved, [undefined, undefined]], [copper_only, [undefined, 11]]] as const) {
            expect(await checked(form)).not.toContain('supply_tiles');
            expect(supplies(formDataToConfig(form))[0]).toEqual(left);
            expect(await openFile({ format: 2, ...formDataToConfig(form) })).toBeDefined();
        }
        expect(supplies(formDataToConfig(to(moved, 1)))[0]).toEqual([11, 11]);
        // the build saved in the meantime opens again with the value
        const reopened = await openSaved(readSavedBuild(serializeConfig(moved)));
        expect(reopened.problem).toBeNull();
        expect(supplies(formDataToConfig(to(reopened.form as ConfigFormData, 1)))[0]).toEqual([11, 11]);
    });

    it('is refused in an imported file with no inserter that takes from the lane', async () => {
        const file = JSON.parse(automationSample);
        file.inserters.shift();
        expect(await queryWorker(95, { kind: 'config-file', config: file })).toMatchObject({ type: 'query-failed', message: expect.stringContaining('Remove supply_tiles.') });
    });
});
