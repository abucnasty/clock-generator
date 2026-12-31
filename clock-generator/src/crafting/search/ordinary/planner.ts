// Source of truth for ordinary search order and outstanding tickets. Both hosts execute the work
// issued here. Change admission in ./gates and pass progression in ./stages.
import type { PreferenceModel } from "../models/ordinary";
import type { ClockAlternative, ClockAlternativeRun, ClockAlternativeTask, SmallerTimeStudyAllowanceState } from "../../alternatives/alternatives-types";
import { combineWithModel, costKey, findContextOf, openOrdinaryModel, regionSearchIsNeededWithModel, SMALLER_TIME_STUDY_MAKER, eachRun, type StableClockOnOffer } from "../rank";
import { selectableAsStable } from "../verification/eligibility";
import { outputSwingRanking, qualifiesAtOutputWait, type OutputSwingPass } from "../../generate/output-swing-pass";
import { mergedWindowReplacementOf, replaceAlternativeInRuns, tightenSelectedTaskOf, TIGHTEN_SELECTED_MAKER,
    type PrescreenedTightening, type TightenSelectedInput, type WindowMergeCost } from "../../generate/tighten-selected-task";
import { TAKT_WITNESS_MAKER } from "../../alternatives/takt-witness-task";
import type { FinishedClock, LongerRunResult, RatedClockLoss, SelectedClockCheck } from "../../trial/selected-clock-check";
import { canTryEveryStart } from "../../trial/every-start-limit";
import { gate, groupOf, scheduledTask, type Group } from "./gates";
import { nextPass, type Stage } from "./stages";
import { withLongerRun } from "../../explain/refused-clock";
import { CHECK_SELECTED_MAKER, followChange, rowsOf, type CheckChange } from "./selected-check";
import { DISPLACED_CLOCK_MAKER, displacedClockOf, type ClockPlace } from "./displaced-clock";
import { NEIGHBOUR_CLOCKS_MAKER, neighbourClocksOf, neighbourInputOf, shippedOf, type NeighbourClocks, type NeighbourClocksInput, type NeighbourOutcome,
    type ShortenedClock } from "./neighbour-clocks";
import type { SourcesEnd } from "../../candidates/sources-end";

export type Row = Pick<ClockAlternative, "id" | "label" | "ranking" | "qualification" | "verdict" | "judged_output_wait"> & NonNullable<Parameters<typeof tightenSelectedTaskOf>[0]> & Partial<Record<"outputSwingQualified", boolean>> & {
    assessment: { holds: boolean };
    origin: string;
    lineage: string[];
    proof?: string;
    window_merge_cost?: WindowMergeCost;
    /** What the check of the selected clock reads. A clock without it is selected as it is */
    finished?: FinishedClock;
    /** Its confirmation was cut against another clock (trial/confirmation-cut.ts) */
    confirmation_cut?: boolean;
};
export type Run = ClockAlternativeRun<Row>;
export interface Scope {
    run: string;
    attempt: number;
    stage: Stage;
    pass: number;
}
export interface Request extends Scope {
    // Structured-cloneable snapshots only. Callbacks stay in the executor.
    original: object;
    effective: object;
    options: object;
    data: string;
    model: string;
    stop?: "check" | "refusal";
    tasks: ClockAlternativeTask[];
    cycle: number;
    initial?: string[];
    primary_signature?: string;
    deeper: boolean;
    /** The region step runs whatever clock is on offer: set only for the generation of one of equal copies */
    regions_always?: boolean;
    exhaustive: boolean;
    host?: "node" | "browser";
    nested?: boolean;
    resume?: boolean;
    reused_plan?: boolean;
    witness?: ClockAlternativeTask;
    output?: OutputSwingPass;
    seen?: number[];
    skipped?: number[];
    allowance?: SmallerTimeStudyAllowanceState;
    // Node judges a completed, tightened pass. Worker pools check before tightening.
    wait_before_tightening?: boolean;
}
export interface Ticket extends Scope {
    slot: number;
    id: string;
    try: number;
    kind: "execute" | "region-input";
    incumbent?: StableClockOnOffer;
    input?: TightenSelectedInput;
    /** The clock to check over a longer run */
    finished?: FinishedClock;
    /** What the step that tries the neighbours of Coordinated Sources' settings reads (neighbour-clocks.ts) */
    neighbours?: NeighbourClocksInput;
    /** Where the clock stands that this ticket shortens, if it is the one that Coordinated Sources displaced (displaced-clock.ts) */
    displaced?: ClockPlace;
    /** Where the best stable pre-composition clock stands that this ticket shortens before Coordinated Sources */
    pre_tighten?: ClockPlace;
}
export interface Occurrence extends Scope {
    slot: number;
    task: string;
    origin: string;
    lineage: string[];
    ordinal: number;
    offset: number;
    proof?: string;
}
export interface Listing {
    alternatives: Row[];
    occurrences: Occurrence[];
    order: number[];
    table_order: number[];
    // Adjacent comparisons.
    reasons: string[];
    table_reasons: string[];
    display: number | null;
    recommendation: number | null;
    preferred: number | null;
}

export type Reply = { kind: "reply"; ticket: Ticket; run: Run | null; work: number | null;
    smaller?: Run | null; allowance?: SmallerTimeStudyAllowanceState;
    /** Of Coordinated Sources: the settings its search ended on, whether or not it made a clock */
    sources_end?: SourcesEnd;
    /** The answer to a ticket with `neighbours`: a run for each clock that can be selected */
    neighbours?: Run[];
    /** Plain screened checkpoints from `pre-tighten` when no 0-wakeup clock was confirmed, reused without re-screening */
    prescreened?: PrescreenedTightening };
