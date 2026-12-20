import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { expect, vi } from 'vitest';
import type { CheckedGroupedPart, Config } from 'clock-generator/browser';
import { combineClockAlternativeRuns, coordinatedSourcesInputOf, mergedWindowReplacementOf, regionSearchIsNeeded, confirmationIncumbent, nothingQualifies, searchesToRun, stableClockOnOffer, replaceAlternativeInRuns, taktWitnessTaskOf, tightenSelectedTaskOf } from 'clock-generator/light';
import { orderAlternativeTasks } from '../worker/alternativeQueue';
import type { CoreTaskCounts } from '../worker/coreTally';
import type { ClockAlternativeRunView, CoreAssets, PlannedResponse, WorkerRequest, WorkerResponse } from '../worker/types';

const signaturesOf = (run: ClockAlternativeRunView): string[] => [run.signature, ...(run.also ?? []).flatMap(signaturesOf)];
const listsOnlyStable = (run: ClockAlternativeRunView): boolean => run.alternatives.every(it => it.verdict === 'stable') && (run.also ?? []).every(listsOnlyStable);
const withStrategies = (run: ClockAlternativeRunView | null): Parameters<typeof coordinatedSourcesInputOf>[0][number] =>
    run === null ? null : {
        signature: run.signature,
        parts: run.parts,
        wider_composition: run.wider_composition,
        alternatives: run.alternatives.flatMap(({ id, strategy, ranking }) => strategy === undefined ? [] : [{ id, strategy, ranking }]),
        also: run.also?.map(withStrategies).filter(also => also !== null),
    };

/**
 * Every request text the worker's core is given, to `onRequest`: the module's instances are made through a stand-in of
 * `WebAssembly.Instance` that reads each request out of the module's memory as `run_job` is called (the text the loader
 * wrote at the address `input_alloc` gave). Undone by `vi.unstubAllGlobals()`.
 */
export function watchRequests(onRequest: (request: string, closeJob: () => boolean) => void): void {
    const real_instance = WebAssembly.Instance;
    const decoder = new TextDecoder();
    const watched = Object.create(WebAssembly) as typeof WebAssembly;
    watched.Instance = class {
        exports: WebAssembly.Exports;
        constructor(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
            const real = new real_instance(module, imports).exports as Record<string, unknown> & { memory: WebAssembly.Memory };
            const inputAlloc = real.input_alloc as (len: number) => number;
            const runJob = real.run_job as (handle: number) => number;
            let input = { at: 0, len: 0 };
            this.exports = { ...real,
                input_alloc: (len: number) => {
                    const at = inputAlloc(len);
                    input = { at: at >>> 0, len };
                    return at;
                },
                run_job: (handle: number) => {
                    onRequest(decoder.decode(new Uint8Array(real.memory.buffer, input.at, input.len)),
                        () => (real.close_job as (handle: number) => number)(handle) === 1);
                    return runJob(handle);
                } };
        }
    } as unknown as typeof WebAssembly.Instance;
    vi.stubGlobal('WebAssembly', watched);
}

/** Starts the worker through its own entry and copies messages as they would be copied between threads. */
async function startWorker(given?: CoreAssets, onRequest?: (request: string) => void) {
    vi.resetModules();
    const posted: WorkerResponse[] = [];
    const port = { postMessage: (response: WorkerResponse) => posted.push(structuredClone(response)), onmessage: null as ((event: { data: WorkerRequest }) => Promise<void>) | null };
    vi.stubGlobal('self', port);
    if (onRequest !== undefined) watchRequests(onRequest);
    await import('../worker/simulation.worker');
    const send = async (data: WorkerRequest) => {
        const from = posted.length;
        // the module goes by reference, as a postMessage of a WebAssembly.Module shares it
        await port.onmessage!({ data: data.type === 'initialize' ? { ...structuredClone({ ...data, core: undefined }), ...(data.core && { core: data.core }) } : structuredClone(data) });
        return posted.slice(from);
    };
    expect(await send({ type: 'initialize', factorioData, ...(given && { core: given }) })).toEqual([{ type: 'initialized' }]);
    return send;
}

