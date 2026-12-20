/** Simulator job binding, wire requests and result adapters shared by Node and browser workers. */
import { withoutOutsideSupply } from "../../config/outside-supply";
import { SimulatorExecutionError } from "./core-check";
import { configForSimulator } from "./core-config";
import type { Config } from "../../config";
import type { BuildRun, RunOptions } from "./unclocked-run";
import type { LossOutcome } from "../disturbance-trial";
import { encodeCorpus } from "./run-corpus";
import { activeOutputSwingPass, internalTerminalSwingCount, NoAllowedOutputSwingCount } from "../output-swing-pass";
import { tickLedgerOn } from "../tick-ledger";
import { aloneReadOf, answerRefusalOf, budgetInputsOf, builtRunOf, copiesTakesOf, feedTheFills, feedTheLoops, feedTheShadow, lossOutcomeOf,
    madeAtEndsOf, membersAsked, mirroredBudgetErrorOf, mirroredErrorOf, outputBeltOf, type BudgetInputs, type RunDerivations } from "./core-result";
import { emitMakerLog } from "../maker-log";
import type { OutputBeltRun } from "../output-belt-run";
import { proof_requests } from "../proof-ledger";
import { canonicalKey, currentRunMemo } from "./run-memo";

/** The core, as its installer binds it: a request text in, a result text out (never a throw for a refusal) */
export interface CoreCall {
    run(request: string): string;
    /**
     * The Node binding can evaluate independent requests together and returns each answer in request order.
     */
    batch?(requests: string[]): { answers: string[]; memberMs: number[] };
}

export interface ProofCacheCounts {
    epoch: number;
    saves: number;
    hits: number;
    trials: number;
    retained_bytes: number;
    peak_reserved_bytes: number;
}

export interface ProofCacheOwner {
    begin(enabled: boolean): void;
    end(): ProofCacheCounts | undefined;
    counts(): ProofCacheCounts | undefined;
}

export interface RunBackend {
    core: CoreCall;
    /** The browser asks for period-compressed stock to reduce worker memory. */
    periodic_stock?: boolean;
    proof_cache?: ProofCacheOwner;
    /**
     * Closes the backend's job and opens another at its next request, so that nothing the job kept (its prepared builds, its kept
     * answers) reaches the work after it. Only between generations: never while a run memo is open. Absent where a backend cannot.
     */
    fresh?(): void;
}

export type RunKind = "seam" | "copies" | "alone" | "span" | "takes" | "ladder" | "observation";
export interface RunCounts {
    answered: Record<RunKind, number>;
    panics: number;
    core_ms: number;
    proof_cache?: ProofCacheCounts;
}

/**
 * The seam input of the lane check's run of one copy alone, as the hook rebuilds it (`clockSeamInputs`): the as-built config, the
 * options as entered (start rule applied), the ids its recorders keep (takers and output inserters) and the takers (`handOf`)
 */
export interface AloneSeamInput {
    config: Config;
    options: RunOptions;
    ids: readonly string[];
    taker_ids: readonly string[];
}

/**
 * The seam input of a run on the copies, as the hook rebuilds it: the as-built config, the options as entered (start rule
 * applied), the layout, and the config `runOnSharedLanes` was given (shared-lane-model.ts), which its `installSharedLanes`
 * reads for the shared lanes and the output belt
 */
export interface CopiesSeamInput {
    config: Config;
    options: RunOptions;
    layout: unknown;
    record_config: Config;
}

let backend: RunBackend | undefined;
let openDefault: (() => void) | undefined;
/** Every install counts, the same owner installed again too (a Node job closed and opened again on other game data) */
let installs = Symbol();
/** Identify the current installation or its lazy opener without acquiring a job. */
export function backendBinding() {
    return { installation: installs, lazy: !backend, opener: backend ? undefined : openDefault };
}
function noPrefetch(): void { /* no pending batch */ }
let finishPrefetch: () => void = noPrefetch;

interface DispatchCounts {
    dispatches: number;
    members: number;
    batch_members: number;
    refused: number;
    malformed: number;
    missing_replies: number;
    malformed_batches: number;
    extra_replies: number;
    unused: number;
}

export type TaskCounts = RunCounts & DispatchCounts;
let scoped: { owner: RunBackend; totals: DispatchCounts; proof_started: boolean; cleanup: unknown[] } | undefined;

interface InstalledTask {
    totals: DispatchCounts;
    cleanup: unknown[];
    opening: boolean;
    view?: RunBackend;
}
let installed: InstalledTask | undefined;

/** Do not create a second routing ticket inside an already counted task. */
export function backendTaskActive(): boolean {
    return !!(scoped || installed);
}