/** A host may lose a worker before it has an executable ticket. */
export interface HostFailure {
    kind: "failure";
    scope: Scope;
    reason: string;
    work: number | null;
}

export type Receipt = HostFailure | { kind: "reply" | "retry" | "crash"; ticket: Ticket; work: number | null; reason?: string };
/** The answer to a ticket with a `finished` clock */
export type CheckReply = { kind: "checked"; ticket: Ticket; check: SelectedClockCheck<RatedClockLoss>; work: number | null };
export type Event = HostFailure | Reply | CheckReply | { kind: "preview"; ticket: Ticket } | { kind: "cancel" }
    | { kind: "region"; ticket: Ticket; applicable: boolean }
    | { kind: "retry" | "crash"; ticket: Ticket; reason: string; work: number | null };

export const PRE_TIGHTEN_MAKER = "pre-tighten";
export const PRE_TIGHTEN_LABEL = "Tighten enable windows before Coordinated Sources";

const phases = ["initial", "lower", "search", "fallback", "uncounted", "pre_tighten", "composition", "copies", "region",
    "witness", "tighten", "check", "neighbours", "displaced", "finish"] as const;
export type Slot = ClockAlternativeTask & { slot: number; group: Group };
/** The tickets after the whole-build steps: the two tightenings have -2 and -1, the displaced clock has this one too, the checks of the selected clock those below this one */
const NEIGHBOURS_SLOT = -3;
export const ORDINARY_MODEL_VERSION = openOrdinaryModel().version;

// Object spread retains this local binding during speculative browser replay.
// Structured clone and JSON omit symbol keys. Only ordinary can be restored
// from a version alone. A custom attempt stays with its owning runtime.
const preference = Symbol("attempt preference");
export interface State {
    readonly [preference]?: PreferenceModel;
    request: Request;
    status: "running" | "check" | "refusal" | "cancelled" | "failed" | "complete" | "next-pass" | "advanced";
    slots: Slot[];
    // Ordered admissions and the explanation for skipped slots in staged history.
    batches: {
        group: Group;
        admitted: Slot[];
        skipped: { id: string; label: string; status: "attempted" | "deferred"; reason: string | null; made?: false }[];
    }[];
    smaller: number;
    runs: (Run | null)[];
    names: string[];
    allowance?: SmallerTimeStudyAllowanceState;
    phase: number;
    pending: Ticket[];
    queue: Ticket[];
    omissions: { id: string; reason: string; status: "inapplicable" | "deferred" | "excluded" | "attempted" }[];
    receipts: Receipt[];
    work: number;
    unknown: boolean;
    found?: { id: string; slot: number; winner: Occurrence; clock: string; labels: string[] };
    output?: ReturnType<typeof nextPass>;
    result?: Listing;
    /** The clocks checked over a longer run, by what the check read, for every pass of the search */
    checks: { clock: string; check: SelectedClockCheck<RatedClockLoss> }[];
    /** What those checks changed in the runs of this pass, for the host to follow in this order */
    changes: CheckChange[];
    /** The runs before the tightening, while the tightened clock can still be refused */
    untightened?: (Run | null)[];
    /** The check refused the tightened clock, so the clock before it is tightened a second and last time, with each step checked */
    checks_steps?: true;
    /** That second tightening was asked for in this pass or one before it. It has all of `EVERY_START_LIMIT`, so a generation gets one */
    tried_every_start?: true;
    /** The clock the first tightening of this pass was asked for */
    shortened?: ShortenedClock;
    /** The settings the search of Coordinated Sources ended on in this pass */
    sources_end?: SourcesEnd;
    neighbours?: NeighbourClocks;
    /** The clock that the first tightening of this pass was asked for, or would have been, is that of Coordinated Sources */
    shortens_composition?: true;
    /** The clock that Coordinated Sources displaced, shortened, while the planner decides about it: null where there is none to shorten */
    displaced?: { place: ClockPlace; clocks: NeighbourClocks } | null;
    /** The best stable clock from before Coordinated Sources, shortened or prescreened before composition runs */
    pre_tightened?: { place: ClockPlace; run: Run | null; prescreened?: PrescreenedTightening; checked_zero?: boolean } | null;
    /** Composition is deferred because a checked tier-0 clock from before it already has no wakeups */
    skip_composition?: true;
    /** Slots made again for their full confirmation */
    confirmed_again: number[];
    /** The slot whose clock would end Find, once that clock has passed its check */
    arrived?: number;
}

function scope({ run, attempt, stage, pass }: Scope): Scope {
    return { run, attempt, stage, pass };
}

function job(s: State, id: string, slot: number): Ticket {
    return { ...scope(s.request), id, slot, try: 1, kind: "execute" };
}

function modelOf(s: State): PreferenceModel {
    const model = s[preference] ?? openOrdinaryModel();
    if (model.version !== s.request.model) throw Error("Unexpected planner model version");
    if (!s[preference]) Object.assign(s, { [preference]: model });
    return model;
}

