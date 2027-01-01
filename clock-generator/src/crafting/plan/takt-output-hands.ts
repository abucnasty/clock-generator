import { isItemRef, ItemMap, itemLabel, sameItem } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { isFluidSetpoint } from "../../config/setpoint-check";
import type { OpenRange } from "../../data-types";
import { amountVariance } from "../../entities";
import { CodedError, reasonOf } from "../run-log/maker-log";
import { plannedTerminalSwingCount, plannedWithFractionalSwings, usesEqualOutputShares } from "../sequence/cycle/output-cycle";
import { targetItemOf } from "../sequence/cycle/target-ends";
import type { InserterClock } from "../sequence/unplanned-inserter-clock";
import { countRunMemoHit, withTickPurpose } from "../run-log/tick-ledger";
import { AS_BUILT_START_PHASES, clockSeamInputs, runClockOnBuild } from "../trial/trial-core";
import { startShiftsOf } from "../trial/trial-start-phases";
import { counterOverLimitOf } from "./clock-window-cycle-limit";
import { currentReusableShortStarts } from "./run-memo";
import { checkedClock, clockWindowsForExport } from "./unclocked-run";
import { measureShortStart, runBuild, trialRunOf, type TrialRun, type UnclockedRun } from "./unclocked-run-build";
import type { PlannedClock } from "./unclocked-run";
import type { BlueprintGenerationResult, BuildRun, GenerateClockOptions } from "./unclocked-run-types";

type Stage = "planning" | "replay";
type Recording = Pick<TrialRun, "machine_stock" | "timeline_recording">;
type OutputArm = { inserter: string; item: ItemRef };
type Allowance = { hands: number; items: number };
type ArmDrops = OutputArm & { started: number; picked: number; dropped: number };
type DropRefusal = { arm: ArmDrops; allowance?: Allowance; first_excess_tick: number };
type OutputByItem = readonly { item: ItemRef; count: number }[];
type RecordedAllowance = {
    stage: Stage;
    period: number;
    first_cycle: number;
    cycles: number;
    recording: Recording;
    actual_output: number;
    roster: readonly OutputArm[];
    target: OutputByItem;
    planner_ledger?: Readonly<Record<string, Allowance>>;
    terminal_swing_count?: number;
};

export class TaktOutputHandsError extends CodedError {
    readonly terminal_swing_count: number;
    readonly window_cycle_ticks: number;

    constructor({ stage, first_cycle: cycle, period: ticks, terminal_swing_count: count }:
        Pick<RecordedAllowance, "stage" | "first_cycle" | "period" | "terminal_swing_count">, message: string, details?: DropRefusal) {
        super(`Takt output allowance, ${stage} period ${cycle} (${ticks} ticks): ${message}`,
            details === undefined
                ? reasonOf("takt_output_trace", { stage, cycle, terminal_swing_count: count, window_cycle_ticks: ticks, cause: message })
                : reasonOf("takt_output_hands", { stage, cycle, terminal_swing_count: count, window_cycle_ticks: ticks,
                    inserter: details.arm.inserter, item: itemLabel(details.arm.item), allowed_hands: details.allowance?.hands,
                    allowed_items: details.allowance?.items, started: details.arm.started, picked: details.arm.picked, dropped: details.arm.dropped,
                    first_excess_tick: details.first_excess_tick }));
        this.terminal_swing_count = count ?? 0;
        this.window_cycle_ticks = ticks;
    }
}

export function taktOutputHandsApply(plan: UnclockedRun): boolean {
    const { config, run } = plan;
    if (isFluidSetpoint(config) || config.setpoint.counts === "destroyed" || !Number.isInteger(run.duration.ticks)
        || run.duration.exact_ticks !== undefined || plannedWithFractionalSwings(run.output_cycle_plan)) return false;
    const item = targetItemOf(config.setpoint).item;
    return !run.output_machine_state_machines.some(machine => machine.outputs.some(output =>
        sameItem(output.item_name, item) && amountVariance(output.ingredient) > 0));
}

