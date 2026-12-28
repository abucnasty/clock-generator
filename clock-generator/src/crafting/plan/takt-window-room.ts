import { ItemMap, sameItem } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import { LaneCapacityError, SharedLaneSupplyError } from "../../config/errors";
import { OpenRange } from "../../data-types";
import { Entity, EntityId, handSizeFor, Inserter, Machine, ReadableEntityRegistry } from "../../entities";
import type { StockRecording } from "../wake-ups/machine-stock";
import { emitMakerLog, noteTaktStep, reasonOfError, type TaktStepAttempt } from "../run-log/maker-log";
import { InventoryTransferHistory } from "../sequence/inventory-transfer-history";
import type { InventoryTransfer } from "../sequence/inventory-transfer";
import { outputArmsOf, targetItemOf } from "../sequence/cycle/target-ends";
import { plannedWithFractionalSwings, usesMachineOutputShares } from "../sequence/cycle/output-cycle";
import { withTickPurpose } from "../run-log/tick-ledger";
import { disturbanceTrialVerdictOf } from "../trial/trial";
import { AS_BUILT_START_PHASES, runClockOnBuild } from "../trial/trial-core";
import { startShiftsOf } from "../trial/trial-start-phases";
import {
    clockOfWindows,
} from "./unclocked-run";
import { type BlueprintGenerationResult, type BuildRun, type GenerateClockOptions, type SimulationStabilityCheck, LCM_STABILITY_TOLERANCE } from "./unclocked-run-types";
import { type UnclockedRun, runBuild, unclockedRun } from "./unclocked-run-build";
import { windowsFromHistory } from "./unclocked-run-helpers";
import { SimulatorExecutionError } from "./run-backend";
import { cycleExportShortfalls, exportsOf, exportsUnmeasuredOf } from "./takt-cycle-exports";
import { checkTaktPlanningHands, checkTaktReplayHands, checkedTaktClock, TaktOutputHandsError } from "./takt-output-hands";

/**
 * A Takt clock made again from the planning run, for a build whose planned windows lose hands as built: an output inserter
 * whose hand is larger than what its machine holds at its output block fills the rest of its hand only after its window,
 * and the machine waits at its block while its inputs drop. The windows are read off the planning run's first steady window
 * cycle (its first window cycle can move more than the target while the machines fill), and each such output inserter's
 * windows get room after them for the rest of its hand: the ticks its machine takes to make it (`handRestOf`).
 *
 * The clock replaces the fallback's only where it is kept (`keptClockCheck`): every arm of the plan stays gated, no output
 * inserter is enabled more than half the window cycle, the planning verdict of the steady cycle holds and the clock holds as built.
 */

/** The planning run is recorded over this many window cycles to find its steady one: cycles 0 to 9, a steady cycle at most 8 */
const DISCOVERY_WINDOW_CYCLES = 10;
/** An output inserter is enabled at most this share of the window cycle */
export const OUTPUT_DUTY_CEILING = 0.5;
/** The prefix of the step's logger line */
export const TAKT_WINDOW_ROOM_LOG = "Takt window room:";

// ---------- the arms of a build ----------

export interface ArmSets {
    /** Every arm the plan clocks: the keys of its windows over the planning history */
    roster: string[];
    /** The roster's output inserters of the target machines */
    outputs: Set<string>;
    window_cycle: number;
}

// ---------- the room for the rest of a hand ----------

export interface HandRest {
    hand: number;
    /** What the machine holds at its output block: the smaller of the item's stack and the block */
    held: number;
    /** The ticks the machine takes to make the rest of the hand, crafts rounded up (planning/controls.rs, ticks_to_produce_stack) */
    ticks: number;
}

/** The rest of an output inserter's hand, where its machine has an item output block that holds less than the hand */
export function handRestOf(registry: ReadableEntityRegistry, inserter_id: string): HandRest | null {
    const inserter = registry.getAll().find(entity => entity.entity_id.id === inserter_id);
    if (inserter === undefined || !Entity.isInserter(inserter)) return null;
    const machine = registry.getAll().find(entity => entity.entity_id.id === (inserter as Inserter).source.entity_id.id);
    if (machine === undefined || !Entity.isMachine(machine)) return null;
    const output = (machine as Machine).output;
    if (output.output_block === null) return null;
    const hand = handSizeFor(inserter as Inserter, output.item_name);
    const held = Math.min(output.output_block.max_stack_size, output.output_block.ingredients_blocked_at);
    if (hand <= held) return null;
    const amount = output.amount_per_craft.toDecimal();
    const ticks_per_craft = (machine as Machine).metadata.recipe.energy_required / (machine as Machine).metadata.crafting_speed * 60;
    return { hand, held, ticks: Math.ceil(Math.ceil((hand - held) / amount) * ticks_per_craft) };
}

