import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import scaffold from '../test/supercapacitor-paste.scaffold?raw';
import { combineClockAlternativeRuns, ordinaryDispatchInput, taktWitnessTaskOf } from 'clock-generator/light';
import { afterEach, expect, it, vi } from 'vitest';
import { core_module } from '../test/coreWasm';
import { formDataToConfig } from '../utils/configForm/configMapping';
import { createDefaultConfig } from '../utils/configForm/formData';
import { applyPaste } from '../utils/pastePreview';
import { targetToFill } from '../utils/pasteTarget';
import { templateOf } from '../utils/researchProfiles';
import { timelineRequestFor } from '../utils/timelineRequest';
import { settleSlot } from '../hooks/simulationWorkerState';
import { runPlannedTasks } from '../test/coreGeneration';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from './types';

const { process } = globalThis as unknown as {
    process: { getBuiltinModule(name: 'node:module'): {
        createRequire(path: string): { (id: string): unknown; resolve(id: string): string };
    } };
};
const { createRequire } = process.getBuiltinModule('node:module');
const fromCore = createRequire(createRequire(import.meta.url).resolve('clock-generator/browser'));
const trial = fromCore('./crafting/trial.js') as typeof import('../../../clock-generator/dist/crafting/trial');
const { reportOf } = fromCore('./crafting/disturbance-trial.js') as typeof import('../../../clock-generator/dist/crafting/disturbance-trial');
const copies = fromCore('./crafting/copies-verdict.js') as typeof import('../../../clock-generator/dist/crafting/copies-verdict');

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('selects the timed-output witness for a supercapacitor paste at 960/11 and records both timelines', async () => {
    let posted: WorkerResponse[] = [];
    const port = {
        onmessage: null as ((event: { data: WorkerRequest }) => Promise<void>) | null,
        postMessage: (response: WorkerResponse) => posted.push(response),
    };
    vi.stubGlobal('self', port);
    await import('./simulation.worker');
    const send = async (data: WorkerRequest) => {
        posted = [];
        await port.onmessage!({ data });
        const error = posted.find(response => response.type === 'error' || response.type === 'query-failed');
        expect(error?.message ?? null, `worker ${data.type}`).toBeNull();
        return posted;
    };
    let request_id = 0;
    const query = async <K extends EngineQuery['kind']>(input: Extract<EngineQuery, { kind: K }>) => {
        const responses = await send({ type: 'query', requestId: ++request_id, query: input });
        const answer = responses.find(response => response.type === 'answer');
        if (!answer) throw new Error(`No worker answer for ${input.kind}`);
        return answer.answer as EngineAnswers[K];
    };

    expect(await send({ type: 'initialize', factorioData, core: { module: core_module } })).toEqual([{ type: 'initialized' }]);
    try {
        const template = templateOf('all-finite-research')!;
        const pasted = await query<'pasted-blueprint'>({ kind: 'pasted-blueprint', text: scaffold.trim(), inputs: {
            research: { profile: template.name, template: template.id, bonuses: template.bonuses },
            answers: {}, setpoint: { copies: 1 },
        } });
        if (pasted.kind !== 'build' || pasted.suggested_target._tag !== 'Some') throw new Error('The paste did not suggest a setpoint');
        expect(pasted.questions).toEqual([]);
        const target = targetToFill(pasted.suggested_target.value);
        expect(target).toMatchObject({ item: { name: "supercapacitor", quality: "normal" }, copies: 1 });
        const form = applyPaste(createDefaultConfig(), pasted,
            { machines: true, drills: true, inserters: true, belts: true, chests: true, target: true }, target, pasted);
        const config = formDataToConfig({ ...form, setpoint: { ...form.setpoint, items_per_second: { numerator: 960, denominator: 11 } } });
        const generation = { runId: 1, config, streamLogs: false };

        const planning = await send({ type: 'plan', ...generation });
        const plan = planning.find(response => response.type === 'planned');
        const primary = planning.find(response => response.type === 'primary-completed');
        if (!plan || !primary) throw new Error('The worker did not plan the pasted build');

        const { search, runs } = await runPlannedTasks(config, plan, planning, send);
        const rank = () => combineClockAlternativeRuns(runs, clock => clock.ranking);
        expect(taktWitnessTaskOf(config, rank().alternatives)?.id).toBe('takt-witness');
        expect(search.pending).toMatchObject([{ kind: 'execute', id: 'takt-witness' }]);
        const ticket = search.pending[0];
        const input = ordinaryDispatchInput(search, ticket);
        // takt-output-witness.generation.test.ts checks all 240 recovery trials natively.
        vi.spyOn(trial, 'disturbanceTrialOf').mockImplementation((_config, _windows, period, expected) =>
            reportOf(period, expected, {
                loss: { kind: 'none' }, bin_ticks: period, window_cycles_per_bin: 1, expected_per_bin: expected,
                trials: [], planned_trials: 0, recovers: true, recovered_after_bins: 0, stopped_after_ticks: null, ticks: 0,
            }, []));
        const verdictWithCopies = copies.verdictWithCopies;
        vi.spyOn(copies, 'verdictWithCopies').mockImplementation((clock, oneCopySurvives, trials_on_copies, label, logger, checks) =>
            verdictWithCopies(clock, oneCopySurvives, trials_on_copies, label, logger, checks && {
                ...checks,
                trials: (_config, _windows, _period, expected) => ({
                    survives: true, lanes: [], expected_output_items: expected, recovered_after_window_cycles: 0,
                }),
            }));
        const responses = await send({ type: 'takt-witness', ...generation, assessedSignatures: input.assessed_signatures });
        const witness = responses.find(response => response.type === 'task-completed');
        if (!witness?.run) throw new Error('The worker did not make a timed-output witness');
        expect(witness).toMatchObject({ taskId: ticket.id, runId: generation.runId });
        expect(settleSlot(search, ticket.id, witness.run, responses.find(it => it.type === 'core-counts')?.counts)).toBe(true);
        runs[ticket.slot] = witness.run;
        const { alternatives, selected_index } = rank();
        const selected = alternatives[selected_index];
        expect(selected).toMatchObject({
            id: 'takt_batches_observed_witness', verdict: 'stable', expectedOutputItems: 15488, simulationDurationTicks: 10648,
            asBuilt: { actual_output_items: 15488 },
            assessment: { holds: true, disturbance_trial: { survives: true, on_copies: { survives: true } } },
        });
        expect(selected.assessment.wake_ups_per_minute).toBeCloseTo(4744.440270473328, 9);

        for (const mode of ['clock', 'plan'] as const) {
            const request = timelineRequestFor(config, selected, mode);
            if (!request) throw new Error(`No request for the ${mode} timeline`);
            const recording = await query<'timeline-recording'>({ kind: 'timeline-recording', request });
            expect(recording).toMatchObject({ mode, window_cycle_ticks: 10648, end_tick: 10648, truncated: false });
            expect(recording.events.length).toBeGreaterThan(0);
        }
    } finally {
        await send({ type: 'core-end' });
    }
}, 600_000);
