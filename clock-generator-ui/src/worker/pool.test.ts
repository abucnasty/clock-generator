import { describe, expect, it, vi } from 'vitest';
import { busyWorkersOf, crashOutcome, replaceWorkers } from './pool';

const fakeWorker = (name: string) => ({ name, terminate: vi.fn() });
const workers = (...names: string[]) => names.map((name) => fakeWorker(name));

it('retires task owners and the actual planner in pool order, including a later pass on another worker', () => {
    const pool = workers('idle', 'planner', 'first', 'second');
    const [, planner, first, second] = pool;
    const running = new Map([[second, 'b'], [first, 'a']]);
    expect(busyWorkersOf(pool, { running, planner })).toEqual([planner, first, second]);
    expect(busyWorkersOf(pool, { running })).toEqual([first, second]);
    expect(busyWorkersOf(pool, { running: new Map() })).toEqual([]);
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

describe('crashOutcome', () => {
    const base = { started: true, is_check_worker: true, run_on_screen: false };

    // what it ends, how the crash differs from `base`, and the outcome
    it('settles the affected work and replaces only a started worker', () => {
        const cases = [
            ['ends a check waiting on the worker that stopped, and replaces it', {}, { settle_check: true, end_run: false, replace: true }],
            ['ends the check also when the worker stopped while it was still loading the data, without starting another', { started: false },
                { settle_check: true, end_run: false, replace: false }],
            ['ends the generation on screen whichever worker stopped', { is_check_worker: false, run_on_screen: true },
                { settle_check: false, end_run: true, replace: true }],
            ['leaves a check on another worker alone', { is_check_worker: false }, { settle_check: false, end_run: false, replace: true }],
        ] as const;
        for (const [name, changes, outcome] of cases) {
            expect(crashOutcome({ ...base, ...changes }), name).toEqual(outcome);
        }
    });
});