/**
 * The output inserters that get the room: the plan's output arms (the target's output inserters it clocks, the keys of its
 * windows over its planning history) whose hand is larger than what their machine holds at its block. An output inserter
 * the plan does not clock, one always enabled, gets no window and so no room.
 */
export function handRestArmsOf(plan: Pick<UnclockedRun, "config" | "run" | "unslacked_windows">): Map<string, HandRest> {
    const registry = plan.run.entity_registry;
    return new Map(Array.from(outputArmsOf(plan.config, registry)).filter(id => plan.unslacked_windows.has(id)).flatMap(id => {
        const rest = handRestOf(registry, id);
        return rest === null ? [] : [[id, rest] as const];
    }));
}

/** Whether the step can apply to a plan: a whole-tick window cycle with whole swings, and an output arm of the plan with room to get */
export function taktWindowRoomApplies(plan: UnclockedRun): boolean {
    const { run } = plan;
    return Number.isInteger(run.duration.ticks) && run.duration.exact_ticks === undefined
        && run.output_cycle_plan.fractional_swings_enabled !== true && handRestArmsOf(plan).size > 0;
}

// ---------- windows over a cycle ----------

const mod = (x: number, n: number) => ((x % n) + n) % n;

/** The merged union of ranges on a cycle of T ticks, a range that wraps past T split at T */
export function cyclicUnion(ranges: readonly { start: number; end: number }[], period: number): { start: number; end: number }[] {
    const on = new Uint8Array(period);
    for (const r of ranges) {
        if (r.end - r.start + 1 >= period) return [{ start: 0, end: period - 1 }];
        for (let t = r.start; t <= r.end; t++) on[mod(t, period)] = 1;
    }
    const out: { start: number; end: number }[] = [];
    for (let t = 0; t < period; t++) {
        if (on[t] === 1 && (t === 0 || on[t - 1] === 0)) out.push({ start: t, end: t });
        if (on[t] === 1) out[out.length - 1].end = t;
    }
    return out;
}

/** The ticks of the cycle a list of ranges covers, a wrapped run counted once */
export function dutyOf(ranges: readonly { start: number; end: number }[], t: number): number {
    return cyclicUnion(ranges, t).reduce((sum, r) => sum + r.end - r.start + 1, 0);
}

/** Gated: a range list that is not empty, with at least one enabled and one disabled tick a window cycle */
export function gatedOn(ranges: readonly { start: number; end: number }[] | undefined, t: number): boolean {
    if (ranges === undefined || ranges.length === 0) return false;
    const duty = dutyOf(ranges, t);
    return duty > 0 && duty < t;
}

/** Each named arm's windows lengthened at the end by its room, on the cycle, merged; the other arms' as they are */
export function withRoomAfter(windows: ReadonlyMap<string, OpenRange[]>, room: ReadonlyMap<string, number>, t: number): Map<string, OpenRange[]> {
    return new Map(Array.from(windows, ([id, ranges]) => {
        const ticks = room.get(id);
        if (ticks === undefined || ranges.length === 0) return [id, ranges];
        const merged = cyclicUnion(ranges.map(r => ({ start: r.start_inclusive, end: r.end_inclusive + ticks })), t);
        return [id, merged.map(r => OpenRange.from(r.start, r.end))];
    }));
}

/** The windows of the transfers that start in window cycle k of a planning history, ticks from the cycle's start */
export function windowsOfCycle(run: Pick<BuildRun, "final_history" | "entity_registry" | "always_enabled_by_config">, period: number, k: number): Map<string, OpenRange[]> {
    const cycle = new Map<EntityId, InventoryTransfer[]>(Array.from(run.final_history.entries(), ([id, transfers]) => [id, transfers
        .filter(t => t.tick_range.start_inclusive >= k * period && t.tick_range.start_inclusive < (k + 1) * period)
        .map(t => ({ ...t, tick_range: OpenRange.from(t.tick_range.start_inclusive - k * period, Math.min(period - 1, t.tick_range.end_inclusive - k * period)) }))]));
    return windowsFromHistory(new InventoryTransferHistory(cycle), run.entity_registry, run.always_enabled_by_config);
}

// ---------- one cycle bin ----------

/** Window cycle k is the stock indices [k·T, (k + 1)·T): what a run of k + 1 window cycles simulates beyond a run of k */
export const cycleOfIndex = (index: number, t: number): number => Math.floor(index / t);

export interface Hand { inserter: string; item: ItemRef; items: number; drop: number }

