/**
 * The tick ledger: every tick a generation simulates, counted to the purpose of the run it belongs to and to the loop
 * that ran it. A caller reads the count where it likes: the sink of `withTickLedger` is given it once the work ends. The
 * ledger has a switch of its own, as the maker log has, and writes nothing to a log.
 *
 * Off unless a caller opens a ledger with `withTickLedger`: with none open nothing is counted, no row is built, and
 * nothing a generation computes changes. The ledger only reads the runs a generation makes; it never asks for one.
 *
 * Four words tell what a tick was for:
 * - the maker: the generator's slot that asked for the run (`withTickMaker`), or none where no maker was running.
 * - the purpose: the question the run answered (`TickPurpose`). A run sets its purpose with `withTickPurpose`.
 * - the stage: where in its run the tick fell: `prepare`, `warm_up` or `judged`.
 * - the loop: which tick loop of the engine ran it (`TickLoop`). The stage follows from the loop, and the loops of a
 *   stage can be told apart. `judged` holds the ticks of the recorded run (`simulate_step`), and also those of the loops
 *   that judge a clock without a run of that kind: the loss trials and the proof of every start phase. A reader that
 *   wants the recorded ticks alone takes the loop `simulate_step`.
 *
 * The count is added to the ledger when a loop ends, never in a tick: a loop that stops with an error is counted at the
 * moment the ledger closes, from the ticks it had run by then.
 *
 * A purpose is set around the work that asks for a run. The scopes nest; a tick goes to the innermost purpose, unless an
 * outer scope claims its ticks (`claim: true`): then every run inside goes to that purpose. A check that is made of
 * several kinds of run (the quick trial, the trials on the copies) claims, so that its row holds its whole cost.
 */

/** What a run was made for */
export const TICK_PURPOSES = [
    // the planning run of a clock: the crafting cycle and the windows are read off it
    "planning",
    // the checks of a clock made of its windows alone (`runAsBuiltCheck`)
    "first_span", "long_run", "start_phase",
    // a clock-only check of a search that makes no long run
    "quick_trial",
    // what a clock is tried on after its check
    "trial_one_copy", "trial_copies", "shared_lane_check",
    "priced_proof",
    // what only a log asks for: the repeat check runs a clock again on its narrowed windows
    "repeat_check",
    // the checks that a clock is judged by besides the above
    "start_dependence", "wakeups_from_starts",
    // the runs that make or try the windows of a clock: a window moved a tick, the windows read off a run of the output
    // inserters alone, the search of the full-hand windows, the fuel a clock's run burns
    "margin_check", "window_derivation", "pitch_pickups", "fuel_view",
    // the check of a configuration alone (`validateConfig`), which makes no clock
    "config_check",
    // what a blast job checks on a generation's result after it returns: its properties and job checks (blast-log.ts `jobChecked`)
    "job_check",
    // a tick no scope gave a purpose: a fault of the ledger, the tests have none
    "no_purpose",
] as const;

export type TickPurpose = (typeof TICK_PURPOSES)[number];

/** Where in a run a tick fell */
export type TickStage = "prepare" | "warm_up" | "judged";

/** The tick loops of the engine, in the order a count lists them */
export const TICK_LOOPS = ["prepare_step", "warmup_step", "simulate_step", "loss_trials", "phase_proof", "priced_proof_step"] as const;

export type TickLoop = (typeof TICK_LOOPS)[number];

/** The stage of each loop */
export const TICK_STAGE_OF_LOOP: Record<TickLoop, TickStage> = {
    prepare_step: "prepare",
    warmup_step: "warm_up",
    simulate_step: "judged",
    loss_trials: "judged",
    phase_proof: "judged",
    priced_proof_step: "judged",
};

