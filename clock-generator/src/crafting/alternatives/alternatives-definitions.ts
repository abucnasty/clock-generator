import type { ItemRef } from '../../data/item-ref';
import { activeOutputSwingPass, userForcedTerminalSwingCount, withInternalTerminalSwingCount } from '../generate/output-swing-pass';
import { composedPeriod } from '../../config/setpoint-rate';
import { planningPeriodOf } from '../../config/planning-period';
import { fraction } from '../../data-types/fraction';
import type { Config } from '../../config';
import { Entity, EntityId } from '../../entities';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import { default_logger } from '../../common/logger';
import { needsSampledCounterRecovery, withSampledCounterRecovery, type AsBuiltStabilityCheck, type ClockAssessment } from '../assessment';
import { type DisturbanceTrialVerdict } from '../trial/disturbance-trial';
import { CHEST_DRILL_FALLBACKS, chestDrillFallbackConfig, hasPlannedChestDrill } from '../generate/chest-drill-windows';
import { delayedHandRoomTicks, fuelRoomTicks } from '../clock/clock';
import { catalogRowOf } from '../clock/strategy-catalog';
import { isExplored } from './explore';
import { hasPlannedMachineDrill, type MachineDrillFallback } from '../backward-scheduling/machine-drill-windows';
import type { MachineDrillFallbackFailure } from '../clock/enable-control-router';
import { backwardSchedulingClocks, TICK_LIMIT_BESIDE_STABLE_CLOCK } from '../candidates/backward-scheduling';
import { timeDivisionWindowsClock } from '../candidates/time-division-windows';
import { pitchPickupsClock } from '../candidates/pitch-pickups';
import { canRoundRobinPollingShorten } from '../candidates/round-robin-polling';
import { timeStudyWindowsClock } from '../candidates/time-study-windows';
import { phaseShiftedBatchClock } from '../candidates/phase-shifted-batch';
import { generateClockForConfig, generateClockWithSwingBackoff } from '../generate/generate-clock';
import { primitiveRoundRobinPollingOptionsSupported, verifiedPrimitiveRoundRobinPollingClock } from '../candidates/round-robin-polling-primitive-verified';
import { meteredTakersClock } from '../candidates/metered-takers';
import { primitiveRoundRobinPollingConfigSupported } from '../candidates/round-robin-polling-primitive';
import { otherSwingCountsOffered } from '../plan/allocation';
import { doubledPeriodOf } from './doubled-period';
import { secondaryPlanningCountOf, withSecondaryPlanningProvenance } from '../candidates/round-robin-polling-primitive-policy';
import { isFluidSetpoint } from '../../config/setpoint-check';
import type { BlueprintGenerationResult, GenerateClockOptions } from '../plan/unclocked-run-types';
import { OutputCyclePlan, usesMachineOutputShares } from '../sequence/cycle/output-cycle';
import { ignoredLcmItemsOf } from '../plan/allocation';
import { EntityTransferCountMap } from '../sequence/cycle/swing-counts';
import { CodedError, reasonOf } from '../run-log/maker-log';
import { TaktOutputHandsError } from '../plan/takt-output-hands';
import { TargetProductionRate } from '../generate/target-production-rate';
import { DisturbanceTrialAssessment } from '../trial/trial';
import { isWakeLessLongRunPeriod } from '../trial/trial-long-run';
import type { WakeUpsFromStarts } from '../wake-ups/wake-ups-from-starts';
import { unitOf } from '../explain/refused-clock';
import { notTriedSentence } from '../explain/why-not-stable';
import { isInternalError } from '../shared-lanes/copies-verdict';
import { confirmationCutNote } from '../trial/confirmation-cut';
import { evenOutputSwings } from '../sequence/cycle/target-ends';
import { buildToNameOf } from '../names/build-names';
import { capitalized, drillNameInText, insertersInSentence, textWords } from '../names/entity-name';
import { currentRegionScope } from '../candidates/region-lift';
import type { CopiesTrialVerdict } from '../shared-lanes/shared-lane-trial';
import { searchesEverywhere, BATCHED_SWINGS_DESCRIPTION, MOVED_OUTPUT_SWING_MAKER, RESULTS_IN_TURN_DESCRIPTION, RESULTS_IN_TURN_ID, SHORTER_WINDOW_CYCLE, SMALL_BATCHES_OPTIONS, TAKT_BATCHES, TIME_STUDY_WINDOWS_MAKER, holds, nameOf, observeTimeStudyResult, observedWindowCycleExceedsLimit, outputCountLabel, quiet_fractional_generator } from './alternatives-types';
import type { AlternativeDefinition, ClockAlternative, ClockAlternativeContext, QuietAlternativeOptions } from './alternatives-types';

/**
 * True when an inserter of the build takes fuel for its machine off a belt as well as an ingredient and a clock made again
 * gives it room (fuelRoomTicks): where its windows get no room for one more hand (a side pickup of an item both lanes
 * carry), or where they do and the fuel is on its near lane
 */
export function takesFuelOffABelt(config: Config): boolean {
    return fuelRoomTicks(createEntityRegistryFromConfig(config)).size > 0;
}



/**
 * A clock that does not hold the expected output is made again with room for its fuel in the windows of the inserters
 * that take fuel off a belt as well as an ingredient (`withFuelHandRoom`, which gives nothing for a build without one,
 * see fuelRoomTicks), and that one is kept when it holds. The fuel slot asks for a hand in any window, whatever the lane
 * does. A clock that does not hold either way is offered as it is.
 */
