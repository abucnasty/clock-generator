import utilityFoundrySample from 'clock-generator/resources/config-samples/science/utility/utility-480-lds-foundry-chain.json?raw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { generate } from '../test/coreGeneration';
import { core_assets as core } from '../test/coreWasm';
import type { WorkerRequest, WorkerResponse } from './types';

afterEach(() => { vi.unstubAllGlobals(); });

describe('generation through the WebAssembly simulator', () => {
    it('sends checked grouped windows from a refused task to the composition worker in order', async () => {
        const requests: Extract<WorkerRequest, { type: 'task' }>[] = [];
        const { results } = await generate(JSON.parse(utilityFoundrySample) as Config, core, 1, undefined, request => requests.push(request));
        const step = (results[0] as WorkerResponse[]).find(response => response.type === 'task-completed' && response.taskId === 'swings-1');
        const staged = { name: 'staged', window_cycle_ticks: 56, windows: expect.objectContaining({ 'inserter:11': [{ start: 6, end: 18 }] }) };
        const compact = { name: 'compact', window_cycle_ticks: 56, windows: expect.objectContaining({ 'inserter:11': [{ start: 32, end: 44 }] }) };
        expect(step).toMatchObject({ type: 'task-completed', run: null,
            notMade: expect.arrayContaining([expect.objectContaining({ id: 'swings-1', reason: expect.stringContaining('planning period 0 (1344 ticks)') })]),
            compositionParts: [staged, compact, { name: 'compact with the surplus guard', window_cycle_ticks: 56 }],
        });
        const request = requests.find(it => it.coordinatedSources !== undefined);
        const ways = request?.coordinatedSources?.parts.filter(part => part.window_cycle_ticks === 56 && part.alternative_id === undefined) ?? [];
        expect(ways).toEqual(expect.arrayContaining([expect.objectContaining(staged), expect.objectContaining(compact)]));
        expect(ways.findIndex(part => part.name === 'staged')).toBeLessThan(ways.findIndex(part => part.name === 'compact'));
        expect(ways.every(part => !part.name.endsWith(', per hand'))).toBe(true);
        expect(results[0].at(-1)).toMatchObject({ selected: 'coordinated_sources' });
    }, 600_000);
});
