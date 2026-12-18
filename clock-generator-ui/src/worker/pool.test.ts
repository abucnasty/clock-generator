import { describe, expect, it, vi } from 'vitest';
import { busyWorkersOf, checkToResend, crashOutcome, replaceWorkers } from './pool';

const fakeWorker = (name: string) => ({ name, terminate: vi.fn() });
const workers = (...names: string[]) => names.map((name) => fakeWorker(name));

describe('busyWorkersOf', () => {
    const pool = workers('a', 'b', 'c');
    const [a, b, c] = pool;

    // what it is, the state of the pool, and the busy workers
    it('includes planning, checking and running workers in pool order', () => {
        const cases = [
            ['is the first worker while it plans', { running: [], planning: true, checking: false }, [a]],
            ['is the workers running a task, in the pool\'s order', { running: [c, b], planning: false, checking: false }, [b, c]],
            ['includes the first worker while it checks', { running: [c], planning: false, checking: true }, [a, c]],
            ['is nothing when nothing runs, of any iterable', { running: new Map().keys(), planning: false, checking: false }, []],
        ] satisfies [string, Parameters<typeof busyWorkersOf>[1], ReturnType<typeof workers>][];
        for (const [name, state, busy] of cases) {
            expect(busyWorkersOf(pool, state), name).toEqual(busy);
        }
    });
});

describe('replaceWorkers', () => {
    it('terminates exactly the busy workers and starts one in each of their places', () => {
        const pool = workers('a', 'b', 'c');
        let started = 0;
        const start = vi.fn(() => fakeWorker(`new${++started}`));
        const next = replaceWorkers(pool, [pool[0], pool[2]], start);
        expect(pool[0].terminate).toHaveBeenCalledOnce();
        expect(pool[1].terminate).not.toHaveBeenCalled();
        expect(pool[2].terminate).toHaveBeenCalledOnce();
        expect(start).toHaveBeenCalledTimes(2);
        expect(next.map((worker) => worker.name)).toEqual(['new1', 'b', 'new2']);
        expect(next[1]).toBe(pool[1]);
    });

    it('keeps the same workers when none is busy', () => {
        const pool = workers('a', 'b');
        const start = vi.fn(() => fakeWorker('new'));
        const next = replaceWorkers(pool, [], start);
        expect(next).toEqual(pool);
        expect(start).not.toHaveBeenCalled();
        pool.forEach((worker) => expect(worker.terminate).not.toHaveBeenCalled());
    });
});

describe('checkToResend', () => {
    const [a, b, c] = workers('a', 'b', 'c');
    const check = { requestId: 4, config: {} };

    // what it sends, the pool that followed [a, b], the check waiting, and the check sent again
    it('resends a pending check only when its worker is replaced', () => {
        const cases = [
            ['sends a waiting check again when the first worker was replaced (a Cancel or an error during a generation)', [c, b], check, check],
            ['sends nothing when the first worker stayed', [a, c], check, null],
            ['sends nothing when no check waits', [c, b], null, null],
        ] satisfies [string, ReturnType<typeof workers>, typeof check | null, typeof check | null][];
        for (const [name, after, waiting, resent] of cases) {
            expect(checkToResend([a, b], after, waiting), name).toBe(resent);
        }
    });
});

describe('crashOutcome', () => {
    const base = { started: true, is_check_worker: true, check_running: true, run_on_screen: false };

    // what it ends, how the crash differs from `base`, and the outcome
    it('settles the affected work and replaces only a started worker', () => {
        const cases = [
            ['ends a check waiting on the worker that stopped, and replaces it', {}, { settle_check: true, end_run: false, replace: true }],
            ['ends the check also when the worker stopped while it was still loading the data, without starting another', { started: false },
                { settle_check: true, end_run: false, replace: false }],
            ['ends the generation on screen whichever worker stopped', { is_check_worker: false, check_running: false, run_on_screen: true },
                { settle_check: false, end_run: true, replace: true }],
            ['leaves a check on another worker alone', { is_check_worker: false }, { settle_check: false, end_run: false, replace: true }],
        ] as const;
        for (const [name, changes, outcome] of cases) {
            expect(crashOutcome({ ...base, ...changes }), name).toEqual(outcome);
        }
    });
});
