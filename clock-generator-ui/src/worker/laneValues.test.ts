// A supply rate or a stack size that no belt lane can have never reaches a run with copies, also where the page keeps it in
// a draft: Check and Generate refuse it in the engine's TypeScript. The command line's entry has the same test
// (clock-generator/tests/core/lane-values-before-the-core.test.ts).
import automationSample from 'clock-generator/resources/config-samples/science/automation/automation-240.json?raw';
import ironSample from 'clock-generator/resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.json?raw';
import ironLines from 'clock-generator/test-data/belt-join/converted-output-lines/iron-plate-80-car-chest.json?raw';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { startWorker } from '@/test/simulationWorker';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import type { ConfigFormData } from '@/utils/configForm/formData';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from './types';

/** Every request that left for the core, as text */
const core = vi.hoisted(() => ({ requests: [] as string[] }));
vi.mock('@/worker/coreSession', async original => {
    const real = await original<typeof import('./coreSession')>();
    return {
        ...real,
        openCoreJob: (...args: Parameters<typeof real.openCoreJob>) => {
            const job = real.openCoreJob(...args);
            return { ...job, run: (request: string) => { core.requests.push(request); return job.run(request); } };
        },
    };
});

let send: (data: WorkerRequest) => Promise<WorkerResponse>;
beforeEach(async () => { core.requests = []; send = await startWorker([]); });
afterEach(() => { vi.unstubAllGlobals(); });

type Build = { belts: { lanes: object[] }[]; output_belt?: unknown; output_lines?: unknown };
/** Nine copies that take from both lanes of a belt, which chests fill through two inserters a lane */
const fedLanes = (): Build => JSON.parse(automationSample);
const withOutputLines = (): Build => {
    const { output_belt: _output_belt, ...config } = JSON.parse(ironSample) as Build;
    void _output_belt;
    return { ...config, output_lines: JSON.parse(ironLines) };
};
function withLane(build: Build, lane: object): Build {
    Object.assign(build.belts[0].lanes[0], lane);
    return build;
}

async function ask<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = await send({ type: 'query', requestId: 1, query });
    if (response.type !== 'answer') throw new Error('message' in response ? response.message : response.type);
    return (response as unknown as { answer: EngineAnswers[K] }).answer;
}
// what a reload of the page gives: the form saved as JSON
const reloaded = (config: Config) => JSON.parse(JSON.stringify(config)) as Config;
const openFile = async (build: Build) => reloaded(formDataToConfig(configToFormData(await ask({ kind: 'config-file', config: build }))));
async function openSaved(build: Build) {
    const { problem, form } = await ask({ kind: 'saved-config', config: build });
    if (problem !== null) throw new Error(problem);
    return reloaded(formDataToConfig(form as ConfigFormData));
}
const check = (config: Config) => send({ type: 'validate', requestId: 2, config });
const generate = (config: Config) => send({ type: 'plan', runId: 3, config, streamLogs: false });

type CopiesRequest = { rows: { belt_id: number; lane: number; feeders?: unknown[] }[]; config: Config };
const runsWithCopies = () => core.requests.map(request => JSON.parse(request) as { copies?: string })
    .flatMap(({ copies }) => copies === undefined ? [] : [JSON.parse(copies) as CopiesRequest]);

const TOO_SMALL = (field: string) => `Configuration check failed at 'belts[0].lanes[0].${field}': Too small: expected number to be >0 (expected value > 0)`;
const NOT_READ = "Configuration check failed at 'belts[0]': Invalid input";
/** The lane, what Check and Generate say of it, and whether the page opens it as a draft */
const REFUSED: [string, object, string, 'draft' | 'refused'][] = [
    ['a rate of 0', { supply_rate: 0 }, TOO_SMALL('supply_rate'), 'draft'],
    ['a rate below 0', { supply_rate: -1 }, TOO_SMALL('supply_rate'), 'draft'],
    ['a rate that is text', { supply_rate: '5' }, NOT_READ, 'refused'],
    ['a rate that is null', { supply_rate: null }, NOT_READ, 'refused'],
    ['stacks of 0', { stack_size: 0 }, TOO_SMALL('stack_size'), 'draft'],
    ['stacks below 0', { stack_size: -1 }, TOO_SMALL('stack_size'), 'draft'],
    ['stacks of 2.5', { stack_size: 2.5 }, NOT_READ, 'refused'],
    // the schema takes any whole number, the engine the stacks of the game
    ['stacks of 5', { stack_size: 5 }, 'Invalid stack size: 5', 'draft'],
];
const LIVE = ['inserter-coverage', 'target-rate-max', 'machine-target-rates', 'output-transfers', 'lane-roles', 'region-orbits', 'repeated-unit-conversion'] as const;

it('asks the core for a run with the copies on lanes that inserters fill, where the rate is one', async () => {
    const config = await openFile(withLane(fedLanes(), { supply_rate: 120 }));
    expect(await generate(config)).toMatchObject({ type: 'primary-completed' });
    const [first] = runsWithCopies();
    expect(first.rows.map(row => [row.belt_id, row.lane, row.feeders?.length])).toEqual([[1, 1, 2], [1, 2, 2]]);
    expect(first.config.belts[0].lanes[0]).toMatchObject({ supply_rate: 120, stack_size: 4 });
}, 120_000);

for (const [name, made] of [['lanes that inserters fill', fedLanes], ['output lines', withOutputLines]] as const) {
    it.each(REFUSED)(`refuses %s on a build with ${name} before any run with copies`, async (_name, lane, text, opens) => {
        const build = withLane(made(), lane);
        // a draft that nothing parsed, and what the page opens
        const drafts = [build as unknown as Config];
        if (opens === 'draft') drafts.push(await openFile(build), await openSaved(build));
        else {
            await expect(openFile(build)).rejects.toThrow(text);
            await expect(openSaved(build)).rejects.toThrow();
        }
        for (const draft of drafts) {
            for (const kind of LIVE) await send({ type: 'query', requestId: 1, query: { kind, config: draft } });
            expect(await check(draft)).toMatchObject({ type: 'validation-failed', message: text });
            expect(await generate(draft)).toMatchObject({ type: 'error', message: text });
        }
        expect(runsWithCopies()).toEqual([]);
    });
}
