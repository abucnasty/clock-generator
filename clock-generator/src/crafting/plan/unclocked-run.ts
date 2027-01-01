import { laneHandRoomTrial, trialWithLoopWindows, type OutOfLoopPhaseReuse } from "../trial/trial-windows";
import { completedAsBuiltCheck, verifiedCheck, type AsBuiltRun, type CompactAsBuiltRun } from "../trial/trial-as-built";
import { itemLabel } from '../../data/item-ref';
import type { ItemRef } from '../../data/item-ref';
import { withOutputLinesFrom } from './core-result';
import assert from '../../common/assert';
import { CodedError, reasonOf } from '../run-log/maker-log';
import type { WitnessProgram } from './witness-feed-gates';
import { corePrepare } from './core-check';
import type { Config } from '../../config';
import { splitterRouteNoteOf } from '../../config/splitter-feeds';
import { InserterClock, byProductFeedWindows, byProductRoomTicks, fuelOnlyInserters, ownWindowClocks, unplannedInserterClocks, unusedMachineClocks } from '../sequence/unplanned-inserter-clock';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import { OpenRange } from '../../data-types';
import { Entity, ReadableEntityRegistry, handSizeFor } from '../../entities';
import Fraction from '../../data-types/fraction';
import {
    createSignalPerInserterBlueprint, createWitnessBlueprint, mergedClockTicks, SignalPerInserterBlueprint, splitClockWindows,
    SubtickClock, windowMap, withWitnessDeciderOrder, type TurnGroup,
} from '../installation';
import type { FactorioBlueprint } from '../../blueprints/blueprint';
import { CraftingMargin, RandomAmountMargin, randomAmountMargins } from '../candidates/random-margins';
import { EXHAUST_CHECK_WINDOW_CYCLES } from '../candidates/exhaust';
import type { WindowTransferHistory } from '../sequence/inventory-transfer-history';
import { default_logger, type Logger } from '../../common/logger';
import { FuelPlan, fuelPlan } from '../explain/fuel-view';
import { serializeTransferHistory } from '../sequence/transfer-history-serializer';
import { toPortable } from '../sequence/compact-history';
import { laneFactsOfConfig } from '../../entities/traits/build-traits';
import { everyInputLaneIsDeadEnd } from '../../entities/traits/lane-ends';
import type { TimeStudyWindowsReport } from '../candidates/time-study-windows';
import type { SearchReport } from '../candidates/search';
import { ClockBelt, backpressureHandTicks, fuelRoomTicks, laneHandRoomTicks, withWindowsAtLeast, withWindowsLengthened } from '../clock/clock';
import { subtickClockForWindowCycle } from '../../common/subtick-window-cycle';
import { chestDrillClockLine, chestDrillWindows } from '../generate/chest-drill-windows';
import { withFindProductionTrial, withdrawFindCheck } from '../run-log/find-production-preview';
import { AlwaysOnReason, alwaysOnReasonsOf, classifyEntities, machineDrillReasonText } from '../clock/enable-control-router';
import { withTickPurpose } from '../run-log/tick-ledger';
import { AS_BUILT_START_PHASES, runClockOnBuild, startPhaseProofOn } from '../trial/trial-core';
import { machineLoopsOf } from '../candidates/loop-windows';
import { FREE_RUNNING_CHECK_TICKS } from '../trial/trial-long-run';
import { fractionalSwingsOf, serializeInserterClocks } from './unclocked-run-types';
import type { BlueprintGenerationResult, ClockOnlyRun, FractionalSwings, FuelConsumptionView, GenerateClockOptions } from './unclocked-run-types';
import { cargoWindows, clockedByConfig, maxSwingsPossibleOf, outputsOfBuild, serializeClockWindows, withInserterClocks } from './unclocked-run-helpers';
import { machineFactsOfRegistry, unclockedRun, windowsInBlueprint, windowTransferHistory } from './unclocked-run-build';
import type { TrialRun, UnclockedRun } from './unclocked-run-build';


/** The clock of a plan: the plan's windows with the room they get, and the belt that makes it for */
export interface PlannedClock {
    windows: Map<string, OpenRange[]>;
    /** The belt the clock is made for; null when no inserter with windows picks up from a belt */
    belt: ClockBelt | null;
    /**
     * The room for one more hand of every inserter that picks up from a belt (see laneHandRoomTicks), added after its
     * windows or inside them already, and given to windows made anew from a run of the build (observed windows);
     * empty when the clock goes without
     */
    lane_hand_room: Map<string, number>;
    /** Ticks added to each window of an inserter that takes fuel off a belt as well as an ingredient (see fuelRoomTicks) */
    fuel_hand_room: Map<string, number>;
    /** A clock-only check already run on exactly `windows` (by the room's trial), which checkedClock reuses */
    as_built_run: AsBuiltRun | null;
    /** The groups that take turns in the windows, which the blueprint lays its combinators out by; absent where the windows are not in groups */
    turns?: TurnGroup[];
    /** The room of the windows that carry a random amount, where there are any (see randomAmountMargins) */
    random_margins?: { windows: RandomAmountMargin[]; crafting: CraftingMargin[] };
}

/**
 * The windows of the plan with the room a clock gets: room for one more hand on a belt as the option asks
 * (`lane_hand_room`: the trial keeps it unless the clock-only check gets worse with it, which costs a check), room for
 * a hand of fuel where asked for, and on a lane with backpressure as long as a hand takes. The belt the clock
 * is made for is read off the config's lanes.
 */
export function clockOfPlan(plan: UnclockedRun, options: Pick<GenerateClockOptions, "lane_hand_room" | "fuel_hand_room"> = {},
    roomCandidateQualifies?: (windows: Map<string, OpenRange[]>) => boolean): PlannedClock {
    return clockOfWindows(plan, plan.unslacked_windows, options, roomCandidateQualifies);
}