/** Keep identity-indexed preparation statistics on the actual job. */
export function backendOwner(view: RunBackend): RunBackend {
    return installed?.view === view ? backend! : view;
}

/** Inspect only the wire envelope. The normal reader still decides when to raise an error. */
function observeReply(totals: DispatchCounts, text: unknown): void {
    if (text === undefined || text === null) return;
    totals.missing_replies--;
    if (typeof text === "string") {
        try {
            const answer = JSON.parse(text);
            if (answer?.ok === true) return;
            if (answer?.ok === false && typeof answer.refused === "string") {
                totals.refused++;
                return;
            }
        } catch {
            // A malformed unused answer must not interrupt an earlier candidate.
        }
    }
    totals.malformed++;
}

function countedCore(core: CoreCall, totals: DispatchCounts): CoreCall {
    function dispatch(size: number) {
        if ((scoped ?? installed)?.totals !== totals) throw new Error("The simulator task is closed.");
        totals.dispatches++;
        totals.members += size;
        totals.missing_replies += size;
    }
    const batch = core.batch;
    return {
        run(request) {
            dispatch(1);
            const text = core.run(request);
            observeReply(totals, text);
            return text;
        },
        ...(batch && { batch(requests: string[]) {
            const size = requests.length;
            dispatch(size);
            totals.batch_members += size;
            const result = batch.call(core, requests);
            const answers = result?.answers;
            if (!Array.isArray(answers)) {
                totals.malformed_batches++;
                return result;
            }
            let valid = answers.length === size;
            let delivered = 0;
            for (let i = 0; i < size; i++) {
                const text = answers[i];
                observeReply(totals, text);
                if (text !== undefined && text !== null) delivered++;
                if (typeof text !== "string") valid = false;
            }
            if (!valid) {
                totals.malformed_batches++;
                totals.extra_replies += Math.max(0, answers.length - size);
                // Array.every in the legacy reader skips holes. Such a table
                // can still be consumed, so defer unused accounting to end().
                if (answers.length !== size || !answers.every(text => typeof text === "string")) {
                    totals.unused += delivered;
                }
            }
            return result;
        } }),
    };
}

export function assertBackendUnbound(owner?: RunBackend): void {
    if ((scoped && (!owner || scoped.owner === owner)) || (installed && (!owner || backend === owner))) {
        throw new Error("A simulator owner is already active.");
    }
}

/**
 * One synchronous host task. Keep the generator's own memo boundaries (including
 * quiet sampled starts and proof options). A nested generation would inherit
 * the caller's memo, so admit only top-level tasks. A task may span many runs.
 */
export function withRunBackend<T>(owner: RunBackend, work: () => T, report?: (counts: TaskCounts) => void): T {
    assertBackendUnbound();
    if (currentRunMemo()) throw new Error("Cannot enter a simulator task inside a run memo.");
    if (owner === backend || owner.core === backend?.core) throw new Error("A simulator owner cannot borrow the installed job.");
    const saved = { backend, counts, prefetched, unread_scope, installs, finishPrefetch };
    requireSynchronous(work);
    const totals = emptyDispatchCounts();
    const task = { owner, totals, proof_started: false, cleanup: [] as unknown[] };
    const bound = taskBackend(owner, totals);
    const errors: unknown[] = [];
    let result!: T;
    let snapshot: TaskCounts | undefined;
    finishPrefetch = noPrefetch;
    scoped = task;
    backend = bound;
    counts = emptyCounts();
    prefetched = undefined;
    unread_scope = false;
    installs = Symbol();
    try {
        try {
            result = synchronousResult(work());
        } catch (error) {
            errors.push(error);
        }
        errors.push(...task.cleanup);
        try {
            drainPrefetch();
        } catch (error) {
            errors.push(error);
        }
        if (report) {
            try {
                snapshot = { ...runBackendCounts()!, ...totals };
            } catch (error) {
                // A failed proof read must not discard already observed dispatches.
                errors.push(error);
                snapshot = { ...counts, answered: { ...counts.answered }, ...totals };
            }
        }
    } finally {
        backend = saved.backend;
        counts = saved.counts;
        prefetched = saved.prefetched;
        unread_scope = saved.unread_scope;
        installs = saved.installs;
        finishPrefetch = saved.finishPrefetch;
        scoped = undefined;
    }
    deliver(report, snapshot, errors);
    return result;
}

function deliver(report: ((counts: TaskCounts) => void) | undefined, snapshot: TaskCounts | undefined, errors: unknown[]): void {
    if (report && snapshot) {
        try {
            report(snapshot);
        } catch (error) {
            errors.push(error);
        }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) {
        throw Object.assign(new Error("Multiple simulator task failures"), { cause: errors[0], errors });
    }
}

