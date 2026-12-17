// The worker's entry of the verification preflight (CEB-1): a plan carries the preflight of the build as submitted, once a
// job: on the first plan, never on a plan of a later output-swing pass; and it is the preflight Node's entry gives
// (`preflightOf` of the submitted config, which the generation test of the engine pins to `generateClockAlternatives`), outside
// supply included (Automation 240, Electromagnetic 480). The engine module is wrapped by vi.mock only to count the calls.
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import automationSample from '../../../clock-generator/resources/config-samples/science/automation/automation-240.json?raw';
import electromagneticSample from '../../../clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-480.json?raw';
import utility480Sample from '../../../clock-generator/resources/config-samples/science/utility/utility-480-lds-foundry-chain.json?raw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from 'clock-generator/browser';
import { coreAssets } from '../test/coreWasm';
import type { PlannedResponse, WorkerRequest, WorkerResponse } from './types';

const calls = vi.hoisted(() => ({ count: 0 }));
vi.mock('clock-generator/browser', async importOriginal => {
    const actual = await importOriginal<typeof import('clock-generator/browser')>();
    return { ...actual, preflightOf: (...args: Parameters<typeof actual.preflightOf>) => { calls.count++; return actual.preflightOf(...args); } };
});

let posted: WorkerResponse[];
let send: (data: WorkerRequest) => Promise<WorkerResponse>;

beforeEach(async () => {
    vi.resetModules();
    posted = [];
    const port = { postMessage: (response: WorkerResponse) => posted.push(response), onmessage: null as ((event: { data: WorkerRequest }) => Promise<void>) | null };
    vi.stubGlobal('self', port);
    await import('./simulation.worker');
    send = async (data: WorkerRequest) => {
        const before = posted.length;
        await port.onmessage!({ data });
        if (posted.length === before) throw new Error(`No worker response for ${data.type}`);
        return posted.at(-1)!;
    };
    expect(await send({ type: 'initialize', factorioData, core: coreAssets })).toEqual({ type: 'initialized' });
    calls.count = 0;
});
afterEach(() => { vi.unstubAllGlobals(); });

const plannedOf = (from: number) => posted.slice(from).filter((response): response is PlannedResponse => response.type === 'planned');

describe('the worker entry', () => {
    it('calls the preflight once a job across the output-swing passes, and posts it on the first plan only', async () => {
        const config = engine.ConfigSchema.parse(JSON.parse(automationSample));
        const first = posted.length;
        expect((await send({ type: 'plan', runId: 7, config, streamLogs: false })).type).toBe('primary-completed');
        const second = posted.length;
        // the plan of a later output-swing pass (useSimulationWorker sends it with the wait set)
        expect((await send({ type: 'plan', runId: 7, config, streamLogs: false, outputSwingWait: 1 })).type).toBe('primary-completed');
        expect(calls.count).toBe(1);
        const [planned] = plannedOf(first), [again] = plannedOf(second);
        expect(planned.preflight).toBeDefined();
        expect(again).toBeDefined();
        expect('preflight' in again).toBe(false);
    }, 300_000);

    it.each([['Automation 240', automationSample], ['Electromagnetic 480', electromagneticSample]])(
        '%s (outside supply): the posted preflight is the one of the submitted config', async (_name, text) => {
            const config = engine.ConfigSchema.parse(JSON.parse(text));
            const first = posted.length;
            expect((await send({ type: 'plan', runId: 8, config, streamLogs: false })).type).toBe('primary-completed');
            const [planned] = plannedOf(first);
            const node = engine.preflightOf(engine.ConfigSchema.parse(JSON.parse(text)));
            expect(planned.preflight).toEqual(node);
            expect(node.status).not.toBe('unknown');
            if (!('lanes' in node)) throw new Error('no lanes');
            expect(node.outside_supply_ids.length).toBeGreaterThan(0);
        }, 300_000);

    // CEB-3: the solid-input conservation rows the worker posts are the bytes Node's preflight gives
    it.each([['Automation 240', automationSample], ['Electromagnetic 480', electromagneticSample]])(
        '%s (outside supply): the posted solid-input conservation rows are byte for byte Node\'s', async (_name, text) => {
            const config = engine.ConfigSchema.parse(JSON.parse(text));
            const first = posted.length;
            expect((await send({ type: 'plan', runId: 9, config, streamLogs: false })).type).toBe('primary-completed');
            const [planned] = plannedOf(first);
            const node = engine.preflightOf(engine.ConfigSchema.parse(JSON.parse(text)));
            expect(node.solid_input_conservation.status).toBe('computed');
            expect(JSON.stringify(planned.preflight?.solid_input_conservation)).toBe(JSON.stringify(node.solid_input_conservation));
            expect(JSON.stringify(planned.preflight?.solid_input_conservation))
                .toBe(JSON.stringify(engine.solidInputConservationOf(engine.ConfigSchema.parse(JSON.parse(text)))));
        }, 300_000);

    // CEB-5: the in-flight inventory bound rows the worker posts are the bytes Node's preflight gives
    it.each([['Automation 240', automationSample], ['Electromagnetic 480', electromagneticSample]])(
        '%s (outside supply): the posted in-flight inventory bound rows are byte for byte Node\'s', async (_name, text) => {
            const config = engine.ConfigSchema.parse(JSON.parse(text));
            const first = posted.length;
            expect((await send({ type: 'plan', runId: 10, config, streamLogs: false })).type).toBe('primary-completed');
            const [planned] = plannedOf(first);
            const node = engine.preflightOf(engine.ConfigSchema.parse(JSON.parse(text)));
            expect(node.in_flight_inventory_bound.status).toBe('computed');
            expect(JSON.stringify(planned.preflight?.in_flight_inventory_bound)).toBe(JSON.stringify(node.in_flight_inventory_bound));
            expect(JSON.stringify(planned.preflight?.in_flight_inventory_bound))
                .toBe(JSON.stringify(engine.inFlightInventoryBoundOf(engine.ConfigSchema.parse(JSON.parse(text)))));
            expect(JSON.stringify(planned.preflight?.solid_input_conservation)).toBe(JSON.stringify(node.solid_input_conservation));
        }, 300_000);

    // CEB-2: the terminal coverage rows the worker posts equal Node's preflight and terminalCoverageOf
    it.each([
        ['Utility 480 LDS', utility480Sample],
        ['Automation 240', automationSample],
        ['Electromagnetic 480', electromagneticSample],
    ])('%s: the posted terminal coverage rows match Node preflightOf and terminalCoverageOf', async (_name, text) => {
        const config = engine.ConfigSchema.parse(JSON.parse(text));
        const first = posted.length;
        expect((await send({ type: 'plan', runId: 11, config, streamLogs: false })).type).toBe('primary-completed');
        const [planned] = plannedOf(first);
        const node = engine.preflightOf(engine.ConfigSchema.parse(JSON.parse(text)));
        expect(node.terminal_coverage.status).toBe('computed');
        expect(planned.preflight?.terminal_coverage).toEqual(node.terminal_coverage);
        expect(planned.preflight?.terminal_coverage).toEqual(engine.terminalCoverageOf(engine.ConfigSchema.parse(JSON.parse(text))));
        expect(JSON.stringify(planned.preflight?.terminal_coverage)).toBe(JSON.stringify(node.terminal_coverage));
    }, 300_000);
});
