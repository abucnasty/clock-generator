/** Simulator job binding, wire requests and result adapters shared by Node and browser workers. */
import { withoutOutsideSupply } from "../../config/outside-supply";
import { SimulatorExecutionError } from "./core-check";
import { configForSimulator } from "./core-config";
import type { Config } from "../../config";
import type { BuildRun, RunOptions } from "./unclocked-run";
import type { LossOutcome } from "../disturbance-trial";
import { CORPUS_FIELDS, decodeCorpus, encodeCorpus, sameCodecValue, type CorpusField } from "./run-corpus";
import { tickLedgerOn, tickPurposeRunning, tickScopeNow, withLoopsWatched, type LoopCount } from "../tick-ledger";
import { tapFills } from "../runner/steps/backpressure-fill-step";
import { aloneReadOf, answerRefusalOf, builtRunOf, configFallbackOf, copiesTakesOf, exactFallbackOf, fallbackReasonOf, feedTheFills, feedTheLoops, feedTheShadow, lossOutcomeOf, madeAtEndsOf,
    membersAsked, mirroredBudgetErrorOf, mirroredErrorOf, onLiveRead, outputBeltOf, runDifferences, stockFormNow, stockOf, unprovenFallbackOf, valueDifferences, type Difference, type RunDerivations } from "./core-result";
import { FractionalSwingsRefusedError } from "../sequence/cycle/swing-distribution";
import { ClockWindowCycleLimitError } from "./clock-window-cycle-limit";
import { makerLogOn } from "../maker-log";
import type { OutputBeltRun } from "../output-belt-run";

/** The core, as its installer binds it: a request text in, a result text out (never a throw for a refusal) */
export interface CoreCall {
    run(request: string): string;
    /**
     * Where the installer turns the batch call on (CORE_ADAPTER_BATCH): several requests in one call, made on the add-on's
     * threads; each answer text byte for byte the one `run` gives for it, in request order, and each run's ms
     */
    batch?(requests: string[]): { answers: string[]; memberMs: number[] };
}

/** What the backend tells its installer: one event a difference, a refusal or an error (and in core mode one a run) */
export type BackendEvent = Record<string, unknown>;

export interface RunBackend {
    mode: "shadow" | "core";
    core: CoreCall;
    log(event: BackendEvent): void;
    /** Makes the request sent to the core from the encoded one (the negative control moves a window); the identity where unset */
    alter?: (request: string) => string;
    /** Changes the core's parsed answer before it is used (the negative control of the second shadow and core mode) */
    alterAnswer?: (answer: any) => void;
    /**
     * CORE_ADAPTER_UNREAD: a run made inside `withMembersUnread` (its callers read neither its final history nor its state
     * transitions) asks the core for neither; unset, every run asks for both
     */
    unread?: boolean;
    /**
     * Shadow mode, CORE_ADAPTER_STOCK_CHECK: each answered stock run is asked once more in the other compact form (run lists
     * against the periodic form), and both, read by `stockOf`, are compared deep and exact (`counts.stock_forms`)
     */
    checkStockForms?: boolean;
    /**
     * CORE_ADAPTER_AHEAD (default on): core mode leaves a run whose config the core refuses at its belts (`configFallbackOf`) to
     * TypeScript before its request is built, and the batch call does not ask it; shadow mode checks the rule against the core's
     * answers (`counts.ahead`)
     */
    refuseAhead?: boolean;
    /**
     * CORE_ADAPTER_ALONE: the hook above the seam for the lane check's run of one copy alone (`aloneLaneRun`, shared-lane-verdict.ts
     * `runAlone`), answered from the core's `drops` member; unset, those runs pass the seam as readers
     */
    alone?: boolean;
    /**
     * CORE_ADAPTER_LADDER: the hook above the seam for the rate judge's ladder run of the copies (`ladderLaneRun`,
     * shared-lane-verdict.ts `ladderRunOf`), asked of the core by `go_on_at` with `stop_at`; unset, those runs pass
     * the seam as readers
     */
    ladder?: boolean;
    /**
     * CORE_ADAPTER_SPAN: the hook above the seam for the lane verdict's span run of the copies (`copiesSpanRun`,
     * shared-lane-verdict.ts `copiesSpanOf` under `copiesRunOf`), answered from the core's `copies` member: `made`, `run_last_tick`
     * and the output belt's hands; unset, those runs pass the seam as readers
     */
    span?: boolean;
    /**
     * CORE_ADAPTER_TAKES: the hook above the seam for the lane verdict's run of the copies read whole (`copiesTakesRun`,
     * shared-lane-verdict.ts `copyLaneTakes`), answered from the core's `copies` member; unset, those runs pass the seam as readers
     */
    takes?: boolean;
    /**
     * Core mode, CORE_ADAPTER_MIRRORED_CHECK: where the core's refusal gives TypeScript's error (core-result.ts `mirroredErrorOf`),
     * TypeScript's run is made as well and the error it throws compared with the one thrown (class, message, the output swings a
     * cycle, reason), counted and logged; the one thrown is the core's either way
     */
    checkMirrored?: boolean;
}

