import { isFluidSetpoint } from "../../config/setpoint-check";
import type { OpenRange } from "../../data-types";
import { amountVariance } from "../../entities";
import { CodedError, reasonOf } from "../maker-log";
import { plannedTerminalSwingCount, plannedWithFractionalSwings, usesEqualOutputShares } from "../sequence/cycle/output-cycle";
import { targetItemOf } from "../sequence/cycle/target-ends";
import type { InserterClock } from "../sequence/unplanned-inserter-clock";
import { withTickPurpose } from "../tick-ledger";
import { AS_BUILT_START_PHASES, runClockOnBuild, startShiftsOf } from "../trial";
import { counterOverLimitOf } from "./clock-window-cycle-limit";
import { checkedClock, clockWindowsForExport, runBuild, seamOptionsOf } from "./unclocked-run";
import type { BuildRun, GenerateClockOptions, PlannedClock, TrialRun, UnclockedRun } from "./unclocked-run";

type Stage = "planning" | "replay";
type Recording = Pick<TrialRun, "machine_stock" | "timeline_recording">;
type OutputArm = { inserter: string; item: string };
type Allowance = { hands: number; items: number };
type ArmDrops = OutputArm & { started: number; picked: number; dropped: number };
type DropRefusal = { arm: ArmDrops; allowance?: Allowance; first_excess_tick: number };
type OutputByItem = Readonly<Record<string, number>>;
type RecordedAllowance = {
    stage: Stage;
    period: number;
    firstCycle: number;
    cycles: number;
    recording: Recording;
    actualOutput: number;
    roster: readonly OutputArm[];
    target: OutputByItem;
    plannerLedger?: Readonly<Record<string, Allowance>>;
    terminalSwingCount?: number;
};

export class TaktOutputHandsError extends CodedError {
    readonly terminal_swing_count: number;
    readonly window_cycle_ticks: number;

