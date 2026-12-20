/** Workers owned by a generation. A later output pass can plan on any idle worker. */
export function busyWorkersOf<W>(pool: W[], generation: { running: ReadonlyMap<W, unknown>; planner?: W }): W[] {
    return pool.filter(worker => worker === generation.planner || generation.running.has(worker));
}

/**
 * What a worker that stopped unexpectedly ends: the check waiting on it, the
 * generation on screen, and whether it is replaced: only once it had started, so a worker that cannot load is not
 * started again and again
 */
export function crashOutcome({ started, is_check_worker, run_on_screen }: {
    started: boolean;
    is_check_worker: boolean;
    run_on_screen: boolean;
}): { settle_check: boolean; end_run: boolean; replace: boolean } {
    return { settle_check: is_check_worker, end_run: run_on_screen, replace: started };
}

/**
 * The pool with each busy worker terminated and a new one started in its place, so the first worker stays the one
 * that plans and checks. The others keep running.
 */
export function replaceWorkers<W extends { terminate(): void }>(pool: W[], busy: W[], start: () => W): W[] {
    return pool.map((worker) => {
        if (!busy.includes(worker)) {
            return worker;
        }
        worker.terminate();
        return start();
    });
}
