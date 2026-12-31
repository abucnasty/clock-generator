// The clock that Coordinated Sources displaced, shortened as well (and shortened before Coordinated Sources when it can reach 0 wakeups).
// The planner says when, and decides about it as about the neighbours of neighbour-clocks.ts. The shortening is that of the selected clock.
import { qualifiesAtOutputWait } from "../../generate/output-swing-pass";
import { mergedWindowReplacementOf, tightenSelectedTaskOf, type PrescreenedTightening, type TightenSelectedInput } from "../../generate/tighten-selected-task";
import type { FinishedClock, RatedClockLoss, SelectedClockCheck } from "../../trial/selected-clock-check";
import { combineWithModel, costKey } from "../rank";
import type { PreferenceModel } from "../models/ordinary";
import type { ClockRanking } from "../verification/eligibility";
import { selectableAsStable } from "../verification/eligibility";
import { shippedOf, type NeighbourOutcome } from "./neighbour-clocks";
import type { Listing, Occurrence, Row, Run, Scope, State, Ticket } from "./planner";
import { followChange, rowsOf, type CheckChange } from "./selected-check";

export const DISPLACED_CLOCK_MAKER = "displaced-clock";
export const DISPLACED_CLOCK_LABEL = "Tighten enable windows of the best clock before Coordinated Sources";
export const PRE_TIGHTEN_MAKER = "pre-tighten";
export const PRE_TIGHTEN_LABEL = "Shorten enable windows before Coordinated Sources";
export const HELD_CLOCK_MAKER = "held-clock";

/** Checked clock carried from a completed pass into a deeper search so the recommendation never worsens. */
export interface HeldClockInput {
    run: Run;
    source_task?: string;
    /** True when the clock came from a post-search step that `improve` omits (pre-tighten, tighten, neighbours, displaced). */
    modified?: boolean;
}

/** Task runs without the carried held clock so gates, composition and deduplication still see only this pass's tasks. */
export function taskRunsOf(s: Pick<State, "runs" | "held_slot">): (Run | null)[] {
    return s.held_slot === undefined ? s.runs : s.runs.map((run, slot) => slot === s.held_slot ? null : run);
}

/** True when the carried held clock should appear in the listing. */
export function heldIsActive(s: Pick<State, "runs" | "held_slot" | "held_modified" | "pending" | "queue">,
    at_check_or_end: boolean, model: PreferenceModel, rankOf: (row: Row) => ClockRanking): boolean {
    if (s.held_slot === undefined || s.pending.some(t => t.slot === 0)) return false;
    const held_row = s.runs[s.held_slot]?.alternatives[0];
    if (held_row === undefined) return false;
    if (s.held_modified) return true;
    if (!at_check_or_end || s.pending.some(t => t.finished === undefined) || s.queue.length > 0) return false;
    const best_task = combineWithModel(model, taskRunsOf(s), rankOf);
    const incumbent = best_task.alternatives[best_task.selected_index];
    if (incumbent === undefined) return true;
    return combineWithModel(model, [incumbent, held_row].map((it, i) => ({ signature: String(i), alternatives: [it] })), rankOf).selected_index === 1;
}

/** True when `row` in `slot` is an untightened or equal duplicate of the checked held clock from the same source task. */
function supersededByHeld(s: Pick<State, "runs" | "names" | "held_slot" | "held_source_task">, slot: number, row: Row,
    model: PreferenceModel, rankingOf: (row: Row) => ClockRanking): boolean {
    if (s.held_slot === undefined || slot === s.held_slot || s.held_source_task === undefined || s.names[slot] !== s.held_source_task) return false;
    const held_row = s.runs[s.held_slot]?.alternatives[0];
    if (held_row === undefined || held_row.id !== row.id) return false;
    return combineWithModel(model, [held_row, row].map((it, i) => ({ signature: String(i), alternatives: [it] })), rankingOf).selected_index === 0;
}