/** Open a prepared pass. Planning and primary execution may share one worker. */
export function open(input: Request, model: PreferenceModel = openOrdinaryModel()): State {
    if (input.model !== model.version) throw Error("Unexpected planner model version");
    const request = structuredClone(input);
    if (request.host === "browser") {
        if (request.deeper && request.stage === "default") request.stage = "improve";
        request.wait_before_tightening = true;
    } else if (request.host === "node") request.wait_before_tightening = false;
    if (!request.stop && !("witness" in request)) {
        request.witness = request.tasks.find(t => t.id === TAKT_WITNESS_MAKER && !t.explored);
    }
    const planned = (request.stop ? [] : request.tasks).filter(t => !t.explored && t.id !== TAKT_WITNESS_MAKER)
        .map(t => scheduledTask(t, !!request.reused_plan));
    const ordinary = planned.filter(t => !t.coordinated_sources && !t.copies_layer && !t.region_layer);
    const tasks = [...ordinary, ...planned.filter(t => t.coordinated_sources), ...planned.filter(t => t.copies_layer), ...planned.filter(t => t.region_layer)];
    const smaller = 1 + ordinary.length;
    const slots = tasks.map((task, i) => ({ ...task, slot: i + 1 < smaller ? i + 1 : i + 2, group: groupOf(task) }));
    const names = ["primary", ...tasks.map(t => t.id)];
    names.splice(smaller, 0, SMALLER_TIME_STUDY_MAKER);
    const s: State = { [preference]: model, request, slots, names, smaller, runs: names.map(() => null), status: request.stop ?? "running",
        phase: 0, pending: [], queue: [], omissions: [], batches: [], receipts: [], work: 0, unknown: false,
        checks: [], changes: [], confirmed_again: [],
        allowance: request.nested ? undefined : request.allowance };
    if (!request.stop) {
        s.pending.push(job(s, "primary", 0));
        if (!serial(s)) enqueue(s, "initial");
    }
    return s;
}

function findingStage(q: Request) {
    return !q.nested && q.stage === "find";
}

function serial(s: State) {
    return findingStage(s.request) || s.request.resume;
}

function ranking(s: Pick<State, "request">) {
    return (row: Row) => outputSwingRanking(row, s.request.output);
}

function ranked(s: State, merged: boolean, runs = s.runs) {
    const pass = s.request.output;
    return combineWithModel(modelOf(s), runs, ranking(s), merged,
        pass && (row => qualifiesAtOutputWait(row, pass.wait)));
}

/** Browser pick from the already computed order. No comparison or sorting here. */
export function preferredIndex(alternatives: readonly Partial<Pick<Row, "id" | "outputSwingQualified" | "judged_output_wait" | "verdict">>[],
    order: readonly number[], wait?: number | null): number | null {
    return order.find(i => typeof wait === "number"
        ? qualifiesAtOutputWait(alternatives[i], wait) : alternatives[i].outputSwingQualified === true) ?? order[0] ?? null;
}

/** Each input row gets a distinct wrapper, even when two proofs share an object.
 * Use the combiner's own traversal for aliases, child runs and verified merges. */
export function listing(s: State, merged = true): Listing {
    const rows = new Map<Row, Occurrence>();
    const wrap = (run: Run, slot: number): Run => {
        let offset = 0;
        const tag = (row: Row, ordinal: number, path: string[]) => {
            const copy = { ...row };
            rows.set(copy, { ...scope(s.request), slot, task: s.names[slot],
                origin: row.origin, lineage: [JSON.stringify(path), ...row.lineage], proof: row.proof, ordinal, offset: offset++ });
            return copy;
        };
        const visit = (node: Run, path: string[]): Run => ({
            signature: node.signature, alternatives: node.alternatives.map((row, i) => tag(row, i, path)),
            merged_windows: node.merged_windows && Object.fromEntries(Object.entries(node.merged_windows)
                .map(([i, row]) => [i, tag(row, Number(i), [...path, "merge"])])),
            also: node.also?.map((child, i) => visit(child, [...path, String(i)])),
        });
        return visit(run, []);
    };
    const runs = s.runs.map((r, slot) => r && wrap(r, slot));
    const combined = ranked(s, merged, runs);
    const { recommendation, reasons } = combined;
    const display = combined.alternatives.length ? combined.selected_index : null;
    const alternatives = [...combined.alternatives];
    const order = [...combined.order];
    const { order: table_order, reasons: table_reasons } = combineWithModel(modelOf(s),
        [{ signature: "table", alternatives }], row => row.ranking);
    const wait = s.output?.report?.wait;
    const preferred = preferredIndex(alternatives, table_order, wait);
    return { alternatives, order, table_order, reasons, table_reasons, recommendation, display, preferred,
        occurrences: alternatives.map(row => rows.get(row)!) };
}

function omit(s: State, id: string, reason: string) {
    const status = reason === "no-input" || reason === "no-cut" || reason === "nested" || reason === "ineligible"
        ? "inapplicable" : reason === "stage" ? "excluded" : "deferred";
    s.omissions.push({ id, reason, status });
}

