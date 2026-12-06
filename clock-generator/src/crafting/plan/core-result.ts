import { timetableRecordsOf } from "../timetable";
/**
 * The run backend's result builder (plan/run-backend.ts): a run's `BuildRun` made from the core's answer, for core mode, and the
 * deep compare of the second shadow, which lays the built result beside TypeScript's own. It holds no simulator logic: every
 * member is the core's data, or derived from the config and the options alone (the labels of the entities, the machines'
 * facts, the durations). Nothing of Node's.
 *
 * What the core does not give and no caller of a run it answers reads is a trap: a read of it is counted and throws
 * (`CoreModeLiveReadError`), so a caller that reads one shows at once instead of reading a wrong value.
 */
import type { Config } from "../../config";
import type { BuildRun, RunOptions, TrialRun } from "./unclocked-run";
import { decodeCorpus } from "./run-corpus";
import { Duration, OpenRange } from "../../data-types";
import { fractionOf, ratioOf } from "../../entities/traits/ratio";
import { Entity, EntityId, EntityType, type EntityRegistry, type Inserter, type Machine } from "../../entities";
import { createEntityRegistryFromConfig, orderInsertersDownstreamFirst } from "../sequence/config-registry";
import Fraction from "../../data-types/fraction";
import { TargetProductionRate } from "../target-production-rate";
import { EntityTransferCountMap, type EntityTransferCount } from "../sequence/cycle/swing-counts";
import { FractionalSwingsRefusedError, type SwingDistributionMap } from "../sequence/cycle/swing-distribution";
import { fraction } from "../../data-types/fraction";
import { reasonOf } from "../maker-log";
import { markPlannedWithFractionalSwings, OutputCyclePlan, setPlannedTerminalSwingCount } from "../sequence/cycle/output-cycle";
import { composedPeriod } from "../../config/setpoint-rate";
import { describedEntity, type StateTransitionEntityType } from "../sequence/state-transition-history";
import type { CompactEntityStateTransitions, CompactStateTransitionHistory } from "../sequence/compact-history";
import { InventoryTransferHistory } from "../sequence/inventory-transfer-history";
import type { InventoryTransfer } from "../sequence/inventory-transfer";
import type { LossOutcome } from "../disturbance-trial";
import type { InserterClock } from "../sequence/unplanned-inserter-clock";
import { reasonId, reasonText } from "../../state/reason-table";
import { beginShadow, beginTickLoop, tickLedgerOn, type TickLoop } from "../tick-ledger";
import { reportFill, type FillReport } from "../runner/steps/backpressure-fill-step";
import { freeSpanOf, type OutputBeltRun, type OutputHand } from "../output-belt-run";
import { timelineOf } from "./core-timeline";
import { ClockWindowCycleLimitError } from "./clock-window-cycle-limit";

/** What the builder takes from unclocked-run.ts, given by its caller (no import back into that module) */
export interface RunDerivations {
    trialRunOf(run: BuildRun): TrialRun;
    alwaysEnabledByConfig(config: Config): Set<string>;
    /** unclocked-run.ts `setFractionalStart`: the mark `fractionalStartOf` reads of a plan rebuilt from a planning run's answer */
    setFractionalStart(output_cycle_plan: OutputCyclePlan, start: Fraction): void;
}

/**
 * The members of `BuildRun` the core does not give: live objects of the TypeScript run (its context, the plan's objects) and
 * two sets the core does not keep. No caller of a run kind the core answers reads them; the second shadow
 * compares what callers read off the context through `trialRunOf` instead.
 */
export const SKIPPED_MEMBERS = ["simulation_context", "target_production_rate", "output_machine_state_machines", "output_inserters",
    "all_output_inserters", "output_inserter_ids", "output_cycle_plan", "swing_counts", "crafting_shares", "late_output_hands"] as const;

/**
 * Whether the core is asked for runs under a rate-pair setpoint or the run option `exact_window_cycle` (the
 * installer's CORE_ADAPTER_EXACT); off, such runs go to TypeScript by name
 */
let exact_runs = false;

/** Sets whether the core is asked for exact runs (`exact_runs`); returns what it was */
export function setExactRuns(next: boolean): boolean {
    const was = exact_runs;
    exact_runs = next;
    return was;
}

/**
 * Why a run under a rate-pair setpoint or `exact_window_cycle` goes to TypeScript before the core is asked: every such run
 * where `exact_runs` is off; where it is on, a run whose result needs the composed window cycle (a pair, no
 * `exact_window_cycle` and no `window_cycle_ticks`: its `duration.exact_ticks` is the plan's, which the adapter does not make).
 * `needs_duration`: whether the caller builds the run's `duration` (the seam's runs; not the hooks' loss outcome or recorders).
 */
export function exactFallbackOf(config: Config, options: RunOptions, needs_duration = true): string | undefined {
    const rate = (config as { setpoint?: { items_per_second?: unknown } }).setpoint?.items_per_second;
    const pair = rate !== null && typeof rate === "object";
    if (!pair && options.exact_window_cycle === undefined) return undefined;
    if (!exact_runs) return "a rate pair or exact_window_cycle (CORE_ADAPTER_EXACT off)";
    if (needs_duration && pair && options.exact_window_cycle === undefined && options.window_cycle_ticks === undefined) {
        return "a rate pair with no exact_window_cycle and no window_cycle_ticks (the composed window cycle: not made by the adapter)";
    }
    return undefined;
}

/**
 * Whether a planning run (a run with no cold start, `unclockedRun`'s) is asked of the core and its plan rebuilt from the
 * answer (`planningRunOf`; the installer's CORE_ADAPTER_PLANNING)
 */
let planning_runs = false;
const PLANNING_OFF = "planning run (no cold start: the plan's live objects are read)";
/** The reason a planning run goes to TypeScript where `planning_runs` is off */
let planning_off = PLANNING_OFF;

/**
 * Sets whether planning runs are asked of the core (`planning_runs`), and where off the reason they go to TypeScript by (a
 * job left out by name: the installer's CORE_ADAPTER_PLANNING_SKIP); returns whether they were
 */
export function setPlanningRuns(next: boolean, off_reason: string = PLANNING_OFF): boolean {
    const was = planning_runs;
    planning_runs = next;
    planning_off = off_reason;
    return was;
}

/**
 * The options `unclockedRun` makes its planning runs with (unclocked-run.ts `unclockedRun`, `withLateOutputHandsFilled`): the
 * contract's runs; and those of a planning run from a start of its own (the output belt put into the planned build, the output
 * kept, a window cycle and its warm-up stated: run.rs, from #946; `pitchPickupsTransferWindows`' runs); and
 * `recordSimulationTimeline`'s mode "plan" (record-timeline.ts 57): its window cycle the timeline's, the plan's controls as before;
 * and `simulateClockOnly`'s run from a start a recording of the game names (`start_stock`, `start_hands`, `start_containers`:
 * run.rs `set_up_the_named_start`), its stock recorded over the window cycles asked
 */
const PLANNING_OPTIONS = new Set(["cold_start", "logger", "debug", "debug_steps", "factorio_states", "fractional_swings", "pickup_start", "fill_late_output_hands",
    "output_belt", "keep_output_buffers", "window_cycle_ticks", "warmup_window_cycles", "timeline_recording",
    "start_stock", "start_hands", "start_containers", "simulate_window_cycles", "machine_stock"]);
/** Options that give a run a window cycle of its own, which the contract leaves out (a stated `window_cycle_ticks` or a timeline's it takes) */
const OWN_WINDOW_CYCLE = new Set(["exact_window_cycle"]);

/** Why a run with no cold start goes to TypeScript, by name; undefined where it is a planning run of the contract */
function planningFallbackOf(options: RunOptions): string | undefined {
    if (!planning_runs) return planning_off;
    for (const [key, value] of Object.entries(options)) {
        if (value === undefined) continue;
        if (OWN_WINDOW_CYCLE.has(key)) return "planning run with a window cycle of its own (outside the planning contract)";
        if (!PLANNING_OPTIONS.has(key)) return `planning run with the option ${key} (outside the planning contract)`;
    }
    return undefined;
}

/**
 * Why a run goes to TypeScript before the core is asked, from its options (and, where given, its config: `exactFallbackOf`);
 * undefined where the core can answer it
 */
export function fallbackReasonOf(options: RunOptions, config?: Config): string | undefined {
    if (options.cold_start !== true) {
        const planning = planningFallbackOf(options);
        if (planning !== undefined) return planning;
        // a planning run under a rate pair makes its composed window cycle from the plan (`planningRunOf`), as `runWindowCyclesOf` does
        return config === undefined ? undefined : unprovenFallbackOf(config, { options }) ?? exactFallbackOf(config, options, false);
    }
    // the reader's own stops (#906, the ladder of the copies on shared lanes): a function the run calls at its ends; the core has none
    if (options.go_on_at !== undefined) return "go_on_at (the reader's stops: a function of the run)";
    if (options.on_context !== undefined) return "reader (on_context: a live context)";
    // `pickup_start` and `fill_late_output_hands` are passed as given: both are asked by planning runs only, which the first
    // rule decides
    return config === undefined ? undefined : unprovenFallbackOf(config, { options }) ?? exactFallbackOf(config, options);
}

/** The belt members the core refuses when it reads a config, as a config states them */
interface StatedBelt {
    id?: unknown;
    strategy?: unknown;
    lanes?: readonly { consumption_per_second?: unknown; supply_rate?: unknown; sharing?: unknown; supply_tiles?: unknown }[];
}

/**
 * What of the core's later parts (a belt strategy, a lane's sharing, the output belt on runs of one copy)
 * is asked, each behind the installer's flag; all off, the rule is the one before the merge (every strategy, consumption and
 * sharing to TypeScript; every output belt to TypeScript, as the core refused the member)
 */