/** Every completed hand of the inserters named, from what each held after each tick: it ends at the index its drop empties it */
export function handsOfStock(stock: Pick<StockRecording, "inserters">, only: ReadonlySet<string>): Hand[] {
    const hands: Hand[] = [];
    for (const series of stock.inserters) {
        if (!only.has(series.inserter_id)) continue;
        let open: { item: ItemRef; items: number } | null = null;
        let previous = 0;
        series.held.forEach((held, index) => {
            const item = series.held_item[index];
            if (held > 0 && open === null && item !== null) open = { item, items: held };
            if (held > 0 && open !== null) open.items = Math.max(open.items, held);
            if (previous > 0 && held === 0 && open !== null) {
                hands.push({ inserter: series.inserter_id, item: open.item, items: open.items, drop: index });
                open = null;
            }
            previous = held;
        });
    }
    return hands;
}

type Cell = { hands: number; items: number };
export type Cells = Map<string, ItemMap<Cell>>;

/** Hands and items per inserter and item, a map for each window cycle (`cycleOfIndex`) */
export function cellsByCycle(hands: readonly Hand[], t: number): Map<number, Cells> {
    const out = new Map<number, Cells>();
    for (const hand of hands) {
        const cycle = cycleOfIndex(hand.drop, t);
        const cells = out.get(cycle) ?? new Map<string, ItemMap<Cell>>();
        const by_item = cells.get(hand.inserter) ?? new ItemMap<Cell>();
        const cell = by_item.get(hand.item) ?? { hands: 0, items: 0 };
        cell.hands += 1;
        cell.items += hand.items;
        by_item.set(hand.item, cell);
        cells.set(hand.inserter, by_item);
        out.set(cycle, cells);
    }
    return out;
}

/**
 * The items the output inserters dropped in window cycle k, a drop being a fall of the hand from one index to the next (as the
 * long run counts them), in the cycle of the index it falls at. Index 0 has no index before it: the drops of the first recorded
 * tick are given apart (`first_tick_drops`, the run's `output_dropped_at_first_tick`) and count in cycle 0. With `item`, of it alone.
 */
export function outputOfCycle(stock: Pick<StockRecording, "inserters">, outputs: ReadonlySet<string>, period: number, k: number, first_tick_drops = 0, item?: ItemRef): number {
    let items = k === 0 ? first_tick_drops : 0;
    for (const series of stock.inserters) {
        if (!outputs.has(series.inserter_id)) continue;
        for (let t = 1; t < series.held.length; t++) {
            if (series.held[t] < series.held[t - 1] && cycleOfIndex(t, period) === k
                && (item === undefined || sameItem(series.held_item[t - 1], item))) items += series.held[t - 1] - series.held[t];
        }
    }
    return items;
}

const sameCells = (a: Cells | undefined, b: Cells | undefined) => {
    if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
    return [...a ?? []].every(([inserter, items]) => {
        const other = b?.get(inserter);
        return other?.size === items.size && [...items].every(([item, cell]) => {
            const match = other.get(item);
            return match?.hands === cell.hands && match.items === cell.items;
        });
    });
};

/** The first recorded window cycle k ≤ last whose cells and output equal cycle k + 1's; null where there is none */
export function steadyCycleOf(stock: Pick<StockRecording, "inserters">, arms: ArmSets, last = DISCOVERY_WINDOW_CYCLES - 2): number | null {
    const cells = cellsByCycle(handsOfStock(stock, new Set(arms.roster)), arms.window_cycle);
    for (let k = 0; k <= last; k++) {
        if (sameCells(cells.get(k), cells.get(k + 1))
            && outputOfCycle(stock, arms.outputs, arms.window_cycle, k) === outputOfCycle(stock, arms.outputs, arms.window_cycle, k + 1)) return k;
    }
    return null;
}

/** Whether two recordings have equal cells and output in each of the cycles 0 to `through` */
export function sameCyclesThrough(a: StockRecording, b: StockRecording, arms: ArmSets, through: number): boolean {
    const only = new Set(arms.roster), T = arms.window_cycle;
    const ca = cellsByCycle(handsOfStock(a, only), T), cb = cellsByCycle(handsOfStock(b, only), T);
    for (let k = 0; k <= through; k++) {
        if (!sameCells(ca.get(k), cb.get(k)) || outputOfCycle(a, arms.outputs, T, k) !== outputOfCycle(b, arms.outputs, T, k)) return false;
    }
    return true;
}

// ---------- the planning verdict of cycle k ----------