function allowancesOf(plan: UnclockedRun): (OutputArm & Allowance)[] {
    const { run } = plan;
    const item = targetItemOf(plan.config.setpoint).item;
    const transfers = new Map(Array.from(run.swing_counts, ([id, transfer]) => [id.id, transfer]));
    return Array.from(run.output_inserter_ids, inserter => {
        const transfer = transfers.get(inserter);
        const count = transfer?.item_transfers.find(it => sameItem(it.item_name, item))?.transfer_count;
        if (transfer === undefined || count === undefined) return { inserter, item, hands: 0, items: 0 };
        const hands = count.multiply(run.recipe_lcm);
        return { inserter, item, hands: hands.toDecimal(), items: hands.multiply(transfer.items_per_count).toDecimal() };
    });
}

/** Record the hand at tick zero, with no fill alignment. Stock starts after the first executed tick. */
function handRecordingOptions(ticks: number) {
    return { machine_stock: true, stock_detail: "hand-items" as const, factorio_states: false,
        timeline_recording: { window_cycle_ticks: ticks, max_ticks: 0 } };
}

function plannedSpanOf(plan: UnclockedRun, stage: Stage, first_cycle: number) {
    const { config, run } = plan;
    const period = run.duration.ticks;
    const expected = Math.round(run.target_production_rate.machine_production_rate.amount_per_tick.multiply(period).toDecimal());
    const ledger = allowancesOf(plan);
    return {
        stage, first_cycle, period, cycles: 1, ledger,
        terminal_swing_count: config.overrides?.terminal_swing_count ?? plannedTerminalSwingCount(run.output_cycle_plan) ?? run.used_terminal_swing_count,
        target: [{ item: targetItemOf(config.setpoint).item, count: expected }],
        roster: ledger.map(({ inserter, item }) => ({ inserter, item })),
        planner_ledger: Object.fromEntries(ledger.map(({ inserter, hands, items }) => [inserter, { hands, items }])),
    };
}

/** Bound actual physical drops in the requested span. Report carry that still needs a later observation separately. */
export function checkTaktRecordedAllowance(span: RecordedAllowance) {
    return recordedTaktAllowance(span).items;
}

function recordedTaktAllowance(span: RecordedAllowance) {
    const { period, first_cycle, cycles, recording: { machine_stock: stock }, roster, target } = span;
    const begin = first_cycle * period, end = begin + period * cycles;
    const traceError = (message: string) => new TaktOutputHandsError(span, message);
    if (stock === undefined || stock.ticks < end) throw traceError("the stock recording did not reach the end of the span");
    const by_item = new ItemMap(target.map(({ item, count: limit }) =>
        [item, { item, limit, opening: 0, closing: 0, picked: 0, dropped: 0 }]));

    const arms = roster.map(({ inserter, item }) => {
        const { quantities, items, amount, openingItem } = recordedHand(span.recording, { inserter, item }, begin, end, traceError);
        const total = by_item.get(item);
        if (total === undefined) throw traceError(`no item target for ${inserter} (${itemLabel(item)})`);
        const held = sameItem(openingItem, item) ? amount : 0;
        total.opening += held;
        return { inserter, item, quantities, items, held, total, started: 0, picked: 0, dropped: 0 };
    });

    let first_refusal: DropRefusal | undefined;
    for (let index = begin; index < end; index++) {
        for (const arm of arms) {
            const next = sameItem(arm.items[index], arm.item) ? arm.quantities[index] : 0;
            const move = next - arm.held;
            if (move > 0) {
                if (arm.held === 0) arm.started++;
                arm.picked += move;
            } else if (move < 0) {
                arm.dropped -= move;
                arm.total.dropped -= move;
                if (arm.total.dropped > arm.total.limit) {
                    first_refusal ??= { arm, allowance: span.planner_ledger?.[arm.inserter], first_excess_tick: index + 1 };
                }
            }
            arm.held = next;
        }
    }
    for (const arm of arms) {
        arm.total.closing += arm.held;
        arm.total.picked += arm.picked;
    }
    const totals = Array.from(by_item.values());
    const dropped = totals.reduce((sum, total) => sum + total.dropped, 0);
    if (dropped !== span.actual_output) throw traceError(`recorded drops ${dropped} differ from simulator output ${span.actual_output}`);
    for (const total of totals) {
        if (total.opening + total.picked !== total.dropped + total.closing) {
            throw traceError(`the carry of ${itemLabel(total.item)} does not reconcile with pickups and drops`);
        }
    }
    if (first_refusal !== undefined) {
        const { arm, first_excess_tick } = first_refusal;
        const total = by_item.get(arm.item)!;
        throw new TaktOutputHandsError(span,
            `${itemLabel(total.item)} output dropped ${total.dropped} against ${total.limit} items, picked ${total.picked}, `
            + `and carried ${total.opening} in and ${total.closing} out. First excess drop at tick ${first_excess_tick} on ${arm.inserter}.`,
            first_refusal);
    }
    return { items: totals.map(total => ({ ...total, needsCarryCheck: total.picked > total.limit })), arms };
}