function requireSynchronous(work: unknown): void {
    if (typeof work !== "function" || ["[object AsyncFunction]", "[object AsyncGeneratorFunction]"].includes(Object.prototype.toString.call(work))) {
        throw new Error("Simulator tasks must be synchronous.");
    }
}

function synchronousResult<T>(result: T): T {
    if (typeof (result as { then?: unknown } | null)?.then === "function") {
        throw new Error("Simulator tasks must be synchronous.");
    }
    return result;
}

function emptyDispatchCounts(): DispatchCounts {
    return { dispatches: 0, members: 0, batch_members: 0, refused: 0,
        malformed: 0, missing_replies: 0, malformed_batches: 0, extra_replies: 0, unused: 0 };
}

/** Only the registered first-open callback may acquire an installed job here. */
export function assertBackendCanOpen(): void {
    if (!installed?.opening || backend !== undefined) assertBackendUnbound();
}

/**
 * Borrow the caller's synchronous job without opening it, changing memo or
 * proof epochs, or acquiring its pending batch. Only the dispatch view is
 * temporary. The owner's cumulative counters remain live across fresh().
 */
export function withInstalledTask<T>(work: () => T, report?: (counts: TaskCounts) => void): T {
    assertBackendUnbound();
    requireSynchronous(work);
    const before = counts && { ...counts, answered: { ...counts.answered } };
    const task: InstalledTask = { totals: emptyDispatchCounts(), cleanup: [], opening: false };
    const errors: unknown[] = [];
    let result!: T;
    installed = task;
    try {
        result = synchronousResult(work());
    } catch (error) {
        errors.push(error);
    } finally {
        installed = undefined;
    }
    errors.push(...task.cleanup);
    // Proof totals can span this scope and reading them may call the addon.
    const delta = emptyCounts();
    if (counts) {
        for (const kind of Object.keys(delta.answered) as RunKind[]) {
            delta.answered[kind] = counts.answered[kind] - (before?.answered[kind] ?? 0);
        }
        delta.panics = counts.panics - (before?.panics ?? 0);
        delta.core_ms = counts.core_ms - (before?.core_ms ?? 0);
    }
    deliver(report, { ...delta, ...task.totals }, errors);
    return result;
}

/** Even a captured backend may operate only during the task that obtained it. */
function taskBackend(owner: RunBackend, totals: DispatchCounts): RunBackend {
    function check() {
        if ((scoped ?? installed)?.totals !== totals) throw new Error("The simulator task is closed.");
    }
    const proof = owner.proof_cache;
    return {
        core: countedCore(owner.core, totals),
        periodic_stock: owner.periodic_stock,
        ...(owner.fresh && { fresh() { check(); owner.fresh!(); } }),
        ...(proof && { proof_cache: {
            begin(enabled: boolean) { check(); proof.begin(enabled); },
            end() { check(); return proof.end(); },
            counts() { check(); return proof.counts(); },
        } }),
    };
}

function countUnused(table: Map<string, string>, totals: DispatchCounts | undefined): void {
    if (!totals || totals !== (scoped ?? installed)?.totals) return;
    for (const text of table.values()) {
        if (typeof text === "string") totals.unused++;
    }
}

function drainPrefetch(): void {
    finishPrefetch();
}

function emptyCounts(): RunCounts {
    return { answered: { seam: 0, copies: 0, alone: 0, span: 0, takes: 0, ladder: 0, observation: 0 }, panics: 0, core_ms: 0 };
}

/** A digest is a lookup hint only. Null means bypass reuse, never a shared key. */
export function verificationMemoKey(digest: string, input: {
    config: unknown; controls: unknown; entity_order: unknown; routes: unknown;
    timing: unknown; plan: unknown; engine: string; data: string;
}): string | null {
    const { config, controls, entity_order, routes, timing, plan, engine, data } = input;
    if (![digest, engine, data].every(value => typeof value === "string" && value.trim().length > 0)) return null;
    const fields = [config, controls, entity_order, routes, timing, plan];
    if (fields.some(value => value === undefined || value === null || (typeof value === "string" && !value.trim()))) return null;
    const full = canonicalKey([...fields, engine, data]);
    return full === null ? null : JSON.stringify(["verification", digest, full]);
}

/** A platform entry point can defer loading the simulator until the first request. */
export function registerRunBackend(open: () => void): void {
    assertBackendUnbound();
    openDefault = open;
}

export function currentRunBackend(): RunBackend | undefined {
    const task = installed;
    if (!task) {
        if (backend === undefined) openDefault?.();
        return backend;
    }
    if (backend === undefined) {
        if (task.opening) throw new Error("Recursive simulator open.");
        task.opening = true;
        try {
            openDefault?.();
        } finally {
            task.opening = false;
        }
    }
    if (!backend) return undefined;
    return task.view ??= taskBackend(backend, task.totals);
}