export function withFuelHandRoomWhereNeeded(
    withoutRoom: () => BlueprintGenerationResult,
    withFuelHandRoom: () => BlueprintGenerationResult | undefined,
): BlueprintGenerationResult {
    let result: BlueprintGenerationResult | undefined;
    let refusal: unknown;
    try {
        result = withoutRoom();
    } catch (error) {
        if (!(error instanceof TaktOutputHandsError)) throw error;
        refusal = error;
    }
    // the room changes nothing where no clocked inserter picks up from a belt, or in a window cycle of part ticks
    if (result !== undefined && (holds(result) || result.belt === null || !Number.isInteger(result.simulation_duration.ticks))) {
        return result;
    }
    try {
        const with_room = withFuelHandRoom();
        if (with_room !== undefined && Object.keys(with_room.fuel_hand_room_ticks).length > 0 && holds(with_room)) {
            return with_room;
        }
    } catch (error) {
        if (isInternalError(error)) throw error;
    }
    if (result !== undefined) return result;
    throw refusal;
}




export function primaryTaktDefinition(run: () => BlueprintGenerationResult): AlternativeDefinition {
    return { id: "planned-belt-slack", label: TAKT_BATCHES, description: BATCHED_SWINGS_DESCRIPTION, strategy: "batched_swings", run };
}



export function primaryDefinition(config: Config, options: GenerateClockOptions, report?: (detail: string) => void): AlternativeDefinition {
    // The insertion limit of a machine that makes the target stops the hand that the room lets in. A recycler's can be too high
    // for that, so every second window brings two hands
    const lane_hand_room = config.setpoint.counts === "destroyed" ? "trial" : "always";
    const generate = (belt_config: Config, fuel_hand_room: boolean = false) => generateClockWithSwingBackoff(
        { ...belt_config, overrides: { ...belt_config.overrides, derive_clock_windows: false } },
        { ...options, verify_as_built: true, lane_hand_room, fuel_hand_room, onProgressDetail: report, takt_window_room: { call: "primary" } });
    const result = withFuelHandRoomWhereNeeded(() => generate(config), () => takesFuelOffABelt(config) ? generate(config, true) : undefined);
    if (result.exhaust !== undefined) {
        return { id: RESULTS_IN_TURN_ID, label: nameOf("exhaust"), description: RESULTS_IN_TURN_DESCRIPTION, strategy: "exhaust", run: () => result };
    }
    if (result.primitive_round_robin_polling !== undefined) {
        return { id: "primitive-grouped", label: `${nameOf("round_robin_polling")}, ${SHORTER_WINDOW_CYCLE}`,
            description: `${nameOf("round_robin_polling")} with a ${SHORTER_WINDOW_CYCLE}. Uses small output batches when the initial clock would be too long. Checked for timing margin, clock starts and recovery after interruptions.`,
            strategy: "round_robin_polling", settings: { shorter_window_cycle: true },
            run: () => result };
    }
    return primaryTaktDefinition(() => result);
}



/**
 * The entities whose swings a shifted cycle moved, by their names (entity-name.ts): "the inserters (1 and 2) that drop
 * chemical science pack; the inserter that takes advanced circuit and sulfur". An entity the build does not name has its
 * number and the items of its moved swings: "inserter 4: chemical science pack".
 */
export function movedNamed(moved: readonly { entity_id: { type: string; number: number }; item_names: readonly ItemRef[] }[], build: ReturnType<typeof buildToNameOf>): string {
    const inserters = moved.filter(it => it.entity_id.type === "inserter").map(it => it.entity_id.number);
    const items = (ids: readonly ItemRef[]) => ids.map(textWords().item).join(", ");
    const named = insertersInSentence(inserters, build).text;
    const parts = /(^|and |, )inserters? \d/.test(named) || inserters.length === 0
        ? moved.filter(it => it.entity_id.type === "inserter").map(it => `inserter ${it.entity_id.number}: ${items(it.item_names)}`)
        : named.split(/, (?=the )| and (?=the )/);
    const others = moved.filter(it => it.entity_id.type !== "inserter").map(it => it.entity_id.type === "drill" && build.drills.some(drill => drill.id === it.entity_id.number)
        ? `the ${drillNameInText(it.entity_id.number, build)}` : `${it.entity_id.type} ${it.entity_id.number}: ${items(it.item_names)}`);
    return [...parts, ...others].join("; ");
}



/** Sentences for an alternative's description about the belt its clock is made for, and the room for a hand of fuel */
export function beltNote(config: Config, result: BlueprintGenerationResult): string {
    const { belt } = result;
    if (belt === null) {
        return "";
    }
    const made_for = belt.kind === "moving"
        ? " Made for a moving belt. The pickup geometry times each pickup from the belt (a straight belt by default)."
        : " Made for input lanes with a dead end. Each belt inserter gets the enable windows it needs with backpressure at the pickup. "
            + "On a moving belt, an inserter can be switched off with a partial hand.";
    const room = Object.entries(result.fuel_hand_room_ticks);
    const config_ids = config.inserters.map((inserter, index) => inserter.id ?? index + 1);
    const inserter_ids = new Map(config_ids.map(id => [EntityId.forInserter(id).id, id]));
    // the inserters with the fuel on their near lane get room for the hand it delays, the others for a hand of fuel
    const delayed = room.length === 0 ? new Map<string, number>() : delayedHandRoomTicks(createEntityRegistryFromConfig(config));
    const build = buildToNameOf(config);
    const sentence = (entries: [string, number][], why: string) => {
        if (entries.length === 0) return "";
        const ids = entries.map(([key]) => inserter_ids.get(key)!);
        const named = insertersInSentence(ids, build);
        return ` ${capitalized(named.text)} ${named.plural ? "take" : "takes"} fuel off the belt as `
            + `well as an ingredient and stay${ids.length === 1 ? "s" : ""} enabled ${entries[0][1]} more ticks after each enable window, ${why}, `
            + "and this clock did not hold the expected output without the room for it.";
    };
    const fuel = sentence(room.filter(([key]) => !delayed.has(key)), "the ticks a hand of fuel takes to fill: the fuel slot asks for a hand in any "
        + "enable window, ahead of the hands the enable window is planned for")
        + sentence(room.filter(([key]) => delayed.has(key)), "on top of the room for one more hand: the fuel is on the lane nearest to "
        + `${room.filter(([key]) => delayed.has(key)).length === 1 ? "it" : "them"}, so a hand of fuel comes whenever the fuel slot has room, and the hand `
        + "the enable window is planned for comes a hand cycle later");
    return made_for + fuel;
}



