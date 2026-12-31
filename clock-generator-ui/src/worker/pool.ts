/** What a busy generation pool worker is running right now. */
export type WorkerWork<T> =
    | { kind: 'plan' }
    | { kind: 'task'; task: T }
    | { kind: 'proof' }
    | { kind: 'longer-check'; with_proof: boolean };

/**
 * The one state of a place in the worker pool.
 * States that cannot exist together — such as idle and busy, or free with a worker — cannot be written.
 */
export type WorkerPlace<W, T = unknown> =
    | { status: 'free' }
    | { status: 'starting'; worker: W }
    | { status: 'idle'; worker: W }
    | { status: 'busy'; worker: W; work: WorkerWork<T>; ready: boolean };

interface PlaceSlot<W, T> {
    place: WorkerPlace<W, T>;
    /** Availability order for LIFO task dispatch; updated whenever a worker is released. */
    available_order: number;
    /** Dispatch order for active tasks, so progress keeps the order tasks started. */
    task_order: number;
}

/**
 * What a worker that stopped unexpectedly ends: the check waiting on it, the
 * generation on screen, and whether it is replaced: only once it had started, so a worker that cannot load is not
 * started again and again.
 */
export function crashOutcome({ started, is_check_worker, run_on_screen }: {
    started: boolean;
    is_check_worker: boolean;
    run_on_screen: boolean;
}): { settle_check: boolean; end_run: boolean; replace: boolean } {
    return { settle_check: is_check_worker, end_run: run_on_screen, replace: started };
}

/**
 * Single owner of the generation worker places.
 * Callers ask for a worker by intent instead of reading or indexing a pool array;
 * free places count as capacity and start a worker when needed.
 */
export class WorkerPlaces<W extends { terminate(): void }, T = unknown> {
    private slots: PlaceSlot<W, T>[] = [];
    private next_available_order = 0;
    private next_task_order = 0;
    private startWorker: () => W | undefined;

    constructor(startWorker: () => W | undefined = () => undefined, initial_capacity = 0) {
        this.startWorker = startWorker;
        for (let i = 0; i < initial_capacity; i++) {
            this.slots.push({ place: { status: 'free' }, available_order: i, task_order: 0 });
        }
        this.next_available_order = initial_capacity;
    }

    setStarter(startWorker: () => W | undefined): void {
        this.startWorker = startWorker;
    }

    get capacity(): number {
        return this.slots.length;
    }

    /** Current state of every place, for inspection without exposing mutable storage. */
    snapshot(): readonly WorkerPlace<W, T>[] {
        return this.slots.map(slot => slot.place);
    }

    /** Terminates any existing workers and starts `count` fresh places in `starting` state. */
    initialize<R>(count: number, startInitial: () => { worker: W; ready: R }): R[] {
        this.terminateAll();
        const readies: R[] = [];
        for (let i = 0; i < count; i++) {
            const { worker, ready } = startInitial();
            this.slots.push({ place: { status: 'starting', worker }, available_order: i, task_order: 0 });
            readies.push(ready);
        }
        this.next_available_order = count;
        this.next_task_order = 0;
        return readies;
    }

    /** Terminates every live worker and drops all places. */
    terminateAll(): void {
        const live = this.slots.flatMap(slot => slot.place.status === 'free' ? [] : [slot.place.worker]);
        this.slots = [];
        this.next_available_order = 0;
        this.next_task_order = 0;
        for (const worker of live) worker.terminate();
    }

    owns(worker: W): boolean {
        return this.slotOf(worker) !== undefined;
    }

    isReady(worker: W): boolean {
        const place = this.slotOf(worker)?.place;
        return place !== undefined && (place.status === 'idle' || (place.status === 'busy' && place.ready));
    }

    markReady(worker: W): void {
        const slot = this.slotOf(worker);
        if (!slot) return;
        if (slot.place.status === 'starting') {
            slot.place = { status: 'idle', worker };
        } else if (slot.place.status === 'busy' && !slot.place.ready) {
            slot.place = { ...slot.place, ready: true };
        }
    }

    /** Returns whether a live worker had completed startup, or `null` if it is no longer owned. */
    crashInfo(worker: W): { started: boolean } | null {
        const place = this.slotOf(worker)?.place;
        if (!place || place.status === 'free') return null;
        return { started: place.status === 'idle' || (place.status === 'busy' && place.ready) };
    }

    /** Terminates a worker that failed before startup finished and leaves its place `free` without retrying. */
    freeFailedStart(worker: W): boolean {
        const slot = this.slotOf(worker);
        if (!slot || slot.place.status === 'free') return false;
        slot.place = { status: 'free' };
        slot.available_order = this.next_available_order++;
        worker.terminate();
        return true;
    }

    forEachLive(visit: (worker: W) => void): void {
        for (const slot of this.slots) {
            if (slot.place.status !== 'free') visit(slot.place.worker);
        }
    }

