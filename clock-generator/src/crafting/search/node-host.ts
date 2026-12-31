import type { Config } from "../../config";
import { FactorioDataService } from "../../data/factorio-data-service";
import type { ClockAlternative, ClockAlternativeContext, ClockAlternativeRun, ClockAlternativeTask } from "../alternatives/alternatives-types";
import { active_smaller_time_study_allowance, searchesEverywhere, windowMergeCostOf } from "../alternatives/alternatives-types";
import { tightenSelectedInputOf } from "../alternatives/alternatives-tasks";
import type { GenerateClockOptions } from "../plan/unclocked-run-types";
import { copiesLayerTaskOf } from "../alternatives/copies-layer-task";
import { regionLayerTaskOf } from "../alternatives/region-layer-task";
import { taktWitnessTaskOf } from "../alternatives/takt-witness-task";
import type { PrescreenedTightening } from "../generate/tighten-selected-task";
import type { SourcesEnd } from "../candidates/sources-end";
import { ownWindowsShort } from "../explain/own-windows-short";
import { withLongerRun } from "../explain/refused-clock";
import { buildToNameOf } from "../names/build-names";
import { finishedClockOf, type FinishedClock, type LongerRunResult, type RatedClockLoss, type SelectedClockCheck } from "../trial/selected-clock-check";
import { advance, continuePass, dispatchInput, eachRun, followChange, open, type CheckedRuns, type Event, type PreferenceModel, type Row, type Run, type State, type Ticket } from "./index";

let sequence = 0;

export interface NodeAttempt {
    original: Config;
    previous?: State;
}

// Keep callbacks and logger on the caller's live options. Only copy data properties.
// Do not invoke accessors or toJSON while taking a planning snapshot.
function snapshot(value: object, seen = new Map<object, object>()): object {
    const saved = seen.get(value);
    if (saved) return saved;
    const result: object = Array.isArray(value) ? [] : {};
    seen.set(value, result);
    for (const key of Object.keys(value)) {
        const prop = Object.getOwnPropertyDescriptor(value, key);
        if (!prop || !("value" in prop)) continue;
        const item: unknown = prop.value;
        if (typeof item === "function" || typeof item === "symbol") continue;
        Object.defineProperty(result, key, { enumerable: true, configurable: true, writable: true,
            value: item && typeof item === "object" ? snapshot(item, seen) : item });
    }
    return result;
}

function settings(options: GenerateClockOptions) {
    const { logger: _logger, find_preview: _preview, makerLog: _log, ...data } = Object.getOwnPropertyDescriptors(options);
    return snapshot(Object.defineProperties({}, data));
}

export function preparedInvocation(config: Config, options: GenerateClockOptions, model: string, stage?: string) {
    const captured = settings(options) as GenerateClockOptions;
    return { config: snapshot(config), options: captured, model, stage: stage ?? captured.search_stage ?? "default" };
}

export function nodeAttempt(original: Config): NodeAttempt {
    return { original: snapshot(original) as Config };
}