export interface MergedParts {
    /** CORE_ADAPTER_EXPORT: a belt strategy "normal" or "export" and a lane's numeric `consumption_per_second` */
    exports: boolean;
    /** CORE_ADAPTER_SHARING: a lane's sharing "shared" or "per_copy" */
    sharing: boolean;
    /** CORE_ADAPTER_OUTPUT_BELT: a config's output belt on a run of one copy, of the proven parts only */
    output_belt: boolean;
    /**
     * The parts after those, each by its own flag, so that a part with a difference is turned off by name.
     * CORE_ADAPTER_SUPPLY_TILES: a lane's `supply_tiles` (proven on every run kind)
     */
    supply_tiles?: boolean;
    /** CORE_ADAPTER_COPIES_BELT: the output belt on a run of the copies (the loss hook; the ladder with the member's belt hands) */
    copies_belt?: boolean;
    /**
     * CORE_ADAPTER_BELT_LOSS: a loss trial with the output belt installed on a run of one copy: a plain belt, or with
     * CORE_ADAPTER_ONE_COPY_SHAPES the shapes it lets through
     */
    belt_loss?: boolean;
    /** CORE_ADAPTER_COPIES_SHAPES: stretch groups, side belts, splitters and side loads on a run of the copies */
    copies_shapes?: boolean;
    /**
     * CORE_ADAPTER_STATED_SHAPES: those shapes stated by a run of one copy that does not install the belt (no `output_belt`
     * option: the belt takes no part in the run). Installed on a run of one copy they always go to TypeScript (unproven
     * there)
     */
    stated_shapes?: boolean;
    /**
     * CORE_ADAPTER_ONE_COPY_SHAPES: on a run of one copy, installed or stated, side belts (one or several), stretch groups,
     * side loads and a splitter of input priority right and output priority right or left. No sample config states the
     * right/left pair, so a blast does not reach it. A splitter of any other pair of priorities (or of none stated) still goes
     * to TypeScript by name.
     */
    one_copy_shapes?: boolean;
    /** CORE_ADAPTER_SILO: a rocket silo taken as a chest (its type and its `recipe_quality`); what the core does not run it refuses by name */
    silo?: boolean;
    /**
     * CORE_ADAPTER_COLD_AUTO: an inserter with no mode (or AUTO) in a run that is no planning run: the core gives it the
     * planner's control where TypeScript's `EnableControlFactory.createForEntityId` does (a fuel-only inserter, an inserter with
     * an unplanned clock) and refuses any other by name
     */
    cold_auto?: boolean;
    /**
     * CORE_ADAPTER_MIRRORED_ERRORS: where the core refuses a planning run's swings for the insertion limits, or a made target's
     * window cycle at the simulation budget, the error TypeScript's run throws there (`mirroredErrorOf`,
     * `mirroredBudgetErrorOf`) is thrown without running TypeScript
     */
    mirrored_errors?: boolean;
}

let merged_parts: MergedParts = { exports: false, sharing: false, output_belt: false };

/** Sets what of the merged engine is asked (`merged_parts`); returns what it was */
export function setMergedParts(next: MergedParts): MergedParts {
    const was = merged_parts;
    merged_parts = { ...next };
    return was;
}

/**
 * The parts of the core whose answers equalled TypeScript's on every job of a full blast, planning runs included: what the
 * blast's CORE_ADAPTER_PROVEN and the site's switch turn on. Left out: the shapes a run of one copy only states with
 * CORE_ADAPTER_ONE_COPY_SHAPES off (CORE_ADAPTER_STATED_SHAPES), and the batch call (the add-on's threads: the blast's alone).
 */
export const PROVEN_CORE_PARTS = {
    /** `setExactRuns` */
    exact: true,
    /** `setPlanningRuns` */
    planning: true,
    /** `setMergedParts` */
    merged: { exports: true, sharing: true, output_belt: true, supply_tiles: true, copies_belt: true, copies_shapes: true,
        one_copy_shapes: true, belt_loss: true, silo: true, cold_auto: true, mirrored_errors: true } satisfies MergedParts,
    /** The hooks above the run seam (run-backend.ts `RunBackend`) */
    hooks: { alone: true, ladder: true, span: true, takes: true },
} as const;

const isNumber = (value: unknown): boolean => typeof value === "number";

/** Where the config is a run of the copies (`copies` true): the hooks' runs, which the core refuses with an output belt or an export lane */
interface RuleRun {
    options?: RunOptions;
    copies?: boolean;
}

/**
 * Why the core refuses a run's config before any tick, where the adapter can tell it from the config and the options alone,
 * without the request (the core's checks of a config's belts, chests and controls and of unknown members, and of a run
 * before its first tick); undefined where it cannot tell. A member the core reads as absent where it is null is absent
 * here too. With every flag of `merged_parts` off, the rule before the merge for the belts.
 */
export function configFallbackOf(config: Config, run: RuleRun = {}): string | undefined {
    const belts = (config as { belts?: readonly StatedBelt[] }).belts;
    const parts = merged_parts;
    const cold = run.options?.cold_start === true;
    let export_lane = false;
    if (Array.isArray(belts)) {
        for (const belt of belts) {
            const id = `belt:${String(belt.id)}`;
            if (belt.strategy != null && !(parts.exports && (belt.strategy === "normal" || belt.strategy === "export"))) {
                return `${id}: a belt strategy (refused by the core: clock-generator-core/crates/core/src/config.rs belt_of)`;
            }
            for (const lane of belt.lanes ?? []) {
                if (lane.supply_rate != null) return `${id}: a lane's supply_rate (refused by the core: clock-generator-core/crates/core/src/config.rs belt_of)`;
                if (lane.sharing != null && !(parts.sharing && (lane.sharing === "shared" || lane.sharing === "per_copy"))) {
                    return `${id}: a lane's sharing (refused by the core: clock-generator-core/crates/core/src/config.rs belt_of)`;
                }
                if (lane.consumption_per_second != null) {
                    if (!(parts.exports && isNumber(lane.consumption_per_second))) return `${id}: a lane's consumption_per_second (refused by the core: clock-generator-core/crates/core/src/config.rs belt_of)`;
                    export_lane = true;
                }
                if (lane.supply_tiles !== undefined && parts.supply_tiles !== true) return `${id}: a lane's supply_tiles (CORE_ADAPTER_SUPPLY_TILES off)`;
            }
        }
    }
    const chests = (config as { chests?: readonly { id?: unknown; type?: unknown; recipe_quality?: unknown }[] }).chests;
    for (const chest of Array.isArray(chests) ? chests : []) {
        // a rocket silo taken as a chest (entities/chest/rocket-silo-chest.ts), with its recipe quality, where CORE_ADAPTER_SILO is on
        const silo = parts.silo === true && chest.type === "rocket-silo";
        if (!silo && !["car", "tank", "cargo-wagon", "buffer-chest", "infinity-chest"].includes(String(chest.type))) {
            return `chest:${String(chest.id)}: a chest of type ${String(chest.type)} (refused by the core: clock-generator-core/crates/core/src/config.rs chest_of)`;
        }
        // a rocket silo's recipe quality (LITHIUM_PLATE_80_SILO_CHEST): a member the core reads on a rocket silo only
        if (!silo && chest.recipe_quality !== undefined) return `chest:${String(chest.id)}: a chest's recipe_quality (refused by the core: no such member)`;
    }
    // an inserter with no mode (or AUTO) in a run that is no planning run: the core refuses it at its controls (a
    // planning control) unless CORE_ADAPTER_COLD_AUTO is on, where the core routes it and refuses by name what it does not
    // port; a planning run goes to TypeScript before this
    if (cold && parts.cold_auto !== true) {
        const inserters = (config as { inserters?: readonly { id?: unknown; overrides?: { enable_control?: { mode?: unknown } } }[] }).inserters;
        for (const [index, inserter] of (Array.isArray(inserters) ? inserters : []).entries()) {
            const mode = inserter.overrides?.enable_control?.mode;
            if (mode === undefined || mode === null || mode === "AUTO") return `inserter:${String(inserter.id ?? index + 1)}: a planning control in a run (refused by the core: clock-generator-core/crates/core/src/config.rs control_of)`;
        }
    }
    const output_belt = (config as { output_belt?: unknown }).output_belt;
    if (output_belt != null) {
        if (!parts.output_belt) return "an output belt (CORE_ADAPTER_OUTPUT_BELT off)";
        if (run.copies === true && parts.copies_belt !== true) return "a run of the copies with an output belt (CORE_ADAPTER_COPIES_BELT off)";
        if (run.copies !== true && run.options?.output_belt === true && run.options.disturbance_trial !== undefined && parts.belt_loss !== true) {
            return "a loss trial with the output belt (CORE_ADAPTER_BELT_LOSS off)";
        }
    }
    if (export_lane && run.copies === true) return "a run of the copies with an export lane (refused by the core: clock-generator-core/crates/core/src/run.rs)";
    return undefined;
}

/** The core's refusal of a made target's run whose window cycle reaches the simulation budget (run.rs `clock_run`): what the rejection holds */
const BUDGET_REFUSAL = /^a window cycle over the simulation budget \(threw\): window cycle (\S+) ticks, limit (\S+) ticks, terminal swing count (\S+), base cycle (\S+) ticks, lcm (\S+) computed, (\S+) used$/;

/**
 * The error TypeScript's run throws where the core refuses a made target's window cycle at the simulation budget
 * (CORE_ADAPTER_MIRRORED_ERRORS): `runWindowCyclesOf`'s `ClockWindowCycleLimitError` as `simulateBuild` makes it
 * (unclocked-run.ts 852-865), its rejection the refusal's numbers and its arithmetic the config where the run plans whole swings
 * of its own window cycle. Undefined for any other refusal or with the part off.
 */
export function mirroredBudgetErrorOf(refused: unknown, config: Config, options: RunOptions): ClockWindowCycleLimitError | undefined {
    if (merged_parts.mirrored_errors !== true || typeof refused !== "string") return undefined;
    const match = BUDGET_REFUSAL.exec(refused);
    if (match === null) return undefined;
    const [window_cycle_ticks, limit_ticks, terminal_swing_count, base_cycle_ticks, computed_lcm, effective_lcm] = match.slice(1).map(Number);
    if ([window_cycle_ticks, limit_ticks, terminal_swing_count, base_cycle_ticks, computed_lcm, effective_lcm].some(n => !Number.isFinite(n))) return undefined;
    const whole_made = config.setpoint.counts !== "destroyed" && options.fractional_swings !== true
        && options.window_cycle_ticks === undefined && options.timeline_recording?.window_cycle_ticks === undefined;
    return new ClockWindowCycleLimitError({ terminal_swing_count, base_cycle_ticks, computed_lcm, effective_lcm, window_cycle_ticks, limit_ticks },
        whole_made ? { config_json: JSON.stringify(config), terminal_swing_count } : undefined);
}

