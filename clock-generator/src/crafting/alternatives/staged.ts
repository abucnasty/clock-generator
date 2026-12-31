import { invokeNode } from "../search/node-entry";
import { preparedInvocation } from "../search/node-host";
import { CHECK_SELECTED_MAKER, NEIGHBOUR_CLOCKS_MAKER, ORDINARY_MODEL_VERSION, openOrdinaryModel, stagesFor, type ClockRanking, type PreferenceModel } from "../search";
/**
 * The staged generation (Node only): one headless entry for tests, blasts, the record, pricing and experiments.
 *
 * Find stops at the first qualifying arrival and completes its short attempt. Improve starts a fresh deeper run.
 * Only full also tightens inside each deeper output-wait pass. The legacy result is the last stage's result. Beside it the staged result keeps what the run's makers did: a manifest row for every slot of every pass, the pool
 * of every clock the makers made before any alias filter dropped it (by value and provenance), and the ticks by layer and pass and by
 * maker, read from the run's own maker log events. Capturing these adds no tick and changes no result (`staged-capture.ts`).
 *
 * The coverage `exhaustive` runs that deeper run as layer 1, unchanged, then layer 2 (`staged-exhaustive.ts`): a worklist of output waits,
 * each pass new work with every gate open and nothing tightened. The pool is the union of both layers; the result adds the waits and the
 * comparison of the union's pick with layer 1's, both before tightening. Layer 1's selection stays the selection.
 *
 * No result is labelled globally optimal: the selection is the legacy selection.
 */
import { toPortable, type CompactStateTransitionHistory } from "../sequence/compact-history";
import { freshRunBackend } from "../plan/run-backend";
import { createHash } from "crypto";
import { isDeepStrictEqual } from "util";
import type { Config } from "../../config/schema";
import { generateStageAlternatives } from "./alternatives";
import { type ClockAlternative, type ClockAlternativesResult } from "./alternatives-types";
import { stageLogs, makerLogOn, stageTicksEventOf, withMakerLog, type MakerLogEvent, type MakerLogSink } from "../run-log/maker-log";
import type { BlueprintGenerationResult, GenerateClockOptions } from "../plan/unclocked-run-types";
import { clockProofOf, type ClockProof } from "../assessment";
import type { JudgedOutputWait } from "../generate/output-swing-pass";
import { stagedCaptureOn, tickBucketOf, withStagedCapture, type StagedCapture, type StagedCaptureKind, type StagedLayer, type StagedPass, type StagedRanked, type StagedSlotRow } from "./staged-capture";
import { compareLayers, runLayerTwo, type StagedExhaustive } from "./staged-exhaustive";
import { tickLedgerMark, tickLedgerSince } from "../run-log/tick-ledger";
import { finishedClockOf } from "../trial/selected-clock-check";

/** How much a staged generation runs: today's fresh deeper run (the default and the comparison anchor), or that run and layer 2 after it */
export type StagedCoverage = "deeper-as-today" | "exhaustive";

/** Find stops at a qualifying arrival. Find+Improve adds a fresh deeper run. Full also tightens within each deeper pass. */
export type StagedStages = "find" | "find+improve" | "full";

/** The policy version: no switch yet, every later cut off by default */
export interface StagedPolicy {
    version: "fio-1";
}

export const STAGED_POLICY_VERSION = "fio-1";

/** The options of a staged generation: the stages, the coverage and the policy, and every option of a generation, forwarded unchanged */
export interface StagedOptions extends GenerateClockOptions {
    stages: StagedStages;
    /** Omitted means `deeper-as-today` */
    coverage?: StagedCoverage;
    policy: StagedPolicy;
}

/** Where a pool entry was made: one per time it was made, the earliest first */
export interface StagedProvenance {
    kind: StagedCaptureKind;
    slot: string;
    /** The definition that made it (a child run's id differs from its slot) */
    maker: string;
    layer: StagedLayer;
    pass: StagedPass;
    /** For an alias: the sha256 of the run signature of the clock it is the same as */
    aliases?: string;
    /**
     * For a window merge or a tightened clock: the result key (`result_key`) of the clock it replaces. A result key, not a value key: a
     * listing can rename the clock it replaces (a region clock is listed as `<id>_region`), and the pool holds it as it was made
     */
    replaces?: string;
}