/** The ticks and runs of one maker and purpose in one loop */
export interface TickLedgerRow {
    /** The maker the runs were made inside (`withTickMaker`); null where no maker was running */
    maker: string | null;
    purpose: TickPurpose;
    stage: TickStage;
    loop: TickLoop;
    /** Loops that ran: a loop that ran no tick counts a run too */
    runs: number;
    ticks: number;
    left_out?: number;
    credited_ticks?: number;
}

export interface CutReasons {
    not_keyed: number;
    no_repeat: number;
    inexact_repeat: number;
    refused_quiet: number;
    jumped: number;
}

export const emptyCutReasons = (): CutReasons => ({ not_keyed: 0, no_repeat: 0, inexact_repeat: 0, refused_quiet: 0, jumped: 0 });

/**
 * What a warm-up gave, read against the judged cycle (the first window cycle of the recorded run that follows it):
 * - `found`: a warm-up window cycle gave the same output as the judged cycle (`cycle`, counted from 1).
 * - `none`: no window cycle the warm-up ran did.
 * - `no_warm_up`: the warm-up was asked for no whole window cycle, so it has none to read.
 * - `not_judged`: the run gave no judged cycle (it was shorter than a window cycle, or an error ended it).
 * - `not_whole`: the window cycle is not a whole number of ticks, so its output is not counted by the window cycle.
 * - `no_output`: the build has no output inserter to read.
 */
export const SHADOW_OUTCOMES = ["found", "none", "no_warm_up", "not_judged", "not_whole", "no_output"] as const;

export type ShadowOutcome = (typeof SHADOW_OUTCOMES)[number];

/** The warm-ups of one maker and purpose that ended in the same way: a count by cycle, never a line a run */
export interface TickShadowRow {
    maker: string | null;
    purpose: TickPurpose;
    outcome: ShadowOutcome;
    /** The first warm-up window cycle (from 1) whose output equals the judged cycle's; null unless `found` */
    cycle: number | null;
    /** Whether every window cycle the warm-up ran after `cycle` gave that output too; false unless `found` */
    stays: boolean;
    /** The window cycles the warm-up ran in whole (fewer than asked where it stopped at its repeat) */
    ran: number;
    /** The whole window cycles the warm-up was asked for */
    asked: number;
    runs: number;
}

/** What a ledger counted */
export interface TickLedgerCount {
    /** By maker (none first, then by name), by purpose, then by loop, in the order of `TICK_PURPOSES` and `TICK_LOOPS`; a row only where a loop ran */
    rows: TickLedgerRow[];
    cut_reasons: CutReasons;
    /** Runs the run memo handed out again, by the maker and purpose that asked: runs asked with no tick simulated */
    memo_hits: { maker: string | null; purpose: TickPurpose; hits: number }[];
    /** The shadow count: every warm-up run, by maker, purpose and outcome (the runs of a maker and purpose add up to the `warmup_step` rows of it) */
    shadows: TickShadowRow[];
    /**
     * The ticks by bucket and maker, where work named a bucket (`withTickBucket`: the staged generation's layer and pass); absent where none
     * did, so that a count without buckets is what it always was. A tick outside every bucket is in the bucket `null`.
     */
    buckets?: TickBucketRow[];
}

/** The ticks and loop runs of one bucket and maker (`withTickBucket`) */
export interface TickBucketRow {
    bucket: string | null;
    maker: string | null;
    runs: number;
    ticks: number;
}

export type TickLedgerSink = (count: TickLedgerCount) => void;

/** A loop in progress; `close` counts it */
export interface OpenTickLoop {
    close(): void;
}

interface OpenLoop extends OpenTickLoop {
    bucket: string | null;
    maker: string | null;
    purpose: TickPurpose;
    loop: TickLoop;
    ticks: () => number;
    left_out: number;
    credited_ticks: number;
}