export interface CycleVerdict {
    check: SimulationStabilityCheck;
    /** Why no verdict could be made for the cycle; the step then makes no clock */
    refused?: string;
    /** The refusal as the step's log code */
    code?: "exports_with_always_enabled" | "cycle_verdict_refused";
}

/**
 * The planning verdict of window cycle k of a plan, one measure for each part of the core's verdict: the output of the cycle
 * within the tolerance, no export short over the cycle, no full output chest where a run of k + 1 window cycles ends, and no
 * repeat on any run. Measured the same way at every k: at k = 0 it equals the plan's own verdict of its first window cycle.
 * A new object each call, so a clock checked on it writes nothing into the plan's.
 */
export function cycleVerdictOf(plan: UnclockedRun, discovery: BuildRun, arms: ArmSets, k: number,
    matchesPrefix: (run: BuildRun, cycle: number) => boolean = () => true): CycleVerdict {
    const own = plan.run.stability_check;
    const expected = own.expected_output_items;
    const refused = (why: string, code: CycleVerdict["code"] = "cycle_verdict_refused"): CycleVerdict => ({ check: { ...own, holds: false }, refused: why, code });
    // before any run: no window cycle's exports can be measured on such a build, the first one's neither
    const exported = exportsOf(plan, arms);
    const unmeasured = exportsUnmeasuredOf(plan, exported);
    if (unmeasured !== undefined) return refused(unmeasured, "exports_with_always_enabled");
    if (discovery.stability_check.repeat_window_cycles !== undefined) return refused("the planning recording has a repeat");
    const stock = discovery.machine_stock!;
    const actual = outputOfCycle(stock, arms.outputs, arms.window_cycle, k, discovery.output_dropped_at_first_tick ?? 0, madeItemOf(plan));
    // the chests are read where a run of exactly k + 1 window cycles ends; its raw records give the exports their amounts
    const through = withTickPurpose("planning", () => runBuild(plan.config, {
        ...plan.planning_inputs, logger: silent, simulate_window_cycles: k + 1, machine_stock: true, stock_detail: "hand-items", without_transitions: true, without_output_lines: true,
        ...(exported.length > 0 && k > 0 && { raw_transfers: true as const }),
    }));
    if (through.stability_check.repeat_window_cycles !== undefined) return refused(`the run of ${k + 1} periods has a repeat`);
    if (!sameCyclesThrough(through.machine_stock!, stock, arms, k) || !matchesPrefix(through, k)) {
        return refused(`the run of ${k + 1} periods differs from the recording before period ${k} ends`);
    }
    const shortfalls_of_exports = cycleExportShortfalls(plan, exported, k, through, before => before.stability_check.repeat_window_cycles === undefined
        && sameCyclesThrough(before.machine_stock!, stock, arms, k - 1) && matchesPrefix(before, k - 1));
    if (shortfalls_of_exports.refused !== undefined) return refused(shortfalls_of_exports.refused);
    const full = through.stability_check.full_output_chests ?? [];
    const { full_output_chests: _full, export_shortfalls: _short, repeat_window_cycles: _repeat, repeat_output_items: _items, as_built: _built, ...rest } = own;
    const holds = Math.abs(actual - expected) <= LCM_STABILITY_TOLERANCE && shortfalls_of_exports.shortfalls.length === 0 && full.length === 0;
    return { check: { ...rest, holds, actual_output_items: actual,
        ...(full.length > 0 && { full_output_chests: full }), ...(shortfalls_of_exports.shortfalls.length > 0 && { export_shortfalls: shortfalls_of_exports.shortfalls }) } };
}

const silent = { log: () => { }, warn: () => { }, error: () => { }, debug: () => { } };

// ---------- Keep ----------

export type KeepRefusal = "empty_windows" | "no_windows" | "always_enabled" | "over_ceiling";

/**
 * Whether a made clock keeps every arm of its plan gated and its output inserters within the ceiling, read on the windows it
 * exported (`clock_windows`: a loop's windows may have replaced those it was made with). An arm with no list or an empty one
 * is always enabled as built (trial.ts, buildAsBuiltConfig). Null where it does.
 */
export function keptClockRefusal(clock_windows: BlueprintGenerationResult["clock_windows"], roster: readonly string[], outputs: ReadonlySet<string>,
    t: number): { refusal: KeepRefusal; inserter: string } | null {
    for (const id of roster) {
        const ranges = clock_windows[id];
        if (ranges === undefined) return { refusal: "no_windows", inserter: id };
        if (ranges.length === 0) return { refusal: "empty_windows", inserter: id };
        if (!gatedOn(ranges, t)) return { refusal: "always_enabled", inserter: id };
    }
    for (const id of outputs) {
        const ranges = clock_windows[id];
        if (ranges !== undefined && dutyOf(ranges, t) > OUTPUT_DUTY_CEILING * t) return { refusal: "over_ceiling", inserter: id };
    }
    return null;
}

