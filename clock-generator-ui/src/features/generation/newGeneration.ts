import { FindPreviewTracker, fillsAreObserved } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import type { planGenerationRun } from '@/utils/deeperSearch';
import { newCoreTally } from '@/worker/coreTally';
import type { DeeperSearchSource, Generation } from './simulationWorkerState';

interface GenerationStart extends Pick<Generation,
    'original' | 'data_revision' | 'run_id' | 'stream_logs' | 'without_last_step' | 'pick_rule' | 'previous' | 'previous_held' | 'resume' | 'held'> {
    run: ReturnType<typeof planGenerationRun>;
    find: boolean;
}

/** A generation before its plan: what it was started with, and nothing found yet */
export function newGeneration({ run, find, ...start }: GenerationStart): Generation {
    const { original, data_revision } = start;
    return {
        ...start, tickets: new Map(),
        finding: find && !run.searched_deeper, find_pass: 0, followed_changes: 0, find_confirmed: new Set(), find_confirmations_by_worker: new Map(), find_confirmed_listed: false,
        find_previews: new FindPreviewTracker(), find_promotions: new Map(),
        config: run.engine_config, context: null, tasks: [], waiting: [], skipped: [], composition_deferred: false, region_deferred: false, runs: [], smaller_time_study_slot: 1, composition_parts: [], not_made: [], assumptions: null,
        running: new Map(), done: new Set(), idle: [], completed: 0, primary_pending: false,
        generated_for: run.generated_for, searched_deeper: run.searched_deeper,
        capture: run.searched_deeper ? undefined : { original, effective: run.engine_config, observed: fillsAreObserved(), data_revision, generated_for: run.generated_for, passes: new Map() },
        plan_wait: undefined, plan_listing: undefined, task_assessments: new Map(), reused_proofs: new WeakMap(), proof_replays: new WeakMap(),
        core: newCoreTally(performance.now()),
        counted: new Map(),
    };
}

/** The last default run of this build, where a deeper run can go on from it instead of starting again */
export function resumableSource(source: DeeperSearchSource | undefined, original: Config, build_key: string, data_revision: string): DeeperSearchSource | undefined {
    // Saved slots have no fill rows. An observer needs each slot's worker to run again.
    return !fillsAreObserved() && source !== undefined && source.generated_for.key === build_key
        && source.data_revision === data_revision && JSON.stringify(source.original) === JSON.stringify(original) ? source : undefined;
}