/** The second shadow's counts: the whole result built from the core's answer against TypeScript's */
export interface FullCounts {
    compared: number;
    equal: number;
    differ: number;
    /** Differences by member (a run can differ in several) */
    differ_members: Record<string, number>;
    /** Runs not built, by reason (the run kind is TypeScript's, or the answer cannot make the result) */
    not_built: Record<string, number>;
}

/** Core mode's counts */
export interface CoreModeCounts {
    /** Runs the core answered: TypeScript made none of them */
    answered: number;
    /** Runs TypeScript made, by reason */
    fallback: Record<string, number>;
    /** Of them, runs where the core panicked */
    panics: number;
    /** Reads of a member the core does not give (each throws), by member */
    live_reads: Record<string, number>;
    /** ms in the core's calls, in building results and feeding the bookkeeping, and in TypeScript's fallback runs */
    core_ms: number;
    build_ms: number;
    fallback_ms: number;
    /** Ticks of the runs the core answered */
    answered_ticks: number;
    /** Runs where TypeScript's error was thrown from the core's refusal, TypeScript making none of them (`mirroredErrorOf`) */
    mirrored: number;
    /** Of them, with `checkMirrored`: TypeScript's error made beside it, and how many differed */
    mirror_checked: number;
    mirror_differ: number;
}

export interface ShadowCounts {
    mode: "shadow" | "core";
    /** Runs that passed the backend */
    runs: number;
    /** Runs the core was asked to make */
    calls: number;
    /** Runs whose core answer was compared */
    compared: number;
    equal: number;
    differ: number;
    /** Differences by member (a run can differ in several) */
    differ_members: Record<string, number>;
    /** Core refusals by reason (a refusal named by the core, a panic it caught, an error of the call) */
    refused: Record<string, number>;
    /** Runs not sent: TypeScript threw (`threw`), or the request holds a live member */
    not_sent: Record<string, number>;
    /** Text sent and received, in UTF-16 code units (the texts are ASCII: bytes) */
    bytes_in: number;
    bytes_out: number;
    ts_ms: number;
    core_ms: number;
    /** By the ledger's purpose (null: no ledger open): runs, equal (shadow) or answered (core mode) */
    by_purpose: Record<string, { runs: number; equal: number }>;
    full: FullCounts;
    core_mode: CoreModeCounts;
    /** The hook above the seam for the loss trials on the copies (`copiesLossRun`) */
    copies_hook: CopiesHookCounts;
    /** The hook above the seam for the lane check's run of one copy alone (`aloneLaneRun`), in the same counts */
    alone_hook: CopiesHookCounts;
    /** The hook above the seam for the rate judge's ladder run of the copies (`ladderLaneRun`) */
    ladder_hook: LadderHookCounts;
    /** The hook above the seam for the lane verdict's span run of the copies (`copiesSpanRun`), in the same counts */
    span_hook: CopiesHookCounts;
    /** The hook above the seam for the lane verdict's run of the copies read whole (`copiesTakesRun`), in the same counts */
    takes_hook: CopiesHookCounts;
    /**
     * Shadow mode: the config rule (`configFallbackOf`) against the core's answer, run by run: `checked`; `wrong` where the rule
     * names a refusal and the core answered; `missed` where the core refused at a belt (strategy or lane) and the rule named none
     */
    ahead: { checked: number; wrong: number; missed: number };
    /** The batch call (`beginPrefetchedRuns`), where the installer turned it on */
    batch: BatchCounts;
    /** The form the stock was asked in (core-result.ts `stockFormNow`, at the install) */
    stock_form: string;
    /**
     * Runs asked without their final history and transitions (`withMembersUnread`, where `unread` is on): `runs`; of them asked
     * again whole because the run memo could keep the run (`reasked`)
     */
    unread: { runs: number; reasked: number };
    /** Shadow mode with `checkStockForms`: stock runs whose two compact forms were compared, equal, differing, and the bytes of each */
    stock_forms: { compared: number; equal: number; differ: number; not_compared: number; runs_bytes: number; periods_bytes: number };
    /** Requests of a run on the copies made (`copiesRequestOf`, every hook), and of them those whose layout carries the run's own config */
    copies_requests: { made: number; with_config: number };
}

/**
 * The batch call's counts: answers made ahead of a group's loop, then handed to its runs as they ask (`ask`), or never handed
 * (a member past the loop's stop, a memo hit) and dropped when the group ends
 */