// ---------- the step ----------

export interface TaktStepOutcome {
    /** The clock the step kept; null where it made none or did not keep it */
    kept: BlueprintGenerationResult | null;
    /** Why, as a sentence for the logger line */
    reason: string;
    /** What came of it, as the log's code, with the inserter a Keep refusal names */
    code: TaktStepCode;
    inserter?: string;
    steady_cycle: number | null;
}

/** The step's outcomes, as its log event gives them */
export type TaktStepCode = "kept" | "not_applicable" | "no_planning_inputs" | "other_arms" | "other_windows" | "other_output" | "no_steady_cycle"
    | "exports_with_always_enabled" | "cycle_verdict_refused" | "cycle_verdict_fails" | KeepRefusal | "not_held_as_built" | "final_history_refused"
    | "equal_plan_refused" | "recovery_failed" | "takt_output_hands" | "takt_output_trace";

/**
 * The step: the plan recorded over its first window cycles, its steady cycle found, that cycle's windows with the room a clock
 * gets and the room for the rest of each late hand, checked as built on a plan of its own whose verdict is the cycle's. The
 * fallback's result is left as it was made.
 */
export function taktWindowRoomClock(plan: UnclockedRun, options: GenerateClockOptions, attempt: TaktStepAttempt): TaktStepOutcome {
    return reportOutcome(plan, attempt, madeOrRefused(plan, options));
}

/** Retry the same Takt maker once the weighted clock has failed its checks. */
export function equalShareTaktClock(weighted: UnclockedRun, options: GenerateClockOptions, attempt: TaktStepAttempt): BlueprintGenerationResult | null {
    const cycle = weighted.run.output_cycle_plan;
    if (!usesMachineOutputShares(cycle) || plannedWithFractionalSwings(cycle) || !taktWindowRoomApplies(weighted)) return null;
    let equal: UnclockedRun;
    try {
        equal = unclockedRun(weighted.config, { ...options, equal_output_shares: true });
    } catch (error) {
        if (reasonOfError(error).code !== "output_share_limit" && !(error instanceof LaneCapacityError || error instanceof SharedLaneSupplyError)) throw error;
        reportOutcome(weighted, attempt, { kept: null, code: "equal_plan_refused", reason: (error as Error).message, steady_cycle: null }, true);
        return null;
    }
    const outcome = madeOrRefused(equal, options);
    if (outcome.kept !== null) {
        const recovery = disturbanceTrialVerdictOf(equal.config, outcome.kept, equal.logger, options.onProgressDetail);
        if (recovery.disturbance_trial?.survives !== true) {
            return reportOutcome(equal, attempt, { ...outcome, kept: null, code: "recovery_failed",
                reason: recovery.disturbance_trial_not_tried ?? "the clock did not recover" }, true).kept;
        }
    }
    return reportOutcome(equal, attempt, outcome, true).kept;
}

function reportOutcome(plan: UnclockedRun, attempt: TaktStepAttempt, outcome: TaktStepOutcome, equal = false): TaktStepOutcome {
    const count = plan.config.overrides?.terminal_swing_count ?? null;
    const kept = outcome.kept !== null;
    const transform = "hand_rest" as const;
    const allocation = equal ? { output_shares: "equal" as const } : {};
    emitMakerLog(() => ({ event: "takt_step", attempt, count, steady_cycle: outcome.steady_cycle, transform, kept,
        ...allocation, outcome: outcome.code,
        ...((equal || outcome.code === "takt_output_hands" || outcome.code === "takt_output_trace") && { reason: outcome.reason }),
        ...(outcome.inserter !== undefined && { inserter: outcome.inserter }) }));
    plan.logger.log(`${TAKT_WINDOW_ROOM_LOG} ${attempt.call}${attempt.swings === undefined ? "" : ` ${attempt.swings} swings`}, count ${count ?? "none"}, `
        + `steady period ${outcome.steady_cycle ?? "none"}, transform ${transform}, ${equal ? "equal shares, " : ""}${kept ? "kept" : "not kept"}: ${outcome.reason}`);
    if (outcome.kept !== null && outcome.steady_cycle !== null) {
        noteTaktStep(outcome.kept.clock_windows, { attempt, count, steady_cycle: outcome.steady_cycle, transform, ...allocation });
    }
    return outcome;
}