/** Wraps each row of a slot's run with its listing occurrence while omitting rows superseded by the carried held clock. */
export function wrapRunForListing(s: Pick<State, "runs" | "names" | "held_slot" | "held_source_task">, scope: Scope,
    run: Run, slot: number, rows: Map<Row, Occurrence>, model: PreferenceModel, rankOf: (row: Row) => ClockRanking,
    held_active: boolean): Run {
    let offset = 0;
    const tag = (row: Row, ordinal: number, path: string[], off: number) => {
        const copy = { ...row };
        rows.set(copy, { ...scope, slot, task: s.names[slot],
            origin: row.origin, lineage: [JSON.stringify(path), ...row.lineage], proof: row.proof, ordinal, offset: off });
        return copy;
    };
    const visit = (node: Run, path: string[]): Run => {
        const kept: number[] = [];
        const alternatives: Row[] = [];
        node.alternatives.forEach((row, i) => {
            const off = offset++;
            if (held_active && supersededByHeld(s, slot, row, model, rankOf)) return;
            kept.push(i);
            alternatives.push(tag(row, i, path, off));
        });
        const merged_entries = Object.entries(node.merged_windows ?? {}).flatMap(([i, row]) => {
            const off = offset++;
            const index = kept.indexOf(Number(i));
            return index >= 0 ? [[String(index), tag(row, Number(i), [...path, "merge"], off)] as const] : [];
        });
        return { signature: node.signature, alternatives,
            ...(merged_entries.length > 0 && { merged_windows: Object.fromEntries(merged_entries) }),
            also: node.also?.map((child, i) => visit(child, [...path, String(i)])) };
    };
    return visit(run, []);
}

/** A clock as the runs hold it: `offset` counts the clocks of its slot's run (`rowsOf`) */
export interface ClockPlace {
    slot: number;
    offset: number;
}

/** Callbacks the planner passes to `tryPreTighten` and `tryDisplaced` so phase state stays owned by `planner.ts`. */
export interface PreDisplacedHost {
    ranked: (s: State, merged: boolean, runs?: State["runs"]) => { alternatives: Row[]; selected_index: number };
    listing: (s: State, merged?: boolean) => Listing;
    checkClock: (s: State, result: Listing, index: number | null) => "selectable" | "waits" | "listed-anew";
    checkOf: (s: State, finished: FinishedClock) => SelectedClockCheck<RatedClockLoss> | undefined;
    neighbourOutcome: (s: State, run: Run, place: (run: Run) => State["runs"], today: Listing, allow_tie?: boolean) => Omit<NeighbourOutcome, "index" | "wake_ups"> | undefined;
    triesOtherClocks: (s: State, today: () => Listing) => Listing | undefined;
    job: (s: State, id: string, slot: number) => Ticket;
    compositionSlot: (s: State) => number | undefined;
    neighbours_slot: number;
}

/** What to pre-shorten before Coordinated Sources: the best stable clock so far if it has a tightening task. */
function preTightenTargetOf(runs: readonly (Run | null)[], best: Row, output_swing_wait: number | undefined): { place: ClockPlace; input: TightenSelectedInput } | null {
    const task = tightenSelectedTaskOf(best, mergedWindowReplacementOf(runs, best)?.window_merge_cost);
    if (!task) return null;
    const slot = runs.findIndex(run => rowsOf(run).includes(best));
    return { place: { slot, offset: rowsOf(runs[slot]).indexOf(best) }, input: { ...task.input, output_swing_wait } };
}

/** Cached prescreening from `pre-tighten` when `target` points to the same clock. */
export function prescreenedFor(pre: { place: ClockPlace; prescreened?: PrescreenedTightening } | null | undefined,
    target: ClockPlace): PrescreenedTightening | undefined {
    return pre && pre.place.slot === target.slot && pre.place.offset === target.offset ? pre.prescreened : undefined;
}

/**
 * Applies the same rule as `noSearchCanBeat` (`search/rank.ts`) to Coordinated Sources: when a checked tier-0 clock from
 * before composition already has 0 wakeups (directly or after shortening its enable windows), composition cannot have fewer
 * wakeups or a better tier (it could still tie at 0 wakeups and win on signals, recovery or a later key), so composition is
 * deferred unless `deeper` (`overrides.search_for_fewer_wake_ups` / Search deeper) asks for it. If the 0-wakeup clock fails
 * its longer check, `s.skip_composition` stays unset so composition runs as normal.
 */