/**
 * The room for one more hand of each inserter with windows that picks up from a belt, where every one of its windows
 * read off the planning run stays open at least the room's ticks after the last pickup in it ends: the late hand the
 * room is there for then fills inside the window, and the ticks added after it would only let the arm, back from its
 * last drop, start a hand the plan does not have. Null where a window does not.
 *
 * A belt-fed window ends a rotation before its last hand's arm is back at the belt (`windowsFromHistory`), and the hand
 * took its last stack a rotation, a drop and a tick before that: the window stays open its rotation, its drop and a tick
 * after its last pickup, whatever the pickup took. A window none of whose hands start in it holds nothing known.
 */
export function handRoomInsideWindows(plan: UnclockedRun): Map<string, number> | null {
    const { run: { entity_registry, final_history }, unslacked_windows } = plan;
    const room = laneHandRoomTicks(entity_registry);
    const transfers = new Map(Array.from(final_history.entries(), ([id, it]) => [id.id, it] as const));
    const inside = new Map<string, number>();
    for (const [id, ranges] of unslacked_windows) {
        const ticks = room.get(id) ?? 0;
        if (ranges.length === 0 || ticks === 0) continue;
        const inserter = entity_registry.getAll().find(entity => entity.entity_id.id === id);
        if (inserter === undefined || !Entity.isInserter(inserter)) return null;
        const rotation = inserter.animation.rotation.ticks, drop = inserter.animation.drop.ticks;
        const hands = transfers.get(id) ?? [];
        for (const range of ranges) {
            const own = hands.filter(hand => hand.pickup_tick_before_run === undefined
                && hand.tick_range.start_inclusive >= range.start_inclusive && hand.tick_range.start_inclusive <= range.end_inclusive);
            if (own.length === 0) return null;
            const last_pickup = Math.max(...own.map(hand => hand.tick_range.end_inclusive - 2 * rotation - drop - 1));
            if (range.end_inclusive - last_pickup < ticks) return null;
        }
        inside.set(id, ticks);
    }
    return inside.size > 0 ? inside : null;
}

/**
 * The clock of windows made for a plan, with the room a clock gets (see `clockOfPlan`): the windows read off the planning
 * run, or windows made for its plan another way (by arithmetic, batched-arithmetic.ts)
 */
export function clockOfWindows(
    plan: UnclockedRun,
    unslacked_windows: Map<string, OpenRange[]>,
    options: Pick<GenerateClockOptions, "lane_hand_room" | "fuel_hand_room"> = {},
    roomCandidateQualifies?: (windows: Map<string, OpenRange[]>) => boolean,
): PlannedClock {
    const { config, logger, run: { entity_registry, duration, total_expected_output } } = plan;
    const window_cycle = duration.exact_ticks ?? duration.ticks;
    const full_lane_hand_room = laneHandRoomTicks(entity_registry);
    // on a window cycle of part ticks the room is added only where the clock does not hold without it, asked for always or not
    const asked = options.lane_hand_room ?? "trial";
    const mode = asked === "always" && !Number.isInteger(duration.ticks) ? "trial" : asked;
    // the room the planning run's windows hold already, after the last pickup of each: none is added to them
    const inside = mode === "inside" && unslacked_windows === plan.unslacked_windows ? handRoomInsideWindows(plan) : null;
    if (mode === "inside" && inside === null) {
        throw new Error("room for one hand inside the enable windows is only for the unclocked run's enable windows that hold it");
    }
    // the room a clock made again for its fuel gets (fuelRoomTicks): a hand of fuel's, or the delayed hand's on top of
    // the room for one hand
    const fuel_hand_room = options.fuel_hand_room && Number.isInteger(duration.ticks)
        ? new Map(Array.from(fuelRoomTicks(entity_registry))
            .filter(([key]) => (unslacked_windows.get(key)?.length ?? 0) > 0))
        : new Map<string, number>();
    // where a lane has backpressure every window of an inserter that takes from it lasts as long as a hand takes from the
    // lanes at rest at the belt's speed, and the room for one more hand is added after that.
    const backpressure_hand_ticks = backpressureHandTicks(entity_registry);
    const with_hand_room = withWindowsAtLeast(withWindowsLengthened(unslacked_windows, new Map([...byProductRoomTicks(entity_registry), ...fuel_hand_room]), window_cycle), backpressure_hand_ticks, window_cycle);
    const feed_windows = Array.from(byProductFeedWindows(entity_registry, duration.ticks)).filter(([id]) => with_hand_room.has(id));
    const set_windows = new Map([...cargoWindows(config, entity_registry, duration.ticks), ...feed_windows]);
    const base_windows = set_windows.size === 0 ? with_hand_room : new Map([...with_hand_room, ...set_windows]);
    for (const id of set_windows.keys()) full_lane_hand_room.delete(id);
    const trial = mode === "trial" ? decideRoom() : null;
    function decideRoom() {
        // A draft can use the usual comparison only with windows that have passed their physical screen.
        if (roomCandidateQualifies !== undefined && Array.from(full_lane_hand_room.values()).some(ticks => ticks !== 0)) {
            const with_room = withWindowsLengthened(base_windows, full_lane_hand_room, window_cycle);
            if (!roomCandidateQualifies(with_room)) return { helps: false, verified: null };
            if (!roomCandidateQualifies(base_windows)) return { helps: true, verified: null };
        }
        return laneHandRoomTrial(config, base_windows, full_lane_hand_room, duration.ticks, total_expected_output, logger,
            fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks));
    }
    const use_lane_hand_room = mode === "always" || (trial !== null && trial.helps);
    const added = use_lane_hand_room ? full_lane_hand_room : new Map<string, number>();
    const belt = clockBeltOf(config, entity_registry, set_windows.size === 0 ? unslacked_windows : base_windows);
    // the trial already checked the windows with the room: its run is handed over, with the exact map it ran on
    const verified = use_lane_hand_room ? trial?.verified ?? null : null;
    const windows = verified !== null ? verified.windows : withWindowsLengthened(base_windows, added, window_cycle);
    // the room the windows have, added after them or inside them already
    const lane_hand_room = inside ?? added;
    // the windows that carry a result that comes by chance get room for its spread (a target that counts an item destroyed)
    const room = withRoomForRandomAmounts(plan, windows);
    return { windows: room.windows, belt, lane_hand_room, fuel_hand_room,
        as_built_run: room.windows === windows ? verified?.run ?? null : null,
        ...(room.random_margins !== undefined && { random_margins: room.random_margins }) };
}

