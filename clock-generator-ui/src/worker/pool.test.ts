import { describe, expect, it, vi } from 'vitest';
import { crashOutcome, WorkerPlaces } from './pool';

interface FakeWorker {
    name: string;
    terminate: ReturnType<typeof vi.fn<() => void>>;
}

const makeFactory = () => {
    let count = 0;
    const created: FakeWorker[] = [];
    const start = vi.fn((): FakeWorker => {
        const worker: FakeWorker = { name: `w${++count}`, terminate: vi.fn<() => void>() };
        created.push(worker);
        return worker;
    });
    return { start, created };
};

describe('WorkerPlaces', () => {
    it('tracks free, starting, idle and busy transitions without overlapping states', () => {
        const { start } = makeFactory();
        const places = new WorkerPlaces<FakeWorker, string>(start, 2);
        expect(places.capacity).toBe(2);
        expect(places.hasAvailable()).toBe(true);
        expect(places.snapshot()).toEqual([{ status: 'free' }, { status: 'free' }]);

        const planner = places.beginGenerationPlan()!;
        expect(start).toHaveBeenCalledTimes(2);
        expect(places.isPlanner(planner)).toBe(true);
        expect(places.snapshot()).toEqual([
            { status: 'busy', worker: planner, work: { kind: 'plan' }, ready: false },
            { status: 'starting', worker: expect.objectContaining({ name: 'w2' }) },
        ]);

        const live: FakeWorker[] = [];
        places.forEachLive(worker => live.push(worker));
        expect(live.map(worker => worker.name)).toEqual(['w1', 'w2']);

        places.markReady(planner);
        places.markReady(live[1]);
        expect(places.isReady(planner)).toBe(true);
        expect(places.snapshot()).toEqual([
            { status: 'busy', worker: planner, work: { kind: 'plan' }, ready: true },
            { status: 'idle', worker: live[1] },
        ]);

        places.release(planner);
        expect(places.isPlanner(planner)).toBe(false);
        expect(places.snapshot()).toEqual([
            { status: 'idle', worker: planner },
            { status: 'idle', worker: live[1] },
        ]);
    });

    it('treats free places as capacity, starts a worker on demand, and reports none only when no worker can start', () => {
        let allow_start = true;
        const { start } = makeFactory();
        const places = new WorkerPlaces<FakeWorker, string>(() => (allow_start ? start() : undefined), 2);

        expect(places.hasAvailable()).toBe(true);
        const first = places.acquireForTask('a')!;
        expect(first.name).toBe('w1');
        expect(places.hasAvailable()).toBe(true);
        expect(places.taskOf(first)).toBe('a');

        // Free place still exists, but start refuses -> returns undefined and place stays free.
        allow_start = false;
        expect(places.acquireForTask('b')).toBeUndefined();
        expect(places.snapshot()[0]).toEqual({ status: 'free' });

        // Once start succeeds again, the free place starts on demand.
        allow_start = true;
        const second = places.acquireForTask('b')!;
        expect(second.name).toBe('w2');
        expect(places.hasAvailable()).toBe(false);
        expect(places.runningTasks()).toEqual(['a', 'b']);

        // Capacity 0 has no available places and starts nothing.
        const empty = new WorkerPlaces<FakeWorker, string>(start, 0);
        expect(empty.hasAvailable()).toBe(false);
        expect(empty.acquireForTask('c')).toBeUndefined();
        expect(empty.acquireForCheck()).toBeUndefined();
        expect(empty.beginGenerationPlan()).toBeUndefined();
    });

    it('preserves pool-order and LIFO idle dispatch order across tasks and passes', () => {
        const { start } = makeFactory();
        const places = new WorkerPlaces<FakeWorker, string>(start);
        places.initialize(3, () => ({ worker: start(), ready: Promise.resolve() }));
        const initial: FakeWorker[] = [];
        places.forEachLive(worker => {
            places.markReady(worker);
            initial.push(worker);
        });
        const [w1, w2, w3] = initial;

        expect(places.beginGenerationPlan()).toBe(w1);
        places.resetAvailableOrder();
        // Highest pool index first (matches previous idle.pop()).
        expect(places.acquireForTask('t1')).toBe(w3);
        expect(places.acquireForTask('t2')).toBe(w2);
        expect(places.runningTasks()).toEqual(['t1', 't2']);
        expect(places.hasAvailable()).toBe(false);

        // Most recently released worker is picked next (LIFO).
        places.release(w1);
        places.release(w3);
        expect(places.acquireForTask('t3')).toBe(w3);
        expect(places.acquireForNextPassPlan()).toBe(w1);
        expect(places.isPlanner(w1)).toBe(true);
    });

    it('frees failed startups without retrying and drops them from live notifications', () => {
        const { start } = makeFactory();
        const places = new WorkerPlaces<FakeWorker, string>(start);
        places.initialize(2, () => ({ worker: start(), ready: Promise.resolve() }));
        const live: FakeWorker[] = [];
        places.forEachLive(worker => live.push(worker));
        const [w1, w2] = live;
        places.markReady(w1);

        expect(places.crashInfo(w1)).toEqual({ started: true });
        expect(places.crashInfo(w2)).toEqual({ started: false });

        expect(places.freeFailedStart(w2)).toBe(true);
        expect(w2.terminate).toHaveBeenCalledOnce();
        expect(places.owns(w2)).toBe(false);
        expect(places.crashInfo(w2)).toBeNull();
        expect(start).toHaveBeenCalledTimes(2);

        const notified: FakeWorker[] = [];
        places.forEachLive(worker => notified.push(worker));
        expect(notified).toEqual([w1]);
        // Free place still counts as capacity and starts on demand.
        expect(places.hasAvailable()).toBe(true);
        expect(places.acquireForTask('retry')).toBe(w1);
        const respawned = places.acquireForTask('second')!;
        expect(respawned.name).toBe('w3');
    });

    it('replaces generation-busy workers, releases an excepted worker, and preserves idle ones', () => {
        const { start } = makeFactory();
        const places = new WorkerPlaces<FakeWorker, string>(start);
        places.initialize(3, () => ({ worker: start(), ready: Promise.resolve() }));
        const live: FakeWorker[] = [];
        places.forEachLive(worker => {
            places.markReady(worker);
            live.push(worker);
        });
        const [w1, w2, w3] = live;

        places.beginGenerationPlan();
        places.resetAvailableOrder();
        const runner = places.acquireForTask('t1')!;
        expect(runner).toBe(w3);

        places.replaceGenerationBusy(runner);
        expect(w1.terminate).toHaveBeenCalledOnce();
        expect(w2.terminate).not.toHaveBeenCalled();
        expect(w3.terminate).not.toHaveBeenCalled();
        expect(places.owns(w1)).toBe(false);
        expect(places.owns(w2)).toBe(true);
        expect(places.owns(w3)).toBe(true);
        expect(places.taskOf(w3)).toBeUndefined();
        expect(places.hasBusyTasks()).toBe(false);
        expect(places.checkWorker()?.name).toBe('w4');
    });

    it('assigns manual longer checks from the back without colliding with proof unless only one place exists', () => {
        const { start } = makeFactory();
        const multi = new WorkerPlaces<FakeWorker, string>(start);
        multi.initialize(2, () => ({ worker: start(), ready: Promise.resolve() }));
        const two: FakeWorker[] = [];
        multi.forEachLive(worker => {
            multi.markReady(worker);
            two.push(worker);
        });
        multi.markProof(two[1]);
        expect(multi.acquireForLongerCheck()).toBe(two[0]);
        multi.finishLongerCheck(two[0]);
        expect(multi.snapshot()[0]).toEqual({ status: 'idle', worker: two[0] });
        expect(multi.snapshot()[1]).toEqual({ status: 'busy', worker: two[1], work: { kind: 'proof' }, ready: true });

        // Single-worker pool shares the proof worker and restores proof state when longer check ends first.
        const single = new WorkerPlaces<FakeWorker, string>(start);
        single.initialize(1, () => ({ worker: start(), ready: Promise.resolve() }));
        const only = single.checkWorker()!;
        single.markReady(only);
        single.markProof(only);
        expect(single.acquireForLongerCheck()).toBe(only);
        expect(single.snapshot()[0]).toEqual({
            status: 'busy',
            worker: only,
            work: { kind: 'longer-check', with_proof: true },
            ready: true,
        });
        single.finishLongerCheck(only);
        expect(single.snapshot()[0]).toEqual({ status: 'busy', worker: only, work: { kind: 'proof' }, ready: true });
        single.finishProof(only);
        expect(single.snapshot()[0]).toEqual({ status: 'idle', worker: only });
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