/** The core's refusal of a plan's swings for the insertion limits: the entity, the largest sub-cycle's swings, the most allowed, the total, the multiplier and the plan's output swings a cycle */
const FRACTIONAL_REFUSAL = /^\S+: Cannot satisfy fractional swing constraint: a sub-cycle requires (\d+) swings, but maximum allowed is (\d+) due to insertion limits\. Total swings: (\d+), cycle multiplier: (\d+)\. Planned at (\d+)\/(\d+) output swings a cycle\.$/;

/**
 * The error TypeScript's planning run throws where the core refuses its swings for the insertion limits
 * (CORE_ADAPTER_MIRRORED_ERRORS): the cycle plan's `FractionalSwingsRefusedError` (swing-distribution.ts
 * `createAlternatingDistribution`, rethrown by output-cycle.ts `distributionsAt` with the output swings a cycle), its message
 * and reason made as `createAlternatingDistribution` makes them for the first sub-cycle over the limit. Undefined for any other
 * refusal, with the part off, or where the refusal's numbers do not give that error.
 */
export function mirroredErrorOf(refused: unknown): FractionalSwingsRefusedError | undefined {
    if (merged_parts.mirrored_errors !== true || typeof refused !== "string") return undefined;
    const match = FRACTIONAL_REFUSAL.exec(refused);
    if (match === null) return undefined;
    const [most, swings_max, total_swings, cycle_multiplier, numerator, denominator] = match.slice(1).map(Number);
    if (cycle_multiplier < 1 || denominator < 1 || numerator < 1) return undefined;
    const tail = `but maximum allowed is ${swings_max} due to insertion limits. Total swings: ${total_swings}, cycle multiplier: ${cycle_multiplier}.`;
    const base_swings = Math.floor(total_swings / cycle_multiplier);
    const remainder = total_swings % cycle_multiplier;
    const refusal = (message: string, sub_cycle: number | null, swings_required: number) => new FractionalSwingsRefusedError(message,
        fraction(numerator, denominator), reasonOf("fractional_swings_over_limit", { sub_cycle, swings_required, swings_max, total_swings, cycle_multiplier }));
    if (remainder === 0) {
        if (base_swings !== most || base_swings <= swings_max) return undefined;
        return refusal(`Cannot satisfy fractional swing constraint: each sub-cycle requires ${base_swings} swings, ${tail}`, null, base_swings);
    }
    if (base_swings + 1 !== most) return undefined;
    let accumulator = 0;
    for (let i = 0; i < cycle_multiplier; i++) {
        accumulator += remainder;
        const extra = accumulator >= cycle_multiplier ? 1 : 0;
        if (extra) accumulator -= cycle_multiplier;
        const swings = base_swings + extra;
        if (swings > swings_max) return refusal(`Cannot satisfy fractional swing constraint: sub-cycle ${i} requires ${swings} swings, ${tail}`, i, swings);
    }
    return undefined;
}

/** The first part of an output belt that is more than a plain belt (side belts, a splitter, stretch groups, a side load), by name */
function beltShapeOf(belt: Record<string, unknown>): string | undefined {
    for (const key of ["side_belt", "side_belts", "splitter", "stretch_groups"]) {
        if (belt[key] != null) return key;
    }
    const stretches = Array.isArray(belt.stretches) ? belt.stretches as { points?: Record<string, unknown>[] }[] : [];
    for (const stretch of stretches) {
        for (const point of stretch.points ?? []) {
            if (point.side_load != null) return "side load";
            if (point.splitter_input != null || point.splitter_output != null) return "splitter";
        }
    }
    return undefined;
}

/**
 * On a run of one copy (CORE_ADAPTER_ONE_COPY_SHAPES): the splitter the core is not asked about, by name. A splitter (the belt's
 * `splitter`, or a stretch's `splitter_input` or `splitter_output`) is asked with input and output priority each left or right
 * (the sample configs' splitters are right and right; the other three pairs proven on a layout with those priorities put in,
 * and left/left and left/right run equal in shadow mode on the sample configs with them put in); undefined where the belt has
 * no splitter or one of those pairs
 */
function oneCopySplitterFallbackOf(belt: Record<string, unknown>): string | undefined {
    const stated = belt.splitter as { input_priority?: unknown; output_priority?: unknown } | null | undefined;
    const stretches = Array.isArray(belt.stretches) ? belt.stretches as { points?: Record<string, unknown>[] }[] : [];
    const at_points = stretches.some(stretch => (stretch.points ?? []).some(point => point.splitter_input != null || point.splitter_output != null));
    if (stated == null && !at_points) return undefined;
    const input = stated?.input_priority, output = stated?.output_priority;
    const side = (priority: unknown) => priority === "left" || priority === "right";
    if (side(input) && side(output)) return undefined;
    return `splitter of priorities ${String(input ?? "none")}/${String(output ?? "none")}`;
}

/**
 * The parts of an output belt the core reads but no run has proven against TypeScript for the run's kind: side belts,
 * splitters, side loads and stretch groups are proven on runs of the copies only (`run.copies`,
 * the hooks' runs: lifted by CORE_ADAPTER_COPIES_SHAPES). On a run of one copy, CORE_ADAPTER_ONE_COPY_SHAPES asks the core for
 * every shape but a splitter with a priority other than left or right (`oneCopySplitterFallbackOf`), installed or stated; with it
 * off, a run of one copy that installs the belt (`output_belt` option) goes to TypeScript, and one that only states the belt is
 * lifted by CORE_ADAPTER_STATED_SHAPES. Undefined for a plain belt or none.
 */
export function unprovenFallbackOf(config: Config, run: RuleRun = {}): string | undefined {
    const belt = (config as { output_belt?: Record<string, unknown> | null }).output_belt;
    if (belt == null || typeof belt !== "object") return undefined;
    const shape = beltShapeOf(belt);
    if (shape === undefined) return undefined;
    const parts = merged_parts;
    if (run.copies === true) return parts.copies_shapes === true ? undefined : `output belt ${shape} on a run of the copies (CORE_ADAPTER_COPIES_SHAPES off)`;
    if (parts.one_copy_shapes === true) {
        const splitter = oneCopySplitterFallbackOf(belt);
        return splitter === undefined ? undefined : `output belt ${splitter} on a run of one copy (not proven on the core: no run of one copy compared it with TypeScript)`;
    }
    if (run.options?.output_belt === true) return `output belt ${shape} installed on a run of one copy (not proven on the core: no run compared it with TypeScript)`;
    return parts.stated_shapes === true ? undefined : `output belt ${shape} stated on a run of one copy (CORE_ADAPTER_STATED_SHAPES off)`;
}

/**
 * The form the stock is asked in: the run lists (`stock_runs`) or the periodic form (`stock_periods`).
 * Both are read by `stockOf` into the same object.
 */
export type StockForm = "runs" | "periods";
let stock_form: StockForm = "runs";

/** Sets the form the stock is asked in (the installer's CORE_ADAPTER_STOCK); returns the one it was */
export function setStockForm(next: StockForm): StockForm {
    const was = stock_form;
    stock_form = next;
    return was;
}

/** The form the stock is asked in now */
export function stockFormNow(): StockForm {
    return stock_form;
}

/**
 * The members a request asks the core for, for a run it answers (the stock in its compact form: `stockOf` reads it). `unread`:
 * a run whose callers read neither its final history nor its state transitions (run-backend.ts `withMembersUnread`), which asks
 * for neither (`UNREAD_MEMBERS`).
 */
export function membersAsked(options: RunOptions, unread = false): Record<string, boolean> {
    // a planning run's callers read its final history (`unclockedRun`'s tail) and its plan: asked whole, with the plan's members
    const planning = options.cold_start !== true;
    return { ...((!unread || planning) && { final_history: true, transitions: true }), shadow: true, transfer_plan: true,
        ...(planning && { output_cycle_plan: true, plan_marks: true }),
        ...(options.machine_stock === true && { stock: true, ...(stock_form === "periods" ? { stock_periods: true } : { stock_runs: true }) }),
        ...(options.fuel_levels === true && { fuel_levels: true }),
        ...(options.timeline_recording !== undefined && { timeline_recording: true }) };
}

/** Why an answer cannot make the run's result (a member refused or missing); undefined where it can */
export function answerRefusalOf(answer: any, options: RunOptions, unread = false): string | undefined {
    if (options.cold_start !== true) {
        unread = false;
        for (const member of ["output_cycle_plan", "plan_marks"]) {
            const refused = answer?.[member]?.refused;
            if (refused !== undefined) return `${member} refused: ${refused}`;
            if (answer?.[member] === undefined) return `${member} not given`;
        }
        const shares = answer?.transfer_plan?.crafting_shares?.refused;
        if (shares !== undefined) return `crafting_shares refused: ${shares}`;
    }
    for (const member of [...(unread ? [] : ["final_history", "transitions"]), "stock"]) {
        const refused = answer?.[member]?.refused;
        if (refused !== undefined) return `${member} refused: ${refused}`;
    }
    for (const member of [...(unread ? [] : ["final_history", "transitions"]), "shadow", "transfer_plan"]) {
        if (answer?.[member] === undefined) return `${member} not given`;
    }
    if (options.machine_stock === true && answer.stock === undefined) return "stock not given";
    if (options.fuel_levels === true && !Array.isArray(answer.fuel_levels)) return "fuel_levels not given";
    if (options.timeline_recording !== undefined && !Array.isArray(answer.timeline_recording?.entities)) return "timeline_recording not given";
    return undefined;
}

