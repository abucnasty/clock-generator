// Source of truth for ordinary search order and outstanding tickets. Both hosts execute the work
// issued here. Change admission in ./gates and pass progression in ./stages.
import type { PreferenceModel } from "../models/ordinary";
import type { ClockAlternative, ClockAlternativeRun, ClockAlternativeTask, SmallerTimeStudyAllowanceState } from "../../alternatives/alternatives-types";
import { combineWithModel, equalBeforeRecovery, rankWithModel, findContextOf, openOrdinaryModel, regionSearchIsNeededWithModel, SMALLER_TIME_STUDY_MAKER, eachRun, type StableClockOnOffer } from "../rank";
import { outputSwingRanking, qualifiesAtOutputWait, type OutputSwingPass } from "../../generate/output-swing-pass";
import { mergedWindowReplacementOf, replaceAlternativeInRuns, tightenSelectedTaskOf, TIGHTEN_SELECTED_MAKER,
    type TightenSelectedInput, type WindowMergeCost } from "../../generate/tighten-selected-task";
import { TAKT_WITNESS_MAKER } from "../../alternatives/takt-witness-task";
import type { FinishedClock, LongerRunResult, RatedClockLoss, SelectedClockCheck } from "../../trial/selected-clock-check";
import { gate, groupOf, scheduledTask, type Group } from "./gates";
import { nextPass, type Stage } from "./stages";
import { withLongerRun } from "../../explain/refused-clock";
import { CHECK_SELECTED_MAKER, followChange, rowsOf, TRY_SELECTED_MAKER, unmergedOffsetOf, type CheckChange } from "./selected-check";
import { recoversAsCounted, recoversInFull, withLossesTried } from "../../explain/losses-tried";
import type { LossesTried, UntriedLosses } from "../../trial/losses-of-one-clock";

export type Row = Pick<ClockAlternative, "id" | "label" | "ranking" | "qualification" | "verdict" | "judged_output_wait"> & NonNullable<Parameters<typeof tightenSelectedTaskOf>[0]> & Partial<Record<"outputSwingQualified", boolean>> & {
    assessment: { holds: boolean };
    origin: string;
    lineage: string[];
    proof?: string;
    window_merge_cost?: WindowMergeCost;
    /** What the check of the selected clock reads. A clock without it is selected as it is */
    finished?: FinishedClock;
    /** Its losses were not tried: the search counts on it to recover, and tries them before it selects the clock */
    untried_losses?: UntriedLosses;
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
    exhaustive: boolean;
    host?: "node" | "browser";
    nested?: boolean;
    resume?: boolean;
    reused_plan?: boolean;
    witness?: ClockAlternativeTask;
    /** Every clock of the pass has its losses tried as it is made: a clock that an earlier try at the pass counted on does not recover */
    every_loss?: boolean;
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
    /** The clock whose losses to try */
    untried?: UntriedLosses;
    /** The slot is made again with the losses of each clock tried */
    every_loss?: true;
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
    smaller?: Run | null; allowance?: SmallerTimeStudyAllowanceState };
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
/** The answer to a ticket with an `untried` clock */
export type LossesReply = { kind: "tried"; ticket: Ticket; losses: LossesTried; work: number | null };
export type Event = HostFailure | Reply | CheckReply | LossesReply | { kind: "preview"; ticket: Ticket } | { kind: "cancel" }
    | { kind: "region"; ticket: Ticket; applicable: boolean }
    | { kind: "retry" | "crash"; ticket: Ticket; reason: string; work: number | null };

const phases = ["initial", "lower", "search", "fallback", "uncounted", "composition", "region",
    "witness", "losses", "tighten", "check", "finish"] as const;