interface Scope {
    sink: TickLedgerSink;
    rows: Map<string, TickLedgerRow>;
    cut_reasons: CutReasons;
    read_shadows: boolean;
    memo_hits: Map<string, { maker: string | null; purpose: TickPurpose; hits: number }>;
    shadows: Map<string, TickShadowRow>;
    /** The shadows begun and not finished */
    shadows_open: Set<() => void>;
    /** The loops begun and not ended */
    open: Set<OpenLoop>;
    /** The bucket the work now running counts to (`withTickBucket`); null outside every bucket */
    bucket: string | null;
    /** The ticks by bucket and maker; set once work names a bucket */
    buckets: Map<string, TickBucketRow> | undefined;
    /** The maker whose work is now running */
    maker: string | null;
    /** Whether the maker is held: work inside it counts to it whatever maker it names (`withTickMaker`, `held`) */
    maker_held: boolean;
    /** The purpose of the work now running */
    purpose: TickPurpose;
    /** Whether the work now running is inside a scope that claims every run in it */
    claimed: boolean;
}

/** The ledger being made: set while a generation that asked for one runs, as the maker log's is */
let scope: Scope | undefined;

/** Actual cumulative simulator work, including a loop whose progress has not yet been posted to the ledger. */
export function ticksSoFar(): number | null {
    if (scope === undefined) return null;
    let ticks = 0;
    for (const row of scope.rows.values()) ticks += row.ticks;
    for (const loop of scope.open) ticks += loop.ticks();
    return ticks;
}

interface RunWork {
    open: number;
    loops: Set<TickLoop>;
    ticks: number;
    valid: boolean;
}

let sampled_run: RunWork | undefined;

/** Reads the actual work of one sampled run, independently of any external tick ledger. */
export function withSampledRunWork<T>(work: () => T): { result: T; ticks: number | undefined } {
    if (sampled_run !== undefined) {
        sampled_run.valid = false;
        return { result: work(), ticks: undefined };
    }
    const run: RunWork = { open: 0, loops: new Set(), ticks: 0, valid: true };
    sampled_run = run;
    try {
        const result = work();
        const measured = run.valid && run.open === 0 && run.loops.has("prepare_step") && run.loops.has("warmup_step") && run.loops.has("simulate_step");
        return { result, ticks: measured ? run.ticks : undefined };
    } finally {
        sampled_run = undefined;
    }
}

function sampledRunLoop(run: RunWork, loop: TickLoop, ticks: () => number): OpenTickLoop {
    run.open++;
    run.loops.add(loop);
    let closed = false;
    return { close: () => {
        if (closed) return;
        closed = true;
        const executed = ticks();
        if (!Number.isSafeInteger(executed) || executed < 0 || loop === "loss_trials" || loop === "phase_proof") run.valid = false;
        run.ticks += executed;
        run.open--;
    } };
}

/** Whether a ledger is open: where none is, build no row and count nothing */
export function tickLedgerOn(): boolean {
    return scope !== undefined;
}

/** The key of a maker in a row: the null maker has a key no maker's name can have */
export function tickLedgerReadsShadows(): boolean {
    return scope?.read_shadows === true;
}

export function countCutReasons(reasons: CutReasons | undefined): void {
    if (scope === undefined || reasons === undefined) return;
    const totals = scope.cut_reasons;
    for (const reason of Object.keys(totals) as (keyof CutReasons)[]) totals[reason] += reasons[reason];
}

const makerKey = (maker: string | null): string => maker === null ? "" : `maker:${maker}`;

/** Until the first named bucket, the existing rows all belong to the null bucket. */
function unbucketedRows(own: Scope): Map<string, TickBucketRow> {
    const buckets = new Map<string, TickBucketRow>();
    for (const { maker, runs, ticks } of own.rows.values()) {
        const key = `/${makerKey(maker)}`;
        const row = buckets.get(key);
        if (row === undefined) buckets.set(key, { bucket: null, maker, runs, ticks });
        else { row.runs += runs; row.ticks += ticks; }
    }
    return buckets;
}