    constructor({ stage, firstCycle: cycle, period: ticks, terminalSwingCount: count }:
        Pick<RecordedAllowance, "stage" | "firstCycle" | "period" | "terminalSwingCount">, message: string, details?: DropRefusal) {
        super(`Takt output allowance, ${stage} cycle ${cycle} (${ticks} ticks): ${message}`,
            details === undefined
                ? reasonOf("takt_output_trace", { stage, cycle, terminal_swing_count: count, window_cycle_ticks: ticks, cause: message })
                : reasonOf("takt_output_hands", { stage, cycle, terminal_swing_count: count, window_cycle_ticks: ticks,
                    inserter: details.arm.inserter, item: details.arm.item, allowed_hands: details.allowance?.hands,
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
        output.item_name === item && amountVariance(output.ingredient) > 0));
}

function allowancesOf(plan: UnclockedRun): (OutputArm & Allowance)[] {
    const { run } = plan;
    const item = targetItemOf(plan.config.setpoint).item;
    const transfers = new Map(Array.from(run.swing_counts, ([id, transfer]) => [id.id, transfer]));
    return Array.from(run.output_inserter_ids, inserter => {
        const transfer = transfers.get(inserter);
        const count = transfer?.item_transfers.find(it => it.item_name === item)?.transfer_count;
        if (transfer === undefined || count === undefined) return { inserter, item, hands: 0, items: 0 };
        const hands = count.multiply(run.recipe_lcm);
        return { inserter, item, hands: hands.toDecimal(), items: hands.multiply(transfer.stack_size).toDecimal() };
    });
}

/** Record the hand at tick zero without the timetable's fill alignment. Stock starts after the first executed tick. */
function handRecordingOptions(ticks: number) {
    return { machine_stock: true, stock_detail: "loop-windows" as const, factorio_states: false,
        timeline_recording: { window_cycle_ticks: ticks, max_ticks: 0 } };
}

function plannedSpanOf(plan: UnclockedRun, stage: Stage, firstCycle: number) {
    const { config, run } = plan;
    const period = run.duration.ticks;
    const expected = Math.round(run.target_production_rate.machine_production_rate.amount_per_tick.multiply(period).toDecimal());
    const ledger = allowancesOf(plan);
    return {
        stage, firstCycle, period, cycles: 1, ledger,
        terminalSwingCount: config.overrides?.terminal_swing_count ?? plannedTerminalSwingCount(run.output_cycle_plan) ?? run.used_terminal_swing_count,
        target: { [targetItemOf(config.setpoint).item]: expected },
        roster: ledger.map(({ inserter, item }) => ({ inserter, item })),
        plannerLedger: Object.fromEntries(ledger.map(({ inserter, hands, items }) => [inserter, { hands, items }])),
    };
}

/** Bound actual physical drops in the requested span. Report carry that still needs a later observation separately. */
export function checkTaktRecordedAllowance(span: RecordedAllowance) {
    return recordedTaktAllowance(span).items;
}

function recordedTaktAllowance(span: Omit<RecordedAllowance, "actualOutput"> & { actualOutput?: number }) {
    const { period, firstCycle, cycles, recording: { machine_stock: stock }, roster, target } = span;
    const begin = firstCycle * period, end = begin + period * cycles;
    const traceError = (message: string) => new TaktOutputHandsError(span, message);
    if (stock === undefined || stock.ticks < end) throw traceError("the stock recording did not reach the end of the span");
    const byItem = new Map(Object.entries(target).map(([item, limit]) =>
        [item, { item, limit, opening: 0, closing: 0, picked: 0, dropped: 0 }]));

    const arms = roster.map(({ inserter, item }) => {
        const { quantities, items, amount, openingItem } = recordedHand(span.recording, { inserter, item }, begin, end, traceError);
        const total = byItem.get(item);
        if (total === undefined) throw traceError(`no item target for ${inserter} (${item})`);
        const held = openingItem === item ? amount : 0;
        total.opening += held;
        return { inserter, item, quantities, items, held, total, started: 0, picked: 0, dropped: 0 };
    });

    let firstRefusal: DropRefusal | undefined;
    for (let index = begin; index < end; index++) {
        for (const arm of arms) {
            const next = arm.items[index] === arm.item ? arm.quantities[index] : 0;
            const move = next - arm.held;
            if (move > 0) {
                if (arm.held === 0) arm.started++;
                arm.picked += move;
            } else if (move < 0) {
                arm.dropped -= move;
                arm.total.dropped -= move;
                if (arm.total.dropped > arm.total.limit) {
                    firstRefusal ??= { arm, allowance: span.plannerLedger?.[arm.inserter], first_excess_tick: index + 1 };
                }
            }
            arm.held = next;
        }
    }
    for (const arm of arms) {
        arm.total.closing += arm.held;
        arm.total.picked += arm.picked;
    }
    const totals = Array.from(byItem.values());
    const dropped = totals.reduce((sum, total) => sum + total.dropped, 0);
    if (span.actualOutput !== undefined && dropped !== span.actualOutput) throw traceError(`recorded drops ${dropped} differ from simulator output ${span.actualOutput}`);
    for (const total of totals) {
        if (total.opening + total.picked !== total.dropped + total.closing) {
            throw traceError(`the carry of ${total.item} does not reconcile with pickups and drops`);
        }
    }
    if (firstRefusal !== undefined) {
        const { arm, first_excess_tick } = firstRefusal;
        const total = byItem.get(arm.item)!;
        throw new TaktOutputHandsError(span,
            `${total.item} output dropped ${total.dropped} against ${total.limit} items, picked ${total.picked}, `
            + `and carried ${total.opening} in and ${total.closing} out. First excess drop at tick ${first_excess_tick} on ${arm.inserter}.`,
            firstRefusal);
    }
    return { items: totals.map(total => ({ ...total, needsCarryCheck: total.picked > total.limit })), arms };
}

function recordedHand(recording: Recording, { inserter, item }: OutputArm, begin: number, end: number,
    traceError: (message: string) => TaktOutputHandsError) {
    const series = recording.machine_stock?.inserters.find(arm => arm.inserter_id === inserter);
    const quantities = series?.held, items = series?.held_item;
    if (quantities === undefined || items === undefined || quantities.length < end || items.length < end) {
        throw traceError(`no complete recording for ${inserter} (${item})`);
    }
    const initial = begin === 0 ? recording.timeline_recording?.entities.find(entity => entity.id === inserter)?.signals : undefined;
    const amount = begin === 0 ? initial?.find(signal => signal.id === "hand")?.values[0] : quantities[begin - 1];
    const openingItem = begin === 0 ? initial?.find(signal => signal.id === "hand-item")?.values[0] : items[begin - 1];
    if (typeof amount !== "number" || (amount > 0 && typeof openingItem !== "string")) {
        throw traceError(`no opening hand recorded for ${inserter} (${item})`);
    }
    return { quantities, items, amount, openingItem };
}

export type WitnessOutputAllowance = OutputArm & Allowance;

interface WitnessLedgerSpan {
    stage: Stage;
    period: number;
    firstCycle: number;
    cycles: number;
    recording: Recording;
    ledger: readonly WitnessOutputAllowance[];
    /** Effective openings as stock indices, modulo the period. */
    openings: ReadonlyMap<string, readonly number[]>;
}

/** Audit exact physical bins and the complete hands they start, including the last hand's continuation. */
export function checkTaktWitnessLedger(span: WitnessLedgerSpan): void {
    const { firstCycle, cycles, period, recording, ledger, openings } = span;
    const begin = period * firstCycle, end = begin + period * cycles;
    for (const arm of ledger) {
        const { inserter, item, hands, items: allowedItems } = arm;
        const traceError = (message: string) => new TaktOutputHandsError(span, `${inserter} (${item}): ${message}`);
        const phases = openings.get(inserter);
        if (phases === undefined || phases.length !== hands || hands === 0 || allowedItems % hands !== 0
            || phases.some((phase, index) => !Number.isInteger(phase) || phase < 0 || phase >= period || phase <= (phases[index - 1] ?? -1))) {
            throw traceError("the declared ledger does not match the effective openings");
        }

        const firstOpening = phases[0], lastOpening = phases[phases.length - 1];
        // The first and last bins can straddle an opening. Read the previous opening through the next one.
        const preceding = firstOpening === 0 ? begin : begin - period + lastOpening;
        const following = end + firstOpening;
        const { quantities, items, amount, openingItem } = recordedHand(recording, arm, Math.max(0, preceding), following, traceError);
        const fullHand = allowedItems / hands;
        if (fullHand <= 0 || !Number.isSafeInteger(amount) || amount < 0 || amount > fullHand || (amount > 0 && openingItem !== item)) {
            throw traceError("the opening hand has unexpected contents");
        }

        const heldAt = (index: number) => {
            const held = quantities[index];
            if (!Number.isInteger(held) || held < 0 || held > fullHand || (held > 0 && items[index] !== item)) {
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
                if (starts !== hands || dropped !== allowedItems || opening + picked !== dropped + held) {
                    const tally = { inserter, item, started: starts, picked, dropped };
                    throw new TaktOutputHandsError({ ...span, firstCycle: Math.floor(index / period) },
                        `${inserter} started ${starts}/${hands} hands and dropped ${dropped}/${allowedItems} items (carried ${opening} in, ${held} out)`,
                        { arm: tally, allowance: arm, first_excess_tick: index + 1 });
                }
                opening = held;
                starts = 0;
                picked = 0;
                dropped = 0;
            }
        }

        // An increase on a carried hand belongs to its original opening, even on the other side of a bin boundary.
        for (let cycle = firstCycle - (firstOpening > 0 ? 1 : 0); cycle < firstCycle + cycles; cycle++) {
            for (let slot = 0; slot < phases.length; slot++) {
                const from = cycle * period + phases[slot];
                if (from < preceding) continue;
                const to = cycle * period + (phases[slot + 1] ?? period + firstOpening);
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
                if (taken !== fullHand || landed !== fullHand || previous !== 0) {
                    throw traceError(`opening at tick ${from + 1} took ${taken} and dropped ${landed} of ${fullHand} items`);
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
        const expected = span.target[allowance.item];
        if (Math.round(planned) > expected) {
            throw new TaktOutputHandsError(span,
                `the ledger through ${allowance.inserter} (${allowance.item}, ${allowance.hands} hands / ${allowance.items} items) `
                + `requests ${planned} items against a setpoint of ${expected}.`);
        }
    }
    const recorded = cycle > 0 && discovery !== undefined ? discovery : withTickPurpose("planning", () => runBuild(plan.config, {
        ...plan.planning_inputs, ...handRecordingOptions(plan.run.duration.ticks),
    }));
    // Planning can promise only what this reference delivered. Its in-flight stock is recorded
    // separately from the drops, and the clock's own carry is checked on the final replay.
    checkTaktRecordedAllowance({ ...span, recording: recorded, actualOutput: actual_output });
}

/** Check the retained clock after loop windows and exported inserter clocks are settled. */
export function checkTaktReplayHands(plan: UnclockedRun, windows: Map<string, OpenRange[]>,
    inserter_clocks?: ReadonlyMap<string, InserterClock>, options: Parameters<typeof runClockOnBuild>[4] = {}): number {
    const span = plannedSpanOf(plan, "replay", 0);
    const ticks = span.period;
    const replayOptions: Parameters<typeof runClockOnBuild>[4] = {
        ...(usesEqualOutputShares(plan.run.output_cycle_plan) && { equal_output_shares: true }), ...options, ...handRecordingOptions(ticks),
    };
    const purpose = options.main_clock_shift === undefined ? "first_span" : "start_phase";
    const replay = withTickPurpose(purpose, () => runClockOnBuild(plan.config, windows, ticks, plan.logger,
        { ...replayOptions, simulate_window_cycles: 1 }, inserter_clocks));
    const { actual_output_items: actualOutput, repeat_window_cycles: repeatCycles, repeat_output_items: repeatOutput } = replay.stability_check;
    if (typeof repeatCycles === "number" && Number.isInteger(repeatCycles) && repeatCycles > 1
        && repeatOutput !== undefined && seamOptionsOf(plan.config, options).orbit_judging === true) {
        // The one-bin answer is the orbit mean. Reconcile physical drops against the simulator over the whole orbit.
        const orbitReplay = withTickPurpose(purpose, () => runClockOnBuild(plan.config, windows, ticks, plan.logger,
            { ...replayOptions, simulate_window_cycles: repeatCycles }, inserter_clocks));
        const orbitOutput = orbitReplay.stability_check.actual_output_items;
        if (orbitOutput !== repeatOutput) {
            throw new TaktOutputHandsError(span, `replay output ${orbitOutput} differs from repeat output ${repeatOutput}`);
        }
        const target = Object.fromEntries(Object.entries(span.target).map(([item, limit]) => [item, limit * repeatCycles]));
        const { items } = recordedTaktAllowance({ ...span, cycles: repeatCycles, target, recording: orbitReplay, actualOutput: orbitOutput });

        let firstBinDrops = 0;
        for (let cycle = 0; cycle < repeatCycles; cycle++) {
            const bin = recordedTaktAllowance({ ...span, firstCycle: cycle, recording: orbitReplay });
            if (cycle === 0) firstBinDrops = bin.items.reduce((sum, item) => sum + item.dropped, 0);
        }
        for (const item of items) {
            if (item.needsCarryCheck || item.closing > item.opening) {
                throw new TaktOutputHandsError(span, `${item.item} carry is unresolved over the ${repeatCycles}-bin repeat `
                    + `(${item.opening} in, ${item.picked} picked, ${item.dropped} dropped, ${item.closing} out).`);
            }
        }
        return firstBinDrops;
    }
    const first = checkTaktRecordedAllowance({ ...span, recording: replay, actualOutput });
    if (!first.some(item => item.needsCarryCheck || (item.opening > 0 && item.closing > item.opening))) return actualOutput;

    // Observe the same final controls for a further complete bin. The native meter on the
    // extended run gives the combined count. Equal carry here is evidence for this bin only.
    const continued = withTickPurpose(purpose, () => runClockOnBuild(plan.config, windows, ticks, plan.logger,
        { ...replayOptions, simulate_window_cycles: 2 }, inserter_clocks));
    const totalOutput = continued.stability_check.actual_output_items;
    const next = checkTaktRecordedAllowance({ ...span, firstCycle: 1, recording: continued, actualOutput: totalOutput - actualOutput });
    if (next.some((item, index) => item.opening !== first[index].closing)) {
        throw new TaktOutputHandsError(span, "the continued replay disagrees with the first bin's closing carry");
    }
    const drained = next.every(item => item.picked === 0);
    const remaining = drained
        ? checkTaktRecordedAllowance({ ...span, cycles: 2, recording: continued, actualOutput: totalOutput })
        : next;
    for (const item of remaining) {
        if (item.needsCarryCheck || item.closing > item.opening) {
            throw new TaktOutputHandsError(span, `${item.item} carry is unresolved after the next bin `
                + `(${item.opening} in, ${item.picked} picked, ${item.dropped} dropped, ${item.closing} out).`);
        }
    }
    return actualOutput;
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
    const target = Object.values(span.target).reduce((sum, count) => sum + count, 0);
    if (first !== target || second !== target) {
        throw new TaktOutputHandsError(span, `the draft dropped ${first} then ${second} against ${target} items per complete bin`);
    }
    const allowedStarts = span.ledger.reduce((sum, arm) => sum + arm.hands, 0);
    for (const [cycle, actualOutput] of [first, second].entries()) {
        const { arms } = recordedTaktAllowance({ ...span, recording: continued, actualOutput, firstCycle: cycle });
        const starts = arms.reduce((sum, arm) => sum + arm.started, 0);
        if (starts > allowedStarts) {
            throw new TaktOutputHandsError({ ...span, firstCycle: cycle }, `the draft started ${starts} hands against ${allowedStarts} in its transfer ledger`);
        }
    }
    for (const { inserter } of span.roster) {
        const initial = continued.timeline_recording!.entities.find(entity => entity.id === inserter)?.signals;
        const opening = initial?.find(signal => signal.id === "hand")?.values[0];
        const item = initial?.find(signal => signal.id === "hand-item")?.values[0];
        const arm = continued.machine_stock!.inserters.find(arm => arm.inserter_id === inserter)!;
        if ([ticks - 1, 2 * ticks - 1].some(at => arm.held[at] !== opening || (opening !== 0 && arm.held_item![at] !== item))) {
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
    options: GenerateClockOptions, extras: Parameters<typeof checkedClock>[4] = {}) {
    checkTaktDraftWindows(plan, windows, options);
    const own = { ...plan, run: { ...plan.run, stability_check: { ...plan.run.stability_check } } };
    const result = checkedClock(own, clock, windows, options, { ...extras, validate_windows: (final, clocks) => {
        checkTaktDraftReplay(plan, final, clocks);
        for (const shift of startShiftsOf(plan.run.duration.ticks, null, AS_BUILT_START_PHASES)) {
            checkTaktReplayHands(plan, final, clocks, { main_clock_shift: shift });
        }
        extras.validate_windows?.(final, clocks);
    } });
    const check = result.stability_check.as_built;
    if (check?.holds !== true || check.start_phases_checked !== AS_BUILT_START_PHASES || check.export_shortfalls?.length) {
        throw new TaktOutputHandsError(plannedSpanOf(plan, "replay", 0), "the draft did not pass the ordinary output and start checks");
    }
    return result;
}

export function checkedTaktClock(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, extras: Parameters<typeof checkedClock>[4] = {}) {
    if (!taktOutputHandsApply(plan)) return checkedClock(plan, clock, windows, options, extras);
    const own = { ...plan, run: { ...plan.run, stability_check: { ...plan.run.stability_check } } };
    return checkedClock(own, clock, windows, options, { ...extras, validate_windows: (final, clocks) => {
        checkTaktReplayHands(plan, final, clocks);
        extras.validate_windows?.(final, clocks);
    } });
}