/** The planning run made again with the plan's own inputs over the first window cycles (0 to 9), each tick's stock recorded */
export function discoveryRunOf(plan: UnclockedRun): BuildRun {
    return withTickPurpose("planning", () => runBuild(plan.config, {
        ...plan.planning_inputs, logger: silent, simulate_window_cycles: DISCOVERY_WINDOW_CYCLES, machine_stock: true, stock_detail: "hand-items", without_transitions: true, without_output_lines: true,
    }));
}

/** The target where it counts as made: of what an output inserter carries, this item alone is output */
function madeItemOf(plan: UnclockedRun): ItemRef | undefined {
    const { item, counts } = targetItemOf(plan.config.setpoint);
    return counts === "destroyed" ? undefined : item;
}

/** The arms of a plan read off its recording: the roster is the keys of the recording's windows, the outputs those of the target */
export function armSetsOf(plan: UnclockedRun, discovery: BuildRun): ArmSets {
    const roster = Array.from(windowsFromHistory(discovery.final_history, discovery.entity_registry, discovery.always_enabled_by_config).keys()).sort();
    return { roster, outputs: new Set(Array.from(outputArmsOf(plan.config, discovery.entity_registry)).filter(id => roster.includes(id))),
        window_cycle: plan.run.duration.ticks };
}

/** The ordinary Takt retry uses the same transfer plan and an independently replayed planning prefix. */
function samePlanningLedger(a: BuildRun, b: BuildRun): boolean {
    return a.duration.ticks === b.duration.ticks && a.duration.exact_ticks === b.duration.exact_ticks
        && a.recipe_lcm === b.recipe_lcm && a.used_terminal_swing_count === b.used_terminal_swing_count
        && a.stability_check.expected_output_items === b.stability_check.expected_output_items
        && a.output_inserter_ids.size === b.output_inserter_ids.size
        && [...a.output_inserter_ids].every(id => b.output_inserter_ids.has(id))
        && JSON.stringify(a.serializable_transfer_plan) === JSON.stringify(b.serializable_transfer_plan);
}

function matchesPlanningPrefix(discovery: BuildRun, run: BuildRun, arms: ArmSets, k: number): boolean {
    const end = (k + 1) * arms.window_cycle;
    const stock = run.machine_stock!;
    return samePlanningLedger(discovery, run) && stock.ticks === end
        && discovery.output_dropped_at_first_tick === run.output_dropped_at_first_tick
        && arms.roster.every(id => {
            const expected = discovery.machine_stock!.inserters.find(arm => arm.inserter_id === id);
            const actual = stock.inserters.find(arm => arm.inserter_id === id);
            return expected !== undefined && actual !== undefined && actual.held.length === end
                && actual.held.every((held, index) => held === expected.held[index] && sameItem(actual.held_item[index], expected.held_item[index]));
        });
}

/**
 * After a first-span hand refusal despite a holding verdict, try just the first settled cycle. The long run's first
 * window extraction can differ at its boundary, so check the plan's ledger and the settled cycle's measured prefix.
 */
export function settledTaktClock(plan: UnclockedRun, options: GenerateClockOptions): BlueprintGenerationResult | null {
    if (!plan.run.stability_check.holds || plan.planning_inputs === undefined || taktWindowRoomApplies(plan)) return null;
    try {
        return clockOfSettledReference(plan, options);
    } catch (error) {
        if (!(error instanceof SimulatorExecutionError) || !error.message.startsWith("final_history refused: ")) throw error;
        plan.logger.log(`Takt output hands: the settled reference was refused: ${error.message}`);
        return null;
    }
}

