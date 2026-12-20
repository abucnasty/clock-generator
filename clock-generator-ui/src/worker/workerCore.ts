import type { TaskCounts } from 'clock-generator/worker-engine';
import { openWorkerAttempt, openCoreJob, type CoreJob } from './coreSession';
import { stageTicksOf, taskCountsOf, type StageTicks } from './coreTally';
import type { CoreAssets, TaskRequest, WorkerResponse } from './types';
import type { WorkerClockGenerator as ClockGenerator } from './workerViews';
import { ticketOf } from './workerEvidence';

const now = () => performance.now();

export function createWorkerCore(context: () => {
    core_assets?: CoreAssets; clock_generator: ClockGenerator; game_data_text: string;
}, postResponse: (response: WorkerResponse) => void) {
    let core_job: { run_id: number; job: CoreJob } | undefined;
    function dropCoreJob(): void {
        const open = core_job;
        core_job = undefined;
        try {
            open?.job.close();
        } catch {
            // the instance is dropped all the same
        }
    }

    /** The run id a job opened for checks is kept under: no generation has it, so the next generation drops the job */
    const CHECK_JOB = -1;

    /** Lookups share a generation's session when it is open. A standalone Check or recording releases its job. */
    function withCoreCheck<T>(work: () => T): T {
        const run_id = core_job?.run_id ?? CHECK_JOB;
        try {
            return withCore(run_id, work, false);
        } finally {
            if (run_id === CHECK_JOB) dropCoreJob();
        }
    }

    // Tickets identify slots. The coordinator's dispatch counter distinguishes
    // retries of the same slot and is private to this worker pool.
    let retired_through = 0;

    let scoped: {
        run: number;
        last: number;
        job: ReturnType<typeof openWorkerAttempt<TaskCounts>>;
        session: ReturnType<ClockGenerator['openTaskSession']>;
    } | undefined;

    function releaseAttempt() {
        const current = scoped;
        scoped = undefined;
        if (!current) return;
        retired_through = Math.max(retired_through, current.run);
        current.session.close();
    }

    function generationCore<T>(run: number, ticket: NonNullable<TaskRequest['ticket']>, dispatch: number, work: () => T): T {
        const { core_assets, clock_generator, game_data_text } = context();
        if (!core_assets) throw new clock_generator.SimulatorExecutionError('The simulator module was not supplied to this worker.');
        const started = now();
        let open_ms = 0;
        if (scoped?.run !== run) {
            releaseAttempt();
            try {
                const job = openWorkerAttempt<TaskCounts>(core_assets.module, game_data_text, clock_generator.withRunBackend);
                const session = clock_generator.openTaskSession({ request: ticket.run, attempt: ticket.attempt }, job);
                scoped = { run, job, session, last: 0 };
            } catch (error) {
                throw new clock_generator.SimulatorExecutionError(`The simulator job did not open: ${error instanceof Error ? error.message : String(error)}`);
            }
            open_ms = now() - started;
        }
        scoped.last = dispatch;
        const { job, session } = scoped;
        const report = session.execute<null, T>({
            request: ticket.run, attempt: ticket.attempt, id: dispatch, payload: null,
            slot: JSON.stringify([ticket.pass, ticket.slot, ticket.id, ticket.try]),
        }, () => ({ kind: 'observed', observation: work() }));
        let memory_bytes = 0;
        try {
            memory_bytes = job.stats().memory_bytes;
        } catch {
            // Optional telemetry. The receipt still covers the entire synchronous call.
        }
        const ticks = report.ledger && stageTicksOf(report.ledger.rows);
        const counts = taskCountsOf(report.counts, { task_ms: now() - started, open_ms, memory_bytes }, ticks);
        const outcome = report.outcome;
        const response = { type: 'core-counts' as const, runId: run, ticket, counts, work: report.work,
            inconsistent: outcome.kind === 'inconsistent' };
        postResponse(response);
        if (outcome.kind === 'crash' || outcome.kind === 'inconsistent') throw outcome.error;
        if (outcome.kind !== 'observed') throw new Error('Missing worker observation');
        return outcome.observation as T;
    }

    function withCore<T>(run_id: number, work: () => T, report = true, owner?: Pick<TaskRequest, 'ticket'>): T {
        const { core_assets, clock_generator, game_data_text } = context();
        if (!core_assets) throw new clock_generator.SimulatorExecutionError('The simulator module was not supplied to this worker.');
        const started = now();
        let open_ms = 0;
        const ticket = owner?.ticket;
        if (ticket && 'dispatch' in ticket && typeof ticket.dispatch === 'number') {
            return generationCore(run_id, ticket, ticket.dispatch, work);
        }
        if (core_job?.run_id !== run_id) {
            dropCoreJob();
            try {
                core_job = { run_id, job: openCoreJob(core_assets.module, game_data_text) };
            } catch (error) {
                throw new clock_generator.SimulatorExecutionError(`The simulator job did not open: ${error instanceof Error ? error.message : String(error)}`);
            }
            open_ms = now() - started;
        }
        const { job } = core_job;
        clock_generator.installRunBackend({ core: job, periodic_stock: true });
        // the ticks of a plan or task, for "Stats for nerds"; the ledger reads no shadow, so no run asks the core for more
        let ticks: StageTicks | undefined;
        try {
            return report ? clock_generator.withTickLedger(count => { ticks = stageTicksOf(count.rows); }, work, { read_shadows: false }) : work();
        } finally {
            const counts = clock_generator.runBackendCounts();
            clock_generator.installRunBackend(undefined);
            let memory_bytes = 0;
            try {
                memory_bytes = job.stats().memory_bytes;
            } catch {
                // the counts go without it
            }
            if (report) postResponse({ type: 'core-counts', runId: run_id, ...(owner && ticketOf(owner)), counts: taskCountsOf(counts, { task_ms: now() - started, open_ms, memory_bytes }, ticks) });
        }
    }


    function stale(run_id: number, dispatch: number) {
        return run_id <= retired_through || (scoped && (run_id < scoped.run
                    || (run_id === scoped.run && dispatch <= scoped.last)));
    }

    function resetCore() {
        releaseAttempt();
        retired_through = 0;
        dropCoreJob();
    }

    return { resetCore, dropCoreJob, releaseAttempt, withCore, withCoreCheck, stale };
}
