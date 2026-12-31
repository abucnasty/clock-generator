import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { expect, vi } from 'vitest';
import type { CheckedGroupedPart, Config } from 'clock-generator/browser';
import { advanceOrdinary, combineClockAlternativeRuns, coordinatedSourcesInputOf, followChange, openOrdinary, ORDINARY_MODEL_VERSION,
    ordinaryDispatchInput, type OrdinaryState, outputSwingRanking, qualifiesAtOutputWait, taktWitnessTaskOf, withLongerRun } from 'clock-generator/light';
import { settleSlot, taskAssessmentOf, withStrategies } from '@/worker/ordinaryTasks';
import { totalTicks, type CoreTaskCounts } from '../worker/coreTally';
import type { CoreAssets, PlannedResponse, WorkerRequest, WorkerResponse } from '../worker/types';
import type { ClockAlternativeRunView } from '../worker/resultTypes';

/** One worker, one pass. The caller observes any witness or tightening ticket separately. */
export async function runPlannedTasks(config: Config, plan: PlannedResponse, planning: WorkerResponse[],
    send: (request: Extract<WorkerRequest, { type: 'task' }>) => Promise<WorkerResponse[]>) {
    // The page runs Improve for a deeper request. That stage deliberately omits tightening.
    const deeper = config.overrides?.search_for_fewer_wake_ups === true;
    const search = openOrdinary({
        run: String(plan.runId), attempt: 1, stage: deeper ? 'improve' : 'default', pass: 0, host: 'browser',
        original: config, effective: config, data: factorioData, model: ORDINARY_MODEL_VERSION, options: { streamLogs: false },
        tasks: plan.tasks, cycle: plan.context.window_cycle_ticks, primary_signature: plan.primarySignature ?? undefined,
        output: plan.context.output_swing_pass, skipped: plan.context.output_swing_skipped, initial: plan.context.initial_task_ids,
        deeper, exhaustive: false,
        witness: taktWitnessTaskOf(config, []) ?? undefined,
    });
    const arrivals = planning.filter(it => it.type === 'planned' || it.type === 'primary-completed');
    const [planned, primary] = arrivals;
    if (arrivals.length !== 2 || planned.type !== 'planned' || primary.type !== 'primary-completed' || primary.runId !== plan.runId
        || !settleSlot(search, 'primary', primary.primary, planning.find(it => it.type === 'core-counts')?.counts))
        throw new Error('Unexpected primary response');
    const runs: (ClockAlternativeRunView | null)[] = [primary.primary, ...search.slots.map(() => null), null];
    const pass = plan.context.output_swing_pass;
    const rank = (merged = false) => combineClockAlternativeRuns(runs, clock => outputSwingRanking(clock, pass), merged,
        pass && (clock => qualifiesAtOutputWait(clock, pass.wait)));
    const parts: (CheckedGroupedPart[] | undefined)[] = [primary.compositionParts];
    while (search.pending.length) {
        const next = search.pending[0];
        if (next.id === search.request.witness?.id || next.input || next.finished || next.neighbours) break;
        if (next.kind === 'region-input') {
            if (!advanceOrdinary(search, { kind: 'region', ticket: next, applicable: plan.context.regions !== undefined && rank().alternatives.length > 0 }))
                throw new Error('Unexpected region request');
            continue;
        }
        const task = search.slots.find(slot => slot.slot === next.slot);
        if (!task) throw new Error(`Unexpected dispatch: ${next.id}`);
        const assessment = taskAssessmentOf(ordinaryDispatchInput(search, next));
        const ranked = task.coordinated_sources || task.copies_layer || task.region_layer ? rank() : undefined;
        const clock = ranked?.alternatives[ranked.selected_index];
        const answer = await send({
            type: 'task', runId: plan.runId, config, streamLogs: false, context: plan.context, taskId: task.id,
            ...assessment,
            ...(task.coordinated_sources && ranked && { coordinatedSources: coordinatedSourcesInputOf(runs.map(withStrategies),
                ranked.order.map(at => ranked.alternatives[at].id), parts) }),
            ...((task.copies_layer || task.region_layer) && clock && { [task.copies_layer ? 'copiesLayer' : 'regionLayer']: { regions: plan.context.regions!, recommended: {
                id: clock.id, wake_ups: clock.assessment.wake_ups_per_minute,
                window_cycle_ticks: clock.simulationDurationTicks, windows: clock.clockWindows,
            } } }),
        });
        const reply = answer.find(it => it.type === 'task-completed');
        const counts = answer.find(it => it.type === 'core-counts')?.counts;
        if (!reply || reply.runId !== plan.runId || reply.taskId !== task.id ||
            !settleSlot(search, task.id, reply.run, counts, reply.smallerTimeStudy, false, reply.smallerTimeStudyAllowance, undefined, reply))
            throw new Error(`Unexpected response for ${task.id}`);
        runs[next.slot] = reply.run;
        parts[next.slot] = reply.compositionParts;
        if (reply.smallerTimeStudy) {
            runs[search.smaller] = reply.smallerTimeStudy.run;
            parts[search.smaller] = reply.smallerTimeStudy.compositionParts;
        }
    }
    return { search, runs, parts, rank };
}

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
export async function startWorker(given?: CoreAssets, onRequest?: Parameters<typeof watchRequests>[0]) {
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
 * counts of each plan and task. `selections` has each generation's selected clock as the planner holds it, and `clocks` every clock of its list. `taken_neighbours` has
 * the place of the clock it took among the `neighbours` of the reply to that step, if it took one. The callbacks observe the core and worker requests respectively.
 */
export async function generate(config: Config, given?: CoreAssets, generations = 1, onRequest?: (request: string) => void,
    onTask?: (request: Extract<WorkerRequest, { type: 'task' }>) => void,
    worker?: (data: WorkerRequest) => Promise<WorkerResponse[]>) {
    const send = worker ?? await startWorker(given, onRequest);
    const results: unknown[][] = [];
    const counts: CoreTaskCounts[][] = [];
    const listed: string[][] = [];
    const selections: (NonNullable<OrdinaryState['result']>['alternatives'][number] | undefined)[] = [];
    const clocks: NonNullable<OrdinaryState['result']>['alternatives'][] = [];
    const taken_neighbours: (number | undefined)[] = [];
    const runGeneration = async (run_id: number) => {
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
        const planned = planning.find(it => it.type === 'planned');
        if (!planned || planned.runId !== run_id) throw new Error('Missing or unexpected plan');
        const { search, runs, parts, rank } = await runPlannedTasks(config, planned, planning, async request => {
            onTask?.(request);
            const responses = await send(request);
            take(responses);
            return responses;
        });
        let pre_tightened: ClockAlternativeRunView | null | undefined;
        let followed = 0;
        const syncChanges = () => {
            for (; followed < search.changes.length; followed++) {
                const change = search.changes[followed];
                if (change.kind === 'pre_tighten' || change.kind === 'marked') {
                    const updated = followChange({ runs, pre_tightened }, change, withLongerRun);
                    runs.splice(0, runs.length, ...updated.runs);
                }
            }
        };
        for (let ticket; (ticket = search.pending[0]);) {
            syncChanges();
            if (ticket.kind === 'region-input') {
                if (!advanceOrdinary(search, { kind: 'region', ticket, applicable: planned.context.regions !== undefined && rank().alternatives.length > 0 }))
                    throw new Error('Unexpected region request');
                continue;
            }
            const slot_task = !ticket.finished && !ticket.neighbours && !ticket.input && ticket.id !== search.request.witness?.id
                ? search.slots.find(slot => slot.slot === ticket.slot) : undefined;
            if (slot_task) {
                const assessment = taskAssessmentOf(ordinaryDispatchInput(search, ticket));
                const ranked = slot_task.coordinated_sources || slot_task.copies_layer || slot_task.region_layer ? rank() : undefined;
                const clock = ranked?.alternatives[ranked.selected_index];
                const request: Extract<WorkerRequest, { type: 'task' }> = {
                    type: 'task', runId: run_id, config, streamLogs: false, context: planned.context, taskId: slot_task.id,
                    ...assessment,
                    ...(slot_task.coordinated_sources && ranked && { coordinatedSources: coordinatedSourcesInputOf(runs.map(withStrategies),
                        ranked.order.map(at => ranked.alternatives[at].id), parts) }),
                    ...((slot_task.copies_layer || slot_task.region_layer) && clock && { [slot_task.copies_layer ? 'copiesLayer' : 'regionLayer']: {
                        regions: planned.context.regions!, recommended: {
                            id: clock.id, wake_ups: clock.assessment.wake_ups_per_minute,
                            window_cycle_ticks: clock.simulationDurationTicks, windows: clock.clockWindows,
                        },
                    } }),
                };
                onTask?.(request);
                const answer = await send(request);
                take(answer);
                const reply = answer.find(it => it.type === 'task-completed');
                if (!reply || reply.runId !== run_id || reply.taskId !== slot_task.id ||
                    !settleSlot(search, slot_task.id, reply.run, answer.find(it => it.type === 'core-counts')?.counts, reply.smallerTimeStudy, false, reply.smallerTimeStudyAllowance, undefined, reply))
                    throw new Error(`Unexpected response for ${slot_task.id}`);
                runs[ticket.slot] = reply.run;
                parts[ticket.slot] = reply.compositionParts;
                if (reply.smallerTimeStudy) {
                    runs[search.smaller] = reply.smallerTimeStudy.run;
                    parts[search.smaller] = reply.smallerTimeStudy.compositionParts;
                }
                continue;
            }
            const answer = await send(ticket.finished ? { type: 'check-selected', runId: run_id, config, streamLogs: false, clock: ticket.finished }
                : ticket.neighbours ? { type: 'neighbour-clocks', runId: run_id, config, streamLogs: false, input: ticket.neighbours }
                : ticket.input
                ? { type: 'tighten-selected', runId: run_id, config, streamLogs: false, input: ticket.input,
                    ...(ticket.displaced && { displaced: true as const }), ...(ticket.pre_tighten && { preTighten: true as const }) }
                : { type: 'takt-witness', runId: run_id, config, streamLogs: false,
                    assessedSignatures: ordinaryDispatchInput(search, ticket).assessed_signatures });
            take(answer);
            const reply = answer.find(it => it.type === 'task-completed');
            if (ticket.pre_tighten && reply) pre_tightened = reply.run;
            if (!reply || reply.runId !== run_id || reply.taskId !== ticket.id ||
                !settleSlot(search, ticket.id, reply.run, answer.find(it => it.type === 'core-counts')?.counts, undefined, false, undefined, reply.check, reply))
                throw new Error(`Unexpected response for ${ticket.id}`);
        }
        if (search.status !== 'complete' || !search.result)
            throw new Error(`Single-pass worker sample ended with ${search.status}`);
        taken_neighbours.push(search.changes.find(change => change.kind === 'neighbour')?.index);
        // Compare the planner's receipts against the actual worker messages, even if the same clock wins.
        const issued = (made as WorkerResponse[]).flatMap(r => r.type === 'task-completed' ? [r.taskId] : []);
        expect(search.receipts.flatMap(r => r.kind === 'reply' ? [r.ticket.id] : [])).toEqual(['primary', ...issued]);
        expect(search.omissions.filter(item => issued.includes(item.id))).toEqual([]);
        expect(search.work).toBe(counted.reduce((sum, item) => sum + (item.ticks ? totalTicks(item.ticks) : 0), 0));
        const { alternatives, display, order } = search.result;
        // and the clock the page recommends, with the order it lists them in
        made.push({ selected: display === null ? null : alternatives[display].id, order: order.map(at => alternatives[at].id) });
        results.push(made);
        counts.push(counted);
        selections.push(display === null ? undefined : alternatives[display]);
        clocks.push(alternatives);
        listed.push(alternatives.map(it => it.id));
    };
    for (let run_id = 1; run_id <= generations; run_id++) {
        try {
            await runGeneration(run_id);
        } finally {
            // The same worker can run another plan. Release this attempt even if an assertion failed.
            expect(await send({ type: 'core-end' })).toEqual([]);
        }
    }
    return { results, counts, listed, clocks, selections, taken_neighbours };
}