/** Runs just the worker plan and returns the configuration's tasks and context. */
export async function planThroughWorker(config: Config, core: CoreAssets, onRequest?: (request: string) => void): Promise<PlannedResponse> {
    const send = await startWorker(core, onRequest);
    try {
        const responses = await send({ type: 'plan', runId: 1, config, streamLogs: false });
        const error = responses.find(response => response.type === 'error');
        if (error) throw new Error(error.message);
        const planned = responses.find(response => response.type === 'planned');
        if (planned === undefined) throw new Error('The worker did not return a plan');
        return planned;
    } finally {
        await send({ type: 'core-end' });
    }
}

/** Reads the core requests the worker makes during its plan, without sending any generation tasks. */
export async function planCoreRequests(config: Config, core: CoreAssets): Promise<string[]> {
    const requests: string[] = [];
    await planThroughWorker(config, core, request => requests.push(request));
    return requests;
}

/**
 * A generation of `config` through the worker's own entry, as the page runs it with one worker in its pool
 * (useSimulationWorker.ts): the plan, then each task in the order the page sends it, the searches that wait, the per-branch
 * clock and the region step. Gives the results the worker posted (the plan's and each task's, in order) and the core's
 * counts of each plan and task. The callbacks observe the core and worker requests respectively.
 */