function clockOfSettledReference(plan: UnclockedRun, options: GenerateClockOptions): BlueprintGenerationResult | null {
    const discovery = discoveryRunOf(plan);
    const arms = armSetsOf(plan, discovery);
    const T = arms.window_cycle;
    if (!samePlanningLedger(plan.run, discovery) || arms.outputs.size !== plan.run.output_inserter_ids.size
        || arms.roster.length !== plan.unslacked_windows.size || !arms.roster.every(id => plan.unslacked_windows.has(id))) return null;
    const stock = discovery.machine_stock!;
    if (outputOfCycle(stock, arms.outputs, T, 0, discovery.output_dropped_at_first_tick ?? 0, madeItemOf(plan)) !== plan.run.stability_check.actual_output_items) return null;
    const k = steadyCycleOf(stock, arms);
    if (k === null || k === 0) return null;
    // A hand crossing a boundary is charged to its pickup bin. The reference and its successor must carry the same hands.
    for (const arm of stock.inserters.filter(series => arms.outputs.has(series.inserter_id))) {
        const before = k * T - 1;
        if (![before + T, before + 2 * T].every(end => arm.held[end] === arm.held[before] && sameItem(arm.held_item[end], arm.held_item[before]))) return null;
    }
    const verdict = cycleVerdictOf(plan, discovery, arms, k, (run, cycle) => matchesPlanningPrefix(discovery, run, arms, cycle));
    if (!verdict.check.holds || verdict.refused !== undefined) return null;
    checkTaktPlanningHands(plan, k, discovery, verdict.check.actual_output_items);
    checkTaktPlanningHands(plan, k + 1, discovery, verdict.check.actual_output_items);
    const reference = { ...plan, run: { ...plan.run, stability_check: verdict.check } };
    const clock = clockOfWindows(reference, windowsOfCycle(discovery, T, k), options);
    const windows = withinOutputDuty(reference, clock.windows, arms);
    if (windows === null) return null;
    const result = checkedTaktClock(reference, { ...clock, windows, as_built_run: null }, windows, options, {
        validateWindows: (final, clocks) => {
            for (const shift of startShiftsOf(T, null, AS_BUILT_START_PHASES)) {
                checkTaktReplayHands(reference, final, clocks, { main_clock_shift: shift });
            }
        },
    });
    if (!result.stability_check.holds || result.stability_check.as_built?.holds !== true
        || keptClockRefusal(result.clock_windows, arms.roster, arms.outputs, T) !== null) return null;
    const recovery = disturbanceTrialVerdictOf(reference.config, result, reference.logger, options.onProgressDetail);
    if (recovery.disturbance_trial?.survives !== true) return null;
    plan.logger.log(`Takt output hands: kept the settled planning reference at period ${k} (${T} ticks)`);
    return result;
}

/** Remove at most one interior tick per output range, in the middle of its first in-flight drop. */
function withinOutputDuty(plan: UnclockedRun, windows: Map<string, OpenRange[]>, arms: ArmSets): Map<string, OpenRange[]> | null {
    const T = arms.window_cycle;
    if (!arms.roster.every(id => gatedOn(windows.get(id)?.map(r => ({ start: r.start_inclusive, end: r.end_inclusive })), T))) return null;
    const excess = new Map(Array.from(arms.outputs, id => {
        const ranges = windows.get(id)!.map(r => ({ start: r.start_inclusive, end: r.end_inclusive }));
        return [id, dutyOf(ranges, T) - Math.floor(T * OUTPUT_DUTY_CEILING)] as const;
    }).filter(([, ticks]) => ticks > 0));
    if (excess.size === 0) return windows;
    const run = withTickPurpose("first_span", () => runClockOnBuild(plan.config, windows, T, silent,
        { machine_stock: true, factorio_states: false }, plan.run.inserter_clocks));
    if (run.clock_tick_at_start === undefined) return null;
    const clock_start = run.clock_tick_at_start;
    const trimmed = new Map(windows);
    for (const [id, need] of excess) {
        const hand = run.machine_stock!.inserters.find(arm => arm.inserter_id === id);
        if (hand === undefined) return null;
        const dropping = (counter: number) => {
            // The stock index is the state after its tick. Keep a full tick of DROP on either side of the cut.
            const index = mod(counter + CIRCUIT_LATENCY_TICKS - clock_start - 1, T);
            return hand.status[index - 1] === "DROP" && hand.status[index] === "DROP" && hand.status[index + 1] === "DROP"
                && hand.held[index] > 0;
        };
        const ranges = cyclicUnion(windows.get(id)!.map(r => ({ start: r.start_inclusive, end: r.end_inclusive })), T);
        const kept: OpenRange[] = [];
        let removed = 0;
        for (const { start, end } of ranges) {
            let first = start + 1;
            while (first < end && removed < need && !dropping(first)) first++;
            if (first >= end || removed === need) {
                kept.push(OpenRange.from(start, end));
                continue;
            }
            let last = first;
            while (last + 1 < end && dropping(last + 1)) last++;
            const cut = Math.floor((first + last) / 2);
            kept.push(OpenRange.from(start, cut - 1), OpenRange.from(cut + 1, end));
            removed++;
        }
        if (removed !== need) return null;
        trimmed.set(id, kept);
    }
    return trimmed;
}