let counts: RunCounts | undefined;
const now = () => performance.now();
let prefetched: Map<string, string> | undefined;

let unread_scope = false;

/** Callers that only need the result can leave trial histories unread. */
export function withMembersUnread<T>(work: () => T): T {
    if (currentRunBackend() === undefined) return work();
    const was = unread_scope;
    unread_scope = true;
    try {
        return work();
    } finally {
        unread_scope = was;
    }
}

/**
 * Starts the backend a fresh job (`RunBackend.fresh`) and drops the answers prefetched from the old one: the work after it is new work
 * that no answer of the work before it reaches. False where the backend cannot; throws inside an open run memo.
 */
export function freshRunBackend(): boolean {
    if (currentRunMemo() !== undefined) throw new Error("A fresh backend job is started only between generations, never inside one.");
    if (backend?.fresh === undefined) return false;
    drainPrefetch();
    try {
        backend.fresh();
    } finally {
        if (scoped) scoped.proof_started = false;
        prefetched = undefined;
        finishPrefetch = noPrefetch;
        installs = Symbol();
    }
    return true;
}

export function installRunBackend(next: RunBackend | undefined): void {
    if (next) assertBackendCanOpen();
    else assertBackendUnbound();
    endBackendProofCache();
    backend = next;
    installs = Symbol();
    prefetched = undefined;
    finishPrefetch = noPrefetch;
    counts = next && emptyCounts();
    try {
        beginBackendProofCache();
    } catch (error) {
        // A failed lazy begin must not leave the opener's closing job bound.
        if (installed) {
            installed.view = undefined;
            backend = undefined;
            counts = undefined;
            installs = Symbol();
        }
        throw error;
    }
}

export function beginBackendProofCache(): void {
    const memo = currentRunMemo();
    if (memo !== undefined && backend?.proof_cache) {
        if (scoped) scoped.proof_started = false;
        backend.proof_cache.begin(memo.record_proof);
        if (scoped) scoped.proof_started = memo.record_proof;
    }
}

export function endBackendProofCache(): void {
    try {
        const finished = backend?.proof_cache?.end();
        if (finished !== undefined) emitMakerLog(() => ({ event: "proof_cache", ...finished }));
    } catch (error) {
        // Called from the memo's finally. Keep a primary work error intact.
        const task = scoped ?? installed;
        if (!task) throw error;
        task.cleanup.push(error);
    }
}

/** Discard this owner's prefetched answers without replacing a job another caller installed. */
export function replaceOwnedRunBackend(owner: RunBackend, next: RunBackend | undefined): void {
    if (backend === owner) installRunBackend(next);
}

export function runBackendCounts(): RunCounts | undefined {
    const proof = scoped && !scoped.proof_started ? undefined : backend?.proof_cache?.counts();
    return counts && { ...counts, answered: { ...counts.answered }, ...(proof !== undefined && { proof_cache: { ...proof } }) };
}

export function orbitJudgingOn(): boolean {
    return typeof process !== "undefined" && process.env?.CLOCK_ORBIT_JUDGING === "1";
}

/**
 * The request of a run as the core takes it: `{"config": <config codec text>, "options": <options codec text>}`, the texts
 * exactly as the corpus dumps hold them (scripts/blast/corpus-dump.ts), with the members asked for where given, and the paths
 * of any live member in them
 */
export function requestOf(config: Config, options: RunOptions, members?: Record<string, boolean>): { text: string; config_text: string; options_text: string; live: string[] } {
    // the raw transfer records and the transitions left out are members asked for or not (`membersAsked`), not options of the run
    const { logger: _logger, raw_transfers: _raw_transfers, without_transitions: _without_transitions,
        without_output_lines: _without_output_lines, ...entered } = options;
    const config_made = encodeCorpus(configForSimulator(config));
    const output_swings = options.cold_start || options.fractional_swings === true ? undefined : activeOutputSwingPass(config);
    const cut_wait_jump_off = entered.disturbance_trial !== undefined && typeof process !== "undefined"
        && process.env?.CLOCK_CUT_WAIT_JUMP === "0";
    const options_made = encodeCorpus({ ...entered, ...(cut_wait_jump_off && { cut_wait_jump: false }),
        ...(output_swings !== undefined && { output_swing_wait: output_swings.wait,
            internal_terminal_swing_count: internalTerminalSwingCount(config.overrides) }) });
    return {
        text: JSON.stringify({ config: config_made.text, options: options_made.text, ...(members !== undefined && { members }) }),
        config_text: config_made.text,
        options_text: options_made.text,
        live: [...config_made.live.map(at => `config${at.slice(1)}`), ...options_made.live.map(at => `options${at.slice(1)}`)],
    };
}