/** A clock the makers made, by value; `provenance[0]` is the one it is credited to */
export interface StagedPoolEntry {
    /** The value key: the sha256 of the whole clock as captured (an unassessed alias: of its raw output). Two entries never share one */
    key: string;
    /** The sha256 of the clock's generation result, which a listed clock keeps when the listing renames it */
    result_key: string;
    /** False for an alias returned before it was assessed: it borrows no assessment, adds no tick, and is never selectable */
    assessed: boolean;
    selectable: boolean;
    /** The sha256 of the run signature it was made with */
    signature: string;
    id: string | null;
    verdict: string | null;
    /** The output wait its checks judged; null where none was judged */
    judged_output_wait: JudgedOutputWait | null;
    /** The raw rank inputs (rank.ts), so that a pricing policy can rank the pool again without simulating; null for an unassessed alias */
    ranking: ClockRanking | null;
    /** Its proof status (proof-ledger.ts); null for an unassessed alias */
    proof: ClockProof | null;
    /** The sha256 of its clock windows */
    windows: string;
    provenance: StagedProvenance[];
    /** The clock in memory (an assessed entry) */
    clock?: ClockAlternative;
    /** The raw output in memory (an unassessed alias) */
    raw?: BlueprintGenerationResult;
}

/** The ticks of one layer and pass and maker (maker log `stage_ticks`) */
export interface StagedTickRow {
    layer: StagedLayer | null;
    pass: StagedPass | null;
    maker: string | null;
    ticks: number;
}

/** The ticks a staged generation simulated, from its maker log's `ticks` and `stage_ticks` events */
export interface StagedTickLedger {
    /** Every tick of the run: the sum of the `ticks` event's rows */
    total: number;
    rows: StagedTickRow[];
    /** By layer and pass: disjoint buckets */
    by_pass: { layer: StagedLayer | null; pass: StagedPass | null; ticks: number }[];
    /** By maker kind: the second, cross-cutting view */
    by_maker: { maker: string | null; ticks: number }[];
    /** Whether both views sum to the total */
    reconciled: boolean;
}

/** What a stage left: its clocks, and the selection of them */
export interface StagedExports {
    alternatives: ClockAlternative[];
    selected_index: number;
}

export interface StagedStageResult {
    stage: StagedStages | "improve" | "optimize";
    coverage: StagedCoverage;
    /** The clocks and exports before the stage; null for the first */
    before: StagedExports | null;
    after: StagedExports;
}

export interface StagedResult {
    stages: StagedStages;
    coverage: StagedCoverage;
    policy: StagedPolicy;
    /** The legacy fields, exactly as `ClockAlternativesResult`: listed clocks, selection, order, exports, why-not-stable, skipped and not-made lists */
    legacy: ClockAlternativesResult;
    recommendation: number | null;
    find_note: ClockAlternativesResult["find_note"];
    find_manifest: StagedSlotRow[];
    find_ledger: StagedTickLedger;
    stage_ticks: { find: number; repeated_find: number; new_improve: number; tightening: number };
    /** The legacy selection and order, kept apart: in this piece they are the selection */
    selection: { selected_index: number; order: number[]; ranking_model: string };
    manifest: StagedSlotRow[];
    pool: StagedPoolEntry[];
    ledger: StagedTickLedger;
    stage_results: StagedStageResult[];
    /** The selected clock of the last stage that finished, kept on a stop, a failure or a regression; null where none was selected */
    last_verified_export: ClockAlternative | null;
    /** The exhaustive coverage's waits and its comparison of the union's pick with layer 1's (staged-exhaustive.ts); absent for deeper-as-today */
    exhaustive?: StagedExhaustive;
}

/** The fields of the staged options that no generation reads */
const STAGED_KEYS = ["stages", "coverage", "policy"] as const;

function refused(message: string): Error {
    return new Error(`generateStaged: ${message}`);
}

function compactHistory(value: unknown): value is CompactStateTransitionHistory {
    return typeof value === "object" && value !== null && "entities" in value && Array.isArray(value.entities)
        && value.entities.every(entity => entity?.columns?.reason instanceof Uint32Array);
}

