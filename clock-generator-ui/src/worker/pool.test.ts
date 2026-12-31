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
            { status: 'busy', worker: planner, work: { activity: { kind: 'plan' }, checking: false }, ready: false },
            { status: 'starting', worker: expect.objectContaining({ name: 'w2' }) },
        ]);

        const live: FakeWorker[] = [];
        places.forEachLive(worker => live.push(worker));
        expect(live.map(worker => worker.name)).toEqual(['w1', 'w2']);

        places.markReady(planner);
        places.markReady(live[1]);
        expect(places.isReady(planner)).toBe(true);
        expect(places.snapshot()).toEqual([
            { status: 'busy', worker: planner, work: { activity: { kind: 'plan' }, checking: false }, ready: true },
            { status: 'idle', worker: live[1] },
        ]);

        places.release(planner);
        expect(places.isPlanner(planner)).toBe(false);
        expect(places.snapshot()).toEqual([
            { status: 'idle', worker: planner },
            { status: 'idle', worker: live[1] },
        ]);
    });

    it('tracks active validation as busy through start, ready, transfer, generation overlap, and settlement', () => {
        const { start } = makeFactory();
        const places = new WorkerPlaces<FakeWorker, string>(start);
        places.initialize(1, () => ({ worker: start(), ready: Promise.resolve() }));
        const first: FakeWorker[] = [];
        places.forEachLive(worker => first.push(worker));
        const [w1] = first;
        places.markReady(w1);

        // Ready 1-worker pool: active check makes the place busy and unavailable as idle.
        expect(places.acquireForCheck()).toBe(w1);
        expect(places.hasAvailable()).toBe(false);
        expect(places.hasGenerationCapacity()).toBe(true);
        expect(places.snapshot()).toEqual([
            { status: 'busy', worker: w1, work: { activity: null, checking: true }, ready: true },
        ]);

        // Generation can share a checking place, and releasing generation keeps validation busy.
        expect(places.beginGenerationPlan()).toBe(w1);
        expect(places.snapshot()).toEqual([
            { status: 'busy', worker: w1, work: { activity: { kind: 'plan' }, checking: true }, ready: true },
        ]);
        places.release(w1);
        expect(places.snapshot()).toEqual([
            { status: 'busy', worker: w1, work: { activity: null, checking: true }, ready: true },
        ]);

        // Replacing and transferring onto a starting worker keeps it busy across markReady until settled.
        places.replaceWorker(w1);
        const transferred = places.transferCheckWorker()!;
        expect(transferred.name).toBe('w2');
        expect(places.snapshot()).toEqual([
            { status: 'busy', worker: transferred, work: { activity: null, checking: true }, ready: false },
        ]);
        places.markReady(transferred);
        expect(places.hasAvailable()).toBe(false);
        expect(places.snapshot()).toEqual([
            { status: 'busy', worker: transferred, work: { activity: null, checking: true }, ready: true },
        ]);

        places.finishCheck(transferred);
        expect(places.hasAvailable()).toBe(true);
        expect(places.snapshot()).toEqual([{ status: 'idle', worker: transferred }]);
    });

    it('falls back to idle capacity for checks and transfers when creation throws, and returns detached snapshots', () => {
        let allow_start = true;
        const { start } = makeFactory();
        const places = new WorkerPlaces<FakeWorker, string>(() => (allow_start ? start() : undefined));
        places.initialize(2, () => ({ worker: start(), ready: Promise.resolve() }));
        const live: FakeWorker[] = [];
        places.forEachLive(worker => {
            places.markReady(worker);
            live.push(worker);
        });
        const [w1, w2] = live;

        // Replace w1 while creation fails: slot 0 becomes free, slot 1 stays idle.
        allow_start = false;
        places.replaceWorker(w1);
        expect(places.snapshot()[0]).toEqual({ status: 'free' });
        expect(places.snapshot()[1]).toEqual({ status: 'idle', worker: w2 });

        // Both transferCheckWorker and acquireForCheck use idle slot 1 when slot 0 cannot start.
        expect(places.transferCheckWorker()).toBe(w2);
        expect(places.snapshot()[1]).toEqual({
            status: 'busy', worker: w2, work: { activity: null, checking: true }, ready: true,
        });
        places.finishCheck(w2);
        expect(places.acquireForCheck()).toBe(w2);

        // Mutating snapshot objects must not corrupt internal pool state.
        const copy = places.snapshot();
        (copy[1] as { status: string }).status = 'idle';
        expect(places.snapshot()[1].status).toBe('busy');

        // When all places are free and creation fails, both return undefined.
        places.replaceWorker(w2);
        expect(places.transferCheckWorker()).toBeUndefined();
        expect(places.acquireForCheck()).toBeUndefined();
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
        expect(empty.hasGenerationCapacity()).toBe(false);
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
        expect(places.snapshot()[0]).toEqual({ status: 'starting', worker: expect.objectContaining({ name: 'w4' }) });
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
        expect(multi.snapshot()[1]).toEqual({
            status: 'busy', worker: two[1], work: { activity: { kind: 'proof' }, checking: false }, ready: true,
        });

        // Single-worker pool shares the proof worker and restores proof state when longer check ends first.
        const single = new WorkerPlaces<FakeWorker, string>(start);
        single.initialize(1, () => ({ worker: start(), ready: Promise.resolve() }));
        const only_list: FakeWorker[] = [];
        single.forEachLive(worker => only_list.push(worker));
        const [only] = only_list;
        single.markReady(only);
        single.markProof(only);
        expect(single.acquireForLongerCheck()).toBe(only);
        expect(single.snapshot()[0]).toEqual({
            status: 'busy',
            worker: only,
            work: { activity: { kind: 'longer-check', with_proof: true }, checking: false },
            ready: true,
        });
        single.finishLongerCheck(only);
        expect(single.snapshot()[0]).toEqual({
            status: 'busy', worker: only, work: { activity: { kind: 'proof' }, checking: false }, ready: true,
        });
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