function enqueue(s: State, group: Exclude<Group, "composition" | "copies" | "region">) {
    s.phase++;
    const tasks = s.slots.filter(t => t.group === group);
    if (!tasks.length) return;
    const { initial = [], cycle, exhaustive, stage } = s.request;
    const decision = gate(modelOf(s), group, tasks, s.runs, ranking(s), cycle, exhaustive);
    const skipped = tasks.filter(t => !decision.tasks.includes(t));
    const place = (task: Slot) => initial.includes(task.id) ? initial.indexOf(task.id) : initial.length;
    if (s.request.host === "browser" && !serial(s)) {
        // Offer one swing early, then overlap slower tasks. Ties keep display order.
        const priority = (t: Slot) => t.id === "swings-1" ? 0
            : ["full-hand", "uneven-output", "derived", "fractional"].includes(t.id) ? 1 : 2;
        decision.tasks.sort((a, b) => priority(a) - priority(b));
    } else if ((stage === "find" && !s.request.nested) || (group === "initial" && !s.request.resume && initial.length)) {
        decision.tasks.sort((a, b) => place(a) - place(b));
    }
    // Outside Find, staged history records lower swings as attempted with no clock made.
    const history = group === "lower" && !findingStage(s.request)
        ? { status: "attempted", reason: null, made: false } as const
        : { status: "deferred", reason: decision.reason } as const;
    for (const { id } of skipped) s.omissions.push({ id, reason: group, status: history.status });
    s.batches.push({ group, admitted: decision.tasks, skipped: skipped.map(({ id, label }) => ({ id, label, ...history })) });
    for (const t of decision.tasks) {
        if (findingStage(s.request) && s.found) {
            omit(s, t.id, "found");
            continue;
        }
        const ticket = { ...job(s, t.id, t.slot), incumbent: s.request.nested ? undefined : decision.incumbent };
        (serial(s) ? s.queue : s.pending).push(ticket);
    }
}

function judge(s: State, rows: Row[]) {
    const { output, seen = [], skipped = [] } = s.request;
    if (output && !s.output) s.output = nextPass(output, rows, seen, skipped);
    return s.output?.next !== undefined;
}

function mark(s: State, slot: number, offset: number, longer_run: LongerRunResult) {
    const before = s.untightened;
    const change: CheckChange = longer_run.answer === "falls_short" && before && !rowsOf(before[slot]).includes(rowsOf(s.runs[slot])[offset])
        ? { kind: "untightened" } : { kind: "marked", slot, offset, longer_run };
    s.changes.push(change);
    if (change.kind === "untightened" && !s.checks_steps && !s.tried_every_start) {
        s.checks_steps = true;
        s.phase = phases.indexOf("tighten");
    }
    ({ runs: s.runs, untightened: s.untightened } = followChange({ runs: s.runs, untightened: before }, change, (row: Row) => {
        const marked = withLongerRun(row, longer_run);
        delete marked.finished;
        if (longer_run.answer === "falls_short") delete marked.tightenInput;
        return marked;
    }));
    // the wait that the refused clock met is judged again, from the clocks that are left
    if (s.request.output && longer_run.answer === "falls_short") delete s.output;
}

/** What the longer run of a clock found; where it was not made yet it is asked for, and undefined */
function checkOf(s: State, finished: FinishedClock): SelectedClockCheck<RatedClockLoss> | undefined {
    const clock = JSON.stringify(finished);
    const known = s.checks.find(it => it.clock === clock)?.check;
    // a slot of its own for every check: no late reply can answer another one
    if (known === undefined) s.pending.push({ ...job(s, CHECK_SELECTED_MAKER, NEIGHBOURS_SLOT - 1 - s.checks.length), finished });
    return known;
}

/**
 * Whether the clock at `index` of a listing can be selected. A clock is first confirmed in full where its confirmation was cut
 * against a clock that no longer ranks before it, then checked over a longer run. `listed-anew`: it did not pass, and the listing has changed.
 * A clock that is not stable and does not meet the target, such as one that does not recover from a loss, is not checked: the
 * list already says what it lacks, and it is selected only where no clock is better.
 */
function checkClock(s: State, { alternatives, occurrences }: Listing, index: number | null): "selectable" | "waits" | "listed-anew" {
    const row = index === null ? undefined : alternatives[index];
    if (index === null || row === undefined || !(row.ranking.meets_target_rate || row.verdict === "stable")) return "selectable";
    const { slot, offset } = occurrences[index];
    if (row.confirmation_cut && !s.confirmed_again.includes(slot)) {
        s.confirmed_again.push(slot);
        s.pending.push({ ...job(s, s.names[slot], slot), try: 2 });
        return "waits";
    }
    if (row.finished === undefined) return "selectable";
    const known = checkOf(s, row.finished);
    if (known === undefined) return "waits";
    if (known.answer === "holds") return "selectable";
    mark(s, slot, offset, known);
    return "listed-anew";
}

/** The decision about a clock made after the check; undefined while its longer run is made. `place` puts its run into the runs it is listed with */
function neighbourOutcome(s: State, run: Run, place: (run: Run) => State["runs"], { alternatives, display }: Listing, allow_tie = false): Omit<NeighbourOutcome, "index" | "wake_ups"> | undefined {
    const today = alternatives[display!];
    const clock = shippedOf(run);
    const wait = s.request.output?.wait;
    if (clock.verdict !== "stable" || clock.finished === undefined || (wait !== undefined && !qualifiesAtOutputWait(clock, wait))) return { outcome: "not_stable" };
    if (!allow_tie && costKey(clock.ranking) >= costKey(today.ranking)) return { outcome: "not_fewer" };
    // the ranking of the two alone, then of the list with the clock in it: it has to be the one selected in the end
    const pair = combineWithModel(modelOf(s), [today, clock].map((row, index) => ({ signature: String(index), alternatives: [row] })), ranking(s));
    if (pair.selected_index !== 1) return { outcome: "ranked_after", reason: pair.reasons[0] };
    const placed = ranked(s, true, place(run));
    if (placed.alternatives[placed.selected_index] !== clock) return { outcome: "ranked_after", reason: "listing" };
    const known = checkOf(s, clock.finished);
    return known && { outcome: known.answer === "holds" ? "taken" : known.answer === "none" ? "unanswered" : "falls_short" };
}