function recordedHand(recording: Recording, { inserter, item }: OutputArm, begin: number, end: number,
    traceError: (message: string) => TaktOutputHandsError) {
    const series = recording.machine_stock?.inserters.find(arm => arm.inserter_id === inserter);
    const quantities = series?.held, items = series?.held_item;
    if (quantities === undefined || items === undefined || quantities.length < end || items.length < end) {
        throw traceError(`no complete recording for ${inserter} (${itemLabel(item)})`);
    }
    const initial = begin === 0 ? recording.timeline_recording?.entities.find(entity => entity.id === inserter)?.signals : undefined;
    const amount = begin === 0 ? initial?.find(signal => signal.id === "hand")?.values[0] : quantities[begin - 1];
    const opening_value = begin === 0 ? initial?.find(signal => signal.id === "hand-item")?.values[0] : items[begin - 1];
    const opening_item = isItemRef(opening_value) ? opening_value : null;
    if (isItemRef(amount) || typeof amount !== "number" || (amount > 0 && opening_item === null)) {
        throw traceError(`no opening hand recorded for ${inserter} (${itemLabel(item)})`);
    }
    return { quantities, items, amount, openingItem: opening_item };
}

export type WitnessOutputAllowance = OutputArm & Allowance;

interface WitnessLedgerSpan {
    stage: Stage;
    period: number;
    first_cycle: number;
    cycles: number;
    recording: Recording;
    ledger: readonly WitnessOutputAllowance[];
    /** Effective openings as stock indices, modulo the period. */
    openings: ReadonlyMap<string, readonly number[]>;
}