/**
 * One request. Its work and its shadow are counted: the whole request of a run already asked steps its warm-up again, and
 * the shadow reads that warm-up too (MAKER-LOG.md `shadow`: the runs add up to the `warmup_step` runs)
 */
function ask(to: RunBackend, counted: RunCounts, request: string): any {
    const ahead = prefetched?.get(request);
    let answer;
    const started = now();
    try {
        const text = ahead ?? to.core.run(request);
        prefetched?.delete(request);
        answer = JSON.parse(text);
    } catch (error) {
        throw new SimulatorExecutionError(`Simulator request failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
        if (ahead === undefined) counted.core_ms += now() - started;
    }
    if (typeof answer?.ok !== "boolean") throw new SimulatorExecutionError("Malformed simulator response: expected an ok flag.");
    if (answer.panic === true) counted.panics++;
    if (answer.ok) recordWork(answer);
    return answer;
}

/** Batch independent trials in Node. The generator may stop before consuming every prefetched answer. */
export function beginPrefetchedRuns(inputs: () => readonly (readonly [Config, RunOptions, boolean?])[]): { end(): void } | undefined {
    const to = currentRunBackend();
    if (!to?.core.batch || prefetched !== undefined) return undefined;
    const unique = new Set<string>();
    // A candidate option can be refused while forming the trial. Let the ordinary trial report that refusal in order.
    try {
        for (const [config, options, unread] of inputs()) {
            const request = requestOf(config, options, membersAsked(options, unread === true, to.periodic_stock));
            if (!request.live.length) unique.add(request.text);
        }
    } catch {
        return undefined;
    }
    const requests = [...unique];
    if (!requests.length) return undefined;
    const started = now();
    let answers;
    try {
        answers = to.core.batch(requests).answers;
    } catch (error) {
        throw new SimulatorExecutionError(`Simulator batch failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
        if (counts) counts.core_ms += now() - started;
    }
    if (!Array.isArray(answers) || answers.length !== requests.length || !answers.every(text => typeof text === "string")) {
        throw new SimulatorExecutionError("Malformed simulator batch: expected one answer per request.");
    }
    const table = new Map(requests.map((request, index) => [request, answers[index]]));
    const totals = (scoped ?? installed)?.totals;
    prefetched = table;
    function end() {
        if (prefetched !== table) return;
        prefetched = undefined;
        finishPrefetch = noPrefetch;
        countUnused(table, totals);
        if (!tickLedgerOn()) return;
        for (const text of table.values()) {
            let answer;
            try {
                answer = JSON.parse(text);
            } catch (error) {
                if (error instanceof SyntaxError) continue;
                throw error;
            }
            if (answer?.ok === true) recordWork(answer);
        }
    }
    finishPrefetch = end;
    return { end };
}

function session() {
    const to = currentRunBackend();
    if (to === undefined || counts === undefined) throw new SimulatorExecutionError("The simulator is not initialized for this run.");
    return { to, counted: counts };
}

function requireAnswer(answer: any, inputs: () => BudgetInputs): void {
    if (answer.ok === true) return;
    if (typeof answer.refused !== "string") throw new SimulatorExecutionError("Malformed simulator refusal.");
    if (answer.refused === "NO_ALLOWED_OUTPUT_SWING_COUNT") throw new NoAllowedOutputSwingCount();
    throw SimulatorExecutionError.fromRefusal(answer.refused, answer.panic) ?? mirroredErrorOf(answer.refused)
        ?? mirroredBudgetErrorOf(answer.refused, inputs) ?? new Error(answer.refused);
}

function readAnswer<T>(read: () => T): T {
    try {
        return read();
    } catch (error) {
        throw new SimulatorExecutionError(`Malformed simulator result: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function recordWork(answer: any): void {
    feedTheLoops(answer.loops ?? {}, answer.loop_ledger);
    feedTheShadow(answer.shadow);
}

/**
 * Whether the histories of a run of this config are asked whole where its caller copies the run (`firstClockSpan`) or the
 * run memo keeps it, as every run was before histories were left unread until read. The core refuses some whole requests
 * whose unread form it answers: the final history of a build with an inserter left always enabled
 * (`windowsOfThePlanWhereInsertersRunFree`, under a destroyed target or not). These are told from the config before the
 * run: a target counted destroyed, or an inserter the loop rule leaves always enabled (`alwaysEnabledInserters`: an
 * inserter from a machine of a loop of machines into a machine). There the refusal comes where it always came.
 */
export function historiesAskedAtOnce(config: Config): boolean {
    if (config.setpoint.counts === "destroyed") return true;
    const machines = new Set(config.machines.map(machine => machine.id));
    const between = config.inserters.flatMap(inserter => inserter.source.type === "machine" && inserter.sink.type === "machine"
        ? [[inserter.source.id, inserter.sink.id] as const] : []);
    if (between.length === 0) return false;
    const reaches = (from: number, to: number): boolean => {
        const seen = new Set<number>();
        const queue = [from];
        while (queue.length > 0) {
            const at = queue.pop()!;
            if (at === to) return true;
            if (seen.has(at)) continue;
            seen.add(at);
            for (const [source, sink] of between) if (source === at) queue.push(sink);
        }
        return false;
    };
    const in_loops = new Set(between.filter(([source, sink]) => reaches(sink, source)).flat());
    return config.inserters.some(inserter => inserter.source.type === "machine" && in_loops.has(inserter.source.id)
        && inserter.sink.type === "machine" && machines.has(inserter.sink.id));
}

export function backendRun(config: Config, options: RunOptions, derive: RunDerivations, keeps?: (ticks: number) => boolean): BuildRun {
    const { to, counted } = session();
    // the maker log and a ledger that reads shadows leave a run unread too: a generation asks the same requests with a log
    // as without one
    let unread = unread_scope && options.cold_start === true;
    unread_scope = false;
    const first = requestOf(config, options, membersAsked(options, unread, to.periodic_stock));
    if (first.live.length) throw new SimulatorExecutionError(`Cannot send ${first.live.join(", ")} to the simulator.`);
    // what the refusal mapping reads, taken at this ask: a caller may change the config in place before a history is read
    const asked_options: RunOptions = unread ? { ...options } : options;
    const budget = unread ? budgetInputsOf(config, options) : undefined;
    const inputs = () => budget ?? budgetInputsOf(config, options);
    // the whole request of this ask: its texts with the histories asked, sent if a history is read
    const whole = () => JSON.stringify({ config: first.config_text, options: first.options_text, members: membersAsked(asked_options, false, to.periodic_stock) });
    const installed = installs;
    let answered_request = first.text;
    const wholeAnswer = () => {
        // a later read asks the job that made the run, never one installed since (a Node job reopened on other game data)
        if (installs !== installed) throw new SimulatorExecutionError("The simulator job that made this run is gone.");
        answered_request = whole();
        // An unread history can outlive the accounting span. The generation
        // token above still pins the job. Charge the span doing the read.
        const answer = ask(currentRunBackend()!, counted, answered_request);
        requireAnswer(answer, inputs);
        return answer;
    };
    let answer = ask(to, counted, first.text);
    requireAnswer(answer, inputs);
    // a run the memo keeps is asked whole at once where the config's histories are asked at once (`historiesAskedAtOnce`);
    // any other kept run stays unread: its copies keep the history getters (run-memo.ts `handedOut`)
    if (unread && keeps !== undefined && historiesAskedAtOnce(config) && keeps(Number(answer.fields?.ticks_simulated))) {
        unread = false;
        answer = wholeAnswer();
    }
    const invalid = answerRefusalOf(answer, options, unread);
    if (invalid) throw new SimulatorExecutionError(invalid);
    // A short trial may only need its stability verdict. If its caller later reads a history, the whole request of this
    // ask goes once to the same job.
    let complete = unread ? undefined : answer;
    const historyAnswer = () => {
        if (complete === undefined) {
            const recorded = wholeAnswer();
            const invalid = answerRefusalOf(recorded, asked_options);
            if (invalid) throw new SimulatorExecutionError(invalid);
            complete = recorded;
            counted.answered.seam++;
        }
        return complete;
    };
    const result = readAnswer(() => builtRunOf(config, options, answer, derive, historyAnswer));
    if (result.repeat_proof !== undefined && currentRunMemo()?.record_proof !== false) proof_requests.set(result.repeat_proof, answered_request);
    if (result.disturbance_trial !== undefined) rememberLossProofRequests(result.disturbance_trial, answered_request);
    if (options.orbit_judging === true && answer.fills?.some((report: { fill?: { end?: string } }) => report.fill?.end === "cap")) {
        result.orbit_fill_failed = true;
    }
    feedTheFills(answer.fills);
    counted.answered.seam++;
    return result;
}
export function copiesRequestOf(input: CopiesSeamInput, members?: Record<string, boolean>): { text: string; config_text: string; options_text: string; layout_text: string; live: string[] } {
    const made = requestOf(input.config, input.options);
    const layout = encodeCorpus({ ...(input.layout as object), config: configForSimulator(withoutOutsideSupply(input.record_config)) });
    return {
        text: JSON.stringify({ config: made.config_text, options: made.options_text, copies: layout.text, ...(members !== undefined && { members }) }),
        config_text: made.config_text,
        options_text: made.options_text,
        layout_text: layout.text,
        live: [...made.live, ...layout.live.map(at => `copies${at.slice(1)}`)],
    };
}
function spanPartsOf(answer: any): { made: ReturnType<typeof madeAtEndsOf>; last_tick: number; output_belt: OutputBeltRun | undefined; output_lines: unknown } {
    const copies = answer?.copies;
    if (copies === undefined || copies === null || typeof copies !== "object") throw new Error("the core's answer has no copies");
    if (copies.refused !== undefined) throw new Error(`the core's copies refused: ${String(copies.refused)}`);
    if (copies.run_last_tick === undefined) throw new Error("the core's copies have no run_last_tick");
    const taken = copiesTakesOf(copies);
    return { made: taken.made as ReturnType<typeof madeAtEndsOf>, last_tick: Number(copies.run_last_tick), output_belt: taken.output_belt, output_lines: answer.output_lines };
}

function hookRun<T>(kind: "copies" | "alone" | "span" | "takes", input: CopiesSeamInput | AloneSeamInput, read: (answer: any, request: string) => T): T {
    const { to, counted } = session();
    const request = "ids" in input ? requestOf(input.config, input.options, { drops: true, shadow: true })
        : copiesRequestOf(input, kind === "copies" ? { shadow: true } : { copies: true, shadow: true });
    if (request.live.length) throw new SimulatorExecutionError(`Cannot send ${request.live.join(", ")} to the simulator.`);
    const answer = ask(to, counted, request.text);
    requireAnswer(answer, () => budgetInputsOf(input.config, input.options));
    const made = readAnswer(() => read(answer, request.text));
    feedTheFills(answer.fills);
    counted.answered[kind]++;
    return made;
}

export function copiesLossRun(input: CopiesSeamInput): LossOutcome {
    return hookRun("copies", input, (answer, request) => {
        const outcome = lossOutcomeOf(answer);
        rememberLossProofRequests(outcome, request);
        return outcome;
    });
}

function rememberLossProofRequests(outcome: LossOutcome, request: string): void {
    if (currentRunMemo()?.record_proof === false) return;
    for (const trial of outcome.trials) {
        if (trial.repeat_proof !== undefined) proof_requests.set(trial, request);
    }
}

export function aloneLaneRun(input: AloneSeamInput): ReturnType<typeof aloneReadOf> {
    return hookRun("alone", input, answer => aloneReadOf(answer, input.ids, input.taker_ids));
}

export function copiesSpanRun<S>(input: CopiesSeamInput,
    read: (made: ReturnType<typeof madeAtEndsOf>, last_tick: number, belt: OutputBeltRun | undefined, output_lines: unknown) => S): S {
    return hookRun("span", input, answer => {
        const span = spanPartsOf(answer);
        return read(span.made, span.last_tick, span.output_belt, span.output_lines);
    });
}

/** `copiesTakesOf` of the answer's `copies`, with the answer's `output_lines` member where the config states the lines */
function takesWithLinesOf(answer: any): ReturnType<typeof copiesTakesOf> & { output_lines?: unknown } {
    return { ...copiesTakesOf(answer.copies), ...(answer.output_lines !== undefined && { output_lines: answer.output_lines }) };
}

export function copiesTakesRun(input: CopiesSeamInput): ReturnType<typeof copiesTakesOf> & { output_lines?: unknown } {
    return hookRun("takes", input, takesWithLinesOf);
}

export type LadderSeamInput = CopiesSeamInput;
export interface LadderParts<S, F> {
    input: () => LadderSeamInput;
    window_cycles: readonly number[];
    /**
     * `output_belt`: the belt's hands done by `last_tick`, where the config states an output belt or its output lines installed
     * (`outputBeltOf`); `output_lines`: the core's member of the output lines, where the config states them (its reader cuts it
     * to the end's window)
     */
    spanOf(made: ReturnType<typeof madeAtEndsOf>, last_tick: number, output_belt: OutputBeltRun | undefined, output_lines: unknown): S;
    fourOf(taken: ReturnType<typeof copiesTakesOf> & { output_lines?: unknown }): F;
}
function ladderRequestOf(input: LadderSeamInput, window_cycles: readonly number[], stop_at: number | null, members: Record<string, boolean>) {
    const go_on_at = { window_cycles: [...window_cycles], stop_at };
    return copiesRequestOf({ ...input, options: { ...input.options, go_on_at } }, members);
}
interface LadderMade<S, F> {
    result: { spans: S[]; four?: F };
    calls: number;
    stop: string;
    last: any;
    /** A refusal, an answer that makes nothing, or an error of the judge's: where it came (`at` the call) */
    refused?: { reason: string; at: number; panic: boolean };
}
/** Whether a config states output lines with a drop on them: the run of the copies installs what of them the run can take */
export function statesOutputLines(config: { output_lines?: unknown }): boolean {
    const section = config.output_lines as { drops?: unknown[] } | undefined;
    return section !== undefined && Array.isArray(section.drops) && section.drops.length > 0;
}

function ladderCoreCalls<S, F>(to: RunBackend, counted: RunCounts, input: LadderSeamInput, parts: LadderParts<S, F>,
    judge: (span: S, count: number, index: number) => boolean, onEntry?: (span: S, index: number, call: number) => void): LadderMade<S, F> {
    const spans: S[] = [];
    let stop_at: number | null = 0;
    let calls = 0;
    let last: any;
    // a config with an output belt or output lines: every call asks the `copies` member, whose belt hands, cut back to each
    // end's tick, are the span's (`copies_at_ends` gives no hands). Output lines of which no component installs give no hands:
    // the ladder goes on without the line
    const stated = (input.config as { output_belt?: unknown }).output_belt != null;
    const lines = statesOutputLines(input.config as { output_lines?: unknown });
    const belt = stated || lines;
    for (;;) {
        const members: Record<string, boolean> = stop_at === null || belt ? { copies: true, shadow: true } : { shadow: true };
        const request = ladderRequestOf(input, parts.window_cycles, stop_at, members);
        calls++;
        last = ask(to, counted, request.text);
        if (last?.ok !== true) return { result: { spans }, calls, stop: "refused", last, refused: { reason: String(last?.refused ?? "no answer"), at: calls, panic: last?.panic === true } };
        const entries = last.copies_at_ends;
        if (!Array.isArray(entries)) return { result: { spans }, calls, stop: "refused", last, refused: { reason: "copies_at_ends not given", at: calls, panic: false } };
        if (stated && last.copies?.output_belt === undefined) return { result: { spans }, calls, stop: "refused", last, refused: { reason: "copies.output_belt not given", at: calls, panic: false } };
        const hands = belt ? last.copies?.output_belt : undefined;
        // a rerun from tick 0 reaches the same ends: only the new ones are judged
        for (let index = 0; index < entries.length; index++) {
            const entry = entries[index];
            const last_tick = Number(entry.last_tick);
            const span = parts.spanOf(madeAtEndsOf(entry.made), last_tick, hands !== undefined ? outputBeltOf(hands, last_tick) : undefined, last.output_lines);
            onEntry?.(span, index, calls);
            if (index < spans.length) continue;
            spans.push(span);
            if (!judge(span, Number(entry.count), index)) {
                if (stop_at !== index) return { result: { spans }, calls, stop: "refused", last, refused: { reason: `the judge stopped at end ${index}, the core at ${String(stop_at)}`, at: calls, panic: false } };
                return { result: { spans }, calls, stop: String(index), last };
            }
        }
        if (stop_at === null) {
            if (last.copies === undefined || last.copies?.refused !== undefined) {
                return { result: { spans }, calls, stop: "refused", last, refused: { reason: `copies ${last.copies === undefined ? "not given" : `refused: ${String(last.copies.refused)}`}`, at: calls, panic: false } };
            }
            return { result: { spans, four: parts.fourOf(takesWithLinesOf(last)) }, calls, stop: "full", last };
        }
        stop_at = entries.length > stop_at && stop_at + 1 < parts.window_cycles.length ? stop_at + 1 : null;
    }
}

export function ladderLaneRun<S, F>(parts: LadderParts<S, F>, judge: (span: S, count: number) => boolean): { spans: S[]; four?: F } {
    const { to, counted } = session();
    const input = parts.input();
    const made = ladderCoreCalls(to, counted, input, parts, judge);
    if (made.refused) {
        requireAnswer(made.last, () => budgetInputsOf(input.config, input.options));
        throw new SimulatorExecutionError(made.refused.reason);
    }
    feedTheFills(made.last.fills);
    counted.answered.ladder++;
    return made.result;
}

/** Request a bounded observation from the simulator job using the same configuration and option wire forms as a run. */
export function runObservation(config: Config, options: RunOptions, member: string, observation: unknown): unknown {
    const { to, counted } = session();
    const request = requestOf(config, options);
    const encoded = JSON.stringify({ ...JSON.parse(request.options_text), [member]: observation });
    const answer = ask(to, counted, JSON.stringify({ config: request.config_text, options: encoded, members: {} }));
    requireAnswer(answer, () => budgetInputsOf(config, options));
    counted.answered.observation++;
    return answer[member];
}