/**
 * A value's sha256 by value: object keys in sorted order, Maps and Sets by their entries, an undefined value and a number that is not
 * finite kept apart from null. Each object is digested once a call (a result shares parts between its clocks).
 */
export function valueKeyOf(value: unknown): string {
    const seen = new WeakMap<object, string>();
    const open = new Set<object>();
    const digest = (x: unknown): string => {
        if (x === undefined) return "u";
        if (x === null) return "n";
        switch (typeof x) {
            case "number": return Number.isFinite(x) ? `d${x}` : `D${String(x)}`;
            case "string": return `s${JSON.stringify(x)}`;
            case "boolean": return x ? "t" : "f";
            case "bigint": return `b${x}`;
            case "symbol": return `y${x.description ?? ""}`;
            case "function": return `F${x.name}`;
        }
        const object = x as object;
        const known = seen.get(object);
        if (known !== undefined) return known;
        if (open.has(object)) throw new Error("valueKeyOf: the value has a cycle");
        open.add(object);
        const hash = createHash("sha256");
        if (Array.isArray(object)) {
            hash.update("A");
            for (const item of object) hash.update(digest(item) + ",");
        } else if (ArrayBuffer.isView(object)) {
            hash.update(`V${object.constructor.name}`);
            for (const item of Array.from(object as unknown as ArrayLike<number | bigint>)) hash.update(digest(item) + ",");
        } else if (object instanceof Map) {
            hash.update("M");
            for (const [k, v] of object) hash.update(digest(k) + ":" + digest(v) + ",");
        } else if (object instanceof Set) {
            hash.update("S");
            for (const item of object) hash.update(digest(item) + ",");
        } else {
            const proto = Object.getPrototypeOf(object);
            hash.update(proto && proto !== Object.prototype ? `C${proto.constructor?.name}` : "O");
            for (const key of Object.keys(object).sort()) {
                const item = (object as Record<string, unknown>)[key];
                // Compact histories use process-local reason ids. Digest the portable names and local numbering.
                const history = key === "serializable_state_transition_history" || key === "state_transition_history";
                hash.update(JSON.stringify(key) + ":" + digest(history && compactHistory(item) ? toPortable(item) : item) + ",");
            }
        }
        open.delete(object);
        const made = `h${hash.digest("hex")}`;
        seen.set(object, made);
        return made;
    };
    return createHash("sha256").update(digest(value)).digest("hex");
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The value keys of one generation's objects (`valueKeyOf`), each object digested once */
function valueKeys(): (value: object) => string {
    const keys = new WeakMap<object, string>();
    return value => {
        let key = keys.get(value);
        if (key === undefined) keys.set(value, key = valueKeyOf(value));
        return key;
    };
}

/** The pool, from the captures in the order they were made: one entry per value, every provenance kept, credited to the earliest */
function poolOf(captures: readonly StagedCapture[], keyOf: (value: object) => string): StagedPoolEntry[] {
    const entries = new Map<string, StagedPoolEntry>();
    for (const capture of captures) {
        const value = capture.clock ?? capture.raw;
        if (value === undefined) continue;
        const key = keyOf(value);
        const provenance: StagedProvenance = { kind: capture.kind, slot: capture.slot, maker: capture.maker, layer: capture.layer, pass: capture.pass,
            ...(capture.aliases !== undefined && { aliases: sha256(capture.aliases) }),
            ...(capture.replaces !== undefined && { replaces: keyOf(capture.replaces.result) }) };
        const known = entries.get(key);
        if (known !== undefined) {
            known.provenance.push(provenance);
            continue;
        }
        const clock = capture.clock;
        const result = clock?.result ?? capture.raw!;
        const assessed = clock !== undefined;
        entries.set(key, {
            key, result_key: keyOf(result), assessed, selectable: assessed, signature: sha256(capture.signature),
            id: clock?.id ?? null, verdict: clock?.verdict ?? null, judged_output_wait: clock?.judged_output_wait ?? null,
            ranking: clock?.ranking ?? null, proof: clock === undefined ? null : clockProofOf(clock.assessment),
            windows: valueKeyOf(result.clock_windows), provenance: [provenance],
            ...(clock !== undefined ? { clock } : { raw: capture.raw }),
        });
    }
    return [...entries.values()];
}

/** The layer and pass of a tick bucket (`tickBucketOf`); null for a tick outside every bucket */
function bucketPlace(bucket: string | null): { layer: StagedLayer | null; pass: StagedPass | null } {
    if (bucket === null) return { layer: null, pass: null };
    const match = /^layer([12]):(.+)$/.exec(bucket);
    if (match === null) throw new Error(`generateStaged: an unknown tick bucket ${bucket}`);
    return { layer: Number(match[1]) as StagedLayer, pass: match[2] as StagedPass };
}

function ledgerOf(ticks: MakerLogEvent | undefined, stage_ticks: MakerLogEvent | undefined): StagedTickLedger {
    const total = ((ticks?.rows ?? []) as { ticks: number }[]).reduce((sum, row) => sum + row.ticks, 0);
    const rows: StagedTickRow[] = ((stage_ticks?.rows ?? []) as { bucket: string | null; maker: string | null; ticks: number }[])
        .map(row => ({ ...bucketPlace(row.bucket), maker: row.maker, ticks: row.ticks }));
    const by_pass = new Map<string, { layer: StagedLayer | null; pass: StagedPass | null; ticks: number }>();
    const by_maker = new Map<string, { maker: string | null; ticks: number }>();
    for (const row of rows) {
        const place = `${row.layer}:${row.pass}`;
        const pass = by_pass.get(place) ?? by_pass.set(place, { layer: row.layer, pass: row.pass, ticks: 0 }).get(place)!;
        pass.ticks += row.ticks;
        const maker = `${row.maker}`;
        const made = by_maker.get(maker) ?? by_maker.set(maker, { maker: row.maker, ticks: 0 }).get(maker)!;
        made.ticks += row.ticks;
    }
    const sum = (list: Iterable<{ ticks: number }>) => [...list].reduce((total, row) => total + row.ticks, 0);
    return { total, rows, by_pass: [...by_pass.values()], by_maker: [...by_maker.values()],
        reconciled: ticks !== undefined && stage_ticks !== undefined && sum(by_pass.values()) === total && sum(by_maker.values()) === total };
}

/** The `staged_pool` event: each entry without the clock in memory */
function poolEventOf(pool: readonly StagedPoolEntry[]): MakerLogEvent {
    return { event: "staged_pool", entries: pool.map(({ clock: _clock, raw: _raw, ...entry }) => entry) };
}

/** The deeper run as the blast's flag pair makes it (`BLAST_OVERRIDES`): the override merged into the config's own */
function deeperConfigOf(config: Config): Config {
    return { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } };
}