function count(own: Scope, bucket: string | null, maker: string | null, purpose: TickPurpose, loop: TickLoop, ticks: number, left_out: number, credited_ticks: number): void {
    if (own.buckets !== undefined) {
        const bucket_key = `${bucket === null ? "" : `bucket:${bucket}`}/${makerKey(maker)}`;
        const counted = own.buckets.get(bucket_key);
        if (counted === undefined) own.buckets.set(bucket_key, { bucket, maker, runs: 1, ticks });
        else { counted.runs++; counted.ticks += ticks; }
    }
    const key = `${makerKey(maker)}/${purpose}/${loop}`;
    const row = own.rows.get(key);
    if (row === undefined) {
        own.rows.set(key, { maker, purpose, stage: TICK_STAGE_OF_LOOP[loop], loop, runs: 1, ticks, ...(left_out > 0 && { left_out }),
            ...(credited_ticks > 0 && { credited_ticks }) });
    } else {
        row.runs++;
        row.ticks += ticks;
        if (left_out > 0) row.left_out = (row.left_out ?? 0) + left_out;
        if (credited_ticks > 0) row.credited_ticks = (row.credited_ticks ?? 0) + credited_ticks;
    }
}

/**
 * Runs `work` with a ledger open, then gives the sink the count. Without a sink it runs `work` as it is. The ledger is not
 * nested: a generation inside another's `work` counts to the first.
 */
export function withTickLedger<T>(sink: TickLedgerSink | undefined, work: () => T, options: { read_shadows?: boolean } = {}): T {
    if (sink === undefined || scope !== undefined) return work();
    const own: Scope = { sink, rows: new Map(), cut_reasons: emptyCutReasons(), read_shadows: options.read_shadows !== false, memo_hits: new Map(), shadows: new Map(), shadows_open: new Set(), open: new Set(), bucket: null, buckets: undefined, maker: null, maker_held: false,
        purpose: "no_purpose", claimed: false };
    scope = own;
    try {
        return work();
    } finally {
        scope = undefined;
        // a loop that an error left open is counted as far as it went
        for (const open of own.open) count(own, open.bucket, open.maker, open.purpose, open.loop, open.ticks(), open.left_out, open.credited_ticks);
        own.open.clear();
        // a warm-up whose run an error ended before its judged cycle is counted as one with none
        for (const finish of [...own.shadows_open]) finish();
        const purposeOrder = (purpose: TickPurpose) => TICK_PURPOSES.indexOf(purpose);
        // the order does not depend on the order the runs were made in: two counts of one generation are the same
        const makerOrder = (a: string | null, b: string | null) => a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1;
        sink({
            cut_reasons: own.cut_reasons,
            rows: [...own.rows.values()].sort((a, b) => makerOrder(a.maker, b.maker) || purposeOrder(a.purpose) - purposeOrder(b.purpose)
                || TICK_LOOPS.indexOf(a.loop) - TICK_LOOPS.indexOf(b.loop)),
            memo_hits: [...own.memo_hits.values()].sort((a, b) => makerOrder(a.maker, b.maker) || purposeOrder(a.purpose) - purposeOrder(b.purpose)),
            shadows: [...own.shadows.values()].sort((a, b) => makerOrder(a.maker, b.maker) || purposeOrder(a.purpose) - purposeOrder(b.purpose)
                || SHADOW_OUTCOMES.indexOf(a.outcome) - SHADOW_OUTCOMES.indexOf(b.outcome) || (a.cycle ?? 0) - (b.cycle ?? 0)
                || Number(a.stays) - Number(b.stays) || a.ran - b.ran || a.asked - b.asked),
            ...(own.buckets !== undefined && { buckets: bucketsInOrder(own.buckets.values()) }),
        });
    }
}

/** The bucket rows in an order that does not depend on the order the runs were made in */
function bucketsInOrder(rows: Iterable<TickBucketRow>): TickBucketRow[] {
    const nullFirst = (a: string | null, b: string | null) => a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1;
    return [...rows].sort((a, b) => nullFirst(a.bucket, b.bucket) || nullFirst(a.maker, b.maker));
}

