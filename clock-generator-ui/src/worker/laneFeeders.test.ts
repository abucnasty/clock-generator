import automationSample from 'clock-generator/resources/config-samples/science/automation/automation-240.json?raw';
import { afterEach, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { engineSeams } from 'clock-generator/testing';
import { generate, startWorker } from '@/test/coreGeneration';
import { core_assets } from '@/test/coreWasm';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import type { TaskRequest } from './types';

const { copies } = engineSeams();
// as the page sends it: four of its six inserters put items onto the belt from chests, and the clock has no window for them
const config = formDataToConfig(configToFormData(JSON.parse(automationSample) as Config));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('judges the clock of every request on the lanes that the build\'s own feeders fill', async () => {
    const judged: [string, string[]][] = [];
    let asked = '';
    const verdict = copies.verdictWithCopies;
    vi.spyOn(copies, 'verdictWithCopies').mockImplementation((...args) => {
        judged.push([asked, [...copies.buildFeeders()?.keys() ?? []].sort()]);
        return verdict(...args);
    });
    const send = await startWorker(core_assets);
    await generate(config, core_assets, 1, undefined, undefined, data => {
        asked = data.type === 'task' ? data.taskId : data.type;
        return send(data);
    });
    expect(judged.map(([request]) => request)).toEqual(expect.arrayContaining(['plan', 'fractional', 'per-branch']));
    expect(judged.filter(([, lanes]) => lanes.join() !== '1/1,1/2')).toEqual([]);
}, 120_000);

it.each([['region', 'runRegionLayerTask'], ['copies', 'runCopiesLayerTask']] as const)('gives the %s step the build with its feeders', async (step, run) => {
    const send = await startWorker(core_assets);
    const engine = await import('clock-generator/worker-engine');
    const made = vi.spyOn(engine, run).mockReturnValue(null);
    const request = { type: 'task', runId: 1, config, streamLogs: false, context: {}, taskId: `${step}-layer`,
        [`${step}Layer`]: { regions: {}, recommended: {} } } as unknown as TaskRequest;
    expect((await send(request)).find(it => it.type === 'task-completed')).toMatchObject({ run: null });
    expect(made.mock.calls[0][0].inserters).toHaveLength(config.inserters.length);
    await send({ type: 'core-end' });
});