/**
 * The members of a built run, and of its `trialRunOf`, that a run asked with `unread` does not hold: each is a trap (a read is
 * counted and throws), and the second shadow leaves them out of its compare by name
 */
export const UNREAD_RUN_MEMBERS = ["final_history", "state_transition_history"] as const;
export const UNREAD_TRIAL_MEMBERS = ["transfer_history", "serializable_transfer_history", "serializable_state_transition_history"] as const;

/** The traps of members a run was not asked for (`UNREAD_RUN_MEMBERS`) */
const unread_values = new WeakSet<object>();

/** Whether a member of a run is the trap of one it was not asked for (`trialRunOf` then passes it on unread) */
export function isUnreadValue(value: unknown): boolean {
    return value !== null && typeof value === "object" && unread_values.has(value);
}

function unreadTrapOf(member: string): any {
    const trap = trapOf(member);
    unread_values.add(trap);
    return trap;
}

/** A read of a member the core does not give */
export class CoreModeLiveReadError extends Error {
    constructor(readonly member: string) {
        super(`core mode: ${member} was read, which the core does not give`);
        this.name = "CoreModeLiveReadError";
    }
}

let live_read: ((member: string) => void) | undefined;

/** Who is told of each read of a trap (the backend's counts); undefined tells no one */
export function onLiveRead(next: ((member: string) => void) | undefined): void {
    live_read = next;
}

function liveRead(member: string): never {
    live_read?.(member);
    throw new CoreModeLiveReadError(member);
}

/** A value that throws at every read: a member the core does not give */
function trapOf(member: string): any {
    return new Proxy({}, {
        get: (_target, key) => liveRead(`${member}.${String(key)}`),
        has: (_target, key) => liveRead(`${member} has ${String(key)}`),
        ownKeys: () => liveRead(`${member} keys`),
        getOwnPropertyDescriptor: (_target, key) => liveRead(`${member}.${String(key)}`),
        set: (_target, key) => liveRead(`${member}.${String(key)} =`),
    });
}

/** What the builder reads of a world (the config without its controls): its entities and its machines in the context's order */
interface World {
    registry: EntityRegistry;
    machines: { machine_state: { machine: Machine } }[];
}

const worlds = new Map<string, World>();
const MAX_WORLDS = 64;

/** The world of a config, made once (`createEntityRegistryFromConfig`: entities, no state) and kept for every run of it */
function worldOf(config: Config): World {
    const key = JSON.stringify(config, (member, value) => member === "enable_control" ? undefined : value);
    const kept = worlds.get(key);
    if (kept !== undefined) return kept;
    const world = worldOfRegistry(createEntityRegistryFromConfig(config));
    if (worlds.size >= MAX_WORLDS) worlds.clear();
    worlds.set(key, world);
    return world;
}

/** The world of a registry: the registry and its machines, as `trialRunOf` reads them off a context */
function worldOfRegistry(registry: EntityRegistry): World {
    return { registry, machines: registry.getAll().filter(Entity.isMachine).map(machine => ({ machine_state: { machine } })) };
}

/** The context a built run hands out: what `trialRunOf` reads of it (the registry and the machines), every other member a trap */
function contextOf(world: World): any {
    const read: Record<string, unknown> = { entity_registry: world.registry, machines: world.machines };
    return new Proxy(read, {
        get: (target, key) => typeof key === "string" && key in target ? target[key] : liveRead(`simulation_context.${String(key)}`),
        has: (target, key) => typeof key === "string" && key in target ? true : liveRead(`simulation_context has ${String(key)}`),
        ownKeys: () => liveRead("simulation_context keys"),
        set: (_target, key) => liveRead(`simulation_context.${String(key)} =`),
    });
}

/** A new EntityId for an id ("inserter:3"), as each TypeScript run makes its own */
function freshIdOf(world: World, id: string): EntityId {
    const entity = world.registry.get(id);
    if (entity !== undefined) return EntityId.forEntity(entity.entity_id.number, entity.entity_id.type);
    const at = id.lastIndexOf(":");
    return EntityId.forEntity(Number(id.slice(at + 1)), id.slice(0, at) as EntityType);
}

/** A value of the answer in the codec, its markers read (-0, NaN, the infinities, undefined) */
const decoded = (value: unknown): any => value === undefined ? undefined : decodeCorpus(JSON.stringify(value));

/** One value of a compact stock series, its codec marker read (`{"~": "-0"}` and the like to its number, as `decoded` reads
 * it); a series holds numbers, strings and booleans only, so an object that is no number's marker is refused */
function stockValueOf(value: unknown): unknown {
    if (value === null || typeof value !== "object") return value;
    const made = decodeCorpus(JSON.stringify(value));
    if (made !== null && typeof made === "object") throw new Error(`the core's stock: a series value ${JSON.stringify(value)}`);
    return made;
}

/** A run list `[v0, n0, v1, n1, ...]` made the series it stands for: each value decoded once, then put in its n places */
function seriesOfRuns(runs: unknown, at: string): unknown[] {
    if (!Array.isArray(runs) || runs.length % 2 !== 0) throw new Error(`the core's stock: ${at} is not a run list`);
    let length = 0;
    for (let index = 1; index < runs.length; index += 2) {
        const count = runs[index];
        if (typeof count !== "number" || !Number.isInteger(count) || count < 1) throw new Error(`the core's stock: ${at} has a run count ${JSON.stringify(count)}`);
        length += count;
    }
    const out = new Array<unknown>(length);
    let filled = 0;
    for (let index = 0; index < runs.length; index += 2) {
        const end = filled + (runs[index + 1] as number);
        out.fill(stockValueOf(runs[index]), filled, end);
        filled = end;
    }
    return out;
}

/** An entity of the compact stock (a machine or an inserter), its members in their order: each array a run list, each object's
 * arrays (an item's series in `inputs`, `outputs`) run lists, any other member a value */
function stockEntityOf(entity: any, at: string): Record<string, unknown> {
    if (entity === null || typeof entity !== "object" || Array.isArray(entity)) throw new Error(`the core's stock: ${at} is not an object`);
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(entity)) {
        if (Array.isArray(member)) {
            out[key] = seriesOfRuns(member, `${at}.${key}`);
        } else if (member !== null && typeof member === "object") {
            const items: Record<string, unknown> = {};
            for (const [item, series] of Object.entries(member)) items[item] = seriesOfRuns(series, `${at}.${key}.${item}`);
            out[key] = items;
        } else if (member === null) {
            // a member TypeScript holds undefined (the full detail's `fuel` of a machine with no fuel slot)
            out[key] = undefined;
        } else {
            out[key] = stockValueOf(member);
        }
    }
    return out;
}

/** A whole number of at least `least` */
const isCount = (value: unknown, least: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= least;

/**
 * One series of the periodic form, `[]` or `[prelude, period, repeat, step, tail]` (three run lists, a repeat count, a step),
 * made the series it stands for: the prelude, the period `repeat` times, the tail. Copy j (from 0) of the period gives each
 * value as it is where `step` is 0, else as `v + j * step` (in doubles, every copy from its own j). `names`: a coded series
 * (an inserter's `held_item`, `factorio_state`), each value a code k for `names[k]`, never stepped. Each value is decoded
 * once a pair (a copy's stepped value once a copy), then put in its places. Checked and decoded at once; the places are
 * written by the function given back (`periodicEntityOf` calls it at the series' first read).
 */
function seriesOfPeriods(series: unknown, at: string, names: readonly unknown[] | null): () => unknown[] {
    if (!Array.isArray(series)) throw new Error(`the core's stock: ${at} is not a series`);
    if (series.length === 0) return () => [];
    if (series.length !== 5) throw new Error(`the core's stock: ${at} is a series of ${series.length} parts`);
    const [prelude, period, repeat, step, tail] = series as [unknown, unknown, unknown, unknown, unknown];
    if (!isCount(repeat, 0)) throw new Error(`the core's stock: ${at} has a repeat ${JSON.stringify(repeat)}`);
    if (typeof step !== "number" || !Number.isFinite(step)) throw new Error(`the core's stock: ${at} has a step ${JSON.stringify(step)}`);
    if (names !== null && step !== 0) throw new Error(`the core's stock: ${at} is coded and stepped`);
    const lengthOf = (runs: unknown, part: string): number => {
        if (!Array.isArray(runs) || runs.length % 2 !== 0) throw new Error(`the core's stock: ${at}.${part} is not a run list`);
        let length = 0;
        for (let index = 1; index < runs.length; index += 2) {
            if (!isCount(runs[index], 1)) throw new Error(`the core's stock: ${at}.${part} has a run count ${JSON.stringify(runs[index])}`);
            length += runs[index] as number;
        }
        return length;
    };
    const period_length = lengthOf(period, "period");
    if (repeat > 0 && period_length === 0) throw new Error(`the core's stock: ${at} repeats an empty period`);
    const length = lengthOf(prelude, "prelude") + repeat * period_length + lengthOf(tail, "tail");
    const valueOf = (raw: unknown): unknown => {
        if (names === null) return stockValueOf(raw);
        if (!isCount(raw, 0) || raw >= names.length) throw new Error(`the core's stock: ${at} has a code ${JSON.stringify(raw)} of ${names.length} names`);
        return names[raw];
    };
    const decodedOf = (runs: unknown[]): unknown[] => {
        const values = new Array<unknown>(runs.length / 2);
        for (let index = 0; index < runs.length; index += 2) values[index / 2] = valueOf(runs[index]);
        return values;
    };
    const prelude_values = decodedOf(prelude as unknown[]);
    const base = decodedOf(period as unknown[]);
    if (step !== 0 && base.some(value => typeof value !== "number")) throw new Error(`the core's stock: ${at} is stepped over a value that is no number`);
    const tail_values = decodedOf(tail as unknown[]);
    return () => {
        const out = new Array<unknown>(length);
        let filled = 0;
        // a run is a dozen places on the average: written in a loop, where a call of `Array.prototype.fill` a run cost more
        const fill = (runs: unknown[], values: unknown[]) => {
            for (let index = 0; index < runs.length; index += 2) {
                const value = values[index / 2];
                const end = filled + (runs[index + 1] as number);
                for (let place = filled; place < end; place++) out[place] = value;
                filled = end;
            }
        };
        fill(prelude as unknown[], prelude_values);
        if (step === 0 && repeat > 0) {
            // every copy the same values: the first filled from its runs, each later one the copy before it, place by place
            const first = filled;
            fill(period as unknown[], base);
            const end = first + repeat * period_length;
            for (let place = filled; place < end; place++) out[place] = out[place - period_length];
            filled = end;
        } else {
            for (let copy = 0; copy < repeat; copy++) {
                fill(period as unknown[], base.map(value => (value as number) + copy * step));
            }
        }
        fill(tail as unknown[], tail_values);
        return out;
    };
}

/**
 * A member of `target` whose value `make` gives at its first read and keeps (a series of the stock: most runs read only some
 * of them); enumerable, in its place among the members, and a plain value once read or written
 */
function madeAtFirstRead(target: Record<string, unknown>, key: string, make: () => unknown): void {
    const settled = (value: unknown) => {
        Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
        return value;
    };
    Object.defineProperty(target, key, { enumerable: true, configurable: true, get: () => settled(make()), set: value => { settled(value); } });
}

/** The members whose values are codes of `names` in the periodic form: an inserter's, and the status of both */
const CODED_MEMBERS: Record<"machines" | "inserters", Set<string>> = {
    machines: new Set(["status"]),
    inserters: new Set(["held_item", "factorio_state", "status"]),
};

/** An entity of the periodic stock (a machine or an inserter), its members in their order, as `stockEntityOf` reads the runs form */
function periodicEntityOf(entity: any, at: string, names: readonly unknown[], coded: Set<string>): Record<string, unknown> {
    if (entity === null || typeof entity !== "object" || Array.isArray(entity)) throw new Error(`the core's stock: ${at} is not an object`);
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(entity)) {
        if (Array.isArray(member)) {
            madeAtFirstRead(out, key, seriesOfPeriods(member, `${at}.${key}`, coded.has(key) ? names : null));
        } else if (member !== null && typeof member === "object") {
            const items: Record<string, unknown> = {};
            for (const [item, series] of Object.entries(member)) madeAtFirstRead(items, item, seriesOfPeriods(series, `${at}.${key}.${item}`, null));
            out[key] = items;
        } else if (member === null) {
            // as `stockEntityOf`: a member TypeScript holds undefined
            out[key] = undefined;
        } else {
            out[key] = stockValueOf(member);
        }
    }
    return out;
}