export function nodePass(model: PreferenceModel, attempt: NodeAttempt, config: Config, options: GenerateClockOptions,
    context: ClockAlternativeContext, tasks: ClockAlternativeTask[], signature: string | null,
    nested: boolean, exhaustive: boolean, fluid: boolean) {
    const last = fluid ? [] : [copiesLayerTaskOf(context), regionLayerTaskOf(context)].filter(task => task !== null);
    const plan = {
        tasks: [...tasks, ...last], cycle: context.window_cycle_ticks, initial: context.initial_task_ids,
        primary_signature: signature ?? undefined, output: context.output_swing_pass, skipped: context.output_swing_skipped,
        witness: nested ? undefined : taktWitnessTaskOf(config, [], {
            shared_windows: options.shared_windows, ...(fluid && { is_fluid_setpoint: true }),
        }) ?? undefined,
    };
    const state = attempt.previous ? continuePass(attempt.previous, plan) : open({
        ...plan, host: "node", stage: options.search_stage ?? "default", pass: 0,
        run: `node-${++sequence}`, attempt: 1, nested, exhaustive,
        original: attempt.original, effective: snapshot(config), options: settings(options),
        data: String(FactorioDataService.data_revision), model: model.version,
        deeper: searchesEverywhere(config, options.search_stage), regions_always: context.regions?.is_one_copy === true,
    }, model);
    attempt.previous = state;
    const can_tighten = !nested && !exhaustive && state.request.stage !== "find" && state.request.stage !== "improve";
    const can_check = !nested && !exhaustive;
    const project = (run: ClockAlternativeRun | null): Run | null => {
        if (!run) return null;
        const row = (clock: ClockAlternative, merged: boolean): Row => ({
            id: clock.id, label: clock.label, origin: clock.maker, lineage: [clock.maker],
            qualification: clock.qualification, ranking: clock.ranking, verdict: clock.verdict,
            judged_output_wait: clock.judged_output_wait, assessment: { holds: clock.assessment.holds },
            ...(can_tighten && (merged ? { window_merge_cost: windowMergeCostOf(clock) }
                : { tightenInput: tightenSelectedInputOf(clock, plan.output?.wait) })),
            ...(can_check && { finished: finishedClockOf(clock), confirmation_cut: clock.result.stability_check.as_built?.confirmation_cut !== undefined }),
        });
        return { signature: run.signature, alternatives: run.alternatives.map(clock => row(clock, false)),
            merged_windows: run.merged_windows && Object.fromEntries(Object.entries(run.merged_windows)
                .map(([i, clock]) => [i, row(clock, true)])),
            also: run.also?.map(child => project(child)!) };
    };
    const send = (event: Event) => {
        if (!advance(state, event)) throw Error("Unexpected synchronous ordinary reply");
    };
    const pending = (id: string) => state.pending.find(t => t.id === id);
    const dispatch = (id: string, slot?: number) => {
        const ticket = state.pending.find(t => t.id === id && (slot === undefined || t.slot === slot));
        if (!ticket || ticket.kind !== "execute") throw Error(`No ordinary task for ${id}`);
        return { ticket, input: dispatchInput(state, ticket) };
    };
    const reply = (ticket: Ticket, run: ClockAlternativeRun | null, smaller?: ClockAlternativeRun | null,
        more: { sources_end?: SourcesEnd; neighbours?: ClockAlternativeRun[]; prescreened?: PrescreenedTightening } = {}) => {
        const allowance = !nested && ticket.id === "derived" && active_smaller_time_study_allowance;
        // Native work stays on the existing tick ledger. Never invent a per-ticket delta.
        send({ kind: "reply", ticket, run: project(run), work: null,
            ...(smaller !== undefined && { smaller: project(smaller) }),
            ...(more.sources_end && { sources_end: more.sources_end }),
            ...(more.neighbours && { neighbours: more.neighbours.map(it => project(it)!) }),
            ...(more.prescreened && { prescreened: more.prescreened }),
            ...(allowance && { allowance: { decided: allowance.decided, tried: [...allowance.tried] } }) });
    };
    let followed = 0;
    const mark = (clock: ClockAlternative, longer_run: LongerRunResult) => withLongerRun(clock, longer_run,
        longer_run.answer === "falls_short" ? ownWindowsShort(config, clock.rounded?.window_cycle_ticks ?? clock.result.simulation_duration.ticks, buildToNameOf(config)) : undefined);
    /**
     * Makes the checks the planner asks for before it selects a clock, and gives the runs as they left them. `confirm` makes a
     * slot's clock again with its full confirmation.
     */
    const settleChecks = (held: CheckedRuns<ClockAlternative>, position: (slot: number) => number,
        check: (clock: FinishedClock) => SelectedClockCheck<RatedClockLoss>, confirm: (slot: number) => ClockAlternativeRun | null): CheckedRuns<ClockAlternative> => {
        const follow = () => {
            for (; followed < state.changes.length; followed++) held = followChange(held, state.changes[followed], mark, position);
        };
        follow();
        for (let ticket; (ticket = state.pending.find(t => t.finished || t.try > 1)); follow()) {
            if (ticket.finished) {
                send({ kind: "checked", ticket, check: check(ticket.finished), work: null });
                continue;
            }
            const run = confirm(ticket.slot);
            const index = position(ticket.slot);
            const put = (runs: CheckedRuns<ClockAlternative>["runs"]) => runs.map((it, i) => i === index ? run : it);
            held = { ...held, runs: put(held.runs), untightened: held.untightened && put(held.untightened) };
            reply(ticket, run);
        }
        return held;
    };
    return { state, pending, dispatch, send, reply, settleChecks };
}

// Node's manifest compacts absent smaller, composition and region slots. Resolve
// rows by the issued slot and structural offset, never by a clock's strategy ID.
export function richListing(state: State, runs: (ClockAlternativeRun | null)[], position: (slot: number) => number) {
    const result = state.result!;
    const clocks = new Map<number, ClockAlternative[]>();
    const alternatives = result.occurrences.map(o => {
        let rows = clocks.get(o.slot);
        if (!rows) {
            const run = runs[position(o.slot)];
            if (!run) throw Error("Missing source run for ordinary listing");
            rows = [...eachRun([run])].flatMap(node => [...node.alternatives, ...Object.values(node.merged_windows ?? {})]);
            clocks.set(o.slot, rows);
        }
        const row = rows[o.offset];
        if (!row) throw Error("Missing assessed ordinary occurrence");
        return row;
    });
    return { alternatives, selected_index: result.display ?? 0, order: [...result.order] };
}