/** What the ledger open at a mark had counted (`tickLedgerMark`) */
export interface TickLedgerMark {
    readonly scope: object;
    readonly rows: ReadonlyMap<string, TickLedgerRow>;
    readonly buckets: ReadonlyMap<string, TickBucketRow>;
}

/** The rows and the buckets a ledger counted after a mark (`tickLedgerSince`) */
export type TickLedgerPart = Pick<TickLedgerCount, "rows" | "buckets">;

/**
 * Marks what the ledger open now has counted; undefined where none is open. A ledger opened inside another counts to the outer one and
 * gives no count of its own (`withTickLedger`): work that needs its own count there reads what was counted after its mark
 * (`tickLedgerSince`). A mark reads the count and changes nothing.
 */
export function tickLedgerMark(): TickLedgerMark | undefined {
    const own = scope;
    if (own === undefined) return undefined;
    return { scope: own, rows: new Map([...own.rows].map(([key, row]) => [key, { ...row }])),
        buckets: new Map([...(own.buckets ?? unbucketedRows(own))].map(([key, row]) => [key, { ...row }])) };
}

/**
 * The rows and the buckets the ledger of `mark` counted after it, in the order its count gives them: the loops ended since, so read it
 * where the work's loops have ended. Buckets only where work named one.
 */
export function tickLedgerSince(mark: TickLedgerMark): TickLedgerPart {
    const own = scope;
    if (own !== mark.scope) throw new Error("tickLedgerSince: the ledger of the mark is no longer the one open");
    const purposeOrder = (purpose: TickPurpose) => TICK_PURPOSES.indexOf(purpose);
    const nullFirst = (a: string | null, b: string | null) => a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1;
    const rows: TickLedgerRow[] = [];
    for (const [key, row] of own.rows) {
        const before = mark.rows.get(key);
        const runs = row.runs - (before?.runs ?? 0);
        if (runs === 0) continue;
        const left_out = (row.left_out ?? 0) - (before?.left_out ?? 0);
        const credited_ticks = (row.credited_ticks ?? 0) - (before?.credited_ticks ?? 0);
        rows.push({ maker: row.maker, purpose: row.purpose, stage: row.stage, loop: row.loop, runs, ticks: row.ticks - (before?.ticks ?? 0),
            ...(left_out > 0 && { left_out }), ...(credited_ticks > 0 && { credited_ticks }) });
    }
    rows.sort((a, b) => nullFirst(a.maker, b.maker) || purposeOrder(a.purpose) - purposeOrder(b.purpose) || TICK_LOOPS.indexOf(a.loop) - TICK_LOOPS.indexOf(b.loop));
    if (own.buckets === undefined) return { rows };
    const buckets: TickBucketRow[] = [];
    for (const [key, row] of own.buckets) {
        const before = mark.buckets.get(key);
        const runs = row.runs - (before?.runs ?? 0);
        if (runs > 0) buckets.push({ bucket: row.bucket, maker: row.maker, runs, ticks: row.ticks - (before?.ticks ?? 0) });
    }
    return { rows, buckets: bucketsInOrder(buckets) };
}

/**
 * Runs `work` with `bucket` as the bucket its runs are counted to, where a ledger is open: the staged generation names its layer and pass
 * so. The scopes nest; the innermost bucket is the one counted. Once a bucket is named, the count has `buckets`, every tick in one of
 * them (`null` outside them); the rows are counted as before.
 */
export function withTickBucket<T>(bucket: string, work: () => T): T {
    const own = scope;
    if (own === undefined) return work();
    own.buckets ??= unbucketedRows(own);
    const before = own.bucket;
    own.bucket = bucket;
    try {
        return work();
    } finally {
        own.bucket = before;
    }
}

/**
 * Runs `work` with `maker` as the maker its runs are counted to, where a ledger is open. The scopes nest; the innermost maker
 * is the one counted.
 */