/** The periodic form (`stock_periods`) read into the object `stockOf` gives for the runs form: `form` and `names` left out */
function stockOfPeriods(stock: any): unknown {
    const names: unknown = stock.names;
    if (!Array.isArray(names) || names.some(name => typeof name !== "string")) throw new Error("the core's stock: names is not a list of texts");
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(stock)) {
        if (key === "form" || key === "names") continue;
        if (key === "machines" || key === "inserters") {
            if (!Array.isArray(member)) throw new Error(`the core's stock: ${key} is not a list`);
            out[key] = member.map((entity, index) => periodicEntityOf(entity, `${key}[${index}]`, names, CODED_MEMBERS[key]));
        } else {
            out[key] = decoded(member);
        }
    }
    return out;
}

/**
 * The run's `machine_stock` from the core's stock in a compact form: the run lists (the member `stock_runs`) or the periodic
 * form (`stock_periods`): the old form's object with
 * `form` (and `names`) left out, each series filled straight from its compact form (never expanded to the old text first)
 */
export function stockOf(stock: any): unknown {
    if (stock !== null && typeof stock === "object" && stock.form === "periods") return stockOfPeriods(stock);
    if (stock === null || typeof stock !== "object" || stock.form !== "runs") throw new Error("the core's stock is not in the runs or the periods form");
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(stock)) {
        if (key === "form") continue;
        if (key === "machines" || key === "inserters") {
            if (!Array.isArray(member)) throw new Error(`the core's stock: ${key} is not a list`);
            out[key] = member.map((entity, index) => stockEntityOf(entity, `${key}[${index}]`));
        } else {
            out[key] = decoded(member);
        }
    }
    return out;
}

/** A reason's text as TypeScript makes it at the change: the template's `{}` replaced in order, a number printed by String */
function reasonTextOf(reason: { template: string; args: unknown[] }): string {
    const parts = reason.template.split("{}");
    let text = parts[0];
    for (let index = 1; index < parts.length; index++) {
        const arg = reason.args[index - 1];
        text += String(arg) + parts[index];
    }
    return text;
}

function transitionsOf(world: World, transitions: any): CompactStateTransitionHistory {
    const t = decoded(transitions);
    const reason_ids: number[] = t.reasons.map((reason: { template: string; args: unknown[] }) => reasonId(reasonTextOf(reason)));
    const entities: CompactEntityStateTransitions[] = t.entities.map((e: any) => {
        const entity_id = freshIdOf(world, e.entity_id);
        const entity = world.registry.getEntityById(entity_id);
        if (entity === null) throw new Error(`the core's transitions name ${e.entity_id}, which the config has not`);
        return {
            ...describedEntity(entity, entity_id, world.registry),
            entity_type: e.entity_type as StateTransitionEntityType,
            initial_status: e.initial_status,
            initial_factorio_state: e.initial_factorio_state,
            columns: {
                tick: Int32Array.from(e.tick as number[]),
                from: Uint8Array.from(e.from as number[]),
                to: Uint8Array.from(e.to as number[]),
                reason: Uint32Array.from(e.reason as number[], local => reason_ids[local]),
                state_tick: Int32Array.from(e.state_tick as number[]),
                state: Uint8Array.from(e.state as number[]),
            },
        };
    });
    return { total_duration_ticks: t.total_duration_ticks, entities };
}

/**
 * The final history from the core's rows: `[item, start, end, amount]` is a window with no
 * `pickup_tick_before_run` key (the run-free and trimmed windows TypeScript makes without it); `[item, start, end, amount,
 * before_run | null]` one with the key (`null` for undefined). Any other length is refused.
 */
function finalHistoryOf(world: World, final_history: any): InventoryTransferHistory {
    const entries = decoded(final_history) as [string, unknown[][]][];
    const history = new Map<EntityId, InventoryTransfer[]>();
    for (const [id, transfers] of entries) {
        history.set(freshIdOf(world, id), transfers.map((row): InventoryTransfer => {
            const [item_name, start, end, amount] = row as [string, number, number, number];
            if (row.length === 4) return { item_name, tick_range: OpenRange.from(start, end), amount };
            if (row.length !== 5) throw new Error(`the core's final history: a row of ${row.length} elements`);
            const before_run = row[4] as number | null;
            return { item_name, tick_range: OpenRange.from(start, end), amount, pickup_tick_before_run: before_run === null ? undefined : before_run };
        }));
    }
    return new InventoryTransferHistory(history);
}

/**
 * What the loss trials of a run found, from the core's answer: its field `disturbance_trial`, the codec's markers read (the
 * object TypeScript's run gives its caller, `BuildRun.disturbance_trial`; on the copies with each trial's `copies` member)
 */
export function lossOutcomeOf(answer: any): LossOutcome {
    const value = answer?.fields?.disturbance_trial;
    if (value === undefined) throw new Error("the core's answer has no disturbance_trial");
    const outcome = decoded(value);
    if (outcome === null || typeof outcome !== "object" || !Array.isArray(outcome.trials)) throw new Error(`the core's disturbance_trial is no loss outcome: ${JSON.stringify(value).slice(0, 80)}`);
    return outcome as LossOutcome;
}

/** One hand of a recorder as the core gives it and `DropRecorder` holds it */
interface HandValue { tick: number; item: string; items: number }

/**
 * What the lane check's run of one copy alone gives its callers (shared-lane-verdict.ts `runAlone`), from the core's `drops`
 * member: the entries whose id is named (`ids`), in the core's
 * order (the World's, as `recordInserters` keeps the context's), each with its hands, pickups, hand ends and last tick; the
 * run's last tick the most of them (0 for none); `handOf` from the takers' `hand_sizes` (an id or item the core does not give
 * throws, as TypeScript's `handOf` does for an id that is no taker)
 */
export function aloneReadOf(answer: any, ids: readonly string[], taker_ids: readonly string[]): {
    recorders: Map<string, { hands: HandValue[]; pickups: HandValue[]; hand_ends: number[]; last_tick: number }>;
    last_tick: number;
    handOf: (inserter_id: string, item: string) => number;
} {
    const drops = answer?.drops;
    if (!Array.isArray(drops)) throw new Error("the core's answer has no drops");
    const hands = (list: unknown): HandValue[] => {
        if (!Array.isArray(list)) throw new Error("the core's drops: a hand list is no array");
        return list.map((it: any) => ({ tick: Number(it.tick), item: String(it.item), items: Number(it.items) }));
    };
    const recorders = new Map<string, { hands: HandValue[]; pickups: HandValue[]; hand_ends: number[]; last_tick: number }>();
    const sizes = new Map<string, Map<string, number>>();
    for (const entry of drops) {
        if (!ids.includes(entry.id)) continue;
        recorders.set(entry.id, { hands: hands(entry.hands), pickups: hands(entry.pickups), hand_ends: (entry.hand_ends as unknown[]).map(Number),
            last_tick: Number(entry.last_tick) });
        if (taker_ids.includes(entry.id)) sizes.set(entry.id, new Map((entry.hand_sizes as [string, unknown][]).map(([item, n]) => [item, Number(n)])));
    }
    const last_tick = Math.max(0, ...[...recorders.values()].map(recorder => recorder.last_tick));
    return { recorders, last_tick, handOf: (inserter_id, item) => {
        const hand = sizes.get(inserter_id)?.get(item);
        if (hand === undefined) throw new Error(`core mode: the hand of ${inserter_id} for ${item}, which the core's drops do not give`);
        return hand;
    } };
}