export type Slot = ClockAlternativeTask & { slot: number; group: Group };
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
    /** The clocks whose losses were tried as they were about to be selected, by what the trials read, for every pass of the search */
    losses: { clock: string; losses: LossesTried }[];
    /** A clock that later steps counted on does not recover: the pass is made again, with every loss tried */
    again?: true;
    /** What those checks changed in the runs of this pass, for the host to follow in this order */
    changes: CheckChange[];
    /** The runs before the tightening, while the tightened clock can still be refused */
    untightened?: (Run | null)[];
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
    const ordinary = planned.filter(t => !t.coordinated_sources && !t.region_layer);
    const tasks = [...ordinary, ...planned.filter(t => t.coordinated_sources), ...planned.filter(t => t.region_layer)];
    const smaller = 1 + ordinary.length;
    const slots = tasks.map((task, i) => ({ ...task, slot: i + 1 < smaller ? i + 1 : i + 2, group: groupOf(task) }));
    const names = ["primary", ...tasks.map(t => t.id)];
    names.splice(smaller, 0, SMALLER_TIME_STUDY_MAKER);
    const s: State = { [preference]: model, request, slots, names, smaller, runs: names.map(() => null), status: request.stop ?? "running",
        phase: 0, pending: [], queue: [], omissions: [], batches: [], receipts: [], work: 0, unknown: false,
        checks: [], losses: [], changes: [], confirmed_again: [],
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

function enqueue(s: State, group: Exclude<Group, "composition" | "region">) {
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
    ({ runs: s.runs, untightened: s.untightened } = followChange({ runs: s.runs, untightened: before }, change, (row: Row) => {
        const marked = withLongerRun(row, longer_run);
        delete marked.finished;
        if (longer_run.answer === "falls_short") delete marked.tightenInput;
        return marked;
    }));
    // the wait that the refused clock met is judged again, from the clocks that are left
    if (s.request.output && longer_run.answer === "falls_short") delete s.output;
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
    const clock = JSON.stringify(row.finished);
    const known = s.checks.find(it => it.clock === clock)?.check;
    if (known === undefined) {
        // a slot of its own for every check: no late reply can answer another one
        s.pending.push({ ...job(s, CHECK_SELECTED_MAKER, -3 - s.checks.length), finished: row.finished });
        return "waits";
    }
    if (known.answer === "holds") return "selectable";
    mark(s, slot, offset, known);
    return "listed-anew";
}

/** Whether a step after the slot's own read its clocks: a later group of tasks was admitted by them, or a clock was composed from them */
function readLater(s: State, slot: number): boolean {
    const group = s.slots.find(t => t.slot === slot)?.group;
    // the primary clock is read by every step
    if (group === undefined) return true;
    return s.batches.some(b => phases.indexOf(b.group) > phases.indexOf(group) && b.admitted.length + b.skipped.length > 0)
        || s.receipts.some(it => it.kind === "reply" && it.ticket.slot > s.smaller)
        || s.omissions.some(it => it.reason === "counted");
}

/**
 * Tries the losses of the clock at `index` of a listing, which is about to be selected, and of each clock that ties with it on
 * all that ranks before the recovery. Every step before counted on them to recover. Where one does not, its slot is made again
 * with every loss tried, which makes the clock that slot would have listed; where a later step read the clock, the whole pass is.
 */
function tryLosses(s: State, { alternatives, occurrences }: Listing, index: number | null): "tried" | "waits" | "listed-anew" | "again" {
    if (index === null) return "tried";
    const model = modelOf(s);
    const first = ranking(s)(alternatives[index]);
    const ties = alternatives.flatMap((row, i) => i !== index && row.untried_losses && equalBeforeRecovery(model, first, ranking(s)(row)) ? [i] : []);
    for (const at of [index, ...ties]) {
        const { slot, offset } = occurrences[at];
        const rows = rowsOf(s.runs[slot]);
        const unmerged = unmergedOffsetOf(s.runs[slot]!, offset);
        // a clock with its close windows merged takes the place of the one without only where it recovers as soon
        for (const place of unmerged === undefined ? [offset] : [unmerged, offset]) {
            const row = rows[place];
            if (row.untried_losses === undefined) continue;
            const clock = JSON.stringify(row.untried_losses);
            const losses = s.losses.find(it => it.clock === clock)?.losses;
            if (losses === undefined) {
                s.pending.push({ ...job(s, TRY_SELECTED_MAKER, -1000 - s.losses.length), untried: row.untried_losses });
                return "waits";
            }
            if (recoversAsCounted(row, losses) && (place === unmerged || unmerged === undefined
                || (recoversInFull(losses) && rankWithModel(model, withLossesTried(row, losses).ranking, rows[unmerged].ranking) <= 0))) {
                const change: CheckChange = { kind: "tried", slot, offset: place, losses };
                s.changes.push(change);
                ({ runs: s.runs, untightened: s.untightened } = followChange({ runs: s.runs, untightened: s.untightened }, change, (it: Row) => it));
                arrive(s, slot);
                return "listed-anew";
            }
            if (slot === 0 || (row.verdict === "stable" && readLater(s, slot))) {
                s.again = true;
                s.status = "next-pass";
                return "again";
            }
            s.pending.push({ ...job(s, s.names[slot], slot), try: s.confirmed_again.includes(slot) ? 3 : 2, every_loss: true });
            s.confirmed_again.push(slot);
            // the wait that the clock met is judged again
            if (s.request.output) delete s.output;
            return "waits";
        }
    }
    return "tried";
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
                const losses = tryLosses(s, result, result.display);
                if (losses === "waits" || losses === "again") return;
                if (losses === "listed-anew") continue;
                const state = checkClock(s, result, result.display);
                if (state === "waits") return;
                if (state === "listed-anew") continue;
            }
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
        if (phase === "composition" || phase === "region") {
            s.phase++;
            const t = s.slots.find(t => t.group === phase);
            if (!t) continue;
            if (phase === "region" && q.nested) omit(s, t.id, "nested");
            else if (phase === "composition" && stopped) omit(s, t.id, "found");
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
        } else if (phase === "losses") {
            // the clock that is tightened is compared with what it becomes, its recovery too
            if (!q.exhaustive && !q.nested && q.stage !== "find" && q.stage !== "improve") {
                const result = listing(s, false);
                if (!q.wait_before_tightening || !judge(s, result.alternatives)) {
                    const state = tryLosses(s, result, result.display);
                    if (state === "waits" || state === "again") return;
                    if (state === "listed-anew") continue;
                }
            }
            s.phase++;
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
            if (!task) omit(s, TIGHTEN_SELECTED_MAKER, "no-input");
            else s.pending.push({ ...job(s, task.id, -2), input: { ...task.input, output_swing_wait: q.output?.wait } });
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
        else if (!s.request.exhaustive && !regionSearchIsNeededWithModel(modelOf(s), s.runs, ranking(s), s.request.deeper)) {
            omit(s, t.id, "counted");
        } else s.pending.push({ ...t, kind: "execute" });
        drive(s);
        return true;
    }
    if (t.kind !== "execute" || !["reply", "retry", "crash", "checked", "tried"].includes(event.kind)) return false;
    if (t.finished ? event.kind === "reply" || event.kind === "retry" : event.kind === "checked") return false;
    if (t.untried ? event.kind !== "tried" && event.kind !== "crash" : event.kind === "tried") return false;
    if (event.kind === "retry" && t.try !== 1) return false;
    if (event.kind === "reply" && event.run === undefined) return false;
    s.pending.splice(at, 1);
    record(s, { kind: event.kind === "checked" || event.kind === "tried" ? "reply" : event.kind, ticket: t, work: event.work, reason: "reason" in event ? event.reason : undefined });
    if (event.kind === "crash") retire(s, "failed");
    else if (event.kind === "retry") {
        // Only on an explicit existing redo decision, never on loss or timeout.
        const redo = { ...t, try: t.try + 1 };
        delete redo.incumbent;
        s.pending.splice(at, 0, redo);
    } else if (event.kind === "tried") {
        s.losses.push({ clock: JSON.stringify(t.untried), losses: event.losses });
        drive(s);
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
        } else {
            s.runs[t.slot] = event.run;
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
    const recursive = task?.coordinated_sources || task?.region_layer || t.id === TAKT_WITNESS_MAKER;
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
    // a pass made again for a clock that does not recover keeps its wait, and the waits tried before it
    const decision: State["output"] = s.again ? { seen: s.request.seen ?? [], next: s.request.output?.wait ?? null } : s.output;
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
        ...(s.again && { every_loss: true }), seen: decision.seen, skipped: [...(q.skipped ?? []), ...(plan.skipped ?? [])], allowance: s.allowance }, modelOf(s));
    if (decision.next === null && !s.again) next.output = { seen: decision.seen, report: decision.report };
    if (s.again && q.output === undefined) next.output = s.output;
    next.losses = s.losses;
    next.checks = s.checks;
    next.work = s.work;
    next.unknown = s.unknown;
    next.receipts = [...s.receipts];
    s.status = "advanced";
    return next;
}