export function tryPreTighten(s: State, h: PreDisplacedHost): boolean {
    const q = s.request;
    if (q.exhaustive || q.deeper || q.nested || q.stage === "find" || q.stage === "improve" || h.compositionSlot(s) === undefined) return true;
    const shipped = h.ranked(s, false);
    const best = shipped.alternatives[shipped.selected_index];
    if (best === undefined || !selectableAsStable(best.ranking) || (q.output !== undefined && !qualifiesAtOutputWait(best, q.output.wait))) return true;
    if (costKey(best.ranking) <= 0) {
        const result = h.listing(s);
        const row = result.display === null ? undefined : result.alternatives[result.display];
        if (row === undefined || !selectableAsStable(row.ranking) || costKey(row.ranking) > 0) return true;
        if (!row.confirmation_cut && row.finished === undefined) return true;
        const state = h.checkClock(s, result, result.display);
        if (state === "waits") return false;
        if (state === "listed-anew") return tryPreTighten(s, h);
        if (row.finished !== undefined && h.checkOf(s, row.finished)?.answer === "holds") s.skip_composition = true;
        return true;
    }
    if (s.pre_tightened === undefined) {
        const found = preTightenTargetOf(s.runs, best, q.output?.wait);
        if (!found) { s.pre_tightened = null; return true; }
        s.pending.push({ ...h.job(s, PRE_TIGHTEN_MAKER, -2), pre_tighten: found.place, input: found.input });
        return false;
    }
    if (s.pre_tightened === null || s.pre_tightened.run === null) return true;
    const { place, run } = s.pre_tightened;
    const shortened = shippedOf(run);
    if (costKey(shortened.ranking) <= 0 && selectableAsStable(shortened.ranking)
        && (q.output === undefined || qualifiesAtOutputWait(shortened, q.output.wait)) && shortened.finished !== undefined) {
        const known = h.checkOf(s, shortened.finished);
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
    }
    return true;
}

/**
 * Shortens the best stable clock from before Coordinated Sources after `neighbours` has settled the winner without it.
 * Comparing against the post-neighbours winner on the full ranking order (ties keep the incumbent) guarantees the result
 * is never worse than without this step on any ranking key.
 */
export function tryDisplaced(s: State, h: PreDisplacedHost): boolean {
    if (!s.shortens_composition) return true;
    const today = h.triesOtherClocks(s, () => h.listing(s));
    if (!today) return true;
    const neighbour_won = s.neighbours?.outcomes.some(it => it.outcome === "taken") ?? false;
    if (s.displaced === undefined) {
        const slot = h.compositionSlot(s)!;
        const before = s.runs.slice(0, slot);
        const { alternatives, selected_index } = h.ranked(s, false, before);
        const found = displacedClockOf(before, alternatives[selected_index], today, slot, s.request.output?.wait, neighbour_won);
        const cached = found ? prescreenedFor(s.pre_tightened, found.place) : undefined;
        const limit = found?.input.fewer_wake_ups_than;
        if (!found || (cached !== undefined && (cached.fewest_wake_ups === null || (limit !== undefined && cached.fewest_wake_ups >= limit)))) {
            s.displaced = null;
            return true;
        }
        s.pending.push({ ...h.job(s, DISPLACED_CLOCK_MAKER, h.neighbours_slot), displaced: found.place,
            input: cached === undefined ? found.input : { ...found.input, prescreened: cached } });
        return false;
    }
    if (s.displaced === null) return true;
    const { place, clocks: { runs: [run], left, outcomes } } = s.displaced;
    if (!left.length) return true;
    const change: CheckChange = { kind: "displaced", ...place };
    const follow = () => followChange({ runs: s.runs, displaced: run }, change, row => row);
    const allow_tie = neighbour_won || !selectableAsStable(today.alternatives[today.display!].ranking);
    const outcome = h.neighbourOutcome(s, run, () => follow().runs, today, allow_tie);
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
 * What to shorten: `best`, the clock ranked first in the runs `before` Coordinated Sources. Null where it is not stable or gives no
 * shortening, where the selected clock has no wakeups without a neighbour having taken the lead, and where a step after
 * Coordinated Sources has the selected clock. Uses strict `< costKey` when no neighbour took the lead (matching
 * `neighbour-clocks`), uses `costKey + 1` when a neighbour won so a contender tying that neighbour on wakeups is not pruned before
 * comparing signals, recovery, period or window count, and omits the cutoff when the incumbent is outside tier 0.
 */
function displacedClockOf(before: readonly (Run | null)[], best: Row | undefined, { alternatives, occurrences, display }: Listing,
    composition_slot: number, output_swing_wait: number | undefined, neighbour_won: boolean): { place: ClockPlace; input: TightenSelectedInput } | null {
    if (display === null || best?.verdict !== "stable" || occurrences[display].slot > composition_slot) return null;
    const incumbent = alternatives[display].ranking;
    const incumbent_cost = costKey(incumbent);
    if (incumbent_cost <= 0 && !neighbour_won) return null;
    const fewer_wake_ups_than = selectableAsStable(incumbent) ? incumbent_cost + Number(neighbour_won) : undefined;
    const task = tightenSelectedTaskOf(best, mergedWindowReplacementOf(before, best)?.window_merge_cost);
    if (!task) return null;
    const slot = before.findIndex(run => rowsOf(run).includes(best));
    return { place: { slot, offset: rowsOf(before[slot]).indexOf(best) }, input: { ...task.input, output_swing_wait, fewer_wake_ups_than } };
}
