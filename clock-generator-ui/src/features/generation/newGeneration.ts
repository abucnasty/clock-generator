import { FindPreviewTracker } from 'clock-generator/light';
import type { planGenerationRun } from '@/utils/deeperSearch';
import { newCoreTally } from '@/worker/coreTally';
import type { Generation } from './simulationWorkerState';

interface GenerationStart extends Pick<Generation,
    'original' | 'data_revision' | 'run_id' | 'stream_logs' | 'without_last_step' | 'pick_rule' | 'previous' | 'previous_held' | 'held'> {
    run: ReturnType<typeof planGenerationRun>;
    find: boolean;
    /** When the run was asked for, before its workers were started */
    started_ms: number;
}

/** A generation before its plan: what it was started with, and nothing found yet */
export function newGeneration({ run, find, started_ms, ...start }: GenerationStart): Generation {
    return {
        ...start, tickets: new Map(),
        finding: find && !run.searched_deeper, find_pass: 0, followed_changes: 0, find_confirmed: new Set(), find_confirmed_listed: false,
        find_previews: new FindPreviewTracker(), find_promotions: new Map(),
        config: run.engine_config, context: null, tasks: [], waiting: [], skipped: [], composition_deferred: false, region_deferred: false, runs: [], smaller_time_study_slot: 1, composition_parts: [], not_made: [], assumptions: null,
        done: new Set(), completed: 0, primary_pending: false,
        generated_for: run.generated_for, searched_deeper: run.searched_deeper,
        plan_wait: undefined, plan_listing: undefined,
        core: newCoreTally(started_ms),
        counted: new Map(),
    };
}