/**
 * Every alternative after the primary one. A clock that does not hold is made again with room for a hand of fuel where the
 * build has an inserter that takes fuel off a belt (see withFuelHandRoomWhereNeeded).
 */
export function alternativeDefinitions(
    config: Config,
    context: ClockAlternativeContext,
    quiet: QuietAlternativeOptions,
    with_chest_drill_fallbacks: boolean = true,
): AlternativeDefinition[] {
    if (isFluidSetpoint(config)) return [];
    const definitions = withChestDrillFallbacks(alternativeDefinitionsWithFuelHandRoom(config, context, quiet), config,
        with_chest_drill_fallbacks, fallback_config => alternativeDefinitions(fallback_config, context, quiet, false));
    // the same alternatives made with shared windows, made when one of them is a clock of the grouped hands rule (except
    // where a definition goes without, see no_shared_windows), and with the inserters that take out of a loop always
    // enabled, made when a clock with windows for them does not meet goal 1
    let shared: AlternativeDefinition[] | undefined;
    let without_loop: AlternativeDefinition[] | undefined;
    let without_in_loop: AlternativeDefinition[] | undefined;
    const shipped = definitions.map(definition => ({ ...definition, ...(definition.no_shared_windows !== true && { sharedWindows: () => {
        shared ??= alternativeDefinitionsWithFuelHandRoom(config, context, { ...quiet, shared_windows: true });
        return shared.find(it => it.id === definition.id);
    } }), withoutLoopWindows: () => {
        without_loop ??= alternativeDefinitionsWithFuelHandRoom(config, context, { ...quiet, loop_windows: false });
        return without_loop.find(it => it.id === definition.id);
    }, withoutInLoopWindows: () => {
        without_in_loop ??= alternativeDefinitionsWithFuelHandRoom(config, context, { ...quiet, loop_windows: "out-of-loop" });
        return without_in_loop.find(it => it.id === definition.id);
    } }));
    // its windows are calculated as a whole, so no variant above applies to it
    // it calculates every copy and every group of the whole build, so the generation of one of them alone does not make it again
    const is_whole_build = currentRegionScope() === undefined && context.regions?.is_one_copy !== true;
    const is_offered = is_whole_build && (quiet.explore_strategies === true || !isExplored("backward_scheduling"));
    return with_chest_drill_fallbacks && is_offered ? [...shipped, backwardSchedulingDefinition(config, quiet, context.has_stable_clock && TICK_LIMIT_BESIDE_STABLE_CLOCK)] : shipped;
}



const BACKWARD_SCHEDULING_ID = "backward-scheduling";

const MACHINE_DRILL_FALLBACKS: readonly MachineDrillFallback[] = [1, "always enabled"];

/** Backward Scheduling, whose calculation makes several clocks. They are calculated when it is run, in at most `tick_limit` ticks of its walks. */
export function backwardSchedulingDefinition(config: Config, options: GenerateClockOptions, tick_limit?: number): AlternativeDefinition {
    const label = nameOf("backward_scheduling");
    const description = catalogRowOf({ id: "backward_scheduling", tuning_method: "calculated" }).definition;
    const has_machine_drill = hasPlannedMachineDrill(config);
    const clocks = () => backwardSchedulingClocks(config, options, tick_limit).map(({ is_proven, planned_on, run }, index): AlternativeDefinition => {
        const id = index === 0 ? BACKWARD_SCHEDULING_ID : `${BACKWARD_SCHEDULING_ID}-${index + 1}`;
        const makeAttempt = (extra: MachineDrillFallback | undefined, failed_checks?: readonly MachineDrillFallbackFailure[]): AlternativeDefinition => {
            const clock: AlternativeDefinition = { id, label, description, strategy: "backward_scheduling", clock_number: index + 1,
                ...(is_proven && { is_proven }), ...(planned_on !== undefined && { planned_on }), run: () => run(undefined, extra, failed_checks) };
            return !hasPlannedChestDrill(config) ? clock : { ...clock, chest_drill_fallbacks: CHEST_DRILL_FALLBACKS.map(drills => () =>
                ({ ...clock, planned_on: chestDrillFallbackConfig(planned_on ?? config, drills), run: () => run(drills, extra, failed_checks) })) };
        };
        const first = makeAttempt(has_machine_drill ? 0 : undefined);
        return !has_machine_drill ? first : { ...first, machine_drill_fallbacks: MACHINE_DRILL_FALLBACKS.map(extra =>
            (failed_checks?: readonly MachineDrillFallbackFailure[]) => makeAttempt(extra, failed_checks)) };
    });
    return { id: BACKWARD_SCHEDULING_ID, label, description, strategy: "backward_scheduling", runs_last: true, clocks, run: () => clocks()[0].run() };
}



function alternativeDefinitionsWithFuelHandRoom(
    config: Config,
    context: ClockAlternativeContext,
    quiet: QuietAlternativeOptions,
): AlternativeDefinition[] {
    let definitions = alternativeDefinitionsFor(config, context, quiet);
    if (takesFuelOffABelt(config)) {
        const with_fuel_hand_room = alternativeDefinitionsFor(config, context, { ...quiet, fuel_hand_room: true });
        definitions = definitions.map(definition => {
            const with_room = with_fuel_hand_room.find(it => it.id === definition.id);
            return with_room === undefined ? definition
                : { ...definition, run: () => withFuelHandRoomWhereNeeded(definition.run, with_room.run) };
        });
    }
    // This boundary also serves shared/loop/fuel/chest variants. Annotate the actual returned plan, not the request.
    return secondaryPlanningCountOf(config, context) === undefined ? definitions : definitions.map(definition => ({ ...definition,
        run: () => withSecondaryPlanningProvenance(definition.run()) }));
}