/**
 * The belt a clock of the config is made for: backed up where every input lane is a dead end, else moving; null when no
 * inserter with windows picks up from a belt
 */
export function clockBeltOf(config: Config, entity_registry: ReadableEntityRegistry, windows: ReadonlyMap<string, OpenRange[]>): ClockBelt | null {
    const belt_fed = entity_registry.getAll().some(entity => Entity.isInserter(entity) && (windows.get(entity.entity_id.id)?.length ?? 0) > 0
        && Entity.isBelt(entity_registry.getEntityByIdOrThrow(entity.source.entity_id)));
    return !belt_fed ? null : everyInputLaneIsDeadEnd(config, laneFactsOfConfig(config)) ? { kind: "backed_up" } : { kind: "moving" };
}

/**
 * A clock's windows with room for the spread of the results that come by chance (see randomAmountMargins): the windows
 * of the inserters that take such a result out of where a machine places it are lengthened by whole swings where they
 * have less room than a window cycle gives over its mean in all but 1 in 740 window cycles (the binomial's quantile at
 * RANDOM_MARGIN_LEVEL). The same windows, and no margins, for any other build.
 */
export function withRoomForRandomAmounts(plan: UnclockedRun, windows: Map<string, OpenRange[]>): {
    windows: Map<string, OpenRange[]>;
    random_margins?: { windows: RandomAmountMargin[]; crafting: CraftingMargin[] };
} {
    const { logger, run: { output_cycle_plan, entity_registry, duration, recipe_lcm } } = plan;
    const margins = randomAmountMargins(output_cycle_plan, entity_registry, windows, duration.ticks, recipe_lcm);
    if (margins.margins.length === 0 && margins.crafting.length === 0) {
        return { windows };
    }
    const added = margins.margins.filter(it => it.added_hands > 0);
    for (const margin of added) {
        logger.log(`Machine ${margin.machine_id}: the enable windows of ${margin.inserter_ids.join(", ")} get ${margin.added_hands} hand(s) `
            + `of room each for ${itemLabel(margin.item)}: ${margin.room_items} over the ${margin.expected_items} a period brings on average, `
            + `against ${margin.needed_items.toFixed(1)} needed`);
    }
    return { windows: added.length === 0 ? windows : margins.windows, random_margins: { windows: margins.margins, crafting: margins.crafting } };
}

/** What a clock's export carries beyond the plan and its windows */
interface ClockExportExtras {
    witness_program?: WitnessProgram;
    /**
     * The run whose histories the result carries, when it is not the planning run: observed windows are what the
     * inserters did in a trial of the clock, so that trial is the run shown
     */
    histories?: TrialRun;
    clock_only_run?: ClockOnlyRun;
    loop_windows?: BlueprintGenerationResult["loop_windows"];
    search?: SearchReport;
    derived_clock_windows?: TimeStudyWindowsReport;
    /** Item names for the blueprint in place of the plan's: identical windows and items share one combinator */
    item_names?: ReadonlyMap<string, ItemRef[]>;
    /** In place of the clock's: observed windows are what the inserters did, fuel hands included, so they have none */
    fuel_hand_room_ticks?: Record<string, number>;
    /** The inserters the strategy that made the windows left without one, with its reason */
    left_open?: ReadonlyMap<string, AlwaysOnReason>;
    /** A maker's check on the final counter windows and own clocks, before creating the blueprint. */
    validateWindows?: (windows: Map<string, OpenRange[]>, inserter_clocks: ReadonlyMap<string, InserterClock>) => void;
    /** Older tightening tasks send windows without a blueprint. Count their export using the confirmed wiring and fuel clocks. */
    count_baseline?: {
        windows: () => Map<string, OpenRange[]>;
        receive: (count: () => number) => void;
    };
}

export function clockWindowsForExport(plan: UnclockedRun, windows: Map<string, OpenRange[]>,
    options: Pick<GenerateClockOptions, "fuel_consumption_view" | "modulo_blueprint">, report_drills = false) {
    const { ticks, exact_ticks } = plan.run.duration;
    const chest_drill_clock = chestDrillWindows(plan.config, windows, ticks, exact_ticks);
    if (report_drills) for (const drill of chest_drill_clock.drills) plan.logger.log(chestDrillClockLine(drill));
    const fuel = settledFuelClocks(plan, chest_drill_clock.windows, options);
    return { ...fuel, chest_drill_clock, clock_windows: withInserterClocks(chest_drill_clock.windows, fuel.inserter_clocks, ticks) };
}

/**
 * Phase 1 of the router: the route of every inserter and drill, whose Lefts are the clock's reasons (enable-control-router.ts).
 * Throws EntityRouteError for one that swung in the plan and has neither a window nor a reason.
 */
export function exportedAlwaysOnReasons(plan: UnclockedRun, clock_windows: ReadonlyMap<string, OpenRange[]>,
    inserter_clocks: ReadonlyMap<string, InserterClock>, chest_drills: Parameters<typeof classifyEntities>[1]["chest_drills"],
    left_open: ReadonlyMap<string, AlwaysOnReason> = new Map()) {
    return alwaysOnReasonsOf(classifyEntities(plan.run.entity_registry, {
        hasWindows: id => clock_windows.has(id),
        inserterClock: id => inserter_clocks.get(id),
        chest_drills,
        clocked_by_config: clockedByConfig(plan.config),
        override: plan.run.always_enabled_by_config,
        left_open,
        swung: new Set(Array.from(plan.run.final_history.entries()).filter(([, transfers]) => transfers.length > 0).map(([entity_id]) => entity_id.id)),
    }));
}