/** Audit exact physical bins and the complete hands they start, including the last hand's continuation. */
export function checkTaktWitnessLedger(span: WitnessLedgerSpan): void {
    const { first_cycle, cycles, period, recording, ledger, openings } = span;
    const begin = period * first_cycle, end = begin + period * cycles;
    for (const arm of ledger) {
        const { inserter, item, hands, items: allowed_items } = arm;
        const traceError = (message: string) => new TaktOutputHandsError(span, `${inserter} (${itemLabel(item)}): ${message}`);
        const phases = openings.get(inserter);
        if (phases === undefined || phases.length !== hands || hands === 0 || allowed_items % hands !== 0
            || phases.some((phase, index) => !Number.isInteger(phase) || phase < 0 || phase >= period || phase <= (phases[index - 1] ?? -1))) {
            throw traceError("the declared ledger does not match the effective openings");
        }

        const first_opening = phases[0], last_opening = phases[phases.length - 1];
        // The first and last bins can straddle an opening. Read the previous opening through the next one.
        const preceding = first_opening === 0 ? begin : begin - period + last_opening;
        const following = end + first_opening;
        const { quantities, items, amount, openingItem } = recordedHand(recording, arm, Math.max(0, preceding), following, traceError);
        const full_hand = allowed_items / hands;
        if (full_hand <= 0 || !Number.isSafeInteger(amount) || amount < 0 || amount > full_hand || (amount > 0 && !sameItem(openingItem, item))) {
            throw traceError("the opening hand has unexpected contents");
        }

        const heldAt = (index: number) => {
            const held = quantities[index];
            if (!Number.isInteger(held) || held < 0 || held > full_hand || (held > 0 && !sameItem(items[index], item))) {
                throw traceError(`unexpected hand at tick ${index + 1}`);
            }
            return held;
        };
        let held = amount;
        let starts = 0, picked = 0, dropped = 0;
        let opening = held;
        for (let index = Math.max(0, preceding); index < end; index++) {
            if (index === begin) {
                opening = held;
                starts = 0;
                picked = 0;
                dropped = 0;
            }
            const next = heldAt(index);
            if (next > held) {
                if (held === 0) starts++;
                picked += next - held;
            } else {
                dropped += held - next;
            }
            held = next;
            if (index >= begin && (index + 1) % period === 0) {
                if (starts !== hands || dropped !== allowed_items || opening + picked !== dropped + held) {
                    const tally = { inserter, item, started: starts, picked, dropped };
                    throw new TaktOutputHandsError({ ...span, first_cycle: Math.floor(index / period) },
                        `${inserter} started ${starts}/${hands} hands and dropped ${dropped}/${allowed_items} items (carried ${opening} in, ${held} out)`,
                        { arm: tally, allowance: arm, first_excess_tick: index + 1 });
                }
                opening = held;
                starts = 0;
                picked = 0;
                dropped = 0;
            }
        }

        // An increase on a carried hand belongs to its original opening, even on the other side of a bin boundary.
        for (let cycle = first_cycle - (first_opening > 0 ? 1 : 0); cycle < first_cycle + cycles; cycle++) {
            for (let slot = 0; slot < phases.length; slot++) {
                const from = cycle * period + phases[slot];
                if (from < preceding) continue;
                const to = cycle * period + (phases[slot + 1] ?? period + first_opening);
                let previous = from > 0 ? heldAt(from - 1) : amount;
                if (previous !== 0) throw traceError(`a hand was still in flight at opening ${from + 1}`);
                let taken = 0, landed = 0;
                for (let index = Math.max(0, from); index < to; index++) {
                    const next = heldAt(index);
                    if (next > previous) {
                        if (landed > 0) throw traceError(`a second pickup followed the opening at tick ${from + 1}`);
                        taken += next - previous;
                    } else {
                        landed += previous - next;
                    }
                    previous = next;
                }
                if (from < 0 && taken === 0) continue; // The first cold tick can precede the clock's first opening.
                if (taken !== full_hand || landed !== full_hand || previous !== 0) {
                    throw traceError(`opening at tick ${from + 1} took ${taken} and dropped ${landed} of ${full_hand} items`);
                }
            }
        }
    }
}

/** The planned ledger and the physical drops in its reference span must both fit the setpoint. */
export function checkTaktPlanningHands(plan: UnclockedRun, cycle = 0, discovery?: BuildRun,
    actual_output = plan.run.stability_check.actual_output_items): void {
    if (!taktOutputHandsApply(plan)) return;
    const span = plannedSpanOf(plan, "planning", cycle);
    let planned = 0;
    for (const allowance of span.ledger) {
        planned += allowance.items;
        const expected = span.target.find(entry => sameItem(entry.item, allowance.item))?.count;
        if (expected === undefined) throw new TaktOutputHandsError(span, "the ledger item has no target");
        if (Math.round(planned) > expected) {
            throw new TaktOutputHandsError(span,
                `the ledger through ${allowance.inserter} (${itemLabel(allowance.item)}, ${allowance.hands} hands / ${allowance.items} items) `
                + `requests ${planned} items against a setpoint of ${expected}.`);
        }
    }
    const recorded = cycle > 0 && discovery !== undefined ? discovery : withTickPurpose("planning", () => runBuild(plan.config, {
        ...plan.planning_inputs, ...handRecordingOptions(plan.run.duration.ticks), without_output_lines: true,
    }));
    // Planning can promise only what this reference delivered. Its in-flight stock is recorded
    // separately from the drops, and the clock's own carry is checked on the final replay.
    checkTaktRecordedAllowance({ ...span, recording: recorded, actual_output });
}