function checkedCoverage(options: StagedOptions): StagedCoverage {
    if (!["find", "find+improve", "full"].includes(options.stages)) throw refused("unsupported stages");
    if (options.policy?.version !== STAGED_POLICY_VERSION) throw refused(`the policy ${JSON.stringify(options.policy)} is not supported; the policy is { version: "${STAGED_POLICY_VERSION}" }`);
    const coverage = options.coverage ?? "deeper-as-today";
    if (coverage !== "deeper-as-today" && coverage !== "exhaustive") throw refused(`the coverage ${JSON.stringify(coverage)} is not supported`);
    return coverage;
}

function generationOptionsOf(options: StagedOptions): GenerateClockOptions {
    const forwarded: Record<string, unknown> = { ...options };
    for (const key of STAGED_KEYS) delete forwarded[key];
    return forwarded as GenerateClockOptions;
}

/**
 * Runs the staged generation (see the module). Every per-job option is forwarded to the generation unchanged; an option the staged path
 * cannot honour is refused with an error, never dropped. The run always keeps a maker log of its own, for its tick ledger; the caller's
 * `makerLog`, where given, gets every event of it, the staged events included, and `seconds` last.
 */
function runStage(model: PreferenceModel, config: Config, options: StagedOptions, stage_name: StagedStageResult["stage"]): StagedResult {
    const coverage = checkedCoverage(options);
    if (makerLogOn() || stagedCaptureOn()) throw refused("a staged generation does not run inside another generation: it keeps a maker log and a capture of its own");
    const generation = generationOptionsOf(options);
    const callerLog: MakerLogSink | undefined = generation.makerLog;
    const captures: StagedCapture[] = [];
    const manifest: StagedSlotRow[] = [];
    let ticks: MakerLogEvent | undefined;
    let stage_ticks: MakerLogEvent | undefined;
    let seconds: MakerLogEvent | undefined;
    let opened = false;
    const sink: MakerLogSink = event => {
        opened = true;
        if (event.event === "ticks") ticks = event;
        if (event.event === "stage_ticks") stage_ticks = event;
        // the seconds come last, after the staged events below
        if (event.event === "seconds") seconds = event;
        else callerLog?.(event);
    };
    const ranked: StagedRanked[] = [];
    let stated_wait: number | null = null;
    const observer = { onCapture: (capture: StagedCapture) => { captures.push(capture); }, onSlot: (row: StagedSlotRow) => { manifest.push(row); },
        onRanked: (it: StagedRanked) => { ranked.push(it); }, onActiveWait: (wait: number | null) => { stated_wait = wait; } };
    const finding = options.stages === "find";
    // Keep the verification input identical across the fresh jobs. Only the explicit stage controls the search gates.
    const deeper = deeperConfigOf(config);
    if (options.stages !== "full") generation.prove_selected_clock = false;
    if (stage_name !== "find" && stage_name !== "improve" && stage_name !== "full") throw refused("unexpected search stage");
    generation.search_stage = stage_name;
    const layerOne = () => generateStageAlternatives(model, config, deeper, { ...generation, makerLog: sink });
    let layer_two: ReturnType<typeof runLayerTwo> | undefined;
    // inside a ledger already open (the blast's, around each job) the run's own log counts to that one and gives no ticks: read what it
    // counted after this mark instead
    const mark = tickLedgerMark();
    const legacy = withStagedCapture(observer, 1, () => coverage === "deeper-as-today" ? layerOne()
        // one maker log over both layers, so that its ticks are every tick of the run: layer 1's own log is this one (a nested log is the outer)
        : withMakerLog(sink, () => {
            const legacy = layerOne();
            // layer 2 makes no explored strategy and keeps no log of its own: it reports beside layer 1's selection
            const { explore_strategies: _explore, makerLog: _log, ...layer_options } = generation;
            layer_two = runLayerTwo(deeper, layer_options, captures, manifest, model, config);
            return legacy;
        }, { repeat_check: generation.maker_log_repeat_check === true }, result => result.alternatives));
    if (mark !== undefined) {
        const counted = tickLedgerSince(mark);
        ticks = { event: "ticks", rows: counted.rows };
        stage_ticks = stageTicksEventOf(counted);
        if (stage_ticks !== undefined) callerLog?.(stage_ticks);
    }
    if (!opened || ticks === undefined) throw refused("the generation kept no maker log of its own: a staged generation does not run inside another generation");
    const keyOf = valueKeys();
    const pool = poolOf(captures, keyOf);
    const ledger = ledgerOf(ticks, stage_ticks);
    const exhaustive: StagedExhaustive | undefined = layer_two === undefined ? undefined : {
        waits: layer_two.waits, comparison: compareLayers(ranked, stated_wait, layer_two.waits, layer_two.limit, keyOf, model),
    };
    if (callerLog !== undefined) {
        callerLog({ event: "staged_manifest", stages: options.stages, coverage, policy: options.policy.version, rows: manifest,
            ...(exhaustive !== undefined && { exhaustive }) });
        callerLog(poolEventOf(pool));
        if (seconds !== undefined) callerLog(seconds);
    }
    const selected = legacy.alternatives[legacy.selected_index] ?? null;
    return {
        stages: options.stages, coverage, policy: options.policy, legacy,
        recommendation: legacy.recommendation ?? null,
        find_note: legacy.find_note, find_manifest: finding ? manifest : [], find_ledger: ledger,
        stage_ticks: { find: finding ? ledger.total : 0, repeated_find: 0, new_improve: 0, tightening: 0 },
        selection: { selected_index: legacy.selected_index, order: legacy.order, ranking_model: legacy.ranking_model },
        manifest, pool, ledger,
        stage_results: [{ stage: stage_name, coverage, before: null, after: { alternatives: legacy.alternatives, selected_index: legacy.selected_index } }],
        last_verified_export: selected,
        ...(exhaustive !== undefined && { exhaustive }),
    };
}