/** The steps after the check compare with a shortened clock, which some stages do not have. A pass that is made again selects nothing. */
function triesOtherClocks(s: State, today: () => Listing): Listing | undefined {
    const q = s.request;
    if (q.exhaustive || q.nested || q.stage === "find" || q.stage === "improve") return;
    const result = today();
    return judge(s, result.alternatives) ? undefined : result;
}

function compositionSlot(s: State) {
    return s.slots.find(it => it.group === "composition")?.slot;
}

/**
 * Applies the same rule as `noSearchCanBeat` (`search/rank.ts`) to Coordinated Sources: when a checked tier-0 clock
 * from before composition already has 0 wakeups (directly or after shortening its enable windows), composition cannot
 * have fewer wakeups or a better tier (it could still tie at 0 wakeups and win on signals, recovery or a later key),
 * so composition is deferred unless `deeper` (`overrides.search_for_fewer_wake_ups` / Search deeper) asks for it.
 * If the 0-wakeup clock fails its longer check, `s.skip_composition` stays unset so composition runs as normal.
 */
function tryPreTighten(s: State): boolean {
    const q = s.request;
    if (q.exhaustive || q.deeper || q.nested || q.stage === "find" || q.stage === "improve" || compositionSlot(s) === undefined) return true;
    const shipped = ranked(s, false);
    const best = shipped.alternatives[shipped.selected_index];
    if (best === undefined || !selectableAsStable(best.ranking) || (q.output !== undefined && !qualifiesAtOutputWait(best, q.output.wait))) return true;
    if (costKey(best.ranking) <= 0) {
        const result = listing(s);
        const state = checkClock(s, result, result.display);
        if (state === "waits") return false;
        if (state === "listed-anew") return tryPreTighten(s);
        s.skip_composition = true;
        return true;
    }
    if (s.pre_tightened === undefined) {
        const merged = mergedWindowReplacementOf(s.runs, best);
        const task = tightenSelectedTaskOf(best, merged?.window_merge_cost);
        if (!task) { s.pre_tightened = null; return true; }
        const slot = s.runs.findIndex(run => rowsOf(run).includes(best));
        const offset = rowsOf(s.runs[slot]).indexOf(best);
        s.pending.push({ ...job(s, PRE_TIGHTEN_MAKER, -2), pre_tighten: { slot, offset }, input: { ...task.input, output_swing_wait: q.output?.wait } });
        return false;
    }
    if (s.pre_tightened === null || s.pre_tightened.run === null) return true;
    const { place, run } = s.pre_tightened;
    const shortened = shippedOf(run);
    if (costKey(shortened.ranking) <= 0 && shortened.verdict === "stable" && shortened.finished !== undefined) {
        const known = checkOf(s, shortened.finished);
        if (known === undefined) return false;
        if (known.answer === "holds") {
            const change: CheckChange = { kind: "pre_tighten", ...place };
            s.changes.push(change);
            ({ runs: s.runs, untightened: s.untightened } = followChange({ runs: s.runs, pre_tightened: run }, change, row => row));
            s.skip_composition = true;
            s.pre_tightened.checked_zero = true;
            return true;
        }
        s.pre_tightened = null;
        return true;
    }
    return true;
}

/**
 * Shortens the best stable clock from before Coordinated Sources too, after `neighbours` has settled the winner without
 * it: whether the search goes on. Comparing against the final post-neighbours winner on the full ranking order (ties keep
 * the incumbent) guarantees the result is never worse than without this step on any ranking key.
 */
function tryDisplaced(s: State): boolean {
    if (!s.shortens_composition) return true;
    const today = triesOtherClocks(s, () => listing(s));
    if (!today) return true;
    if (s.displaced === undefined) {
        const before = s.runs.slice(0, compositionSlot(s));
        const { alternatives, selected_index } = ranked(s, false, before);
        const found = displacedClockOf(before, alternatives[selected_index], today, compositionSlot(s)!, s.request.output?.wait);
        if (!found) s.displaced = null;
        else {
            const cached = s.pre_tightened && s.pre_tightened.place.slot === found.place.slot
                && s.pre_tightened.place.offset === found.place.offset ? s.pre_tightened.prescreened : undefined;
            if (cached !== undefined && (cached.fewest_wake_ups === null || cached.fewest_wake_ups >= found.input.fewer_wake_ups_than!)) {
                s.displaced = null;
                return true;
            }
            s.pending.push({ ...job(s, DISPLACED_CLOCK_MAKER, NEIGHBOURS_SLOT), displaced: found.place,
                input: cached === undefined ? found.input : { ...found.input, prescreened: cached } });
            return false;
        }
    }
    if (s.displaced === null) return true;
    const { place, clocks: { runs: [run], left, outcomes } } = s.displaced;
    if (!left.length) return true;
    const change: CheckChange = { kind: "displaced", ...place };
    const follow = () => followChange({ runs: s.runs, displaced: run }, change, row => row);
    const outcome = neighbourOutcome(s, run, () => follow().runs, today, true);
    if (outcome === undefined) return false;
    left.shift();
    outcomes.push({ index: 0, wake_ups: shippedOf(run).ranking.wake_ups_per_minute, ...outcome });
    if (outcome.outcome === "taken") {
        s.changes.push(change);
        ({ runs: s.runs, untightened: s.untightened } = follow());
    }
    return true;
}

/**
 * Tries the clocks next to the settings of Coordinated Sources once the selected clock is settled: whether the search goes on. The
 * runs change only where one of them is taken. None is marked or listed where it falls short, since no list had it before.
 */