/** Check the retained clock after loop windows and exported inserter clocks are settled. */
export function checkTaktReplayHands(plan: UnclockedRun, windows: Map<string, OpenRange[]>,
    inserter_clocks?: ReadonlyMap<string, InserterClock>, options: Parameters<typeof runClockOnBuild>[4] = {}): number {
    const span = plannedSpanOf(plan, "replay", 0);
    const ticks = span.period;
    const replay_options: Parameters<typeof runClockOnBuild>[4] = {
        ...(usesEqualOutputShares(plan.run.output_cycle_plan) && { equal_output_shares: true }), ...options,
        ...handRecordingOptions(ticks),
    };
    const purpose = options.main_clock_shift === undefined ? "first_span" : "start_phase";
    const memo = purpose === "start_phase" ? currentReusableShortStarts()?.hands : undefined;
    if (memo === undefined) return auditReplayHands(span, cycles => withTickPurpose(purpose, () =>
        runClockOnBuild(plan.config, windows, ticks, plan.logger, { ...replay_options, simulate_window_cycles: cycles }, inserter_clocks)));

    const [built, asked] = clockSeamInputs(plan.config, windows, ticks, plan.logger,
        { ...replay_options, simulate_window_cycles: 1 }, inserter_clocks);
    return measureShortStart(memo, built, asked, [options.main_clock_shift, span], run =>
        auditReplayHands(span, cycles => withTickPurpose(purpose, () => trialRunOf(run(cycles)))),
        () => withTickPurpose(purpose, countRunMemoHit));
}

function auditReplayHands(span: ReturnType<typeof plannedSpanOf>, replayOf: (cycles: number) => TrialRun): number {
    const replay = replayOf(1);
    const actual_output = replay.stability_check.actual_output_items;
    const first = checkTaktRecordedAllowance({ ...span, recording: replay, actual_output });
    if (!first.some(item => item.needsCarryCheck || (item.opening > 0 && item.closing > item.opening))) return actual_output;

    // Observe the same final controls for a further complete bin. The native meter on the
    // extended run gives the combined count. Equal carry here is evidence for this bin only.
    const continued = replayOf(2);
    const total_output = continued.stability_check.actual_output_items;
    const next = checkTaktRecordedAllowance({ ...span, first_cycle: 1, recording: continued, actual_output: total_output - actual_output });
    if (next.some((item, index) => item.opening !== first[index].closing)) {
        throw new TaktOutputHandsError(span, "the continued replay disagrees with the first bin's closing carry");
    }
    const drained = next.every(item => item.picked === 0);
    const remaining = drained
        ? checkTaktRecordedAllowance({ ...span, cycles: 2, recording: continued, actual_output: total_output })
        : next;
    for (const item of remaining) {
        if (item.needsCarryCheck || item.closing > item.opening) {
            throw new TaktOutputHandsError(span, `${itemLabel(item.item)} carry is unresolved after the next bin `
                + `(${item.opening} in, ${item.picked} picked, ${item.dropped} dropped, ${item.closing} out).`);
        }
    }
    return actual_output;
}

/** A physically refused draft must deliver its exact output in two complete bins with the same hands at each boundary. */
function checkTaktDraftReplay(plan: UnclockedRun, windows: Map<string, OpenRange[]>, clocks: ReadonlyMap<string, InserterClock>): void {
    const span = plannedSpanOf(plan, "replay", 0);
    const ticks = span.period;
    if (counterOverLimitOf(ticks) !== null || span.roster.length === 0 || span.roster.some(arm => !windows.has(arm.inserter))) {
        throw new TaktOutputHandsError(span, "the draft does not fit the original output roster and counter period");
    }
    const first = checkTaktReplayHands(plan, windows, clocks);
    const continued = withTickPurpose("first_span", () => runClockOnBuild(plan.config, windows, ticks, plan.logger, {
        ...(usesEqualOutputShares(plan.run.output_cycle_plan) && { equal_output_shares: true }),
        ...handRecordingOptions(ticks), simulate_window_cycles: 2,
    }, clocks));
    const second = continued.stability_check.actual_output_items - first;
    const target = span.target.reduce((sum, { count }) => sum + count, 0);
    if (first !== target || second !== target) {
        throw new TaktOutputHandsError(span, `the draft dropped ${first} then ${second} against ${target} items per complete bin`);
    }
    const allowed_starts = span.ledger.reduce((sum, arm) => sum + arm.hands, 0);
    for (const [cycle, actual_output] of [first, second].entries()) {
        const { arms } = recordedTaktAllowance({ ...span, recording: continued, actual_output, first_cycle: cycle });
        const starts = arms.reduce((sum, arm) => sum + arm.started, 0);
        if (starts > allowed_starts) {
            throw new TaktOutputHandsError({ ...span, first_cycle: cycle }, `the draft started ${starts} hands against ${allowed_starts} in its transfer ledger`);
        }
    }
    for (const { inserter } of span.roster) {
        const initial = continued.timeline_recording!.entities.find(entity => entity.id === inserter)?.signals;
        const opening_value = initial?.find(signal => signal.id === "hand")?.values[0];
        const opening = !isItemRef(opening_value) && typeof opening_value === "number" ? opening_value : undefined;
        const item = initial?.find(signal => signal.id === "hand-item")?.values[0];
        const arm = continued.machine_stock!.inserters.find(arm => arm.inserter_id === inserter)!;
        if ([ticks - 1, 2 * ticks - 1].some(at => arm.held[at] !== opening || (opening !== 0 && (!isItemRef(item) || !sameItem(arm.held_item[at], item))))) {
            throw new TaktOutputHandsError(span, `the draft's carry on ${inserter} differs at the bin boundaries`);
        }
    }
}