/**
 * Each definition with its chest drill fallbacks (see AlternativeDefinition), made lazily: the same definition on the
 * config with the drills' windows a tick longer, then with the drills always enabled. A fallback's clock is checked
 * on the config it was made on.
 */
export function withChestDrillFallbacks(
    definitions: AlternativeDefinition[],
    config: Config,
    wanted: boolean,
    definitionsOn: (config: Config) => AlternativeDefinition[],
): AlternativeDefinition[] {
    if (!wanted || !hasPlannedChestDrill(config)) {
        return definitions;
    }
    const fallbacks = CHEST_DRILL_FALLBACKS.map(fallback => {
        let made: AlternativeDefinition[] | undefined;
        const fallback_config = chestDrillFallbackConfig(config, fallback);
        return (id: string) => () => {
            made ??= definitionsOn(fallback_config);
            const definition = made.find(it => it.id === id);
            return definition === undefined ? undefined : { ...definition, planned_on: definition.planned_on ?? fallback_config };
        };
    });
    return definitions.map(definition => ({ ...definition, chest_drill_fallbacks: fallbacks.map(of => of(definition.id)) }));
}



/** The alternatives as the config asks for them, each made once */
const EVEN_HANDS_DESCRIPTION = "One enable window for each hand an inserter moves in the period, the enable windows spread evenly over the period "
    + "and each a tick shorter than the inserter's swing time, so an enable window moves one hand whenever in it the source "
    + "has the hand and the sink takes it. Inserters that move the same hands each period, such as those of two "
    + "halves of a build that do the same thing, get the same enable windows and share an enable window decider. Only offered "
    + "where every inserter takes from a machine or a chest and moves a whole number of hands each period.";



export class SkippedWindowVariant extends Error {}



/**
 * Whether the clock of this output swing count (`swings-N`) can never be selected while a stable clock with counted wake-ups is
 * on offer: its window cycle is one whose wake-ups the long run cannot count (`isWakeLessLongRunPeriod`), so it ranks below
 * every such clock on its cost. Not where the config forces the count, where machine output shares may be retried equal on a
 * shorter repeat, nor where Round-Robin Polling could make the count on a shorter whole window cycle. Decided on the config the
 * alternatives are made for, never one with an internal count. Arithmetic only, as the planning run plans the count; false
 * where the arithmetic throws, so that the alternative is made, or refused, as before.
 */
export function isWakeLessSwingsCandidate(config: Config, count: number): boolean {
    if (userForcedTerminalSwingCount(config)) return false;
    try {
        const candidate = withInternalTerminalSwingCount(config, count);
        const registry = createEntityRegistryFromConfig(candidate);
        const target = TargetProductionRate.fromConfig(candidate.setpoint);
        const cycle = OutputCyclePlan.create(target, registry, candidate, fraction(count), candidate.overrides);
        if (usesMachineOutputShares(cycle)) return false;
        const ignored = ignoredLcmItemsOf(cycle);
        const effective_lcm = planningPeriodOf(candidate)
            ?? EntityTransferCountMap.lcm(cycle.entity_transfer_map, ignored.length > 0 ? ignored : undefined, target.exact_setpoint);
        const period = composedPeriod(cycle.total_duration_ticks, effective_lcm, target.exact_setpoint);
        const exact = target.exact_setpoint ? { numerator: period.get_numerator, denominator: period.get_denominator } : undefined;
        if (!isWakeLessLongRunPeriod(period.toDecimal(), exact)) return false;
        return !canRoundRobinPollingShorten(candidate, registry, cycle, effective_lcm);
    } catch {
        return false;
    }
}



/**
 * On builds with more than 8 eligible lower output swing counts, tries the 8 shortest predicted window cycles (plus
 * ties at the 8th) first and skips the remaining lower counts once a counted stable clock is on offer.
 */
const SHORTEST_SWING_COUNTS_INITIAL_LIMIT = 8;

/** Predicted window cycle ticks of `swings-N` by pure cycle arithmetic, matching `isWakeLessSwingsCandidate`, or `Infinity` if arithmetic throws. */
export function predictedSwingCountWindowCycleTicks(config: Config, count: number): number {
    try {
        const candidate = withInternalTerminalSwingCount(config, count);
        const registry = createEntityRegistryFromConfig(candidate);
        const target = TargetProductionRate.fromConfig(candidate.setpoint);
        const cycle = OutputCyclePlan.create(target, registry, candidate, fraction(count), candidate.overrides);
        const ignored = ignoredLcmItemsOf(cycle);
        const effective_lcm = planningPeriodOf(candidate)
            ?? EntityTransferCountMap.lcm(cycle.entity_transfer_map, ignored.length > 0 ? ignored : undefined, target.exact_setpoint);
        const ticks = composedPeriod(cycle.total_duration_ticks, effective_lcm, target.exact_setpoint).toDecimal();
        return Number.isFinite(ticks) ? ticks : Infinity;
    } catch {
        return Infinity;
    }
}

/**
 * Splits `first`-stage definitions when Search deeper is off, the terminal swing count is not user-forced, and there
 * are more than 8 eligible lower output swing counts. When any gate is false, returns `{ first_run: first, deferred_lower: [] }` untouched.
 */