/** What the copies made at an end of a ladder run (`copies_at_ends[i].made`, flat: `[tick, amount, ...]`), in the `copies` member's shape */
export function madeAtEndsOf(made: unknown): { copy: number; kind: "machine" | "output_inserter"; id: number; counts: { tick: number; amount: number }[] }[] {
    if (!Array.isArray(made)) throw new Error("the core's copies_at_ends: made is no array");
    return made.map((entry: any) => {
        const flat = entry.counts;
        if (!Array.isArray(flat) || flat.length % 2 !== 0) throw new Error("the core's copies_at_ends: counts are no flat pairs");
        const counts: { tick: number; amount: number }[] = [];
        for (let index = 0; index < flat.length; index += 2) counts.push({ tick: Number(flat[index]), amount: Number(flat[index + 1]) });
        return { copy: Number(entry.copy), kind: entry.kind, id: Number(entry.id), counts };
    });
}

/**
 * The output belt of a run of the copies as its readers read it (shared-lane-verdict.ts `joinFullOf`, `joinWaitsOf`,
 * `outputSwingsOf`: `hands` and `held`), from the core's `copies.output_belt` (`{hands: [[copy, [{arrival,
 * last, stacks}, ...]], ...]}`, copies in the order each first had a hand done). `up_to`: only the hands done by that tick (the
 * belt as it stood at an end of a ladder run, which the core runs on past); a copy with none then is left out, as TypeScript's
 * Map has no copy before its first hand. `held` is `OutputBeltRun.held` on the hand's stacks (`freeSpanOf`).
 */
export function outputBeltOf(member: any, up_to?: number): OutputBeltRun {
    if (member === null || typeof member !== "object" || !Array.isArray(member.hands)) throw new Error("the core's copies.output_belt has no hands");
    const hands = new Map<number, OutputHand[]>();
    for (const [copy, list] of member.hands as [unknown, any[]][]) {
        const kept = list.map(it => ({ arrival: Number(it.arrival), last: Number(it.last), stacks: Number(it.stacks) }))
            .filter(hand => up_to === undefined || hand.last <= up_to);
        if (kept.length > 0) hands.set(Number(copy), kept);
    }
    const free_spans = new Map<number, number>();
    const held = (hand: OutputHand): boolean => {
        let free = free_spans.get(hand.stacks);
        if (free === undefined) {
            free = freeSpanOf(hand.stacks);
            free_spans.set(hand.stacks, free);
        }
        return hand.last - hand.arrival > free;
    };
    return { hands, held } as unknown as OutputBeltRun;
}

/**
 * What `copyLaneTakes` reads of a run of the copies over (`recorded.read`, shared-lane-verdict.ts), from the core's `copies`
 * member: its lists as they are; a stop record's `pickups` and the `taker_hands`, given as
 * `[key, value]` pairs, as the Maps TypeScript keeps them in; the `output_belt` where the run has one (`outputBeltOf`, every
 * hand: the run's end). No `conditions` and no `timetable` (the maker log's: such a run is not asked).
 */
export function copiesTakesOf(copies: any): {
    takes: unknown[]; made: unknown[]; last_tick: number; output_belt?: OutputBeltRun; stops: unknown[]; taker_hands: Map<string, unknown[]>;
} {
    if (copies === undefined || copies === null || typeof copies !== "object") throw new Error("the core's answer has no copies");
    if (copies.refused !== undefined) throw new Error(`the core's copies refused: ${String(copies.refused)}`);
    const hands = (list: any[]) => list.map((it: any) => ({ tick: Number(it.tick), item: String(it.item), items: Number(it.items) }));
    return {
        takes: (copies.takes as any[]).map(take => ({ belt_id: take.belt_id, lane: take.lane, item: take.item, copy: take.copy, inserter_id: take.inserter_id, hands: hands(take.hands) })),
        made: (copies.made as any[]).map(entry => ({ copy: entry.copy, kind: entry.kind, id: entry.id,
            counts: (entry.counts as any[]).map(it => ({ tick: Number(it.tick), amount: Number(it.amount) })) })),
        last_tick: Number(copies.last_tick),
        ...(copies.output_belt !== undefined && { output_belt: outputBeltOf(copies.output_belt) }),
        stops: (copies.stops as any[]).map(stop => ({ copy: stop.copy, inserter_id: stop.inserter_id,
            stopped: (stop.stopped as any[]).map(it => ({ tick: Number(it.tick), item: String(it.item), stop: it.stop })),
            pickups: new Map((stop.pickups as [string, number[]][]).map(([item, ticks]) => [item, ticks.map(Number)])) })),
        taker_hands: new Map((copies.taker_hands as [string, any[]][]).map(([key, list]) => [key, hands(list)])),
    };
}

function inserterClocksOf(world: World, clocks: Record<string, { kind: InserterClock["kind"]; modulus: number; own_clock: boolean; window: { start: number; end: number } }> | undefined): Map<string, InserterClock> {
    return new Map(Object.entries(clocks ?? {}).map(([id, clock]) => [id, {
        inserter_id: freshIdOf(world, id),
        kind: clock.kind,
        modulus: clock.modulus,
        own_clock: clock.own_clock,
        window: OpenRange.from(clock.window.start, clock.window.end),
    }]));
}

/**
 * The run's window cycle as `runWindowCyclesOf` makes it (unclocked-run.ts): its ticks, and under the option `exact_window_cycle`
 * its `exact_ticks` the option's ratio (the composed case, a pair with neither option nor `window_cycle_ticks`, never reaches the
 * core: `exactFallbackOf`)
 */
function durationOf(window_cycle_ticks: number, options: RunOptions): Duration {
    const duration = Duration.ofTicks(window_cycle_ticks);
    if (options.exact_window_cycle) duration.exact_ticks = ratioOf(fractionOf(options.exact_window_cycle));
    return duration;
}

/**
 * The run's result made from the core's answer (an answer `answerRefusalOf` passes), in the members' order of `simulateBuild`;
 * `unread`: asked without the final history and the transitions, whose members are traps (`UNREAD_RUN_MEMBERS`)
 */
export function builtRunOf(config: Config, options: RunOptions, answer: any, derive: RunDerivations, unread = false): BuildRun {
    if (options.cold_start !== true) return planningRunOf(config, options, answer, derive);
    const world = worldOf(config);
    const fields = decoded(answer.fields);
    const plan = decoded(answer.transfer_plan);
    const window_cycle_ticks: number = options.window_cycle_ticks ?? decoded(answer.shadow).window_cycle_ticks;
    const run = {
        ...(options.record_timetable && { timetable: timetableRecordsOf(answer.timetable) }),
        clock_tick_at_start: fields.clock_tick_at_start,
        every_clock_runs_through: fields.every_clock_runs_through,
        simulation_context: contextOf(world),
        target_production_rate: trapOf("target_production_rate"),
        output_machine_state_machines: trapOf("output_machine_state_machines"),
        output_inserters: trapOf("output_inserters"),
        all_output_inserters: trapOf("all_output_inserters"),
        output_inserter_ids: trapOf("output_inserter_ids"),
        output_cycle_plan: trapOf("output_cycle_plan"),
        swing_counts: trapOf("swing_counts"),
        recipe_lcm: plan.recipe_lcm,
        computed_lcm: plan.computed_lcm,
        serializable_transfer_plan: plan.serializable_transfer_plan,
        crafting_shares: trapOf("crafting_shares"),
        always_enabled_by_config: derive.alwaysEnabledByConfig(config),
        inserter_clocks: inserterClocksOf(world, fields.inserter_clocks),
        duration: durationOf(window_cycle_ticks, options),
        recorded_duration: Duration.ofTicks(fields["recorded_duration.ticks"]),
        ticks_simulated: fields.ticks_simulated,
        state_repeat: fields.state_repeat,
        final_history: unread ? unreadTrapOf("final_history") : finalHistoryOf(world, answer.final_history),
        state_transition_history: unread ? unreadTrapOf("state_transition_history") : transitionsOf(world, answer.transitions),
        // the core's `FuelLevelSeries[]` (clock-generator-core/crates/core/src/fuel.rs), its codec markers read
        fuel_levels: options.fuel_levels === true ? decoded(answer.fuel_levels) : undefined,
        machine_stock: options.machine_stock === true ? stockOf(answer.stock) : undefined,
        ...(fields.output_dropped_at_first_tick !== undefined && { output_dropped_at_first_tick: fields.output_dropped_at_first_tick }),
        // the core's values in the frame of the config's entities (core-timeline.ts)
        timeline_recording: options.timeline_recording === undefined ? undefined
            : timelineOf(world.registry, options.timeline_recording, TargetProductionRate.fromConfig(config.setpoint).copies, decoded(answer.timeline_recording)),
        stability_check: fields.stability_check,
        total_expected_output: fields.total_expected_output,
        used_terminal_swing_count: fields.used_terminal_swing_count,
        disturbance_trial: fields.disturbance_trial,
        pickups_from_the_take: fields.pickups_from_the_take,
        late_output_hands: trapOf("late_output_hands"),
        // only in a run with `fill_late_output_hands`: undefined where absent
        ...(plan.late_output_hands_check !== undefined && { late_output_hands_check: plan.late_output_hands_check }),
    };
    return run as unknown as BuildRun;
}

/** A pair `[numerator, denominator]` of the answer as a Fraction */
const pairOf = ([n, d]: [number, number]): Fraction => new Fraction(n, d);

/**
 * A planning run's result made from the core's answer alone, with no simulation context. Identity (I1 to I9): one fresh registry
 * of the config a run, and every EntityId of the run its object (the final history's keys, the transfer map's keys, each swing
 * distribution's and each inserter clock's id), each count's entity and each output the registry's entity, the
 * plan's rate the run's target, `swing_counts` the plan's transfer map. The three marks of the plan through their setters.
 * The context handed out answers `entity_registry` and `machines` only. The state transitions as `builtRunOf` makes them.
 */