function tryNeighbours(s: State): boolean {
    const today = triesOtherClocks(s, () => listing(s));
    if (!today) return true;
    const slot = compositionSlot(s);
    if (!s.neighbours) {
        const input = neighbourInputOf(today, slot, { ...s, output: s.request.output });
        if (input) s.pending.push({ ...job(s, NEIGHBOUR_CLOCKS_MAKER, NEIGHBOURS_SLOT), neighbours: input });
        return input === null;
    }
    const { runs, left, outcomes } = s.neighbours;
    for (; left.length > 0; left.shift()) {
        const [index] = left;
        const outcome = neighbourOutcome(s, runs[index], run => s.runs.map((it, i) => i === slot ? run : it), today);
        if (outcome === undefined) return false;
        outcomes.push({ index, wake_ups: shippedOf(runs[index]).ranking.wake_ups_per_minute, ...outcome });
        if (outcome.outcome !== "taken") continue;
        const change: CheckChange = { kind: "neighbour", slot: slot!, index };
        s.changes.push(change);
        ({ runs: s.runs, untightened: s.untightened } = followChange({ runs: s.runs, neighbours: runs }, change, row => row));
        left.length = 0;
        return true;
    }
    return true;
}

function drive(s: State) {
    const q = s.request;
    while (s.status === "running") {
        const stopped = findingStage(q) && !!s.found;
        if (s.pending.length) return;
        if (stopped) {
            for (const t of s.queue) omit(s, t.id, "found");
            s.queue = [];
        }
        if (s.queue.length) {
            s.pending.push(s.queue.shift()!);
            return;
        }
        const phase = phases[s.phase];
        if (phase === "check") {
            const result = listing(s);
            // a pass that is made again at another wait selects nothing
            if (!q.nested && !q.exhaustive && !judge(s, result.alternatives)) {
                const state = checkClock(s, result, result.display);
                if (state === "waits") return;
                if (state === "listed-anew") continue;
            }
            s.phase++;
            continue;
        }
        if (phase === "displaced" || phase === "neighbours") {
            if (!(phase === "displaced" ? tryDisplaced(s) : tryNeighbours(s))) return;
            s.phase++;
            continue;
        }
        if (phase === "finish") {
            const result = listing(s, !q.nested);
            const retry = !q.exhaustive && judge(s, result.alternatives);
            s.status = retry ? "next-pass" : "complete";
            if (!retry) {
                result.preferred = preferredIndex(result.alternatives, result.table_order, s.output?.report?.wait);
                s.result = result;
            }
            return;
        }
        if (phase === "pre_tighten") {
            if (!tryPreTighten(s)) return;
            s.phase++;
            continue;
        }
        if (phase === "composition" || phase === "copies" || phase === "region") {
            s.phase++;
            const t = s.slots.find(t => t.group === phase);
            if (!t) continue;
            if (phase === "composition" && s.skip_composition) omit(s, t.id, "zero-wakeups");
            else if (phase !== "composition" && q.nested) omit(s, t.id, "nested");
            else if (phase !== "region" && stopped) omit(s, t.id, "found");
            else if (!ranked(s, false).alternatives.length) omit(s, t.id, "no-input");
            else {
                const ticket = job(s, t.id, t.slot);
                if (phase === "region") ticket.kind = "region-input";
                s.pending.push(ticket);
            }
        } else if (phase === "witness") {
            if (s.pending.length) return;
            s.phase++;
            if (q.nested) {
                omit(s, TAKT_WITNESS_MAKER, "nested");
                continue;
            }
            const holds = !q.exhaustive && ranked(s, false).alternatives.some(row => row.assessment.holds);
            if (stopped && (q.host === "browser" || (q.witness && !holds))) omit(s, TAKT_WITNESS_MAKER, "found");
            else if (holds) omit(s, TAKT_WITNESS_MAKER, "holds");
            else if (!q.witness) omit(s, TAKT_WITNESS_MAKER, "ineligible");
            else {
                s.pending.push(job(s, q.witness.id, s.names.length));
                s.names.push(q.witness.id);
                s.runs.push(null);
            }
        } else if (phase === "tighten") {
            s.phase++;
            const shipped = ranked(s, false);
            if (!q.exhaustive && q.wait_before_tightening && judge(s, shipped.alternatives)) continue;
            if (q.exhaustive || q.nested || q.stage === "find" || q.stage === "improve") {
                omit(s, TIGHTEN_SELECTED_MAKER, q.nested ? "nested" : "stage");
                continue;
            }
            const selected = shipped.alternatives[shipped.selected_index];
            const merged = selected && mergedWindowReplacementOf(s.runs, selected);
            const task = tightenSelectedTaskOf(selected, merged?.window_merge_cost);
            const composition = compositionSlot(s);
            if (composition !== undefined && !s.checks_steps && rowsOf(s.runs[composition]).includes(selected)) s.shortens_composition = true;
            if (!task) {
                if (!s.checks_steps) omit(s, TIGHTEN_SELECTED_MAKER, "no-input");
                continue;
            }
            const input = { ...task.input, output_swing_wait: q.output?.wait };
            if (!s.checks_steps) {
                s.shortened = { period: input.period, clock_windows: input.clock_windows };
                const cached = s.pre_tightened?.prescreened && rowsOf(s.runs[s.pre_tightened.place.slot])[s.pre_tightened.place.offset] === selected
                    ? s.pre_tightened.prescreened : undefined;
                if (cached !== undefined && cached.fewest_wake_ups === null) continue;
                s.pending.push({ ...job(s, task.id, -2), input: cached === undefined ? input : { ...input, prescreened: cached } });
            }
            // no clock with a longer window cycle would be taken in the end
            else if (selected.finished && canTryEveryStart(selected.finished.counter.ticks)) {
                s.tried_every_start = true;
                // a slot of its own, so that no late reply to the first tightening can answer the second
                s.pending.push({ ...job(s, task.id, -1), input: { ...input, checked_as: selected.finished } });
            }
        } else if (stopped && q.host !== "node") {
            s.phase++;
            for (const t of s.slots) if (t.group === phase) omit(s, t.id, "found");
        } else enqueue(s, phase);
    }
}