export async function generate(config: Config, given?: CoreAssets, generations = 1, onRequest?: (request: string) => void,
    onTask?: (request: Extract<WorkerRequest, { type: 'task' }>) => void) {
    const send = await startWorker(given, onRequest);
    const results: unknown[][] = [];
    const counts: CoreTaskCounts[][] = [];
    const listed: string[][] = [];
    for (let run_id = 1; run_id <= generations; run_id++) {
        // the results without their generation's number, so that two generations can be compared
        const made: unknown[] = [];
        const counted: CoreTaskCounts[] = [];
        const take = (responses: WorkerResponse[]) => {
            for (const response of responses) {
                if (response.type === 'core-counts') counted.push(response.counts);
                else if (response.type === 'error') throw new Error(response.message);
                else if (response.type === 'primary-completed' || response.type === 'task-completed' || response.type === 'planned') {
                    const result: Record<string, unknown> = { ...response };
                    delete result.runId;
                    made.push(result);
                }
            }
        };
        const planning = await send({ type: 'plan', runId: run_id, config, streamLogs: false });
        take(planning);
        const planned = planning.find(it => it.type === 'planned') as PlannedResponse;
        const primary = planning.find(it => it.type === 'primary-completed');
        const tasks = planned.tasks;
        const smaller_time_study_slot = 1 + tasks.filter(task => !task.coordinated_sources && !task.region_layer).length;
        const runSlotOf = (task_id: string) => {
            const slot = 1 + tasks.findIndex(it => it.id === task_id);
            return slot >= smaller_time_study_slot ? slot + 1 : slot;
        };
        let runs: (ClockAlternativeRunView | null)[] = [primary?.type === 'primary-completed' ? primary.primary : null, ...tasks.map(() => null), null];
        const composition_parts: (CheckedGroupedPart[] | undefined)[] = [primary?.compositionParts];
        // a search is sent the stable clock on offer when the stage of searches starts, as the page does
        const run = async (task: typeof tasks[number], incumbent?: ReturnType<typeof stableClockOnOffer>) => {
            const index = runSlotOf(task.id);
            const before = runs.slice(0, index);
            const assessed = [...new Set([...(planned.primarySignature === null ? [] : [planned.primarySignature]), ...before
                .flatMap(it => task.coordinated_sources === true || task.region_layer === true ? (it === null ? [] : signaturesOf(it)) : it?.alternatives.length ? [it.signature] : [])])];
            const ranked = combineClockAlternativeRuns(runs, it => it.ranking);
            const so_far = ranked.alternatives[ranked.selected_index];
            const request: Extract<WorkerRequest, { type: 'task' }> = { type: 'task', runId: run_id, config, streamLogs: false, context: planned.context, taskId: task.id, assessedSignatures: assessed,
                ...(incumbent !== undefined && { confirmationCut: { incumbent,
                    stableSignatures: [...new Set(before.flatMap(it => it !== null && it.alternatives.length > 0 && listsOnlyStable(it) ? [it.signature] : []))] } }),
                ...(task.coordinated_sources === true && { coordinatedSources: coordinatedSourcesInputOf(runs.map(withStrategies),
                ranked.order.map(at => ranked.alternatives[at].id), composition_parts) }),
                ...(task.region_layer === true && { regionLayer: { regions: planned.context.regions!, recommended: { id: so_far.id, wake_ups: so_far.assessment.wake_ups_per_minute,
                    window_cycle_ticks: so_far.simulationDurationTicks, windows: so_far.clockWindows } } }),
            };
            onTask?.(request);
            const answer = await send(request);
            take(answer);
            const completed = answer.find(it => it.type === 'task-completed');
            runs[index] = completed?.run ?? null;
            composition_parts[index] = completed?.compositionParts;
            if (completed?.smallerTimeStudy !== undefined) {
                runs[smaller_time_study_slot] = completed.smallerTimeStudy.run;
                composition_parts[smaller_time_study_slot] = completed.smallerTimeStudy.compositionParts;
            }
        };
        const waiting = tasks.filter(task => task.only_when_needed && !task.coordinated_sources && !task.region_layer);
        for (const task of orderAlternativeTasks(tasks.filter(task => !task.only_when_needed && !task.coordinated_sources && !task.region_layer))) await run(task);
        // as the page dispatches them: deferred lower swing counts, then the searches, then the fallbacks, then the swing counts whose wake-ups the long run cannot count
        const deferred_lower = waiting.filter(task => task.deferred_lower_swings === true);
        if (deferred_lower.length > 0 && stableClockOnOffer(runs, it => it.ranking) === undefined) {
            for (const task of orderAlternativeTasks(deferred_lower)) await run(task);
        }
        const searches = waiting.filter(task => !task.fallback && task.deferred_lower_swings !== true);
        const fallbacks = waiting.filter(task => task.fallback === true && task.wake_less_fallback !== true);
        const stage = searches.length > 0 ? searches : fallbacks;
        const chosen = searches.length > 0 ? searchesToRun(runs, it => it.ranking, stage, planned.context.window_cycle_ticks) : nothingQualifies(runs, it => it.ranking) ? stage : [];
        const incumbent = searches.length > 0 ? confirmationIncumbent(runs, it => it.ranking) : undefined;
        for (const task of orderAlternativeTasks(chosen)) await run(task, incumbent);
        if (searches.length > 0 && nothingQualifies(runs, it => it.ranking)) for (const task of fallbacks) await run(task);
        if (stableClockOnOffer(runs, it => it.ranking) === undefined) for (const task of orderAlternativeTasks(waiting.filter(it => it.wake_less_fallback === true))) await run(task);
        if (combineClockAlternativeRuns(runs, it => it.ranking).alternatives.length > 0) for (const task of tasks.filter(it => it.coordinated_sources)) await run(task);
        if (combineClockAlternativeRuns(runs, it => it.ranking).alternatives.length > 0
            && regionSearchIsNeeded(runs, it => it.ranking, config.overrides?.search_for_fewer_wake_ups === true)) {
            for (const task of tasks.filter(it => it.region_layer)) await run(task);
        }
        const combined = () => combineClockAlternativeRuns(runs, it => it.ranking);
        let ranked = combined();
        if (taktWitnessTaskOf(config, ranked.alternatives) !== null) {
            const answer = await send({ type: 'takt-witness', runId: run_id, config, streamLogs: false,
                assessedSignatures: [...new Set(runs.flatMap(it => it === null ? [] : signaturesOf(it)))] });
            take(answer);
            const completed = answer.find(it => it.type === 'task-completed');
            runs.push(completed?.run ?? null);
            ranked = combined();
        }
        const selected = ranked.alternatives[ranked.selected_index];
        const merged = selected === undefined ? undefined : mergedWindowReplacementOf(runs, selected);
        const tighten = tightenSelectedTaskOf(selected, merged?.windowMergeCost);
        if (tighten !== null) {
            const answer = await send({ type: 'tighten-selected', runId: run_id, config, streamLogs: false, input: tighten.input });
            take(answer);
            const completed = answer.find(it => it.type === 'task-completed');
            if (completed?.run) {
                runs = replaceAlternativeInRuns(runs, completed.run, selected);
            }
        }
        ranked = combineClockAlternativeRuns(runs, it => it.ranking, true);
        // and the clock the page recommends, with the order it lists them in
        made.push({ selected: ranked.alternatives[ranked.selected_index]?.id ?? null, order: ranked.order.map(at => ranked.alternatives[at].id) });
        results.push(made);
        counts.push(counted);
        listed.push(ranked.alternatives.map(it => it.id));
        // the generation ends: the page tells each worker, which drops its core session
        expect(await send({ type: 'core-end' })).toEqual([]);
    }
    return { results, counts, listed };
}