    /** The live worker in the dedicated check place, if any, without starting a free place. */
    checkWorker(): W | undefined {
        const first = this.slots[0]?.place;
        return first && first.status !== 'free' ? first.worker : undefined;
    }

    /** Ensures a live worker for validation checks, replacing any active proof and starting a free place if needed. */
    acquireForCheck(): W | undefined {
        this.replaceProof();
        if (this.slots.length === 0) return undefined;
        const first = this.slots[0];
        if (first.place.status === 'free') return this.startInSlot(first);
        return first.place.worker;
    }

    /**
     * Prepares the pool for a new generation (replacing any active proof and starting free places)
     * and claims the planning worker.
     */
    beginGenerationPlan(): W | undefined {
        this.replaceProof();
        if (this.slots.length === 0) return undefined;
        for (const slot of this.slots) {
            if (slot.place.status === 'free') this.startInSlot(slot);
        }
        const planner_slot = this.slots[0].place.status !== 'free'
            ? this.slots[0]
            : this.slots.find(slot => slot.place.status !== 'free');
        if (!planner_slot || planner_slot.place.status === 'free') return undefined;
        const worker = planner_slot.place.worker;
        const ready = planner_slot.place.status === 'idle' || (planner_slot.place.status === 'busy' && planner_slot.place.ready);
        planner_slot.place = { status: 'busy', worker, work: { kind: 'plan' }, ready };
        return worker;
    }

    /** Resets available LIFO order to pool order once a pass plan arrives, keeping existing dispatch order. */
    resetAvailableOrder(): void {
        this.slots.forEach((slot, index) => {
            if (slot.place.status !== 'busy') slot.available_order = index;
        });
        this.next_available_order = this.slots.length;
    }

    /** Whether at least one place is idle, starting, or free (free places count as capacity). */
    hasAvailable(): boolean {
        return this.slots.some(slot => slot.place.status !== 'busy');
    }

    /** Claims an available place for a generation task, starting a free place only when none is live. */
    acquireForTask(task: T): W | undefined {
        const claimed = this.claimAvailable();
        if (!claimed) return undefined;
        claimed.slot.place = { status: 'busy', worker: claimed.worker, work: { kind: 'task', task }, ready: claimed.ready };
        claimed.slot.task_order = this.next_task_order++;
        return claimed.worker;
    }

    /** Claims an available place to plan the next output-swing pass. */
    acquireForNextPassPlan(): W | undefined {
        const claimed = this.claimAvailable();
        if (!claimed) return undefined;
        claimed.slot.place = { status: 'busy', worker: claimed.worker, work: { kind: 'plan' }, ready: claimed.ready };
        return claimed.worker;
    }

    /** Releases a worker from generation planning or task work back to `idle` or `starting`. */
    release(worker: W): void {
        const slot = this.slotOf(worker);
        if (!slot || slot.place.status !== 'busy') return;
        if (slot.place.work.kind !== 'plan' && slot.place.work.kind !== 'task') return;
        slot.place = slot.place.ready ? { status: 'idle', worker } : { status: 'starting', worker };
        slot.available_order = this.next_available_order++;
    }

    hasBusyTasks(): boolean {
        return this.slots.some(slot => slot.place.status === 'busy' && slot.place.work.kind === 'task');
    }

    /** Tasks currently running, in the order they were dispatched. */
    runningTasks(): T[] {
        return this.slots
            .filter((slot): slot is PlaceSlot<W, T> & { place: { status: 'busy'; worker: W; work: { kind: 'task'; task: T }; ready: boolean } } =>
                slot.place.status === 'busy' && slot.place.work.kind === 'task')
            .sort((a, b) => a.task_order - b.task_order)
            .map(slot => slot.place.work.task);
    }

    taskOf(worker: W): T | undefined {
        const place = this.slotOf(worker)?.place;
        return place?.status === 'busy' && place.work.kind === 'task' ? place.work.task : undefined;
    }

    isPlanner(worker: W): boolean {
        const place = this.slotOf(worker)?.place;
        return place?.status === 'busy' && place.work.kind === 'plan';
    }

    /** Marks a live worker as running a post-generation priced proof. */
    markProof(worker: W): void {
        const slot = this.slotOf(worker);
        if (!slot || slot.place.status === 'free') return;
        const ready = slot.place.status === 'idle' || (slot.place.status === 'busy' && slot.place.ready);
        slot.place = { status: 'busy', worker, work: { kind: 'proof' }, ready };
    }

    finishProof(worker: W): void {
        const slot = this.slotOf(worker);
        if (!slot || slot.place.status !== 'busy') return;
        if (slot.place.work.kind === 'proof') {
            slot.place = slot.place.ready ? { status: 'idle', worker } : { status: 'starting', worker };
            slot.available_order = this.next_available_order++;
        } else if (slot.place.work.kind === 'longer-check' && slot.place.work.with_proof) {
            slot.place = { ...slot.place, work: { kind: 'longer-check', with_proof: false } };
        }
    }

