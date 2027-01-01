/** Non-validation work currently running on a pool worker. */
export type WorkerActivity<T> =
    | { readonly kind: 'plan' }
    | { readonly kind: 'task'; readonly task: T }
    | { readonly kind: 'proof' }
    | { readonly kind: 'longer-check'; readonly with_proof: boolean };

/** What a busy generation pool worker is running right now (at least one of `activity` or `checking`). */
export type WorkerWork<T> =
    | { readonly activity: WorkerActivity<T>; readonly checking: boolean }
    | { readonly activity: null; readonly checking: true };

/**
 * The one state of a place in the worker pool.
 * States that cannot exist together — such as idle and busy, or free with a worker — cannot be written.
 */
export type WorkerPlace<W, T = unknown> =
    | { readonly status: 'free' }
    | { readonly status: 'starting'; readonly worker: W }
    | { readonly status: 'idle'; readonly worker: W }
    | { readonly status: 'busy'; readonly worker: W; readonly work: WorkerWork<T>; readonly ready: boolean };

interface PlaceSlot<W, T> {
    place: WorkerPlace<W, T>;
    /** Availability order for LIFO task dispatch; updated whenever a worker is released. */
    available_order: number;
    /** Dispatch order for active tasks, so progress keeps the order tasks started. */
    task_order: number;
}