export function withTickMaker<T>(maker: string, work: () => T, options: { held?: boolean } = {}): T {
    const own = scope;
    if (own === undefined || own.maker_held) return work();
    const before = own.maker;
    own.maker = maker;
    own.maker_held = options.held === true;
    try {
        return work();
    } finally {
        own.maker = before;
        own.maker_held = false;
    }
}

/**
 * Runs `work` with `purpose` as the purpose of the runs in it, where a ledger is open. Inside a scope that claims its runs
 * (`claim: true`) the purpose stays that scope's.
 */
export function withTickPurpose<T>(purpose: TickPurpose, work: () => T, options: { claim?: boolean } = {}): T {
    purposes_running.push(purpose);
    try {
        return countedUnderPurpose(purpose, work, options);
    } finally {
        purposes_running.pop();
    }
}

/** Counts work done later to the purpose running now: a run made again belongs to the question it first answered */
export function tickPurposeKept(): <T>(work: () => T) => T {
    if (scope === undefined) return work => work();
    const { purpose } = scope;
    return work => countedUnderPurpose(purpose, work, {});
}

/** The purposes of the work running now, outermost first, whether a ledger is open or not (see `runsThatMakeWindows`) */
const purposes_running: TickPurpose[] = [];

/** The runs that make or try the windows of a clock: the ones the judged start leaves cold (`judged_start`) */
const WINDOW_MAKING_PURPOSES: readonly TickPurpose[] = ["margin_check", "window_derivation", "pitch_pickups", "fuel_view"];

/** Whether the work running now is inside a run that makes or tries windows, not one that judges a clock */
export function runsThatMakeWindows(include_planning: boolean = false): boolean {
    return purposes_running.some(purpose => WINDOW_MAKING_PURPOSES.includes(purpose) || (include_planning && purpose === "planning"));
}

function countedUnderPurpose<T>(purpose: TickPurpose, work: () => T, options: { claim?: boolean }): T {
    const own = scope;
    if (own === undefined || own.claimed) return work();
    const before = own.purpose;
    own.purpose = purpose;
    own.claimed = options.claim === true;
    try {
        return work();
    } finally {
        own.purpose = before;
        own.claimed = false;
    }
}

/**
 * Begins a loop of ticks where a ledger or sampled work count is open. Call `close` on the returned loop when the
 * loop ends. `ticks` reads the ticks it has run so far. Returns undefined when neither count is open.
 */
export function beginTickLoop(loop: TickLoop, ticks: () => number, left_out = 0, credited_ticks = 0): OpenTickLoop | undefined {
    const own = scope;
    const counted = sampled_run === undefined ? undefined : sampledRunLoop(sampled_run, loop, ticks);
    if (own === undefined) return counted;
    const open: OpenLoop = {
        bucket: own.bucket,
        maker: own.maker,
        purpose: own.purpose,
        loop,
        ticks,
        left_out,
        credited_ticks,
        close: () => {
            counted?.close();
            if (own.open.delete(open)) count(own, open.bucket, open.maker, open.purpose, open.loop, ticks(), open.left_out, open.credited_ticks);
        },
    };
    own.open.add(open);
    return open;
}

/** Counts a run the run memo handed out again to the purpose that asked, where a ledger is open */
export function countRunMemoHit(): void {
    const own = scope;
    if (own === undefined) return;
    const key = `${makerKey(own.maker)}/${own.purpose}`;
    const row = own.memo_hits.get(key);
    if (row === undefined) own.memo_hits.set(key, { maker: own.maker, purpose: own.purpose, hits: 1 });
    else row.hits++;
}

/**
 * Where the output of a window cycle first equals the judged cycle's. `warm_up` holds what each warm-up window cycle gave
 * (an item count for each output, in one order), `judged` what the judged cycle gave. The cycle counts from 1. Exact: every
 * output gives the same count. `stays` says that every later warm-up window cycle gave that output too.
 */