function arrive(s: State, slot: number) {
    const run = s.runs[slot];
    if (!run) return;
    if (s.found || s.request.nested) return;
    let result = listing(s);
    if (findingStage(s.request)) {
        // Find ends on a clock only after its check
        if (s.pending.some(t => t.finished || t.try > 1)) return;
        for (let state; (state = checkClock(s, result, result.recommendation)) !== "selectable"; result = listing(s)) {
            if (state === "waits") {
                s.arrived = slot;
                return;
            }
        }
    }
    const index = result.recommendation;
    if (index === null) return;
    const row = result.alternatives[index];
    s.found = { winner: result.occurrences[index], slot, id: s.names[slot], clock: row.id, labels: row.qualification!.labels };
}

function matches(t: Ticket, other: Ticket) {
    return t.run === other.run && t.attempt === other.attempt && t.stage === other.stage && t.pass === other.pass
        && t.slot === other.slot && t.id === other.id && t.try === other.try && t.kind === other.kind;
}

function retire(s: State, status: "cancelled" | "failed", planning_receipt = false) {
    // The next primary is owned by the host until it supplies the new plan.
    const missing_plan = s.status === "next-pass" && !planning_receipt;
    if (missing_plan || s.pending.some(t => t.kind === "execute")) s.unknown = true;
    s.status = status;
    s.pending = [];
    s.queue = [];
}

function validWork(s: State, work: number | null) {
    return work === null || (Number.isSafeInteger(work) && work >= 0 && Number.isSafeInteger(s.work + work));
}

function record(s: State, receipt: Receipt) {
    if (receipt.work === null) s.unknown = true;
    else s.work += receipt.work;
    s.receipts.push(receipt);
}

/** Consume one message on the owning host. Pending is the complete set of
 * outstanding tickets, including those already assigned to a worker. */
export function advance(s: State, event: Event): boolean {
    modelOf(s);
    if (s.status !== "running" && s.status !== "next-pass") return false;
    if (event.kind === "cancel") {
        retire(s, "cancelled");
        return true;
    }
    if (event.kind !== "preview" && event.kind !== "region" && !validWork(s, event.work)) return false;
    if (event.kind === "failure") {
        const q = s.request;
        const owner = event.scope;
        if (owner.run !== q.run || owner.attempt !== q.attempt || owner.stage !== q.stage || owner.pass !== q.pass) return false;
        record(s, { ...event, scope: scope(owner) });
        retire(s, "failed");
        return true;
    }
    if (s.status === "next-pass") {
        const primary = { ...job(s, "primary", 0), pass: s.request.pass + 1 };
        if (event.kind !== "crash" || !matches(primary, event.ticket)) return false;
        record(s, { ...event, ticket: primary });
        retire(s, "failed", true);
        return true;
    }
    const at = s.pending.findIndex(t => matches(t, event.ticket));
    if (at < 0) return false;
    const t = s.pending[at];
    if (event.kind === "preview") return t.kind === "execute";
    if (event.kind === "region") {
        if (t.kind !== "region-input" || typeof event.applicable !== "boolean") return false;
        s.pending.splice(at, 1);
        if (!event.applicable) omit(s, t.id, "no-cut");
        else if (findingStage(s.request) && s.found) omit(s, t.id, "found");
        else if (!s.request.exhaustive && !s.request.regions_always && !regionSearchIsNeededWithModel(modelOf(s), s.runs, ranking(s), s.request.deeper)) {
            omit(s, t.id, "counted");
        } else s.pending.push({ ...t, kind: "execute" });
        drive(s);
        return true;
    }
    if (t.kind !== "execute" || !["reply", "retry", "crash", "checked"].includes(event.kind)) return false;
    if (t.finished ? event.kind === "reply" || event.kind === "retry" : event.kind === "checked") return false;
    if (event.kind === "retry" && t.try !== 1) return false;
    if (event.kind === "reply" && (event.run === undefined || (t.neighbours && !event.neighbours))) return false;
    s.pending.splice(at, 1);
    record(s, { kind: event.kind === "checked" ? "reply" : event.kind, ticket: t, work: event.work, reason: "reason" in event ? event.reason : undefined });
    if (event.kind === "crash") retire(s, "failed");
    else if (event.kind === "retry") {
        // Only on an explicit existing redo decision, never on loss or timeout.
        const redo = { ...t, try: t.try + 1 };
        delete redo.incumbent;
        s.pending.splice(at, 0, redo);
    } else if (event.kind === "checked") {
        s.checks.push({ clock: JSON.stringify(t.finished), check: event.check });
        if (findingStage(s.request) && !s.found && s.arrived !== undefined) arrive(s, s.arrived);
        drive(s);
    } else if (event.kind === "reply") {
        if (t.id === TIGHTEN_SELECTED_MAKER) {
            const result = ranked(s, false);
            const runs = event.run ? replaceAlternativeInRuns(s.runs, event.run, result.alternatives[result.selected_index]) : s.runs;
            if (runs !== s.runs) s.untightened = s.runs;
            s.runs = runs;
        } else if (t.pre_tighten) {
            s.pre_tightened = { place: t.pre_tighten, run: event.run, ...(event.prescreened !== undefined && { prescreened: event.prescreened }) };
        } else if (t.displaced) {
            s.displaced = event.run && { place: t.displaced, clocks: neighbourClocksOf([event.run]) };
        } else if (t.neighbours) {
            s.neighbours = neighbourClocksOf(event.neighbours!);
        } else {
            s.runs[t.slot] = event.run;
            if (event.sources_end) s.sources_end = event.sources_end;
            if (s.untightened) s.untightened[t.slot] = event.run;
            arrive(s, t.slot);
            if (t.id === "derived" && s.request.nested) omit(s, SMALLER_TIME_STUDY_MAKER, "nested");
            if (t.id === "derived" && !s.request.nested) {
                if (event.allowance) s.allowance = event.allowance;
                if (event.smaller !== undefined && !(findingStage(s.request) && s.found)) {
                    s.runs[s.smaller] = event.smaller;
                    arrive(s, s.smaller);
                }
            }
        }
        drive(s);
    }
    return true;
}