/**
 * The public Node wrapper for a later stage: it runs Find and the requested deeper stage fresh, with
 * every per-job option forwarded as `generateStaged` forwards them. `optimize` is today's run too, its tightening included, until a later
 * change makes it a stage of its own.
 */
export function resumeStaged(config: Config, to: "improve" | "optimize", options: GenerateClockOptions = {}): StagedResult {
    if (to !== "improve" && to !== "optimize") throw refused(`resumeStaged takes "improve" or "optimize", not ${JSON.stringify(to)}`);
    for (const key of STAGED_KEYS) if (key in options) throw refused(`resumeStaged takes no ${key}: it runs ${to} at the deeper-as-today coverage`);
    return generateStaged(config, { ...options, stages: to === "improve" ? "find+improve" : "full", coverage: "deeper-as-today", policy: { version: STAGED_POLICY_VERSION } });
}

/** Match the work of a fresh deeper run to the slots actually reached by Find, and to Find's check of the clock where both select the same one. */
function stageCosts(found: StagedResult, improved: StagedResult) {
    const attempted = found.manifest.filter(slot => slot.status === "attempted" || slot.status === "duplicate");
    const [found_clock, clock] = [found, improved].map(it => it.last_verified_export && finishedClockOf(it.last_verified_export));
    const checked_again = isDeepStrictEqual(found_clock, clock) ? found.ledger.rows.filter(row => row.maker === CHECK_SELECTED_MAKER) : [];
    let repeated_find = 0;
    let tightening = 0;
    for (const row of improved.ledger.rows) {
        if (row.maker === "tighten-selected" || row.maker === NEIGHBOUR_CLOCKS_MAKER) tightening += row.ticks;
        else if (row.maker === CHECK_SELECTED_MAKER)
            repeated_find += Math.min(row.ticks, checked_again.find(it => it.layer === row.layer && it.pass === row.pass)?.ticks ?? 0);
        else if (attempted.some(it => it.layer === row.layer && it.pass === row.pass
            && (it.slot === row.maker || it.maker === row.maker || (it.slot === "primary" && row.maker === "primary-planning")))) repeated_find += row.ticks;
    }
    return { find: found.ledger.total, repeated_find, new_improve: improved.ledger.total - repeated_find - tightening, tightening };
}