/** The recording of a plan and its arms, where its first window cycle is the plan's own run; else why not */
export function discoveryOf(plan: UnclockedRun): { discovery: BuildRun; arms: ArmSets; refused?: undefined } | { refused: string; code: TaktStepCode } {
    if (plan.planning_inputs === undefined) return { refused: "the planning run's options are not known", code: "no_planning_inputs" };
    const T = plan.run.duration.ticks;
    const discovery = discoveryRunOf(plan);
    const arms = armSetsOf(plan, discovery);
    if (JSON.stringify(arms.roster) !== JSON.stringify(Array.from(plan.unslacked_windows.keys()).sort())) return { refused: "the recording clocks other arms than the plan", code: "other_arms" };
    // the recording's first cycle is the plan's own run
    const cycle_0 = windowsOfCycle(discovery, T, 0);
    const same = (a: ReadonlyMap<string, OpenRange[]>, b: ReadonlyMap<string, OpenRange[]>) =>
        a.size === b.size && Array.from(a).every(([id, ranges]) => JSON.stringify((b.get(id) ?? []).map(r => [r.start_inclusive, r.end_inclusive]))
            === JSON.stringify(ranges.map(r => [r.start_inclusive, r.end_inclusive])));
    if (!same(cycle_0, plan.unslacked_windows)) return { refused: "the recording's first period has other windows than the plan", code: "other_windows" };
    if (outputOfCycle(discovery.machine_stock!, arms.outputs, T, 0, discovery.output_dropped_at_first_tick ?? 0, madeItemOf(plan)) !== plan.run.stability_check.actual_output_items) {
        return { refused: "the recording's first period moves another output than the plan", code: "other_output" };
    }
    return { discovery, arms };
}

/**
 * The step's outcome, where the core refuses a final history of one of its runs too: no clock, and the reason, so that the
 * fallback stays. The plan's own run asked for the same history and was given it, so the refusal is the step's runs' alone.
 */
function madeOrRefused(plan: UnclockedRun, options: GenerateClockOptions): TaktStepOutcome {
    try {
        return made(plan, options);
    } catch (error) {
        if (!(error instanceof SimulatorExecutionError) || !error.message.startsWith("final_history refused: ")) throw error;
        return { kept: null, reason: `the core refused a final history of the step's runs: ${error.message}`, code: "final_history_refused", steady_cycle: null };
    }
}

function made(plan: UnclockedRun, options: GenerateClockOptions): TaktStepOutcome {
    const none = (code: TaktStepCode, reason: string, steady_cycle: number | null = null, inserter?: string): TaktStepOutcome =>
        ({ kept: null, reason, code, steady_cycle, ...(inserter !== undefined && { inserter }) });
    if (!taktWindowRoomApplies(plan)) return none("not_applicable",
        "the plan clocks no target output inserter whose hand exceeds what its machine holds at the output block, "
        + "or the plan uses a non-whole-tick period, an exact period, or fractional swings");
    const found = discoveryOf(plan);
    if (found.refused !== undefined) return none(found.code, found.refused);
    const { discovery, arms } = found;
    const T = arms.window_cycle;
    const k = steadyCycleOf(discovery.machine_stock!, arms);
    if (k === null) return none("no_steady_cycle", "no steady period in the recording");
    const verdict = cycleVerdictOf(plan, discovery, arms, k);
    if (verdict.refused !== undefined) return none(verdict.code ?? "cycle_verdict_refused", verdict.refused, k);
    if (!verdict.check.holds) return none("cycle_verdict_fails", `the planning verdict of period ${k} does not hold`, k);
    // the plan the clock is checked on: a verdict object of its own, the steady cycle's, which the check writes its as-built verdict into
    const own: UnclockedRun = { ...plan, run: { ...plan.run, stability_check: { ...verdict.check } } as BuildRun };
    let result: BlueprintGenerationResult;
    try {
        checkTaktPlanningHands(own, k, discovery);
        const room = clockOfWindows(own, k === 0 ? plan.unslacked_windows : windowsOfCycle(discovery, T, k), options);
        const rest = new Map(Array.from(handRestArmsOf(plan)).filter(([id]) => arms.outputs.has(id)).map(([id, r]) => [id, r.ticks]));
        const windows = withRoomAfter(room.windows, rest, T);
        result = checkedTaktClock(own, { ...room, windows, as_built_run: null }, windows, options);
    } catch (error) {
        if (!(error instanceof TaktOutputHandsError)) throw error;
        return none(error.reason.code === "takt_output_hands" ? "takt_output_hands" : "takt_output_trace", error.message, k,
            typeof error.reason.inserter === "string" ? error.reason.inserter : undefined);
    }
    const refusal = keptClockRefusal(result.clock_windows, arms.roster, arms.outputs, T);
    if (refusal !== null) return none(refusal.refusal, `${refusal.inserter} ${refusal.refusal.replace(/_/g, " ")}`, k, refusal.inserter);
    if (result.stability_check.as_built?.holds !== true) return none("not_held_as_built", "the clock does not hold as built", k);
    return { kept: result, reason: "holds as built", code: "kept", steady_cycle: k };
}