export function signaturesOf(runs: readonly (ClockAlternativeRun<unknown> | null)[]): string[] {
    return [...eachRun(runs)].map(run => run.signature);
}

function listedIds(run: Run): string[] {
    return [...eachRun([run])].flatMap(node => node.alternatives.map(row => row.id));
}

function allStable(run: Run): boolean {
    for (const node of eachRun([run])) if (node.alternatives.some(row => row.verdict !== "stable")) return false;
    return true;
}

/** Resolve dependencies at actual dispatch, after any earlier replies. */
export function dispatchInput(s: State, ticket: Ticket): {
    assessed_signatures: string[];
    confirmation_cut?: { incumbent: StableClockOnOffer; stable_signatures: string[] };
    listed_ids?: string[];
    smaller_time_study_allowance?: SmallerTimeStudyAllowanceState;
    find_context?: ReturnType<typeof findContextOf>;
} {
    const t = s.pending.find(item => matches(item, ticket));
    if (!t || t.kind !== "execute") throw Error("No outstanding executable slot");
    const finding = findingStage(s.request);
    const task = s.slots.find(slot => slot.slot === t.slot);
    const recursive = task?.coordinated_sources || task?.copies_layer || task?.region_layer || t.id === TAKT_WITNESS_MAKER;
    if (t.slot <= 0) throw Error("Only alternative tasks use assessment inputs");
    const before = finding ? s.runs : s.runs.slice(0, t.slot);
    const unique = (values: string[]) => [...new Set(values)];
    const initial = s.request.primary_signature;
    const realized = recursive ? signaturesOf(before) : before.flatMap(run => run?.alternatives.length ? [run.signature] : []);
    // Native whole-build makers consume completed runs in order, including repeated signatures.
    const assessed_signatures = recursive && s.request.host === "node" ? realized
        : unique(initial === undefined ? realized : [initial, ...realized]);
    const listed_ids_before = !s.request.nested && t.id === "derived" ? unique(before.flatMap(run => run ? listedIds(run) : [])) : [];
    const stable = () => unique(before.flatMap(run => run && run.alternatives.length && allStable(run) ? [run.signature] : []));
    return { assessed_signatures,
        ...(t.incumbent && { confirmation_cut: { incumbent: t.incumbent, stable_signatures: stable() } }),
        ...(listed_ids_before.length && { listed_ids: listed_ids_before }),
        ...(t.id === "derived" && s.allowance && { smaller_time_study_allowance: s.allowance }),
        ...(finding && t.id === "derived" && { find_context: findContextOf(before, t.slot) }) };
}

/** Resume the loop after the executor prepares the requested wait. A fresh
 * primary gets a new pass identity. */
export type PassPlan = Pick<Request, "tasks" | "cycle" | "output" | "initial" |
    "primary_signature" | "skipped" | "reused_plan" | "witness">;

export function continuePass(s: State, plan: PassPlan): State {
    const decision = s.output;
    if (s.status !== "next-pass" || decision?.next === undefined
        || (decision.next === null ? plan.output !== undefined : decision.next !== plan.output?.wait)) {
        throw Error("Unexpected output wait");
    }
    const q = s.request;
    // An explicit undefined withdraws eligibility. A partial continuation
    // inherits the build capability and still checks the new shipped rows.
    const witness = "witness" in plan ? plan.witness
        : plan.tasks.find(t => t.id === TAKT_WITNESS_MAKER && !t.explored) ?? q.witness;
    const next = open({ ...q, pass: q.pass + 1, tasks: plan.tasks, cycle: plan.cycle, output: plan.output,
        initial: plan.initial, primary_signature: plan.primary_signature, witness, reused_plan: plan.reused_plan,
        seen: decision.seen, skipped: [...(q.skipped ?? []), ...(plan.skipped ?? [])], allowance: s.allowance }, modelOf(s));
    if (decision.next === null) next.output = { seen: decision.seen, report: decision.report };
    next.checks = s.checks;
    if (s.tried_every_start) next.tried_every_start = true;
    next.work = s.work;
    next.unknown = s.unknown;
    next.receipts = [...s.receipts];
    s.status = "advanced";
    return next;
}