export function splitLowerSwingDefinitions<D extends { lower_swing_count?: number }>(
    config: Config,
    first: D[],
    stage?: Parameters<typeof searchesEverywhere>[1],
): { first_run: D[]; deferred_lower: D[] } {
    if (searchesEverywhere(config, stage) || userForcedTerminalSwingCount(config)) {
        return { first_run: first, deferred_lower: [] };
    }
    // Wake-less lower counts carry fallback: true, so onlyWhenNeeded has already moved them out of first.
    const eligible = first.flatMap((definition, slot) =>
        definition.lower_swing_count !== undefined
            ? [{ definition, slot, count: definition.lower_swing_count }]
            : []);
    if (eligible.length <= SHORTEST_SWING_COUNTS_INITIAL_LIMIT) {
        return { first_run: first, deferred_lower: [] };
    }
    const scored = eligible.map(item => ({
        ...item,
        predicted_ticks: predictedSwingCountWindowCycleTicks(config, item.count),
    }));
    const sorted = [...scored].sort((a, b) =>
        a.predicted_ticks === b.predicted_ticks ? a.slot - b.slot : a.predicted_ticks - b.predicted_ticks);
    const cutoff = sorted[SHORTEST_SWING_COUNTS_INITIAL_LIMIT - 1].predicted_ticks;
    const initial_lower = sorted.filter(item => item.predicted_ticks <= cutoff).map(item => item.definition);
    const deferred_lower = scored.filter(item => item.predicted_ticks > cutoff).map(item => item.definition);
    const eligible_set = new Set(eligible.map(item => item.definition));
    const insert_at = eligible[0].slot;
    const first_run: D[] = [];
    for (let i = 0; i < first.length; i++) {
        if (i === insert_at) first_run.push(...initial_lower);
        if (!eligible_set.has(first[i])) first_run.push(first[i]);
    }
    return { first_run, deferred_lower };
}



/** Whether a planned output swing count is the count of every output machine, as the planning run plans it; false where the arithmetic throws */
function isCountOfEachMachine(config: Config, count: number): boolean {
    try {
        const candidate = withInternalTerminalSwingCount(config, count);
        const cycle = OutputCyclePlan.create(TargetProductionRate.fromConfig(candidate.setpoint), createEntityRegistryFromConfig(candidate), candidate,
            fraction(count), candidate.overrides);
        return evenOutputSwings(candidate, cycle) !== undefined;
    } catch {
        return false;
    }
}



const DOUBLED_PERIOD_REASON = "Inserters bring different items into one container of this build. With more swings in a period, some of them can wait for fewer wakeups.";

/**
 * Whether an inserter brings a machine an item it holds fewer of than its whole hand, because the item stacks to less. The
 * searches skipped where Euclidean Swings is stable can find a clock with fewer wake-ups in such a build: promethium science
 * at 1.5 a second has 0.56 a minute with Pitch Pickups and 3.4 with Euclidean Swings. So there it is a fallback.
 */
function bringsLessThanAFullHand(config: Config): boolean {
    const registry = createEntityRegistryFromConfig(config);
    return registry.getAll().filter(Entity.isInserter).some(({ sink, hand_sizes, metadata }) => EntityId.isMachine(sink.entity_id)
        && Array.from(hand_sizes?.values() ?? []).some(hand => hand < metadata.stack_size));
}