export function shadowOf(warm_up: readonly (readonly number[])[], judged: readonly number[]): { cycle: number | null; stays: boolean } {
    const same = (output: readonly number[]) => output.length === judged.length && output.every((items, index) => items === judged[index]);
    const first = warm_up.findIndex(same);
    return first === -1 ? { cycle: null, stays: false } : { cycle: first + 1, stays: warm_up.slice(first).every(same) };
}

/** A warm-up's window cycles, watched: the warm-up step tells it where each one ends */
export interface WindowCycleWatch {
    window_cycle_ticks: number;
    /** The warm-up has run one more whole window cycle */
    cycleEnded(): void;
}

/**
 * The shadow of one run: a record of the output at the end of each warm-up window cycle and at the end of the judged cycle.
 * It only reads, and it never asks for a run. The run gives it a reader of its outputs; it counts to the maker and purpose
 * that were set when it began.
 */
export interface ShadowWatch {
    /** For the warm-up step; undefined where the output of a window cycle is not counted (`not_whole`, `no_output`) */
    warm_up: WindowCycleWatch | undefined;
    /** A recorder for the step of the recorded run, which reads the output at the end of its first window cycle; undefined as `warm_up` */
    judged(ticks_run: () => number): { record(): void } | undefined;
    /** Ends the shadow: counts the run. A shadow not finished when the ledger closes is counted as `not_judged` */
    finish(): void;
}

/**
 * Begins the shadow of a run that warms up for `asked` whole window cycles of `window_cycle_ticks` ticks, where a ledger is
 * open. `read` gives the items each of the `outputs` output inserters has dropped, in total, in one order. Returns undefined
 * where no ledger is open: nothing is read or built.
 */
export function beginShadow(window_cycle_ticks: number, asked: number, outputs: number, read: () => number[]): ShadowWatch | undefined {
    const own = scope;
    if (own === undefined) return undefined;
    const { maker, purpose } = own;
    const fixed: ShadowOutcome | undefined = !(Number.isInteger(window_cycle_ticks) && window_cycle_ticks > 0) ? "not_whole" : outputs === 0 ? "no_output" : undefined;
    // the totals at the start of the warm-up and after each window cycle of it
    const warm_up: number[][] = fixed === undefined ? [read()] : [];
    let judged_start: number[] | undefined;
    let judged: number[] | undefined;
    let finished = false;
    const countOutcome = (outcome: ShadowOutcome, cycle: number | null, stays: boolean, ran: number) => {
        const key = `${makerKey(maker)}/${purpose}/${outcome}/${cycle}/${stays}/${ran}/${asked}`;
        const row = own.shadows.get(key);
        if (row === undefined) own.shadows.set(key, { maker, purpose, outcome, cycle, stays, ran, asked, runs: 1 });
        else row.runs++;
    };
    const finish = () => {
        if (finished) return;
        finished = true;
        own.shadows_open.delete(finish);
        const ran = Math.max(0, warm_up.length - 1);
        if (fixed !== undefined) return countOutcome(fixed, null, false, 0);
        if (asked === 0) return countOutcome("no_warm_up", null, false, ran);
        if (judged === undefined) return countOutcome("not_judged", null, false, ran);
        const cycles = warm_up.slice(1).map((totals, index) => totals.map((items, output) => items - warm_up[index][output]));
        const { cycle, stays } = shadowOf(cycles, judged);
        countOutcome(cycle === null ? "none" : "found", cycle, stays, ran);
    };
    own.shadows_open.add(finish);
    if (fixed !== undefined) return { warm_up: undefined, judged: () => undefined, finish };
    return {
        warm_up: { window_cycle_ticks, cycleEnded: () => { warm_up.push(read()); } },
        judged: ticksRun => {
            judged_start = read();
            return { record: () => {
                if (judged === undefined && ticksRun() >= window_cycle_ticks) judged = read().map((items, output) => items - judged_start![output]);
            } };
        },
        finish,
    };
}