type RebuiltClockBlueprints = Pick<BlueprintGenerationResult, "blueprint" | "schedule" | "modulo_blueprint" | "modulo_schedule">;

// Alternatives may add provenance by spreading a result. The blueprint keeps the export's inputs through those copies.
const window_exporters = new WeakMap<FactorioBlueprint, (windows: Map<string, OpenRange[]>) => RebuiltClockBlueprints>();

/** Rebuild the standard export of a whole-tick clock without planning the build again. */
export function rebuildWindowBlueprints(result: BlueprintGenerationResult,
    windows: Map<string, OpenRange[]>): RebuiltClockBlueprints | undefined {
    return window_exporters.get(result.blueprint)?.(windows);
}

/**
 * Exports a clock: its blueprints (plain, modulo and subtick where they apply), its fuel clocks and the view of the
 * fuel being consumed, with the plan, the histories and the checks of the result. The fuel clocks are settled before
 * the blueprint, which exports them.
 */
export function exportClock(
    plan: UnclockedRun,
    clock: PlannedClock,
    windows: Map<string, OpenRange[]>,
    options: Pick<GenerateClockOptions, "fuel_consumption_view" | "modulo_blueprint"> = {},
    extras: ClockExportExtras = {},
): BlueprintGenerationResult {
    const { entity_ids } = plan;
    const {
        entity_registry, target_production_rate, output_cycle_plan, recipe_lcm, computed_lcm, serializable_transfer_plan,
        duration, recorded_duration, final_history, state_transition_history, stability_check, used_terminal_swing_count,
    } = plan.run;
    // the windows of the drills into chests, from their takers' as the clock-only check made them (see runAsBuiltCheck)
    const { chest_drill_clock, inserter_clocks, fuel_plan, fuel_consumption_view, clock_windows } = clockWindowsForExport(plan, windows, options, true);
    windows = chest_drill_clock.windows;
    const item_names = new Map(plan.item_names);
    for (const [key, name] of extras.item_names ?? []) {
        item_names.set(key, name);
    }
    const subtick_clock = subtickClockForWindowCycle(duration.ticks, duration.exact_ticks);

    extras.validateWindows?.(clock_windows, inserter_clocks);
    const always_on_reasons = exportedAlwaysOnReasons(plan, clock_windows, inserter_clocks, chest_drill_clock.drills, extras.left_open);

    const turns = clock.turns;
    const allow_modulo = options.modulo_blueprint !== false;
    const historyForWindows = (all_windows: Map<string, OpenRange[]>): WindowTransferHistory => {
        const clocked = withInserterClocks(all_windows, inserter_clocks, duration.ticks);
        // an inserter without a combinator keeps its windows for the router
        const scheduled = windowsInBlueprint(clocked, entity_ids, output_cycle_plan, inserter_clocks, entity_registry);
        return windowTransferHistory(scheduled, entity_ids, inserter_clocks, item_names);
    };
    const drill_reasons = Object.entries(always_on_reasons).flatMap(([id, reason]) => {
        if (!id.startsWith("drill:") || (reason.kind !== "full-duty-cycle" && reason.kind !== "machine-drill")) return [];
        const number = Number(id.slice("drill:".length));
        return [`Drill ${number} stays always enabled: ${machineDrillReasonText(reason)}`];
    });
    const blueprintForHistory = (history: WindowTransferHistory, subtick_clock?: SubtickClock, use_modulo = false): SignalPerInserterBlueprint =>
        createSignalPerInserterBlueprint(
            target_production_rate.machine_production_rate.item,
            output_cycle_plan,
            duration,
            recipe_lcm,
            history,
            entity_registry,
            subtick_clock,
            use_modulo,
            inserter_clocks,
            turns,
            drill_reasons,
        );
    const moduloBlueprintFor = (history: WindowTransferHistory) => {
        if (!allow_modulo) {
            return undefined;
        }
        const exported = blueprintForHistory(history, undefined, true);
        // only worth offering when a window repeats within the window cycle: a fuel clock alone is a modulo of the clock too
        return exported.modulo ? exported : undefined;
    };
    const subtickClockFor = (history: WindowTransferHistory) => {
        if (!subtick_clock) {
            return undefined;
        }
        const { blueprint, schedule } = blueprintForHistory(history, subtick_clock);
        return { clock: subtick_clock, blueprint, schedule };
    };

    const program = extras.witness_program;
    const compact = program === undefined || inserter_clocks.size > 0 || chest_drill_clock.drills.length > 0
        ? null : createWitnessBlueprint(program, target_production_rate.machine_production_rate.item, output_cycle_plan, entity_registry);
    if (program !== undefined && compact === null) {
        const cause = "The supply windows could not be exported with the clock.";
        throw new CodedError(cause, reasonOf("takt_witness_unproved", { cause }));
    }
    const history = compact === null ? historyForWindows(windows) : undefined;
    const { blueprint, schedule } = compact ?? blueprintForHistory(history!);
    const modulo = history === undefined ? undefined : moduloBlueprintFor(history);
    if (compact === null && schedule.inserter_combinators.length > 1
        && Number.isInteger(duration.ticks) && (duration.exact_ticks?.denominator ?? 1) === 1
        && fuel_plan === undefined && chest_drill_clock.drills.length === 0 && clock.random_margins === undefined) {
        const validate = extras.validateWindows;
        window_exporters.set(blueprint, edited => {
            validate?.(withInserterClocks(edited, inserter_clocks, duration.ticks), inserter_clocks);
            const history = historyForWindows(edited);
            const { blueprint, schedule } = blueprintForHistory(history);
            const modulo = moduloBlueprintFor(history);
            return { blueprint, schedule, modulo_blueprint: modulo?.blueprint, modulo_schedule: modulo?.schedule };
        });
    }
    const splitter_route_note = splitterRouteNoteOf(plan.config);
    const baseline = extras.count_baseline;
    if (baseline !== undefined && history !== undefined) {
        baseline.receive(() => {
            const transfers = historyForWindows(baseline.windows()).getAllTransfers();
            // The plain export supplies the shared clock, filter, lock and fuel circuitry. The window deciders are counted from the baseline.
            const plain_count = blueprint.entities.length - history.getAllTransfers().size + transfers.size;
            if (!allow_modulo) return plain_count;
            const moduli = new Set(blueprint.entities.flatMap(entity => {
                const arithmetic = entity.control_behavior?.arithmetic_conditions;
                return arithmetic?.operation === "%" && arithmetic.second_constant !== undefined ? [arithmetic.second_constant] : [];
            }));
            const fixed_moduli = moduli.size;
            for (const [id, windows] of transfers) {
                const split = splitClockWindows(windows.map(transfer => transfer.tick_range), duration.ticks, inserter_clocks.get(id.id));
                if (split !== null) moduli.add(split.modulus);
            }
            return plain_count + moduli.size - fixed_moduli;
        });
    }
    const histories: Pick<TrialRun, "simulation_duration" | "transfer_history" | "serializable_transfer_history" | "serializable_state_transition_history" | "machine_facts"> =
        extras.histories ?? {
            simulation_duration: duration,
            transfer_history: final_history,
            serializable_transfer_history: serializeTransferHistory(final_history, entity_registry, recorded_duration.ticks),
            serializable_state_transition_history: state_transition_history,
            machine_facts: machineFactsOfRegistry(entity_registry),
        };
    return {
        ...histories,
        ...(splitter_route_note !== undefined && { splitter_route_note }),
        blueprint,
        schedule,
        ...(compact === null && {
            modulo_blueprint: modulo?.blueprint,
            modulo_schedule: modulo?.schedule,
            subtick: subtickClockFor(history!),
        }),
        clock_windows: serializeClockWindows(clock_windows),
        fuel_hand_room_ticks: extras.fuel_hand_room_ticks ?? Object.fromEntries(clock.fuel_hand_room),
        ...(clock.random_margins !== undefined && { random_margins: clock.random_margins }),
        belt: clock.belt,
        output_cycle_plan,
        loop_windows: extras.loop_windows,
        search: extras.search,
        clock_only_run: extras.clock_only_run,
        fuel_consumption_view,
        unplanned_inserter_clocks: serializeInserterClocks(inserter_clocks),
        ...(plan.run.unused_machines !== undefined && { unused_machines: plan.run.unused_machines }),
        fuel_plan,
        used_lcm: recipe_lcm,
        used_terminal_swing_count,
        stability_check,
        serializable_transfer_plan,
        computed_lcm,
        derived_clock_windows: extras.derived_clock_windows,
        ...(chest_drill_clock.drills.length > 0 ? { chest_drills: chest_drill_clock.drills } : {}),
        ...(Object.keys(always_on_reasons).length > 0 ? { always_on_reasons } : {}),
    };
}