function alternativeDefinitionsFor(
    config: Config,
    context: ClockAlternativeContext,
    quiet: QuietAlternativeOptions,
): AlternativeDefinition[] {
    const secondary = secondaryPlanningCountOf(config, context);
    const base: Config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    const base_config = secondary === undefined ? base : withInternalTerminalSwingCount(base, secondary.terminal_swing_count);
    const { swings } = context;
    // as the primary alternative makes it (see primaryDefinition), on the config's own counts
    const small_batches_config: Config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    const withSwings = (count: number, extra: GenerateClockOptions) => generateClockForConfig(
        withInternalTerminalSwingCount(base_config, count), extra);
    // a forced count applies to every alternative
    const swings_forced = userForcedTerminalSwingCount(config);
    const { lower: lower_counts, higher: higher_counts } = otherSwingCountsOffered(swings, context.planned_swings ?? swings, swings_forced, context.window_cycle_ticks, context.output_swing_pass);
    // a target that counts an item destroyed is planned by arithmetic: its window cycle and every inserter's hands are worked
    // out, not tried, so no other count or search is offered; even hands moves the same hands
    if (config.setpoint.counts === "destroyed" && context.exhaust === true) {
        // results that come by small chances: the windows are worked out, and the primary clock opens them in turn
        return [];
    }
    if (config.setpoint.counts === "destroyed") {
        return [{
            id: "even-hands",
            label: nameOf("time_division_windows"),
            description: EVEN_HANDS_DESCRIPTION,
            strategy: "time_division_windows",
            run: () => generateClockWithSwingBackoff(base_config, quiet, timeDivisionWindowsClock),
        }];
    }
    const doubled_period = secondary !== undefined ? undefined : doubledPeriodOf(base_config);
    const observed_windows_over_limit = observedWindowCycleExceedsLimit(context.window_cycle_ticks);
    const observedWindows = (options: GenerateClockOptions, mode: "ordinary" | "wider") =>
        generateClockWithSwingBackoff(base_config, options, (swings_config, trial_options) => {
            const result = timeStudyWindowsClock(swings_config, trial_options, "always");
            observeTimeStudyResult(swings_config, trial_options, result, activeOutputSwingPass(base_config), mode);
            return result;
        });
    const movedSwing = (options: GenerateClockOptions) => {
        // One search at the planned swing count. Swing backoff would repeat it at every lower count.
        const result = timeStudyWindowsClock(base_config, options, "moved_output_swing");
        if (result.search?.kind !== "moved output swing" || result.search.picked === null) {
            throw new CodedError("no moved output swing passes the clock-only check", reasonOf("no_search_pick", { search: "moved_output_swing" }));
        }
        return result;
    };
    const wider = { ...quiet, time_study_hand_room_outside: true };
    return [
        ...(context.fractional_is_primary === true ? [] : [{
            id: "fractional",
            label: nameOf("euclidean_swings"),
            description: `${TAKT_BATCHES} with fractional swings turned on: an inserter that needs e.g. 3/2 swings for each group of output swings alternates `
                + "between 1 and 2 swings instead of rounding, which can need fewer or shorter enable windows.",
            strategy: "euclidean_swings" as const,
            // planned with fractional swings asked for: its clock's runs are planned so too, as its cycle plan says
            run: () => generateClockWithSwingBackoff(base_config, { ...quiet, fractional_swings: true },
                quiet[quiet_fractional_generator]),
            // the config it is checked on is the alternatives' own, as with the other definitions, and stays so for its
            // chest drill fallbacks, whose own configs would otherwise take its place (withChestDrillFallbacks)
            planned_on: config,
            no_shared_windows: true as const,
            ...(bringsLessThanAFullHand(config) && { fallback: true }),
        }]),
        {
            id: "even-hands",
            label: nameOf("time_division_windows"),
            description: EVEN_HANDS_DESCRIPTION,
            strategy: "time_division_windows" as const,
            run: () => generateClockWithSwingBackoff(base_config, quiet, timeDivisionWindowsClock),
        },
        ...(observed_windows_over_limit ? [] : [{
            ...TIME_STUDY_WINDOWS_MAKER,
            description: "Built from what the inserters actually do rather than from the planned schedule. The build is simulated with only "
                + "the output inserters clocked and every other inserter running freely; each inserter's enable windows are the ticks "
                + "it was busy picking up, swinging and dropping, plus a few ticks of padding. Swings end up spread out, roughly "
                + `one per craft, so its inserters usually have more enable windows than in ${TAKT_BATCHES}, which groups several swings into one enable window. An inserter between two machines that waits at `
                + "its source for a full hand gets short, evenly spaced enable windows instead when they stay stable, so it grabs a hand "
                + "that is already there rather than staying enabled while the machine crafts.",
            run: () => observedWindows(quiet, "ordinary"),
            runWider: () => observedWindows(wider, "wider"),
            search: true,
        }]),
        ...(observed_windows_over_limit ? [] : [{
            ...MOVED_OUTPUT_SWING_MAKER,
            description: `${TIME_STUDY_WINDOWS_MAKER.label} with one output swing moved off its planned start, so the output swings are not evenly `
                + "spaced. A machine only has to make up for what the output inserter takes over the whole period, so it can "
                + "craft more between one pair of swings than the next and carry the difference in its output slot. The swing is "
                + "tried at positions a craft apart and every other inserter's enable windows are observed again for each; a position "
                + "whose neighbours work too is used, the smallest move of those. Only offered when the period has more than one "
                + "output swing and a moved swing passes the clock-only check.",
            run: () => movedSwing(quiet),
            runWider: () => movedSwing(wider),
            search: true,
        }]),
        {
            id: "shifted-swings",
            label: nameOf("phase_shifted_batch"),
            strategy: "phase_shifted_batch" as const,
            description: `${TAKT_BATCHES} with one round of swings moved together to another place in the `
                + "period: an output swing and the input swings planned with it. The plan spaces these rounds evenly, but a "
                + "machine takes a swing whenever its limits allow: an input hand once it is below its insertion limit and before "
                + "it runs out of that ingredient, an output hand once a full one is ready and before the output fills up. Within "
                + "those limits a round can run earlier or later. Enable window lengths and their spacing within the round are kept, so "
                + "swings stay as batched as planned. Every shift is checked with the clock-only check and a shift whose "
                + "neighbours work too is used, the smallest of those. Only offered when the period has more than one round "
                + "and a shift passes.",
            run: () => {
                // one search at the planned swing count, like uneven output swings
                const result = phaseShiftedBatchClock(base_config, { ...quiet, lane_hand_room: "always" });
                if (!(result.search?.kind === "shifted cycle" && result.search.picked !== null)) {
                    throw new CodedError(`no ${nameOf("phase_shifted_batch")} passes the clock-only check`, reasonOf("no_search_pick", { search: "phase_shifted_batch" }));
                }
                return result;
            },
            search: true,
        },
        ...higher_counts.map(higher => ({
            id: `swings-${higher}`,
            label: outputCountLabel(higher, isCountOfEachMachine(base_config, higher)),
            strategy: "batched_swings" as const,
            offers_output_count: true as const,
            description: `${TAKT_BATCHES} with more output swings in a row, shared by the output `
                + "inserters, while the machine keeps crafting between swings. Batches more swings into fewer, longer enable windows.",
            run: () => withSwings(higher, { ...quiet, takt_window_room: { call: "higher_swings", swings: higher } }),
            no_shared_windows: true as const,
            ...(isWakeLessSwingsCandidate(config, higher) && { fallback: true, wake_less_fallback: true as const }),
        })),
        ...lower_counts.map(lower => ({
            id: `swings-${lower}`,
            label: outputCountLabel(lower, isCountOfEachMachine(base_config, lower)),
            strategy: "batched_swings" as const,
            offers_output_count: true as const,
            description: `${TAKT_BATCHES} with fewer output swings in a row, shared by the output `
                + "inserters. The output machine buffers more between swings; useful when the higher swing count "
                + "is unstable.",
            run: () => withSwings(lower, { ...quiet, takt_window_room: { call: "lower_swings", swings: lower } }),
            lower_swing_count: lower,
            no_shared_windows: true as const,
            ...(isWakeLessSwingsCandidate(config, lower) && { fallback: true, wake_less_fallback: true as const }),
        })),
        ...(doubled_period === undefined ? [] : [{
            id: "doubled-period",
            label: `${outputCountLabel(doubled_period.swings, isCountOfEachMachine(base_config, doubled_period.swings))}, twice the period`,
            strategy: "batched_swings" as const,
            offers_output_count: true as const,
            description: `${TAKT_BATCHES} with ${doubled_period.swings} output swing${doubled_period.swings === 1 ? "" : "s"} in a row, on twice the period that the hands need. ${DOUBLED_PERIOD_REASON}`,
            planned_on: doubled_period.config,
            repeat_lcm: doubled_period.cycles,
            run: () => withSecondaryPlanningProvenance((context.planned_swings ?? swings) === doubled_period.swings
                ? generateClockWithSwingBackoff(doubled_period.config, { ...quiet, verify_as_built: true, lane_hand_room: "always", takt_window_room: { call: "primary" } })
                : generateClockForConfig(doubled_period.config, { ...quiet, takt_window_room: { call: "lower_swings", swings: doubled_period.swings } }), "doubled-period"),
            no_shared_windows: true as const,
        }]),
        // no other count is offered beside a forced one, so its fractional swings are tried on the doubled period too
        ...(doubled_period === undefined || !swings_forced || context.fractional_is_primary === true ? [] : [{
            id: "doubled-period-fractional",
            label: `${nameOf("euclidean_swings")}, twice the period`,
            strategy: "euclidean_swings" as const,
            description: `${TAKT_BATCHES} with fractional swings turned on, on twice the period that the hands need. ${DOUBLED_PERIOD_REASON}`,
            planned_on: doubled_period.config,
            repeat_lcm: doubled_period.cycles,
            run: () => withSecondaryPlanningProvenance(generateClockWithSwingBackoff(doubled_period.config, { ...quiet, fractional_swings: true },
                quiet[quiet_fractional_generator]), "doubled-period"),
            no_shared_windows: true as const,
            ...(bringsLessThanAFullHand(config) && { fallback: true }),
        }]),
        {
            id: "full-hand",
            label: nameOf("pitch_pickups"),
            strategy: "pitch_pickups" as const,
            description: "Output inserters swing once per enable window, evenly spaced and timed so the machine already holds a full hand when "
                + "the inserter arrives, instead of grabbing a few items at a time while the machine crafts. Only offered when the "
                + "planned output inserters often need more than one grab per hand and a full hand fits below the output block. The timing is "
                + "searched with clock-only checks, preferring the fewest pickups that wait for items. The timing must "
                + "let the build go back to its rate by itself when the output machines are full; if it does not, some enable windows are lengthened so a second grab can drain the "
                + `surplus. Other inserters keep the enable windows of ${TAKT_BATCHES}.`,
            // the swings back off from the plan's count until a clock holds, whether or not the primary clock holds. Started instead at
            // the first lower count whose planned clock holds where the primary did not, it ended on that count's planned windows on the
            // row of nine automation science assemblers on their line, which lost the full-hand windows Coordinated Sources is built from
            run: () => generateClockWithSwingBackoff(base_config, { ...quiet, lane_hand_room: "always" }, pitchPickupsClock),
            search: true,
            // it tries every start tick between two output swings, each for some window cycles, so on these window cycles it also costs
            // the most. Decided on a window cycle of whole ticks only: the context does not carry the exact ratio of a fractional one
            ...(Number.isInteger(context.window_cycle_ticks) && isWakeLessLongRunPeriod(context.window_cycle_ticks) && { wake_ups_uncounted: true as const }),
        },
        // Round-Robin Polling with a shorter window cycle, where its first plan's window cycle was not too long, so the primary did not try it: a fallback, made
        // only where no clock made before it can be selected as stable, so it never moves a clock that was selected
        ...(context.primitive_tried === true || !primitiveRoundRobinPollingOptionsSupported(small_batches_config, SMALL_BATCHES_OPTIONS)
            || !primitiveRoundRobinPollingConfigSupported(small_batches_config) ? [] : [{
            id: "primitive-grouped",
            label: `${nameOf("round_robin_polling")}, ${SHORTER_WINDOW_CYCLE}`,
            strategy: "round_robin_polling" as const,
            settings: { shorter_window_cycle: true as const },
            description: `${nameOf("round_robin_polling")} with a ${SHORTER_WINDOW_CYCLE}. Uses small output batches when no planned clock holds. Checked for timing margin, clock starts and recovery after interruptions.`,
            run: () => {
                const made = verifiedPrimitiveRoundRobinPollingClock(small_batches_config, { ...quiet, ...SMALL_BATCHES_OPTIONS },
                    context.planned_swings ?? swings, "no-count-holds");
                if (made.clock === null) {
                    const reason = made.report.reason ?? `no ${nameOf("round_robin_polling")} clock with a ${SHORTER_WINDOW_CYCLE} holds`;
                    if (made.hand_limit !== undefined) throw new CodedError(reason, reasonOf("primitive_grouped_hand_limit", { ...made.hand_limit }));
                    throw new Error(reason);
                }
                return made.clock;
            },
            fallback: true,
        }]),
        // only the takers of a machine that feeds two or more of the machines that make the target are clocked: a fallback, made
        // only where no clock made before it can be selected as stable, so it never moves a clock that was selected
        {
            id: "metered-takers",
            label: `${nameOf("round_robin_polling")}, metered takers`,
            strategy: "round_robin_polling" as const,
            settings: { metered_takers: true as const },
            description: `${nameOf("round_robin_polling")} with only the takers of a machine that feeds two or more of the machines that make the target clocked: `
                + "each opens long enough to collect a full hand and begin its swing when supplied, in turn with the other takers of its machine. Every other inserter is always enabled. "
                + "The period is the shortest on which each taker moves whole hands and whole crafts of its machine.",
            run: () => meteredTakersClock(config, quiet.logger ?? default_logger),
            fallback: true,
        },
        // only for machines of unequal speed or productivity: exact hands gain some of those builds a stable clock and cost
        // others theirs, so these are fallbacks too, and not made beside a stable clock
        ...(context.machine_output_shares !== true ? [] : [{
            id: "exact-hands",
            label: `${TAKT_BATCHES}, exact hands`,
            strategy: "batched_swings" as const,
            description: `${TAKT_BATCHES} planned so that each output inserter moves its planned hands and no more, and the machines that make the item are refilled from the insertion limit on, not only when they run low. `
                + "For machines of different speed or productivity that make the same item. Only made when no other clock is stable.",
            run: () => generateClockWithSwingBackoff(base_config,
                { ...quiet, exact_output_hands: true, verify_as_built: true, lane_hand_room: "always", takt_window_room: { call: "primary" } }),
            exact_hands: "own_cycles" as const,
            no_shared_windows: true as const,
            fallback: true,
            only_without_stable: true as const,
        }]),
        ...(context.machine_output_shares !== true || observed_windows_over_limit ? [] : [{
            id: "exact-hands-observed",
            label: `${TIME_STUDY_WINDOWS_MAKER.label}, exact hands`,
            strategy: TIME_STUDY_WINDOWS_MAKER.strategy,
            description: `${TIME_STUDY_WINDOWS_MAKER.label} on the plan of ${TAKT_BATCHES}, exact hands. Only made when no other clock is stable.`,
            run: () => observedWindows({ ...quiet, exact_output_hands: true }, "ordinary"),
            exact_hands: "own_cycles" as const,
            no_shared_windows: true as const,
            fallback: true,
            only_without_stable: true as const,
        }, {
            id: "exact-hands-one-cycle",
            label: `${TIME_STUDY_WINDOWS_MAKER.label}, exact hands, machines together`,
            strategy: TIME_STUDY_WINDOWS_MAKER.strategy,
            description: `${TIME_STUDY_WINDOWS_MAKER.label} on the plan of ${TAKT_BATCHES}, exact hands, where the output inserters of all these machines open at the same interval. `
                + "Only made when no other clock is stable.",
            run: () => observedWindows({ ...quiet, exact_output_hands: true, one_output_cycle: true }, "ordinary"),
            exact_hands: "one_cycle" as const,
            no_shared_windows: true as const,
            fallback: true,
            only_without_stable: true as const,
        }]),
    ];
}