export function generateStaged(config: Config, options: StagedOptions): StagedResult {
    checkedCoverage(options);
    return invokeNode(() => preparedInvocation(config, options, ORDINARY_MODEL_VERSION, options.stages),
        () => runStages(config, options));
}

function runStages(config: Config, options: StagedOptions): StagedResult {
    freshRunBackend();
    const logs = stageLogs(options.makerLog);
    const [first, next] = stagesFor(options.stages);
    if (first !== "find") throw refused("expected an initial Find stage");
    const found = runStage(openOrdinaryModel(), config, { ...options, stages: first, coverage: "deeper-as-today", makerLog: logs.find }, first);
    if (next === undefined) {
        logs.finishFind();
        return found;
    }
    freshRunBackend();
    if (next !== "full" && next !== "improve") throw refused("unexpected deeper stage");
    const improved = runStage(openOrdinaryModel(), config, { ...options, makerLog: logs.improve }, next);
    const stage_ticks = stageCosts(found, improved);
    const rows = [...found.ledger.rows, ...improved.ledger.rows];
    const ledger = ledgerOf({ event: "ticks", rows }, { event: "stage_ticks", rows: rows.map(row => ({
        ...row, bucket: row.layer && row.pass ? tickBucketOf(row.layer, row.pass) : null,
    })) });
    improved.stage_results[0].before = found.stage_results[0].after;
    return { ...improved, find_note: found.find_note, find_manifest: found.manifest, find_ledger: found.ledger,
        legacy: { ...improved.legacy, find_note: found.find_note }, stage_ticks, ledger,
        stage_results: [...found.stage_results, ...improved.stage_results] };
}