/** Longest the fuel consumption view runs, in simulated ticks */
const MAX_FUEL_VIEW_TICKS = 100_000;

/** Full hands of fuel the slowest burning machine gets through over the fuel consumption view */
const FUEL_VIEW_HANDS = 4;

/**
 * Runs the exported clock for several window cycles so a fuel inserter shows inserting. One window cycle seldom does: a hand of
 * fuel lasts a machine longer than that, and the fuel slot's limit skips the window until it has burned down. The run
 * starts at four times the longest a full hand lasts, enough for each machine to be refilled a few times, and doubles
 * while no fuel inserter swung.
 */
function fuelConsumptionView(
    config: Config,
    windows: Map<string, OpenRange[]>,
    inserter_clocks: ReadonlyMap<string, InserterClock>,
    window_cycle_ticks: number,
    logger: Logger,
    /** Run the fuel inserters on `inserter_clocks`, and not on the fuel clocks the run would make from its own plan */
    on_these_fuel_clocks: boolean,
    /** Run at least this long, as far as the longest run allows */
    min_ticks: number = 0,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): FuelConsumptionView | undefined {
    const registry = createEntityRegistryFromConfig(config);
    const fuel_inserters = fuelOnlyInserters(registry);
    const hand_lasts = Math.max(...fuel_inserters.map(inserter => {
        const machine = registry.getEntityByIdOrThrow(inserter.sink.entity_id);
        if (!Entity.isMachine(machine) || !machine.fuel_slot || !machine.fuel_consumption) {
            return 0;
        }
        return handSizeFor(inserter, machine.fuel_slot.fuel.item_name) / machine.fuel_consumption.rate_per_tick;
    }), 0);
    const max_window_cycles = Math.floor(MAX_FUEL_VIEW_TICKS / window_cycle_ticks);
    if (max_window_cycles < 1) {
        return undefined;
    }

    const fuel_inserter_ids = fuel_inserters.map(inserter => inserter.entity_id.id);
    let window_cycles = Math.min(Math.max(2, Math.ceil(FUEL_VIEW_HANDS * hand_lasts / window_cycle_ticks), Math.ceil(min_ticks / window_cycle_ticks)), max_window_cycles);
    while (true) {
        // the windows are run as they are: observing them again would return that run instead, without the fuel levels
        const run = withTickPurpose("fuel_view", () => runClockOnBuild(
            { ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, windows, window_cycle_ticks, logger,
            { ...swings, simulate_window_cycles: window_cycles, fuel_levels: true },
            on_these_fuel_clocks ? inserter_clocks : undefined,
        ), { claim: true });
        const swung = run.serializable_transfer_history.entities
            .some(entity => fuel_inserter_ids.includes(entity.entity_id) && entity.transfers.length > 0);
        if (swung || window_cycles >= max_window_cycles) {
            logger.log(`Fuel consumption view: ${window_cycles} periods, fuel inserters ${swung ? "swing" : "did not swing"}`);
            return {
                window_cycles,
                duration_ticks: window_cycles * window_cycle_ticks,
                ...(run.clock_tick_at_start !== undefined && { clock_tick_at_start: run.clock_tick_at_start }),
                fuel_inserter_ids,
                fuel_swings_recorded: swung,
                fuel_levels: run.fuel_levels ?? [],
                ran_out_of_fuel: (run.fuel_levels ?? []).some(levels => levels.empty_ticks > 0),
                transfer_history: run.serializable_transfer_history,
                state_transition_history: toPortable(run.serializable_state_transition_history),
            };
        }
        window_cycles = Math.min(window_cycles * 2, max_window_cycles);
    }
}

/**
 * The clock with the windows given, built as they are, and checked as the generator checks its own: for a clock that
 * it did not make, such as one tightened by hand, or one of its own with windows changed. The windows have to be of
 * the window cycle the config is planned on (`overrides.terminal_swing_count` sets the output swings each output cycle it has).
 */
export function clockFromWindows(
    config: Config,
    clock_windows: ReturnType<typeof serializeClockWindows>,
    window_cycle_ticks: number,
    logger: Logger = default_logger,
    /** Plan it with fractional swings, as the "Euclidean Swings" alternative plans its clocks */
    swings: FractionalSwings = {},
): BlueprintGenerationResult {
    const plan = unclockedRun({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, { logger, ...swings });
    // the windows are built as they are: nothing is added to them, and the inserters of a loop without windows stay always enabled
    const clock = clockOfPlan(plan, { lane_hand_room: "never" });
    const windows = windowMap(clock_windows);
    const result = checkedClock(plan, clock, windows, { logger, verify_as_built: true, loop_windows: false });
    assert(result.simulation_duration.ticks === window_cycle_ticks,
        `The enable windows are of a clock of ${window_cycle_ticks} ticks, and the configuration is planned on one of ${result.simulation_duration.ticks}`);
    return result;
}

/** The fuel clocks an exported clock settles on, with the plan of the fuel they keep up and the view of it being consumed */
interface SettledFuelClocks {
    inserter_clocks: Map<string, InserterClock>;
    fuel_plan: FuelPlan | undefined;
    fuel_consumption_view: FuelConsumptionView | undefined;
}

/**
 * Runs the exported clock for several window cycles, makes the fuel clocks from what the machines burned in it, and runs
 * it again with those. A machine burns in bursts, more in a stretch that starts as it begins to craft than its
 * crafting share says, and how often it stops depends on the windows: the run has both. The fuel clocks of the
 * plan stay when there is no run, or when a machine ran out of fuel with the measured ones.
 */
function settledFuelClocks(
    plan: UnclockedRun,
    windows: Map<string, OpenRange[]>,
    options: Pick<GenerateClockOptions, "fuel_consumption_view">,
): SettledFuelClocks {
    const { config, logger } = plan;
    const { entity_registry, crafting_shares, always_enabled_by_config, duration, inserter_clocks } = plan.run;
    const fuel_plan = fuelPlan(entity_registry, inserter_clocks, crafting_shares, duration.ticks);
    const keptFromThePlan = (fuel_consumption_view: FuelConsumptionView | undefined): SettledFuelClocks =>
        ({ inserter_clocks, fuel_plan, fuel_consumption_view });

    // the view is for fuel: a clock for an inserter taking a by-product off a machine does not need a longer run
    const has_fuel_inserter = Array.from(inserter_clocks.values()).some(it => it.kind === "fuel");
    if (!has_fuel_inserter || options.fuel_consumption_view === false) {
        return keptFromThePlan(undefined);
    }
    const swings = fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks);
    const planned_view = fuelConsumptionView(config, windows, inserter_clocks, duration.ticks, logger, false, 0, swings);
    if (planned_view === undefined) {
        return keptFromThePlan(planned_view);
    }
    // A starved pilot can still observe a faster burn than its plan allowed for. Propose clocks
    // from that observation, then require the same complete validation as every measured clock.
    const limit_lasted = new Map(planned_view.fuel_levels.flatMap(levels => levels.limit_lasts_ticks === null
        ? []
        : [[levels.machine_id, levels.limit_lasts_ticks] as const]));
    const measured_intervals = limit_lasted;
    let measured_clocks: Map<string, InserterClock>;
    try {
        const unused = unusedMachineClocks(config, plan.run.unused_machines ?? [], duration.ticks);
        measured_clocks = new Map([...unplannedInserterClocks(entity_registry, duration.ticks, crafting_shares, measured_intervals,
            new Set([...always_enabled_by_config, ...Array.from(unused).filter(([, { kind }]) => kind === "off").map(([key]) => key)]), clockedByConfig(config)),
            ...ownWindowClocks(config, duration.ticks), ...unused]);
    } catch (error) {
        logger.log(`Fuel clocks: kept from the plan, the measured ones cannot be made (${error instanceof Error ? error.message : error})`);
        return keptFromThePlan(planned_view);
    }
    const same = Array.from(measured_clocks, ([id, it]) => {
        const planned = inserter_clocks.get(id);
        return planned !== undefined && planned.modulus === it.modulus
            && planned.window.start_inclusive === it.window.start_inclusive && planned.window.end_inclusive === it.window.end_inclusive;
    }).every(Boolean);
    if (same) {
        return {
            inserter_clocks,
            fuel_plan: fuelPlan(entity_registry, inserter_clocks, crafting_shares, duration.ticks, limit_lasted),
            fuel_consumption_view: planned_view,
        };
    }
    // Long enough for the fuel clocks to meet the clock of the window cycle every way they do, twice over: the fuel a
    // machine is down to depends on where its fuel windows fall in what it does
    const measured_fuel_ticks = Array.from(measured_clocks.values()).filter(it => it.kind === "fuel").map(it => it.modulus);
    const merged_ticks = mergedClockTicks(duration.ticks, measured_fuel_ticks);
    const measured_view = fuelConsumptionView(config, windows, measured_clocks, duration.ticks, logger, true,
        merged_ticks === null ? 0 : 2 * merged_ticks, swings);
    if (measured_view === undefined || measured_view.ran_out_of_fuel) {
        logger.log("Fuel clocks: kept from the plan, a machine ran out of fuel with the measured ones");
        return keptFromThePlan(planned_view);
    }
    logger.log(`Fuel clocks: made from the measured burn (${Array.from(measured_clocks.values()).filter(it => it.kind === "fuel").map(it => `${it.inserter_id} every ${it.modulus}`).join(", ")})`);
    return {
        inserter_clocks: measured_clocks,
        fuel_plan: fuelPlan(entity_registry, measured_clocks, crafting_shares, duration.ticks,
            new Map(measured_view.fuel_levels.flatMap(levels => levels.limit_lasts_ticks === null
                ? [] : [[levels.machine_id, levels.limit_lasts_ticks] as const]))),
        fuel_consumption_view: measured_view,
    };
}

/** The clock-only run of a trial, as the result carries it */
export function clockOnlyRunOf(run: TrialRun): ClockOnlyRun {
    const observation_span = run.stability_check.observation_span;
    return withOutputLinesFrom({
        ...(observation_span !== undefined && { observation_span }),
        transfer_history: run.serializable_transfer_history,
        state_transition_history: run.serializable_state_transition_history,
    }, run);
}

/**
 * The tail every clock made from a plan goes through: with `verify_as_built`, the clock-only check of the windows
 * (the build driven by them alone, from several start phases and over a long run) and, where it holds, the windows
 * of the inserters that take out of a loop of machines (unless `loop_windows` is false); then the export. The
 * plan's `stability_check` takes the check's verdict.
 *
 * The windows of the loop are tried wherever the clock-only check holds, whether the planning run held or not: the
 * planning run of a build with a loop lets the loop run free, and on agricultural science makes 432 of the 400 a window cycle
 * of every clock, whose verdict follows the clock-only check alone (see `holds` in alternatives.ts). Under the new
 * dispatch (simulation/dispatch.ts) they are tried where it does not hold too, and kept where the clock holds with them:
 * a clock planned for a loop can fail with the loop running free and hold with its windows.
 */
type ClockCheckExtras = Pick<ClockExportExtras, "search" | "left_open" | "validateWindows" | "witness_program"> & {
    /** A search's confirmation that passed on exactly `windows`, whose early stages the check here takes over */
    verified?: { windows: Map<string, OpenRange[]>; run: AsBuiltRun };
    /** Given the clock-only check the verdict is of, with the windows it ran on (the loop's added where it has them) */
    onAsBuilt?: (run: AsBuiltRun, windows: Map<string, OpenRange[]>) => void;
    /** Stops after a holding long run. `completedClockCheck` finishes it. */
    through?: "long-run";
    /** Caller discards any clock that does not hold or does not have fewer wake-ups a minute than this */
    fewer_wake_ups_than?: number;
    /** Explicit reused out-of-loop phase state handed only to ghost-wakeup round checks */
    out_of_loop_phase_reuse?: OutOfLoopPhaseReuse;
};

export function checkedClock(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, extras: ClockCheckExtras | undefined, discardAfterLongRun: (wakeups: number) => boolean): BlueprintGenerationResult | null;

export function checkedClock(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, extras: ClockCheckExtras & { fewer_wake_ups_than: number }): BlueprintGenerationResult | null;

export function checkedClock(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options?: GenerateClockOptions, extras?: ClockCheckExtras): BlueprintGenerationResult;

export function checkedClock(
    plan: UnclockedRun,
    clock: PlannedClock,
    windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions = {},
    extras: ClockCheckExtras = {},
    discardAfterLongRun?: (wakeups: number) => boolean,
): BlueprintGenerationResult | null {
    const checked = runClockCheck(plan, clock, windows, options, extras, "loop-windows", discardAfterLongRun);
    if (checked === null) return null;
    return exportClock(plan, clock, checked.windows, options, { clock_only_run: checked.clock_only_run, loop_windows: checked.loop_windows, item_names: checked.item_names,
        search: extras.search, left_open: extras.left_open, validateWindows: extras.validateWindows, witness_program: extras.witness_program });
}

export function runClockCheck(
    plan: UnclockedRun,
    clock: PlannedClock,
    windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions,
    extras: ClockCheckExtras,
    stock_detail: "loop-windows" | "wake-ups",
    discardAfterLongRun?: (wakeups: number) => boolean,
): { windows: Map<string, OpenRange[]>; clock_only_run: ClockOnlyRun | undefined; loop_windows: BlueprintGenerationResult["loop_windows"]; item_names: ReadonlyMap<string, ItemRef[]> | undefined } | null {
    const { config, logger, run: { stability_check, total_expected_output, duration, output_cycle_plan } } = plan;
    const window_cycle = duration.exact_ticks ?? duration.ticks;
    const swings = fractionalSwingsOf(output_cycle_plan, duration.exact_ticks);
    const long_run_ticks = longRunTicksOf(plan);
    let clock_only_run: ClockOnlyRun | undefined;
    let loop_windows: BlueprintGenerationResult["loop_windows"];
    let item_names: ReadonlyMap<string, ItemRef[]> | undefined;
    if (options.verify_as_built ?? false) {
        const report = (n: number, total: number) => options.onProgressDetail?.(`Checking clock-only output, clock start ${n}/${total}`);
        // a confirmed search pick ran the same unshifted run, pickup phase starts and long run on these windows
        const passed = extras.verified !== undefined && extras.verified.windows === windows
            ? { run: extras.verified.run, long_run_ticks: FREE_RUNNING_CHECK_TICKS } : undefined;
        const input = [config, windows, window_cycle, logger, AS_BUILT_START_PHASES, report, long_run_ticks,
            passed, false, stock_detail, swings] as const;
        // a takt output witness's blueprint builds one decider per arm, in the order of the arms' numbers
        const witness = extras.witness_program !== undefined;
        const has_loops = options.loop_windows !== false && machineLoopsOf(config).length > 0;
        const defer_starts = has_loops && extras.through !== "long-run" && discardAfterLongRun === undefined
            && !(clock.as_built_run !== null && windows === clock.windows)
            && !startPhaseProofOn() && !(typeof process !== "undefined" && process.env?.CLOCK_PROOF_PHASES === "1");
        // the identical check may have run for the room's trial on exactly these windows (see clockOfPlan)
        const as_built_run = clock.as_built_run !== null && windows === clock.windows ? clock.as_built_run
            : withWitnessDeciderOrder(witness, () => withFindProductionTrial(() => discardAfterLongRun === undefined
                ? verifiedCheck("check", ...input, defer_starts ? "long-run" : (extras.through ?? "starts"))
                : verifiedCheck("check", ...input, discardAfterLongRun)));
        if (as_built_run === null) {
            // A discarded retry can still fail to export. Give the caller that error without publishing a partial check.
            exportClock(plan, clock, windows, options);
            return null;
        }
        let kept_run = as_built_run;
        // also where the clock does not hold without them: the windows of a loop can make it hold
        if (options.loop_windows !== false) {
            let discarded = false;
            const looped = withWitnessDeciderOrder(witness, () => trialWithLoopWindows(config, windows, window_cycle, as_built_run, AS_BUILT_START_PHASES,
                logger, options.onProgressDetail, false, options.loop_windows !== "out-of-loop", swings,
                defer_starts || extras.fewer_wake_ups_than !== undefined || extras.out_of_loop_phase_reuse !== undefined
                    ? {
                        start_phases_deferred: defer_starts,
                        fewer_wake_ups_than: extras.fewer_wake_ups_than,
                        out_of_loop_phase_reuse: extras.out_of_loop_phase_reuse,
                        onDiscard: () => { discarded = true; },
                    }
                    : undefined));
            if (discarded) {
                withdrawFindCheck(as_built_run.check, "dropped");
                return null;
            }
            if (looped !== null) {
                withdrawFindCheck(as_built_run.check, "loop changed");
                kept_run = looped;
                windows = looped.windows;
                loop_windows = looped.loop_windows;
                item_names = looped.item_names;
            } else if (defer_starts && as_built_run.check.holds) {
                const wakeups = as_built_run.check.wake_ups?.wake_ups_per_minute;
                if (extras.fewer_wake_ups_than !== undefined && (wakeups === undefined || !(wakeups < extras.fewer_wake_ups_than))) {
                    withdrawFindCheck(as_built_run.check, "dropped");
                    return null;
                }
                kept_run = withWitnessDeciderOrder(witness, () => completedClockCheck(plan, windows, as_built_run));
            }
        }
        stability_check.as_built = kept_run.check;
        extras.onAsBuilt?.(kept_run, windows);
        if (stock_detail === "loop-windows") clock_only_run = clockOnlyRunOf(kept_run.result);
        stability_check.holds = stability_check.holds && stability_check.as_built.holds;
        logger.log(`As-built check (enable windows only, ${stability_check.as_built.start_phases_checked} start phases): actual=${stability_check.as_built.actual_output_items} expected=${total_expected_output} stable=${stability_check.as_built.holds}`);
    }
    return { windows, clock_only_run, loop_windows, item_names };
}

/**
 * The long run of a clock's clock-only check: windows that carry part hands from one window cycle to the next are run for
 * several window cycles, to see every result taken out as it comes (exhaust.ts)
 */
function longRunTicksOf(plan: UnclockedRun): number {
    const { duration, output_cycle_plan } = plan.run;
    return output_cycle_plan.exhaust === undefined ? FREE_RUNNING_CHECK_TICKS
        : Math.max(FREE_RUNNING_CHECK_TICKS, EXHAUST_CHECK_WINDOW_CYCLES * duration.ticks);
}

/**
 * The clock-only check of `checkedClock` with `through` "long-run", finished: the start phases,
 * on the same plan and windows (those `checkedClock` was given, the loop's windows left out). The check is the one a check
 * run through gives.
 */
export function completedClockCheck(plan: UnclockedRun, windows: Map<string, OpenRange[]>, run: AsBuiltRun): AsBuiltRun;
export function completedClockCheck(plan: UnclockedRun, windows: Map<string, OpenRange[]>, run: CompactAsBuiltRun): CompactAsBuiltRun;
export function completedClockCheck(plan: UnclockedRun, windows: Map<string, OpenRange[]>, run: CompactAsBuiltRun): CompactAsBuiltRun {
    return completedAsBuiltCheck(plan.config, windows, plan.run.duration.ticks, plan.logger, run, AS_BUILT_START_PHASES, longRunTicksOf(plan),
        fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks));
}

/**
 * The output swings a cycle the output machines of a prepared build can make before they block, before the cycle plan
 * makes them whole (maxSwingsPossibleOf), as the planning run finds them; for a target that counts an item made
 */
export function maxSwingsOfPreparedBuild(config: Config, logger: Logger, fractional_swings = false): Fraction {
    assert(config.setpoint.counts !== "destroyed", "a target that counts an item destroyed is planned with no prepare step");
    const outputs = outputsOfBuild(config, createEntityRegistryFromConfig(config));
    return maxSwingsPossibleOf(outputs.output_machines, new Map(corePrepare(config, false).crafts),
        outputs.output_inserters, config, logger, fractional_swings);
}