/** Sentences for an alternative's description about what the clock-only check found beyond the output count */
export function asBuiltNotes(as_built: AsBuiltStabilityCheck | undefined, expected_output_items: number, product_kind?: "fluid"): string {
    if (as_built === undefined) {
        return "";
    }
    let notes = "";
    if (as_built.repeat_window_cycles !== undefined && as_built.repeat_output_items !== undefined) {
        const expected = expected_output_items * as_built.repeat_window_cycles;
        notes += ` In the clock-only check the build repeats every ${as_built.repeat_window_cycles} periods instead of every period, `
            + `moving ${as_built.repeat_output_items} of ${expected} ${unitOf(product_kind)} over them.`;
    }
    notes += confirmationCutNote(as_built.confirmation_cut, as_built.start_phases_checked);
    return notes;
}



/**
 * The verdict of the disturbance trials of a clock with those on the copies that share a lane: a new verdict, the one of the
 * trials of one copy unchanged (a memo keeps it). A loss after which a copy is not back makes it one the clock does not get
 * back from.
 */
export function withCopiesTrial(verdict: DisturbanceTrialVerdict | null, copies: CopiesTrialVerdict | null): DisturbanceTrialVerdict | null {
    if (verdict === null || copies === null) return verdict;
    // the window cycles to be back stay those of one copy, which the ranking reads; the copies' are in `on_copies`
    if (copies.survives) return withSampledCounterRecovery({ ...verdict, on_copies: copies },
        needsSampledCounterRecovery(verdict) || needsSampledCounterRecovery(copies));
    return { ...verdict, survives: false, broken_by: [...verdict.broken_by, `${copies.broken_by} on the copies that share a lane`], recovered_after_window_cycles: null, on_copies: copies };
}