function planningRunOf(config: Config, options: RunOptions, answer: any, derive: RunDerivations): BuildRun {
    if (options.exact_window_cycle !== undefined) {
        throw new Error("a planning run with a window cycle of its own (outside the planning contract)");
    }
    // one fresh registry of the config a run: every id object of the run is its registry's (I1); never `worldOf`'s kept one.
    // The outputs are its entities, and the context handed out answers its registry and machines: no simulation context
    const registry = createEntityRegistryFromConfig(config);
    const world = worldOfRegistry(registry);
    const entityOf = (id: string): Entity => {
        const entity = registry.get(id);
        if (entity === undefined) throw new Error(`planning: ${id} is not in the config's registry`);
        return entity;
    };
    const idOf = (id: string): EntityId => entityOf(id).entity_id;
    const fields = decoded(answer.fields);
    const plan_member = decoded(answer.output_cycle_plan);
    const marks = decoded(answer.plan_marks);
    const transfer_plan = decoded(answer.transfer_plan);
    if (plan_member === undefined || plan_member.refused !== undefined) throw new Error(`planning: output_cycle_plan ${JSON.stringify(plan_member)?.slice(0, 80)}`);
    if (marks === undefined || marks.refused !== undefined) throw new Error("planning: plan_marks not given");
    if (transfer_plan.crafting_shares?.refused !== undefined) throw new Error(`planning: crafting_shares refused: ${transfer_plan.crafting_shares.refused}`);

    // the target: one object for the run and its plan (I8)
    const target_production_rate = TargetProductionRate.fromConfig(config.setpoint);
    // the transfer map in the plan's order: `serializable_transfer_plan`'s entities with `plan_marks.transfer_counts`
    const counts = new Map<string, { total: [number, number]; needed?: [number, number] }>(
        (marks.transfer_counts as [string, [number, number], [number, number] | undefined][]).map(([id, total, needed]) => [id, { total, needed }]));
    const entries: [EntityId, EntityTransferCount][] = (transfer_plan.serializable_transfer_plan.entities as any[]).map(e => {
        const c = counts.get(e.entity_id);
        if (c === undefined) throw new Error(`planning: plan_marks has no counts of ${e.entity_id}`);
        const value = {
            entity: entityOf(e.entity_id),
            item_transfers: (e.item_transfers as any[]).map(t => ({ item_name: t.item_name, transfer_count: new Fraction(t.numerator, t.denominator) })),
            total_transfer_count: pairOf(c.total),
            ...(c.needed !== undefined && { needed_transfer_count: pairOf(c.needed) }),
            stack_size: e.stack_size,
        } as EntityTransferCount;
        return [idOf(e.entity_id), value];
    });
    if (entries.length !== marks.transfer_counts.length) throw new Error("planning: plan_marks and the transfer plan hold other entities");
    const entity_transfer_map = new EntityTransferCountMap(entries);
    // the swing distribution in the transfer map's order (the member sends it sorted by id), each entity's id the map's key (I5)
    let swing_distribution: SwingDistributionMap | undefined;
    if (plan_member.swing_distribution !== undefined) {
        const by_id = new Map<string, unknown>(plan_member.swing_distribution);
        swing_distribution = new Map();
        for (const [key, value] of entries) {
            const swings = by_id.get(key.id);
            if (swings === undefined) throw new Error(`planning: swing_distribution has no ${key.id}`);
            swing_distribution.set(key.id, { entity_id: key, swings_per_subcycle: swings,
                total_swings: Math.round(value.total_transfer_count.multiply(plan_member.cycle_multiplier).toDecimal()),
                cycle_multiplier: plan_member.cycle_multiplier } as any);
        }
        if (swing_distribution.size !== by_id.size) throw new Error("planning: swing_distribution holds an entity the plan does not");
    }
    const total_duration_ticks = pairOf(plan_member.total_duration_ticks);
    const exact = target_production_rate.exact_setpoint;
    const output_cycle_plan: OutputCyclePlan = {
        total_duration: Duration.ofTicks(total_duration_ticks.toDecimal(), exact && ratioOf(total_duration_ticks)),
        total_duration_ticks,
        entity_transfer_map,
        production_rate: target_production_rate,
        fractional_swings_enabled: plan_member.fractional_swings_enabled,
        ...(swing_distribution !== undefined && { swing_distribution, cycle_multiplier: plan_member.cycle_multiplier }),
        terminal_swing_count_overridden: plan_member.terminal_swing_count_overridden,
    };
    // the three marks, through their setters
    if (marks.fractional_start !== undefined) derive.setFractionalStart(output_cycle_plan, pairOf(marks.fractional_start));
    if (marks.planned_terminal_swing_count !== undefined) setPlannedTerminalSwingCount(output_cycle_plan, marks.planned_terminal_swing_count);
    if (marks.planned_with_fractional_swings === true) markPlannedWithFractionalSwings(output_cycle_plan);

    // the plan's window cycle as `runWindowCyclesOf` makes it for a run with no window cycle of its own; the run's is the one
    // stated where it states one (`window_cycle_ticks`, else the timeline's: unclocked-run.ts, `window_cycle_ticks ?? timeline's`)
    const recipe_lcm: number = transfer_plan.recipe_lcm;
    const period = exact ? composedPeriod(total_duration_ticks, recipe_lcm, exact) : undefined;
    const planned = Duration.ofTicks(period?.toDecimal() ?? OutputCyclePlan.ticksOfCycles(output_cycle_plan, recipe_lcm));
    if (period) planned.exact_ticks = ratioOf(period);
    if (planned.ticks !== plan_member.window_cycle_ticks) throw new Error(`planning: window cycle ${planned.ticks} against the core's ${plan_member.window_cycle_ticks}`);
    const stated = options.window_cycle_ticks ?? options.timeline_recording?.window_cycle_ticks;
    const duration = stated === undefined ? planned : durationOf(stated, options);

    // the outputs by id, the fresh registry's entities (static facts only: unclocked-run.ts `RunOutputCycle`)
    const inserterOf = (id: string): Inserter => {
        const entity = entityOf(id);
        if (!Entity.isInserter(entity)) throw new Error(`planning: ${id} is no inserter`);
        return entity;
    };
    const machineOf = (id: string): Machine => {
        const entity = entityOf(id);
        if (!Entity.isMachine(entity)) throw new Error(`planning: ${id} is no machine`);
        return entity;
    };
    const all_output_inserters: Inserter[] = (plan_member.all_output_inserters as string[]).map(inserterOf);
    const output_inserters: Inserter[] = (plan_member.output_inserters as string[]).map(inserterOf);
    const output_machine_state_machines: Machine[] = (plan_member.output_machines as string[]).map(machineOf);

    // the final history keyed by the registry's ids (I1)
    const history = new Map<EntityId, InventoryTransfer[]>();
    for (const [id, rows] of decoded(answer.final_history) as [string, unknown[][]][]) {
        history.set(idOf(id), rows.map((row): InventoryTransfer => {
            const [item_name, start, end, amount] = row as [string, number, number, number];
            if (row.length === 4) return { item_name, tick_range: OpenRange.from(start, end), amount };
            if (row.length !== 5) throw new Error(`the core's final history: a row of ${row.length} elements`);
            const before_run = row[4] as number | null;
            return { item_name, tick_range: OpenRange.from(start, end), amount, pickup_tick_before_run: before_run === null ? undefined : before_run };
        }));
    }
    const clocks = (fields.inserter_clocks ?? {}) as Record<string, { kind: InserterClock["kind"]; modulus: number; own_clock: boolean; window: { start: number; end: number } }>;
    const inserter_clocks = new Map<string, InserterClock>(Object.entries(clocks).map(([id, c]) => [id, {
        inserter_id: idOf(id), kind: c.kind, modulus: c.modulus, own_clock: c.own_clock, window: OpenRange.from(c.window.start, c.window.end),
    }]));
    // the late output hands in the order the controls were made, the context's inserters' (`orderInsertersDownstreamFirst` of the
    // registry's; the member sends them sorted as text)
    const inserter_order = new Map(orderInsertersDownstreamFirst(registry.getAll().filter(Entity.isInserter), inserter => inserter)
        .map((it, at) => [it.entity_id.id, at]));
    const late_ids = transfer_plan.late_output_hands as string[];
    for (const id of late_ids) if (!inserter_order.has(id)) throw new Error(`planning: late_output_hands: ${id} is no inserter of the context`);
    // the crafting shares in the registry's machine order, as `plannedCraftingShares` makes them (the member sends them sorted as text)
    const registry_order = new Map(registry.getAll().map((e, at) => [e.entity_id.id, at]));
    const shares = transfer_plan.crafting_shares as [string, unknown][];
    for (const [id] of shares) if (!registry_order.has(id)) throw new Error(`planning: crafting_shares: ${id} is not in the registry`);
    const late = transfer_plan.late_output_hands_check;
    const run = {
        clock_tick_at_start: fields.clock_tick_at_start,
        every_clock_runs_through: fields.every_clock_runs_through,
        simulation_context: contextOf(world),
        target_production_rate,
        output_machine_state_machines,
        output_inserters,
        all_output_inserters,
        output_inserter_ids: new Set(plan_member.all_output_inserters as string[]),
        output_cycle_plan,
        swing_counts: entity_transfer_map,
        recipe_lcm,
        computed_lcm: transfer_plan.computed_lcm,
        serializable_transfer_plan: transfer_plan.serializable_transfer_plan,
        crafting_shares: new Map([...shares].sort((a, b) => registry_order.get(a[0])! - registry_order.get(b[0])!)),
        always_enabled_by_config: derive.alwaysEnabledByConfig(config),
        inserter_clocks,
        duration,
        recorded_duration: Duration.ofTicks(fields["recorded_duration.ticks"]),
        ticks_simulated: fields.ticks_simulated,
        state_repeat: fields.state_repeat,
        final_history: new InventoryTransferHistory(history),
        state_transition_history: transitionsOf(world, answer.transitions),
        fuel_levels: undefined,
        // `simulateClockOnly`'s run from a named start records its stock, as `builtRunOf` takes it
        machine_stock: options.machine_stock === true ? stockOf(answer.stock) : undefined,
        ...(fields.output_dropped_at_first_tick !== undefined && { output_dropped_at_first_tick: fields.output_dropped_at_first_tick }),
        timeline_recording: options.timeline_recording === undefined ? undefined
            : timelineOf(registry,options.timeline_recording, target_production_rate.copies, decoded(answer.timeline_recording)),
        stability_check: fields.stability_check,
        total_expected_output: fields.total_expected_output,
        used_terminal_swing_count: fields.used_terminal_swing_count,
        disturbance_trial: fields.disturbance_trial,
        pickups_from_the_take: fields.pickups_from_the_take,
        late_output_hands: new Set([...late_ids].sort((a, b) => inserter_order.get(a)! - inserter_order.get(b)!)),
        ...(late !== undefined && { late_output_hands_check: late }),
    };
    return run as unknown as BuildRun;
}