export interface BatchCounts {
    /** Groups prefetched, and the runs the group's own inputs named (before the dedup) */
    groups: number;
    named: number;
    /** Requests sent in batches (distinct texts), and of them answers handed to a run and answers dropped unused */
    sent: number;
    used: number;
    unused: number;
    /** Runs asked inside a group whose text no prefetched answer had (asked alone, as without the batch) */
    missed: number;
    /** Inputs that could not be built (the group then runs as without the batch) */
    input_errors: number;
    /** ms of the batch calls (wall), the sum of their runs' own ms, of the used ones, and of the dropped ones (wasted) */
    ms: number;
    member_ms: number;
    used_ms: number;
    wasted_ms: number;
    /** ms building the groups' requests */
    request_ms: number;
}

/**
 * The counts of the hook above the run seam (`copiesLossRun`): the loss trials on the copies, whose run the seam cannot hand
 * to the core (its `on_context` installs the lanes the caller's model reads). Its runs pass the seam only where TypeScript makes them.
 */
export interface CopiesHookCounts {
    /** Runs that reached the hook */
    runs: number;
    /** Shadow mode: the hook's request texts against the ones the seam was given for the same run (exact) */
    request_equal: number;
    request_differ: number;
    /** Shadow mode: the seam saw no run of the copies, or more than one, inside the hook's run */
    request_not_seen: number;
    /** Shadow mode: what the hook would return against what TypeScript returned to the caller (deep, exact), and the loops and fills */
    compared: number;
    equal: number;
    differ: number;
    differ_members: Record<string, number>;
    /** Core refusals by reason (both modes) */
    refused: Record<string, number>;
    /** Shadow mode: TypeScript threw */
    threw: number;
    /** Core mode: runs the core answered (TypeScript made none of them, and the seam saw none) */
    answered: number;
    /** Core mode: runs TypeScript made, by reason (each passes the seam, which counts it too: a reader) */
    fallback: Record<string, number>;
    panics: number;
    /** ms in the core's calls, in building and feeding the bookkeeping, in TypeScript's runs (shadow mode: every run; core mode: the fallbacks) */
    core_ms: number;
    build_ms: number;
    ts_ms: number;
    answered_ticks: number;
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

/** What callers read of a run of one copy alone (shared-lane-verdict.ts `AloneRun`): each recorder's public members, the last tick, the hands */
export interface AloneRead {
    recorders: Map<string, { readonly hands: readonly unknown[]; readonly pickups: readonly unknown[]; readonly hand_ends: readonly number[]; last_tick: number }>;
    last_tick: number;
    handOf: (inserter_id: string, item: string) => number;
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

/** What the seam saw of the hook's run in shadow mode: its request texts, loops and fills */
interface SeamSeen {
    config_text: string;
    options_text: string;
    loops: Record<string, LoopCount>;
    fills: string[];
}

let backend: RunBackend | undefined;
let openDefault: (() => void) | undefined;

/** A platform entry point can defer loading the simulator until the first request. */
export function registerRunBackend(open: () => void): void {
    openDefault = open;
}

function activeBackend(): RunBackend | undefined {
    if (backend === undefined) openDefault?.();
    return backend;
}

let counts: ShadowCounts | undefined;
/** Set while the hook's TypeScript run is made in shadow mode: the seam hands it what it saw of the copies run */
let seam_seen: SeamSeen[] | undefined;
/** Which hook set `seam_seen`: the seam hands it the runs of that hook's kind only */
let seam_watch: "copies" | "alone" | "ladder" | "span" | "takes" | undefined;

const now = (): number => (typeof performance === "undefined" ? Date.now() : performance.now());

const emptyCounts = (mode: "shadow" | "core"): ShadowCounts => ({ mode, runs: 0, calls: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
    not_sent: {}, bytes_in: 0, bytes_out: 0, ts_ms: 0, core_ms: 0, by_purpose: {},
    full: { compared: 0, equal: 0, differ: 0, differ_members: {}, not_built: {} },
    core_mode: { answered: 0, fallback: {}, panics: 0, live_reads: {}, core_ms: 0, build_ms: 0, fallback_ms: 0, answered_ticks: 0, mirrored: 0, mirror_checked: 0, mirror_differ: 0 },
    copies_hook: { runs: 0, request_equal: 0, request_differ: 0, request_not_seen: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
        threw: 0, answered: 0, fallback: {}, panics: 0, core_ms: 0, build_ms: 0, ts_ms: 0, answered_ticks: 0 },
    alone_hook: { runs: 0, request_equal: 0, request_differ: 0, request_not_seen: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
        threw: 0, answered: 0, fallback: {}, panics: 0, core_ms: 0, build_ms: 0, ts_ms: 0, answered_ticks: 0 },
    ladder_hook: { runs: 0, request_equal: 0, request_differ: 0, request_not_seen: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
        threw: 0, answered: 0, fallback: {}, panics: 0, core_ms: 0, build_ms: 0, ts_ms: 0, answered_ticks: 0, stopped_at: {}, calls: 0, judge_calls: 0 },
    span_hook: { runs: 0, request_equal: 0, request_differ: 0, request_not_seen: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
        threw: 0, answered: 0, fallback: {}, panics: 0, core_ms: 0, build_ms: 0, ts_ms: 0, answered_ticks: 0 },
    takes_hook: { runs: 0, request_equal: 0, request_differ: 0, request_not_seen: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
        threw: 0, answered: 0, fallback: {}, panics: 0, core_ms: 0, build_ms: 0, ts_ms: 0, answered_ticks: 0 },
    ahead: { checked: 0, wrong: 0, missed: 0 },
    batch: { groups: 0, named: 0, sent: 0, used: 0, unused: 0, missed: 0, input_errors: 0, ms: 0, member_ms: 0, used_ms: 0, wasted_ms: 0, request_ms: 0 },
    stock_form: stockFormNow(), unread: { runs: 0, reasked: 0 },
    stock_forms: { compared: 0, equal: 0, differ: 0, not_compared: 0, runs_bytes: 0, periods_bytes: 0 },
    copies_requests: { made: 0, with_config: 0 } });

/** Set while a run is made whose callers read neither its final history nor its transitions (`withMembersUnread`) */
let unread_scope = false;

/**
 * `work`, whose first seam run's callers read neither its final history nor its state transitions: in core mode and shadow mode,
 * where the installer turned `unread` on and neither the maker log nor the tick ledger is open, the core is asked for neither
 * (core-result.ts `membersAsked`), and the result's two members are traps (a read is counted and throws). Elsewhere `work`
 * as it is. The callers are in trial.ts.
 */
export function withMembersUnread<T>(work: () => T): T {
    if (activeBackend() === undefined) return work();
    const was = unread_scope;
    unread_scope = true;
    try {
        return work();
    } finally {
        unread_scope = was;
    }
}

/** Whether a run made now asks for no final history and no transitions */
function unreadNow(to: RunBackend, inside: boolean): boolean {
    return inside && to.unread === true && !makerLogOn() && !tickLedgerOn();
}

/** The answers of the open group (`beginPrefetchedRuns`), by the exact request text sent: each handed over once at most */
let prefetched: Map<string, { text: string; ms: number }> | undefined;

/** The batch call's ms for the answer the last `ask` took from the open group; undefined where it called the core itself */
let last_batched: number | undefined;

const bump = (into: Record<string, number>, key: string) => { into[key] = (into[key] ?? 0) + 1; };

/** Installs the backend every seam run is made through (undefined turns it off); the counts start again */
export function installRunBackend(next: RunBackend | undefined): void {
    backend = next;
    counts = next === undefined ? undefined : emptyCounts(next.mode);
    seam_seen = undefined;
    seam_watch = undefined;
    prefetched = undefined;
    const counted = counts;
    onLiveRead(counted === undefined ? undefined : member => bump(counted.core_mode.live_reads, member));
}

/** Whether a backend is installed */
export function runBackendOn(): boolean {
    return activeBackend() !== undefined;
}

/** The backend where one is installed in core mode, for a request outside the seam (core-check.ts: the prepare alone); else undefined */
export function coreModeBackend(): RunBackend | undefined {
    const current = activeBackend();
    return current?.mode === "core" ? current : undefined;
}

/** The counts since the backend was installed (undefined where none is) */
export function runBackendCounts(): ShadowCounts | undefined {
    return counts === undefined ? undefined : JSON.parse(JSON.stringify(counts)) as ShadowCounts;
}

/**
 * The request of a run as the core takes it: `{"config": <config codec text>, "options": <options codec text>}`, the texts
 * exactly as the corpus dumps hold them (scripts/blast/corpus-dump.ts), with the members asked for where given, and the paths
 * of any live member in them
 */
export function requestOf(config: Config, options: RunOptions, members?: Record<string, boolean>): { text: string; config_text: string; options_text: string; live: string[] } {
    const { logger: _logger, debug: _debug, debug_steps: _debug_steps, ...entered } = options;
    const config_made = encodeCorpus(configForSimulator(config));
    const options_made = encodeCorpus(entered);
    return {
        text: JSON.stringify({ config: config_made.text, options: options_made.text, ...(members !== undefined && { members }) }),
        config_text: config_made.text,
        options_text: options_made.text,
        live: [...config_made.live.map(at => `config${at.slice(1)}`), ...options_made.live.map(at => `options${at.slice(1)}`)],
    };
}

/** A value of the core's result in the codec as TypeScript writes it (to show it): decoded (its markers revived), then encoded again */
export const asCodec = (value: unknown): string => encodeCorpus(decodeCorpus(JSON.stringify(value))).text;

/**
 * Whether TypeScript's codec text and a value of the core's answer are the same value (`sameCodecValue`, both decoded); a
 * text or value that cannot be decoded (a live member, none) is the same as nothing
 */
export function sameAsTheCore(ts_text: string, core_value: unknown): boolean {
    try {
        return sameCodecValue(decodeCorpus(ts_text), decodeCorpus(JSON.stringify(core_value)));
    } catch {
        return false;
    }
}

/** Whether TypeScript's fill reports (codec texts) and the core's (`fills` of its answer) differ */
function fillsDiffer(ts_fills: string[], core_fills: unknown): boolean {
    const fills = Array.isArray(core_fills) ? core_fills : [];
    return fills.length !== ts_fills.length || fills.some((fill, index) => !sameAsTheCore(ts_fills[index], fill));
}

/** The core's loops by the ledger's tick loops: the fill and the plan's second prepare are prepare loops, an extra span a simulate loop */
export function coreLoopsByTickLoop(loops: Record<string, number | null>): Record<string, LoopCount> {
    const add = (into: Record<string, LoopCount>, loop: string, ticks: number | null | undefined) => {
        if (ticks === null || ticks === undefined) return;
        const at = into[loop] ??= { ticks: 0, loops: 0 };
        at.ticks += ticks;
        at.loops++;
    };
    const out: Record<string, LoopCount> = {};
    add(out, "prepare_step", loops.prepare);
    add(out, "prepare_step", loops.backpressure_prepare);
    add(out, "prepare_step", loops.fill);
    add(out, "warmup_step", loops.warm_up);
    add(out, "simulate_step", loops.span);
    add(out, "simulate_step", loops.extra_span);
    add(out, "loss_trials", loops.loss);
    return out;
}

/** The members in which TypeScript's run and the core's answer differ, each with both values */
export function differencesOf(ts: { fields: Record<string, string>; loops: Record<string, LoopCount>; fills: string[] }, core: any): { member: string; ts: unknown; core: unknown }[] {
    const out: { member: string; ts: unknown; core: unknown }[] = [];
    for (const field of CORPUS_FIELDS) {
        const absent = core.fields?.[field] === undefined;
        if (absent || !sameAsTheCore(ts.fields[field], core.fields[field])) {
            out.push({ member: `field ${field}`, ts: ts.fields[field], core: absent ? "<absent>" : asCodec(core.fields[field]) });
        }
    }
    const core_loops = coreLoopsByTickLoop(core.loops ?? {});
    for (const loop of new Set([...Object.keys(ts.loops), ...Object.keys(core_loops)])) {
        const a = ts.loops[loop], b = core_loops[loop];
        if (a?.ticks !== b?.ticks || a?.loops !== b?.loops) out.push({ member: `loop ${loop}`, ts: a ?? null, core: b ?? null });
    }
    if (fillsDiffer(ts.fills, core.fills)) {
        out.push({ member: "fill reports", ts: ts.fills, core: Array.isArray(core.fills) ? core.fills.map(asCodec) : [] });
    }
    return out;
}

/** Asks the core: its parsed answer (a refusal where the call threw or gave no JSON), counted; its ms to `own` where given (the
 * hook's), else in core mode to core mode's */
function ask(to: RunBackend, counted: ShadowCounts, request: string, own?: { core_ms: number }): any {
    const sent = to.alter === undefined ? request : to.alter(request);
    counted.calls++;
    counted.bytes_in += sent.length;
    const started = now();
    let answer: any;
    last_batched = undefined;
    // the open group's answer to this exact text, made by the batch call (the answer `run` gives), handed over once
    const ahead = prefetched?.get(sent);
    if (prefetched !== undefined) {
        if (ahead === undefined) {
            counted.batch.missed++;
        } else {
            prefetched.delete(sent);
            counted.batch.used++;
            counted.batch.used_ms += ahead.ms;
            last_batched = ahead.ms;
        }
    }
    try {
        const text = ahead !== undefined ? ahead.text : to.core.run(sent);
        counted.bytes_out += text.length;
        answer = JSON.parse(text);
    } catch (error) {
        throw new SimulatorExecutionError(`Simulator request failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
        const ms = now() - started;
        counted.core_ms += ms;
        if (own !== undefined) own.core_ms += ms;
        else if (to.mode === "core") counted.core_mode.core_ms += ms;
    }
    if (typeof answer?.ok !== "boolean") throw new SimulatorExecutionError("Malformed simulator response: expected an ok flag.");
    if (answer.ok) to.alterAnswer?.(answer);
    return answer;
}

/**
 * Opens a group: the answers of the runs `inputs` names are made ahead by one batch call (the add-on's threads), for a loop
 * of independent runs issued one after another, run between this call and `end()` (in a `finally`). Where no backend with
 * the batch call is installed, or a group is open already: undefined, and `inputs` is not called. Nothing else changes:
 * every run of the loop passes the seam and the backend as before (its sequence number, purpose, memo, feeds, log line,
 * counts); only the text the core returns for a request (`ask`) is taken from the batch where the batch made one for that
 * exact text, which the add-on answers as a call of its own would. The answers the loop does not ask for (a
 * member past its stop, a run the memo hands out) are dropped at `end()`, counted as wasted (`counts.batch`); a run `inputs`
 * did not name, or named differently, is asked alone (`missed`).
 */
export function beginPrefetchedRuns(inputs: () => readonly (readonly [Config, RunOptions, boolean?])[]): { end(): void } | undefined {
    const to = activeBackend();
    const counted = counts;
    if (to === undefined || counted === undefined || to.core.batch === undefined || prefetched !== undefined) return undefined;
    const batch = counted.batch;
    const started = now();
    const texts: string[] = [];
    try {
        const seen = new Set<string>();
        const named = inputs();
        batch.named += named.length;
        for (const [config, options, unread] of named) {
            // as the backend would ask: runs it leaves to TypeScript before the request, and requests with a live member, are not asked;
            // a run its loop makes inside `withMembersUnread` (the third element) with the members it then asks for
            const request = requestOf(config, options, membersAsked(options, unreadNow(to, unread === true)));
            if (request.live.length > 0) continue;
            const sent = to.alter === undefined ? request.text : to.alter(request.text);
            if (seen.has(sent)) continue;
            seen.add(sent);
            texts.push(sent);
        }
    } catch {
        batch.input_errors++;
        batch.request_ms += now() - started;
        return undefined;
    }
    batch.request_ms += now() - started;
    const table = new Map<string, { text: string; ms: number }>();
    if (texts.length > 0) {
        const asked = now();
        let made: { answers: string[]; memberMs: number[] } | undefined;
        try {
            made = to.core.batch(texts);
        } catch {
            made = undefined;
        }
        const ms = now() - asked;
        batch.ms += ms;
        counted.core_ms += ms;
        if (to.mode === "core") counted.core_mode.core_ms += ms;
        if (made === undefined || made.answers.length !== texts.length) {
            batch.input_errors++;
        } else {
            batch.groups++;
            batch.sent += texts.length;
            texts.forEach((text, i) => {
                const member_ms = Number(made!.memberMs[i] ?? 0);
                batch.member_ms += member_ms;
                table.set(text, { text: made!.answers[i], ms: member_ms });
            });
        }
    }
    prefetched = table;
    let ended = false;
    return { end() {
        if (ended) return;
        ended = true;
        if (prefetched === table) prefetched = undefined;
        // made, never handed over: counted here only
        for (const left of table.values()) {
            batch.unused++;
            batch.wasted_ms += left.ms;
        }
        table.clear();
    } };
}

function session() {
    const to = activeBackend();
    if (to === undefined || counts === undefined) throw new SimulatorExecutionError("The simulator is not initialized for this run.");
    return { to, counted: counts };
}

function requireAnswer(answer: any, config: Config, options: RunOptions): void {
    if (answer.ok === true) return;
    if (typeof answer.refused !== "string") throw new SimulatorExecutionError("Malformed simulator refusal.");
    if (answer.panic === true || /^no job /.test(answer.refused)) throw new SimulatorExecutionError(answer.refused);
    throw mirroredErrorOf(answer.refused) ?? mirroredBudgetErrorOf(answer.refused, config, options) ?? new Error(answer.refused);
}

function readAnswer<T>(read: () => T): T {
    try {
        return read();
    } catch (error) {
        throw new SimulatorExecutionError(`Malformed simulator result: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function recordWork(answer: any): void {
    feedTheLoops(answer.loops ?? {});
    feedTheShadow(answer.shadow);
    feedTheFills(answer.fills);
}

export function backendRun(config: Config, options: RunOptions, derive: RunDerivations, keeps?: (ticks: number) => boolean): BuildRun {
    const { to, counted } = session();
    const seq = counted.runs++;
    const purpose = tickScopeNow()?.purpose ?? tickPurposeRunning();
    const byPurpose = counted.by_purpose[String(purpose)] ??= { runs: 0, equal: 0 };
    byPurpose.runs++;
    let unread = unreadNow(to, unread_scope) && options.cold_start === true;
    unread_scope = false;
    const run = () => {
        const request = requestOf(config, options, membersAsked(options, unread));
        if (request.live.length) throw new SimulatorExecutionError(`Cannot send ${request.live.join(", ")} to the simulator.`);
        const answer = ask(to, counted, request.text);
        requireAnswer(answer, config, options);
        return answer;
    };
    let answer = run();
    if (unread && keeps?.(Number(answer.fields?.ticks_simulated))) {
        unread = false;
        answer = run();
    }
    const invalid = answerRefusalOf(answer, options, unread);
    if (invalid) throw new SimulatorExecutionError(invalid);
    const result = readAnswer(() => builtRunOf(config, options, answer, derive, unread));
    recordWork(answer);
    counted.core_mode.answered++;
    counted.core_mode.answered_ticks += Number(answer.ticks);
    byPurpose.equal++;
    to.log({ kind: "run", core: true, seq, purpose, ticks: answer.ticks });
    return result;
}
export function copiesRequestOf(input: CopiesSeamInput, members?: Record<string, boolean>): { text: string; config_text: string; options_text: string; layout_text: string; live: string[] } {
    const made = requestOf(input.config, input.options);
    const layout = encodeCorpus({ ...(input.layout as object), config: configForSimulator(withoutOutsideSupply(input.record_config)) });
    if (counts !== undefined) {
        counts.copies_requests.made++;
        if (input.record_config !== undefined && input.record_config !== null) counts.copies_requests.with_config++;
    }
    return {
        text: JSON.stringify({ config: made.config_text, options: made.options_text, copies: layout.text, ...(members !== undefined && { members }) }),
        config_text: made.config_text,
        options_text: made.options_text,
        layout_text: layout.text,
        live: [...made.live, ...layout.live.map(at => `copies${at.slice(1)}`)],
    };
}
function spanPartsOf(answer: any): { made: ReturnType<typeof madeAtEndsOf>; last_tick: number; output_belt: OutputBeltRun | undefined } {
    const copies = answer?.copies;
    if (copies === undefined || copies === null || typeof copies !== "object") throw new Error("the core's answer has no copies");
    if (copies.refused !== undefined) throw new Error(`the core's copies refused: ${String(copies.refused)}`);
    if (copies.run_last_tick === undefined) throw new Error("the core's copies have no run_last_tick");
    const taken = copiesTakesOf(copies);
    return { made: taken.made as ReturnType<typeof madeAtEndsOf>, last_tick: Number(copies.run_last_tick), output_belt: taken.output_belt };
}

function hookRun<T>(kind: "copies" | "alone" | "span" | "takes", input: CopiesSeamInput | AloneSeamInput, read: (answer: any) => T): T {
    const { to, counted } = session();
    const hook = counted[`${kind}_hook`];
    const seq = hook.runs++;
    const request = "ids" in input ? requestOf(input.config, input.options, { drops: true, shadow: true })
        : copiesRequestOf(input, kind === "copies" ? { shadow: true } : { copies: true, shadow: true });
    if (request.live.length) throw new SimulatorExecutionError(`Cannot send ${request.live.join(", ")} to the simulator.`);
    const answer = ask(to, counted, request.text, hook);
    requireAnswer(answer, input.config, input.options);
    const made = readAnswer(() => read(answer));
    recordWork(answer);
    hook.answered++;
    hook.answered_ticks += Number(answer.ticks);
    to.log({ kind: `${kind}_run`, core: true, seq, ticks: answer.ticks });
    return made;
}

export function copiesLossRun(input: CopiesSeamInput): LossOutcome {
    return hookRun("copies", input, lossOutcomeOf);
}

export function aloneLaneRun(input: AloneSeamInput): ReturnType<typeof aloneReadOf> {
    return hookRun("alone", input, answer => aloneReadOf(answer, input.ids, input.taker_ids));
}

export function copiesSpanRun<S>(input: CopiesSeamInput, read: (made: ReturnType<typeof madeAtEndsOf>, last_tick: number, belt: OutputBeltRun | undefined) => S): S {
    return hookRun("span", input, answer => {
        const span = spanPartsOf(answer);
        return read(span.made, span.last_tick, span.output_belt);
    });
}

export function copiesTakesRun(input: CopiesSeamInput): ReturnType<typeof copiesTakesOf> {
    return hookRun("takes", input, answer => copiesTakesOf(answer.copies));
}

export type LadderSeamInput = CopiesSeamInput;
export interface LadderParts<S, F> {
    input: () => LadderSeamInput;
    window_cycles: readonly number[];
    unasked?: string;
    /** `output_belt`: the belt's hands done by `last_tick`, where the config states an output belt (`outputBeltOf`) */
    spanOf(made: ReturnType<typeof madeAtEndsOf>, last_tick: number, output_belt: OutputBeltRun | undefined): S;
    fourOf(taken: ReturnType<typeof copiesTakesOf>): F;
}
export interface LadderHookCounts extends CopiesHookCounts {
    stopped_at: Record<string, number>;
    calls: number;
    judge_calls: number;
}
function ladderRequestOf(input: LadderSeamInput, window_cycles: readonly number[], stop_at: number | null, members: Record<string, boolean>) {
    const go_on_at = { window_cycles: [...window_cycles], stop_at } as unknown as RunOptions["go_on_at"];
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
function ladderCoreCalls<S, F>(to: RunBackend, counted: ShadowCounts, hook: LadderHookCounts, input: LadderSeamInput, parts: LadderParts<S, F>,
    judge: (span: S, count: number, index: number) => boolean, onEntry?: (span: S, index: number, call: number) => void): LadderMade<S, F> {
    const spans: S[] = [];
    let stop_at: number | null = 0;
    let calls = 0;
    let last: any;
    // a config with an output belt: every call asks the `copies` member, whose belt hands, cut back to each end's tick, are the
    // span's (`copies_at_ends` gives no hands)
    const belt = (input.config as { output_belt?: unknown }).output_belt != null;
    for (;;) {
        const members: Record<string, boolean> = stop_at === null || belt ? { copies: true, shadow: true } : { shadow: true };
        const request = ladderRequestOf(input, parts.window_cycles, stop_at, members);
        calls++;
        hook.calls++;
        last = ask(to, counted, request.text, hook);
        if (last?.ok !== true) return { result: { spans }, calls, stop: "refused", last, refused: { reason: String(last?.refused ?? "no answer"), at: calls, panic: last?.panic === true } };
        const entries = last.copies_at_ends;
        if (!Array.isArray(entries)) return { result: { spans }, calls, stop: "refused", last, refused: { reason: "copies_at_ends not given", at: calls, panic: false } };
        if (belt && last.copies?.output_belt === undefined) return { result: { spans }, calls, stop: "refused", last, refused: { reason: "copies.output_belt not given", at: calls, panic: false } };
        // a rerun from tick 0 reaches the same ends: only the new ones are judged
        for (let index = 0; index < entries.length; index++) {
            const entry = entries[index];
            const last_tick = Number(entry.last_tick);
            const span = parts.spanOf(madeAtEndsOf(entry.made), last_tick, belt ? outputBeltOf(last.copies.output_belt, last_tick) : undefined);
            onEntry?.(span, index, calls);
            if (index < spans.length) continue;
            spans.push(span);
            hook.judge_calls++;
            if (!judge(span, Number(entry.count), index)) {
                if (stop_at !== index) return { result: { spans }, calls, stop: "refused", last, refused: { reason: `the judge stopped at end ${index}, the core at ${String(stop_at)}`, at: calls, panic: false } };
                return { result: { spans }, calls, stop: String(index), last };
            }
        }
        if (stop_at === null) {
            if (last.copies === undefined || last.copies?.refused !== undefined) {
                return { result: { spans }, calls, stop: "refused", last, refused: { reason: `copies ${last.copies === undefined ? "not given" : `refused: ${String(last.copies.refused)}`}`, at: calls, panic: false } };
            }
            return { result: { spans, four: parts.fourOf(copiesTakesOf(last.copies)) }, calls, stop: "full", last };
        }
        stop_at = entries.length > stop_at && stop_at + 1 < parts.window_cycles.length ? stop_at + 1 : null;
    }
}

export function ladderLaneRun<S, F>(parts: LadderParts<S, F>, judge: (span: S, count: number) => boolean): { spans: S[]; four?: F } {
    const { to, counted } = session();
    const hook = counted.ladder_hook;
    const seq = hook.runs++;
    const input = parts.input();
    const made = ladderCoreCalls(to, counted, hook, input, parts, judge);
    if (made.refused) {
        requireAnswer(made.last, input.config, input.options);
        throw new SimulatorExecutionError(made.refused.reason);
    }
    recordWork(made.last);
    hook.answered++;
    hook.answered_ticks += Number(made.last.ticks);
    bump(hook.stopped_at, made.stop);
    to.log({ kind: "ladder_run", core: true, seq, stop: made.stop, calls: made.calls, ticks: made.last.ticks });
    return made.result;
}

/** Request a bounded observation from the simulator job using the same configuration and option wire forms as a run. */
export function runObservation(config: Config, options: RunOptions, member: string, observation: unknown): unknown {
    const { to, counted } = session();
    const request = requestOf(config, options);
    const encoded = JSON.stringify({ ...JSON.parse(request.options_text), [member]: observation });
    const answer = ask(to, counted, JSON.stringify({ config: request.config_text, options: encoded, members: {} }));
    requireAnswer(answer, config, options);
    counted.core_mode.answered++;
    return answer[member];
}