/** A sentence for an alternative's description about the losses its clock does not get back from, or why none was tried */
export function disturbanceTrialNote(verdict: DisturbanceTrialVerdict | null, not_tried: string | undefined): string {
    if (verdict === null) {
        return not_tried === undefined ? "" : ` Its supply stops and output blockages could not be tried, so whether it goes back to its rate by itself after one is not known: ${not_tried.replace(/\.$/, "")}.`;
    }
    if (verdict.survives) {
        return "";
    }
    return verdict.broken_by.length === 0 ? " It was off its expected output in the run used for the loss trials, so it is not counted as stable."
        : ` It is not stable: the build does not go back to its expected output by itself under this clock after ${verdict.broken_by.join(", or after ")}.${notTriedSentence(verdict.not_tried)}`
            + (verdict.on_copies?.text === undefined ? "" : ` ${verdict.on_copies.text}`);
}




/**
 * Items a second the clock moves over all copies. A whole number of copies keeps the plain product; a fractional one
 * is multiplied as an exact fraction, so 5.5 copies carry no float error of their own.
 */
export function itemsPerSecondOverCopies(items_per_window_cycle: number, window_cycle_ticks: number, copies: number): number {
    if (Number.isInteger(copies)) {
        return items_per_window_cycle * 60 / window_cycle_ticks * copies;
    }
    return fraction(copies).multiply(items_per_window_cycle * 60).divide(window_cycle_ticks).toDecimal();
}



export type VerificationAssessment = DisturbanceTrialAssessment & Pick<ClockAssessment, "start_dependence"> & {
    /** The wake-ups of the clock from the starts, once tried: null where its build has no loop */
    wake_ups_from_starts?: WakeUpsFromStarts | null;
};



/** A clock already assessed by another task can still be needed for the hand room comparison. */
export interface HandRoomComparison {
    assessMerged: (result: BlueprintGenerationResult) => boolean;
    alternative?: ClockAlternative;
}



/**
 * A sentence for an alternative's description about its wake-ups from more than one start, on a build with a loop, whose
 * wake-ups depend on the start: the mean it is ranked by, the judged start's figure and the range.
 */
export function wakeUpsFromStartsNote(from_starts: WakeUpsFromStarts | undefined, cold: number | null): string {
    if (from_starts === undefined) {
        return "";
    }
    const figures = from_starts.wake_ups_per_minute;
    const round = (figure: number) => Math.round(figure).toLocaleString("en-US");
    return ` With a loop in the build, its wakeups depend on where its clock is when the build starts: from ${figures.length} start points,`
        + ` ${round(Math.min(...figures))} to ${round(Math.max(...figures))} a minute, ${round(from_starts.mean)} on average, which it is ranked by`
        + (cold === null ? "." : ` (${round(cold)} from a cold start).`);
}



/** Whether a clock has windows the generator made for a drill into a chest */
export function plannedChestDrillWindows(result: BlueprintGenerationResult): boolean {
    return result.chest_drills?.some(drill => drill.planned && drill.enabled_ticks !== null) ?? false;
}