/** Check the windows as they would be exported, before ordinary confirmation. */
export function checkTaktDraftWindows(plan: UnclockedRun, windows: Map<string, OpenRange[]>, options: GenerateClockOptions): void {
    const screen = clockWindowsForExport(plan, windows, options);
    checkTaktDraftReplay(plan, screen.clock_windows, screen.inserter_clocks);
}

/** Check the proposed windows before ordinary confirmation and recheck the actual export after every transformation. */
export function checkedTaktDraft(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, extras: NonNullable<Parameters<typeof checkedClock>[4]> & { fewer_wake_ups_than: number }): BlueprintGenerationResult | null;
export function checkedTaktDraft(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, extras?: Parameters<typeof checkedClock>[4]): BlueprintGenerationResult;
export function checkedTaktDraft(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, extras?: Parameters<typeof checkedClock>[4]): BlueprintGenerationResult | null {
    checkTaktDraftWindows(plan, windows, options);
    const own = { ...plan, run: { ...plan.run, stability_check: { ...plan.run.stability_check } } };
    const result = checkedClock(own, clock, windows, options, { ...extras, validateWindows: (final, clocks) => {
        checkTaktDraftReplay(plan, final, clocks);
        for (const shift of startShiftsOf(plan.run.duration.ticks, null, AS_BUILT_START_PHASES)) {
            checkTaktReplayHands(plan, final, clocks, { main_clock_shift: shift });
        }
        extras?.validateWindows?.(final, clocks);
    } });
    if (result === null) return null;
    const check = result.stability_check.as_built;
    // a proof checks every start phase: more than the ordinary number, or fewer on a window cycle shorter than that
    const enough_starts = check !== undefined && (check.start_phases_checked >= AS_BUILT_START_PHASES || check.start_phases_proven === true);
    if (check?.holds !== true || !enough_starts || check.export_shortfalls?.length) {
        throw new TaktOutputHandsError(plannedSpanOf(plan, "replay", 0), "the draft did not pass the ordinary output and start checks");
    }
    return result;
}

export function checkedTaktClock(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, extras: NonNullable<Parameters<typeof checkedClock>[4]> & { fewer_wake_ups_than: number }): BlueprintGenerationResult | null;
export function checkedTaktClock(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, extras?: Parameters<typeof checkedClock>[4]): BlueprintGenerationResult;
export function checkedTaktClock(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, extras: Parameters<typeof checkedClock>[4] = {}): BlueprintGenerationResult | null {
    if (!taktOutputHandsApply(plan)) return checkedClock(plan, clock, windows, options, extras);
    const own = { ...plan, run: { ...plan.run, stability_check: { ...plan.run.stability_check } } };
    return checkedClock(own, clock, windows, options, { ...extras, validateWindows: (final, clocks) => {
        checkTaktReplayHands(plan, final, clocks);
        extras.validateWindows?.(final, clocks);
    } });
}