/** The core's loops of a run, through the ledger's own bookkeeping (`beginTickLoop`), one loop each as TypeScript's steps begin them */
export function feedTheLoops(loops: Record<string, number | null | undefined>): void {
    const order: [TickLoop, number | null | undefined][] = [["prepare_step", loops.prepare], ["prepare_step", loops.backpressure_prepare],
        ["prepare_step", loops.fill], ["warmup_step", loops.warm_up], ["simulate_step", loops.span], ["simulate_step", loops.extra_span],
        ["loss_trials", loops.loss]];
    for (const [loop, ticks] of order) {
        if (ticks === null || ticks === undefined) continue;
        beginTickLoop(loop, () => ticks)?.close();
    }
}

/** The core's warm-up shadow, through the ledger's own `beginShadow`, where a ledger is open (as `shadowOfOutputs` begins it) */
export function feedTheShadow(shadow: unknown): void {
    if (!tickLedgerOn() || shadow === undefined) return;
    const s = decoded(shadow) as { window_cycle_ticks: number; asked: number; warm_up: number[][]; judged: number[] | null; row: { outcome: string } };
    const queue: number[][] = [...s.warm_up];
    const outputs = s.row.outcome === "no_output" ? 0 : Math.max(1, s.warm_up[0]?.length ?? 1);
    const watch = beginShadow(s.window_cycle_ticks, s.asked, outputs, () => queue.shift()!);
    if (watch === undefined) return;
    if (watch.warm_up !== undefined) {
        for (let cycle = 1; cycle < s.warm_up.length; cycle++) watch.warm_up.cycle_ended();
        const judged = s.judged;
        queue.push(new Array<number>(judged?.length ?? outputs).fill(0));
        if (judged !== null) queue.push(judged);
        const recorder = watch.judged(() => judged === null ? 0 : s.window_cycle_ticks);
        if (judged !== null) recorder?.record();
    }
    watch.finish();
}

/** The core's fill reports, to whoever watches the fills (`reportFill`) */
export function feedTheFills(fills: unknown[] | undefined): void {
    for (const fill of fills ?? []) reportFill(decoded(fill) as FillReport);
}

// ---- the second shadow's compare ----

/** One difference: where (a path from the member), and both values as short texts */
export interface Difference {
    member: string;
    at: string;
    ts: string;
    core: string;
}

const MAX_DEPTH = 48;

function reasonTextOrNone(id: number): string {
    try {
        return reasonText(id);
    } catch {
        return "<no reason>";
    }
}

function shortText(value: unknown): string {
    if (typeof value === "number") return Object.is(value, -0) ? "-0" : String(value);
    if (typeof value === "string") return JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}...` : value);
    if (value === undefined || value === null || typeof value === "boolean") return String(value);
    if (typeof value === "function") return "<function>";
    if (ArrayBuffer.isView(value)) return `${value.constructor.name}(${(value as unknown as ArrayLike<number>).length})`;
    if (Array.isArray(value)) return `Array(${value.length})`;
    if (value instanceof Map) return `Map(${value.size})`;
    if (value instanceof Set) return `Set(${value.size})`;
    const name = Object.getPrototypeOf(value)?.constructor?.name ?? "null-prototype";
    return `${name} {${Object.keys(value as object).slice(0, 8).join(",")}}`;
}

/**
 * The differences of two values, exact: numbers by Object.is (the double's bits, -0 apart from 0), strings and booleans by
 * ===, arrays and typed arrays by kind, length and item, Maps and Sets in their order (keys compared as values), any other
 * object by its prototype and its own keys in their order (a member present as undefined differs from one absent).
 */
function deep(ts: unknown, core: unknown, member: string, at: string, out: Difference[], depth: number, seen: WeakMap<object, unknown>, limit: number): void {
    if (out.length >= limit || Object.is(ts, core)) return;
    const differ = (where: string, a: unknown = ts, b: unknown = core) => { out.push({ member, at: where, ts: shortText(a), core: shortText(b) }); };
    if (typeof ts !== typeof core || ts === null || core === null || typeof ts !== "object") {
        if (typeof ts === "function" && typeof core === "function") return;
        differ(at);
        return;
    }
    if (depth > MAX_DEPTH) return differ(`${at} (deeper than ${MAX_DEPTH})`);
    const a = ts as object, b = core as object;
    if (seen.get(a) === b) return;
    seen.set(a, b);
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return differ(`${at} (class)`);
    if (ArrayBuffer.isView(a)) {
        const x = a as unknown as ArrayLike<number>, y = b as unknown as ArrayLike<number>;
        if (x.length !== y.length) return differ(`${at}.length`, x.length, y.length);
        // a reason column holds numbers of the process's reason table: its texts are shown
        const shown = (id: number) => a instanceof Uint32Array && at.endsWith(".reason") ? `${id} ${JSON.stringify(reasonTextOrNone(id))}` : id;
        for (let index = 0; index < x.length; index++) {
            if (!Object.is(x[index], y[index])) return differ(`${at}[${index}]`, shown(x[index]), shown(y[index]));
        }
        return;
    }
    if (Array.isArray(a)) {
        const y = b as unknown[];
        if (a.length !== y.length) differ(`${at}.length`, a.length, y.length);
        for (let index = 0; index < Math.min(a.length, y.length); index++) deep(a[index], y[index], member, `${at}[${index}]`, out, depth + 1, seen, limit);
        return;
    }
    if (a instanceof Map) {
        const y = b as Map<unknown, unknown>;
        if (a.size !== y.size) differ(`${at}.size`, a.size, y.size);
        const xs = [...a.entries()], ys = [...y.entries()];
        for (let index = 0; index < Math.min(xs.length, ys.length); index++) {
            deep(xs[index][0], ys[index][0], member, `${at}<key ${index}>`, out, depth + 1, seen, limit);
            deep(xs[index][1], ys[index][1], member, `${at}<${index}>`, out, depth + 1, seen, limit);
        }
        // and, below, its own members (a Map's subclass keeps some: InventoryTransferHistory's ticks_before_run)
    } else if (a instanceof Set) {
        const y = b as Set<unknown>;
        if (a.size !== y.size) differ(`${at}.size`, a.size, y.size);
        const xs = [...a.values()], ys = [...y.values()];
        for (let index = 0; index < Math.min(xs.length, ys.length); index++) deep(xs[index], ys[index], member, `${at}{${index}}`, out, depth + 1, seen, limit);
    }
    const xs = Object.keys(a), ys = Object.keys(b);
    if (xs.join(",") !== ys.join(",")) differ(`${at} (keys)`, xs.join(","), ys.join(","));
    for (const key of xs) {
        if (!ys.includes(key)) continue;
        deep((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], member, `${at}.${key}`, out, depth + 1, seen, limit);
    }
}

/** The differences of two values by the second shadow's exact compare (`deep`), at most `limit` */
export function valueDifferences(ts: unknown, core: unknown, member: string, limit = 3): Difference[] {
    const out: Difference[] = [];
    deep(ts, core, member, member, out, 0, new WeakMap(), limit);
    return out;
}

/**
 * The second shadow: TypeScript's run against the one built from the core's answer, member by member (the members of
 * `SKIPPED_MEMBERS` left out by name), and what callers read off the context through `trialRunOf`, whole. At most `limit`
 * differences a member.
 */
export function runDifferences(ts: BuildRun, built: BuildRun, derive: Pick<RunDerivations, "trialRunOf">, limit = 3): Difference[] {
    const out: Difference[] = [];
    // a run asked without its final history and transitions (`builtRunOf`'s `unread`): those members, and what `trialRunOf`
    // makes of them, are left out by name; every other member is compared as always
    const unread = isUnreadValue((built as unknown as Record<string, unknown>).final_history);
    const skipped = new Set<string>([...SKIPPED_MEMBERS, ...(unread ? UNREAD_RUN_MEMBERS : [])]);
    const skipped_trial = new Set<string>(unread ? UNREAD_TRIAL_MEMBERS : []);
    const xs = Object.keys(ts), ys = Object.keys(built);
    if (xs.join(",") !== ys.join(",")) out.push({ member: "(keys)", at: "", ts: xs.join(","), core: ys.join(",") });
    for (const key of xs) {
        if (skipped.has(key)) continue;
        const of_member: Difference[] = [];
        deep((ts as unknown as Record<string, unknown>)[key], (built as unknown as Record<string, unknown>)[key], key, key, of_member, 0, new WeakMap(), limit);
        out.push(...of_member);
    }
    let trial_ts: TrialRun | undefined, trial_core: TrialRun | undefined;
    try {
        trial_ts = derive.trialRunOf(ts);
        trial_core = derive.trialRunOf(built);
    } catch (error) {
        out.push({ member: "trialRunOf", at: "threw", ts: trial_ts === undefined ? "threw" : "made", core: String(error instanceof Error ? error.message : error) });
    }
    if (trial_ts !== undefined && trial_core !== undefined) {
        for (const key of Object.keys(trial_ts)) {
            if (skipped_trial.has(key)) continue;
            const of_member: Difference[] = [];
            deep((trial_ts as unknown as Record<string, unknown>)[key], (trial_core as unknown as Record<string, unknown>)[key], `trialRunOf.${key}`, `trialRunOf.${key}`, of_member, 0, new WeakMap(), limit);
            out.push(...of_member);
        }
        const xt = Object.keys(trial_ts), yt = Object.keys(trial_core);
        if (xt.join(",") !== yt.join(",")) out.push({ member: "trialRunOf (keys)", at: "", ts: xt.join(","), core: yt.join(",") });
    }
    return out;
}