function clonePlace<W, T>(place: WorkerPlace<W, T>): WorkerPlace<W, T> {
    if (place.status === 'free') return { status: 'free' };
    if (place.status === 'starting') return { status: 'starting', worker: place.worker };
    if (place.status === 'idle') return { status: 'idle', worker: place.worker };
    const work: WorkerWork<T> = place.work.activity === null
        ? { activity: null, checking: true }
        : { activity: { ...place.work.activity }, checking: place.work.checking };
    return { status: 'busy', worker: place.worker, work, ready: place.ready };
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

/** How long a generation runs before idle workers are stopped to return their memory. */
const IDLE_STOP_DELAY_MS = 2_000;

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
    private idle_stop_timer: ReturnType<typeof setTimeout> | null = null;
    private stop_idle_active = false;
    private keepIdle: (() => ReadonlySet<W>) | undefined;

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

    /** Detached snapshot of every place, for inspection without exposing mutable internal state. */
    snapshot(): readonly WorkerPlace<W, T>[] {
        return this.slots.map(slot => clonePlace(slot.place));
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

    /** Terminates every live worker, cancels any idle-stop timer, and drops all places. */
    terminateAll(): void {
        this.clearIdleStop();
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
            if (this.stop_idle_active && !this.keepIdle?.().has(worker)) {
                this.stopIdleSlot(slot);
            }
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

    /**
     * Claims a live worker for validation checks, replacing any active proof and starting a free place
     * when needed. Prefers the first place and falls back to any other available live or free place if
     * creation fails.
     */
    acquireForCheck(): W | undefined {
        this.replaceProof();
        if (this.slots.length === 0) return undefined;
        const target = this.pickCheckSlot(true);
        if (!target) return undefined;
        this.clearCheck();
        return this.markChecking(target);
    }

    /**
     * Transfers a displaced validation check onto a live place without starting another worker
     * (preferring the first place, then any other live place). Returns `undefined` if no live place exists.
     */
    transferCheckWorker(): W | undefined {
        const target = this.pickCheckSlot(false);
        if (!target) return undefined;
        this.clearCheck();
        return this.markChecking(target);
    }

    /** Clears validation state from `worker` once its check settles. */
    finishCheck(worker: W): void {
        const slot = this.slotOf(worker);
        if (!slot || slot.place.status !== 'busy' || !slot.place.work.checking) return;
        this.clearCheckOnSlot(slot);
    }

    /** Clears validation state from whichever place currently holds a check. */
    clearCheck(): void {
        for (const slot of this.slots) {
            if (slot.place.status === 'busy' && slot.place.work.checking) {
                this.clearCheckOnSlot(slot);
            }
        }
    }

    /**
     * Prepares the pool for a new generation (replacing any active proof and starting free places),
     * claims the planning worker while preserving any pending validation on that place, and starts
     * the 2-second idle-stop timer. `keepIdle` names workers that must stay while a proof is requested.
     */
    beginGenerationPlan(keepIdle?: () => ReadonlySet<W>): W | undefined {
        this.clearIdleStop();
        this.replaceProof();
        if (this.slots.length === 0) return undefined;
        for (const slot of this.slots) {
            if (slot.place.status === 'free' && this.startInSlot(slot) === undefined) break;
        }
        const planner_slot = this.slots[0].place.status !== 'free'
            ? this.slots[0]
            : this.slots.find(slot => slot.place.status !== 'free');
        if (!planner_slot || planner_slot.place.status === 'free') return undefined;
        const worker = this.assignActivity(planner_slot, { kind: 'plan' });
        this.keepIdle = keepIdle;
        this.idle_stop_timer = setTimeout(() => {
            this.idle_stop_timer = null;
            this.stop_idle_active = true;
            this.stopIdleNow();
        }, IDLE_STOP_DELAY_MS);
        return worker;
    }

    /** Stops unprotected idle places once the active generation has passed the 2-second delay. */
    stopIdle(): void {
        if (!this.stop_idle_active) return;
        this.stopIdleNow();
    }

    /**
     * Ends the generation's idle-stop window: clears the timer and proof protection, and stops any
     * remaining idle places if the generation had already passed 2 seconds.
     */
    endGeneration(): void {
        const should_stop = this.stop_idle_active;
        this.clearIdleStop();
        if (should_stop) this.stopIdleNow();
    }

    /** Resets available LIFO order to pool order once a pass plan arrives, keeping existing dispatch order. */
    resetAvailableOrder(): void {
        this.slots.forEach((slot, index) => {
            if (slot.place.status !== 'busy' || slot.place.work.activity === null) {
                slot.available_order = index;
            }
        });
        this.next_available_order = this.slots.length;
    }

    /** Whether at least one place is idle, starting, or free (not busy with any work, including validation). */
    hasAvailable(): boolean {
        return this.slots.some(slot => slot.place.status !== 'busy');
    }

    /**
     * Whether at least one place can accept a generation step: any free, starting, or idle place,
     * or a place holding only a pending validation check (generation and check share a worker).
     */
    hasGenerationCapacity(): boolean {
        return this.slots.some(slot => slot.place.status !== 'busy' || slot.place.work.activity === null);
    }

    /** Claims a place for a generation task, starting a free place only when none is live and idle. */
    acquireForTask(task: T): W | undefined {
        const slot = this.claimGenerationSlot();
        if (!slot) return undefined;
        slot.task_order = this.next_task_order++;
        return this.assignActivity(slot, { kind: 'task', task });
    }

    /** Claims a place to plan the next output-swing pass. */
    acquireForNextPassPlan(): W | undefined {
        const slot = this.claimGenerationSlot();
        if (!slot) return undefined;
        return this.assignActivity(slot, { kind: 'plan' });
    }

    /** Releases a worker from generation planning or task work, preserving any pending validation on it. */
    release(worker: W): void {
        const slot = this.slotOf(worker);
        if (!slot || slot.place.status !== 'busy' || slot.place.work.activity === null) return;
        const kind = slot.place.work.activity.kind;
        if (kind !== 'plan' && kind !== 'task') return;
        if (slot.place.work.checking) {
            slot.place = { status: 'busy', worker, work: { activity: null, checking: true }, ready: slot.place.ready };
        } else {
            slot.place = slot.place.ready ? { status: 'idle', worker } : { status: 'starting', worker };
        }
        slot.available_order = this.next_available_order++;
    }

    hasBusyTasks(): boolean {
        return this.slots.some(slot => slot.place.status === 'busy' && slot.place.work.activity?.kind === 'task');
    }

    /** Tasks currently running, in the order they were dispatched. */
    runningTasks(): T[] {
        const active: { order: number; task: T }[] = [];
        for (const slot of this.slots) {
            if (slot.place.status === 'busy' && slot.place.work.activity?.kind === 'task') {
                active.push({ order: slot.task_order, task: slot.place.work.activity.task });
            }
        }
        return active.sort((a, b) => a.order - b.order).map(item => item.task);
    }

    taskOf(worker: W): T | undefined {
        const place = this.slotOf(worker)?.place;
        return place?.status === 'busy' && place.work.activity?.kind === 'task' ? place.work.activity.task : undefined;
    }

    isPlanner(worker: W): boolean {
        const place = this.slotOf(worker)?.place;
        return place?.status === 'busy' && place.work.activity?.kind === 'plan';
    }

    /** Marks a live worker as running a post-generation priced proof, preserving any pending validation. */
    markProof(worker: W): void {
        const slot = this.slotOf(worker);
        if (!slot || slot.place.status === 'free') return;
        this.assignActivity(slot, { kind: 'proof' });
    }

    finishProof(worker: W): void {
        const slot = this.slotOf(worker);
        if (!slot || slot.place.status !== 'busy' || slot.place.work.activity === null) return;
        const { activity, checking } = slot.place.work;
        if (activity.kind === 'proof') {
            if (checking) {
                slot.place = { status: 'busy', worker, work: { activity: null, checking: true }, ready: slot.place.ready };
            } else {
                slot.place = slot.place.ready ? { status: 'idle', worker } : { status: 'starting', worker };
            }
            slot.available_order = this.next_available_order++;
        } else if (activity.kind === 'longer-check' && activity.with_proof) {
            slot.place = { ...slot.place, work: { activity: { kind: 'longer-check', with_proof: false }, checking } };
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
                return this.assignActivity(slot, { kind: 'longer-check', with_proof: false });
            }
        }
        for (let i = this.slots.length - 1; i >= 0; i--) {
            const slot = this.slots[i];
            if (slot.place.status === 'free') {
                const worker = this.startInSlot(slot);
                if (!worker) break;
                return this.assignActivity(slot, { kind: 'longer-check', with_proof: false });
            }
        }
        for (let i = this.slots.length - 1; i >= 0; i--) {
            const slot = this.slots[i];
            if (slot.place.status === 'busy' && !slot.place.work.checking && slot.place.work.activity?.kind === 'proof') {
                return this.assignActivity(slot, { kind: 'longer-check', with_proof: true });
            }
        }
        return undefined;
    }

    finishLongerCheck(worker: W): void {
        const slot = this.slotOf(worker);
        if (!slot || slot.place.status !== 'busy' || slot.place.work.activity?.kind !== 'longer-check') return;
        const { with_proof } = slot.place.work.activity;
        const { checking } = slot.place.work;
        if (with_proof) {
            slot.place = { status: 'busy', worker, work: { activity: { kind: 'proof' }, checking }, ready: slot.place.ready };
        } else if (checking) {
            slot.place = { status: 'busy', worker, work: { activity: null, checking: true }, ready: slot.place.ready };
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
            && (place.work.activity?.kind === 'proof'
                || (place.work.activity?.kind === 'longer-check' && place.work.activity.with_proof)));
    }

    /**
     * Replaces every worker busy with generation planning or tasks (except `except`, if given),
     * and releases `except` back to idle/starting/checking so no generation work stays attached.
     */
    replaceGenerationBusy(except?: W): void {
        this.replaceMatching(place => place.status === 'busy'
            && (place.work.activity?.kind === 'plan' || place.work.activity?.kind === 'task')
            && place.worker !== except);
        if (except !== undefined) this.release(except);
    }

    private slotOf(worker: W): PlaceSlot<W, T> | undefined {
        return this.slots.find(slot => slot.place.status !== 'free' && slot.place.worker === worker);
    }

    private readyOf(place: Exclude<WorkerPlace<W, T>, { status: 'free' }>): boolean {
        return place.status === 'idle' || (place.status === 'busy' && place.ready);
    }

    private checkingOf(place: Exclude<WorkerPlace<W, T>, { status: 'free' }>): boolean {
        return place.status === 'busy' && place.work.checking;
    }

    private assignActivity(slot: PlaceSlot<W, T>, activity: WorkerActivity<T>): W {
        if (slot.place.status === 'free') throw new Error('Cannot assign work to a free place');
        const worker = slot.place.worker;
        const ready = this.readyOf(slot.place);
        const checking = this.checkingOf(slot.place);
        slot.place = { status: 'busy', worker, work: { activity, checking }, ready };
        return worker;
    }

    private markChecking(slot: PlaceSlot<W, T>): W {
        if (slot.place.status === 'free') throw new Error('Cannot run check on a free place');
        const worker = slot.place.worker;
        const ready = this.readyOf(slot.place);
        const activity = slot.place.status === 'busy' ? slot.place.work.activity : null;
        slot.place = { status: 'busy', worker, work: activity === null ? { activity: null, checking: true } : { activity, checking: true }, ready };
        return worker;
    }

    private clearCheckOnSlot(slot: PlaceSlot<W, T>): void {
        if (slot.place.status !== 'busy' || !slot.place.work.checking) return;
        const { worker, ready, work } = slot.place;
        if (work.activity !== null) {
            slot.place = { status: 'busy', worker, work: { activity: work.activity, checking: false }, ready };
        } else {
            slot.place = ready ? { status: 'idle', worker } : { status: 'starting', worker };
            slot.available_order = this.next_available_order++;
            if (ready && this.stop_idle_active && !this.keepIdle?.().has(worker)) {
                this.stopIdleSlot(slot);
            }
        }
    }

    private clearIdleStop(): void {
        if (this.idle_stop_timer !== null) {
            clearTimeout(this.idle_stop_timer);
            this.idle_stop_timer = null;
        }
        this.stop_idle_active = false;
        this.keepIdle = undefined;
    }

    private stopIdleNow(): void {
        let protected_workers: ReadonlySet<W> | undefined;
        for (const slot of this.slots) {
            if (slot.place.status !== 'idle') continue;
            protected_workers ??= this.keepIdle?.();
            if (protected_workers?.has(slot.place.worker)) continue;
            this.stopIdleSlot(slot);
        }
    }

    private stopIdleSlot(slot: PlaceSlot<W, T>): void {
        if (slot.place.status !== 'idle') return;
        const { worker } = slot.place;
        slot.place = { status: 'free' };
        slot.available_order = this.next_available_order++;
        worker.terminate();
    }

    private pickCheckSlot(allow_start: boolean): PlaceSlot<W, T> | undefined {
        const first = this.slots[0];
        if (!first) return undefined;
        if (first.place.status !== 'free') return first;
        if (allow_start && this.startInSlot(first) !== undefined) return first;
        // Fall back to another live place (idle/starting first, then any other live place).
        // If `first` was free and creation already failed above, do not retry worker creation here.
        for (const slot of this.slots) {
            if (slot.place.status === 'idle' || slot.place.status === 'starting') return slot;
        }
        for (const slot of this.slots) {
            if (slot.place.status !== 'free') return slot;
        }
        return undefined;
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

    private claimGenerationSlot(): PlaceSlot<W, T> | undefined {
        // Prefer live idle/starting places in LIFO order.
        let best: PlaceSlot<W, T> | undefined;
        for (const slot of this.slots) {
            if (slot.place.status === 'idle' || slot.place.status === 'starting') {
                if (!best || slot.available_order > best.available_order) best = slot;
            }
        }
        if (best) return best;
        // Next, start a free place rather than queuing a generation step behind a synchronous
        // validation check on another worker (step order is independent of which worker runs it).
        for (let i = this.slots.length - 1; i >= 0; i--) {
            const slot = this.slots[i];
            if (slot.place.status === 'free') {
                if (this.startInSlot(slot) !== undefined) return slot;
                break;
            }
        }
        // Finally, share a live place holding only a pending validation check when no other capacity exists.
        for (const slot of this.slots) {
            if (slot.place.status === 'busy' && slot.place.work.activity === null) {
                if (!best || slot.available_order > best.available_order) best = slot;
            }
        }
        return best;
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