    /**
     * Claims a worker for an independent manual longer check, preferring a live non-proof place
     * from the back of the pool, then a free place, and falling back to a proof worker only when
     * no other place exists.
     */
    acquireForLongerCheck(): W | undefined {
        for (let i = this.slots.length - 1; i >= 0; i--) {
            const slot = this.slots[i];
            if (slot.place.status === 'idle' || slot.place.status === 'starting') {
                const worker = slot.place.worker;
                const ready = slot.place.status === 'idle';
                slot.place = { status: 'busy', worker, work: { kind: 'longer-check', with_proof: false }, ready };
                return worker;
            }
        }
        for (let i = this.slots.length - 1; i >= 0; i--) {
            const slot = this.slots[i];
            if (slot.place.status === 'free') {
                const worker = this.startInSlot(slot);
                if (!worker) continue;
                slot.place = { status: 'busy', worker, work: { kind: 'longer-check', with_proof: false }, ready: false };
                return worker;
            }
        }
        for (let i = this.slots.length - 1; i >= 0; i--) {
            const slot = this.slots[i];
            if (slot.place.status === 'busy' && slot.place.work.kind === 'proof') {
                const worker = slot.place.worker;
                slot.place = { status: 'busy', worker, work: { kind: 'longer-check', with_proof: true }, ready: slot.place.ready };
                return worker;
            }
        }
        return undefined;
    }

    finishLongerCheck(worker: W): void {
        const slot = this.slotOf(worker);
        if (!slot || slot.place.status !== 'busy' || slot.place.work.kind !== 'longer-check') return;
        if (slot.place.work.with_proof) {
            slot.place = { status: 'busy', worker, work: { kind: 'proof' }, ready: slot.place.ready };
        } else {
            slot.place = slot.place.ready ? { status: 'idle', worker } : { status: 'starting', worker };
            slot.available_order = this.next_available_order++;
        }
    }

    /** Terminates `worker` and starts a fresh worker in its place. */
    replaceWorker(worker: W): void {
        this.replaceMatching(place => place.status !== 'free' && place.worker === worker);
    }

    /** Replaces every worker currently running a priced proof so new work does not wait behind it. */
    replaceProof(): void {
        this.replaceMatching(place => place.status === 'busy'
            && (place.work.kind === 'proof' || (place.work.kind === 'longer-check' && place.work.with_proof)));
    }

    /**
     * Replaces every worker busy with generation planning or tasks (except `except`, if given),
     * and releases `except` back to idle/starting so no generation work stays attached.
     */
    replaceGenerationBusy(except?: W): void {
        this.replaceMatching(place => place.status === 'busy'
            && (place.work.kind === 'plan' || place.work.kind === 'task')
            && place.worker !== except);
        if (except !== undefined) this.release(except);
    }

    private slotOf(worker: W): PlaceSlot<W, T> | undefined {
        return this.slots.find(slot => slot.place.status !== 'free' && slot.place.worker === worker);
    }

    private startInSlot(slot: PlaceSlot<W, T>): W | undefined {
        let worker: W | undefined;
        try {
            worker = this.startWorker();
        } catch {
            return undefined;
        }
        if (worker === undefined) return undefined;
        slot.place = { status: 'starting', worker };
        slot.available_order = this.next_available_order++;
        return worker;
    }

    private claimAvailable(): { slot: PlaceSlot<W, T>; worker: W; ready: boolean } | undefined {
        let best: PlaceSlot<W, T> | undefined;
        for (const slot of this.slots) {
            if (slot.place.status === 'idle' || slot.place.status === 'starting') {
                if (!best || slot.available_order > best.available_order) best = slot;
            }
        }
        if (best && (best.place.status === 'idle' || best.place.status === 'starting')) {
            return { slot: best, worker: best.place.worker, ready: best.place.status === 'idle' };
        }
        for (let i = this.slots.length - 1; i >= 0; i--) {
            const slot = this.slots[i];
            if (slot.place.status === 'free') {
                const worker = this.startInSlot(slot);
                if (worker !== undefined) return { slot, worker, ready: false };
            }
        }
        return undefined;
    }

    private replaceMatching(match: (place: WorkerPlace<W, T>) => boolean): void {
        const targets: { slot: PlaceSlot<W, T>; worker: W }[] = [];
        for (const slot of this.slots) {
            if (slot.place.status !== 'free' && match(slot.place)) {
                targets.push({ slot, worker: slot.place.worker });
            }
        }
        if (targets.length === 0) return;
        // Terminate while old places are still owned so synchronous termination hooks see consistent ownership,
        // then install the replacements in place.
        const replacements: { slot: PlaceSlot<W, T>; next: W | undefined }[] = [];
        for (const { slot, worker } of targets) {
            worker.terminate();
            let next: W | undefined;
            try {
                next = this.startWorker();
            } catch {
                next = undefined;
            }
            replacements.push({ slot, next });
        }
        for (const { slot, next } of replacements) {
            slot.place = next === undefined ? { status: 'free' } : { status: 'starting', worker: next };
            slot.available_order = this.next_available_order++;
        }
    }
}
