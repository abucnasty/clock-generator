import { openOrdinaryModel } from "./rank";
import type { PreferenceModel } from "./search/models/ordinary";
import type { ItemRef } from '../data/item-ref';
import { activeOutputSwingPass, swingCountAllowed, userForcedTerminalSwingCount, withInternalTerminalSwingCount } from './output-swing-pass';
import { composedPeriod } from '../config/setpoint-rate';
import { planningPeriodOf, type PlanningConfig } from '../config/planning-period';
import { fraction } from '../data-types/fraction';
import type { Config } from '../config';
import { EntityId } from '../entities';
import { createEntityRegistryFromConfig } from './sequence/config-registry';
import { default_logger } from '../common/logger';
import { DisturbanceTrialVerdict, needsSampledCounterRecovery, withSampledCounterRecovery } from './disturbance-trial';
import { chestDrillFallbackConfig, hasPlannedChestDrill } from './chest-drill-windows';
import { delayedHandRoomTicks, fuelRoomTicks, type SerializableClockWindows } from './clock';
import { OpenRange } from '../data-types';
import { timeDivisionWindowsClock } from './candidates/time-division-windows';
import { pitchPickupsClock } from './candidates/pitch-pickups';
import { canRoundRobinPollingShorten } from './candidates/round-robin-polling';
import { timeStudyWindowsClock } from './candidates/time-study-windows';
import { phaseShiftedBatchClock } from './candidates/phase-shifted-batch';
import { generateClockForConfig, generateClockWithSwingBackoff } from './generate-clock';
import { primitiveRoundRobinPollingOptionsSupported, verifiedPrimitiveRoundRobinPollingClock } from './candidates/round-robin-polling-primitive-verified';
import { meteredTakersClock } from './candidates/metered-takers';
import { primitiveRoundRobinPollingConfigSupported } from './candidates/round-robin-polling-primitive';
import { swingCountsListed } from './planner/window-cycles';
import { secondaryPlanningCountOf, withSecondaryPlanningProvenance } from './round-robin-polling-primitive-policy';
import { isFluidSetpoint } from '../config/setpoint-check';
import type { BlueprintGenerationResult, GenerateClockOptions } from './plan/unclocked-run';
import { OutputCyclePlan, plannedTerminalSwingCount, usesMachineOutputShares } from './sequence/cycle/output-cycle';
import { ignoredLcmItemsOf } from './planner/composition';
import { EntityTransferCountMap } from './sequence/cycle/swing-counts';
import { CodedError, reasonOf } from './maker-log';
import { TaktOutputHandsError } from './plan/takt-output-hands';
import { ClockRanking, stableClockOnOfferWithModel } from './rank';
import { TargetProductionRate } from './target-production-rate';
import { AsBuiltStabilityCheck, DisturbanceTrialAssessment, ClockAssessment, isWakeLessLongRunPeriod } from './trial';
import type { WakeUpsFromStarts } from './wake-ups-from-starts';
import { notTriedSentence } from './why-not-stable';
import { isInternalError } from './copies-verdict';
import { confirmationCutNote } from './confirmation-cut';
import { buildToNameOf } from './build-names';
import { capitalized, drillNameInText, insertersInSentence, textWords } from './entity-name';
import type { CopiesTrialVerdict } from './shared-lane-trial';
import { searchesEverywhere, BATCHED_SWINGS_DESCRIPTION, MOVED_OUTPUT_SWING_MAKER, RESULTS_IN_TURN_DESCRIPTION, RESULTS_IN_TURN_ID, SHORTER_WINDOW_CYCLE, SMALL_BATCHES_OPTIONS, TAKT_BATCHES, TIME_STUDY_WINDOWS_MAKER, holds, nameOf, observeTimeStudyResult, observedWindowCycleExceedsLimit, quiet_fractional_generator } from './alternatives-types';
import type { AlternativeDefinition, ClockAlternative, ClockAlternativeContext, ClockAlternativeRun, QuietAlternativeOptions } from './alternatives-types';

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
    const generate = (belt_config: Config, fuel_hand_room: boolean = false) => generateClockWithSwingBackoff(
        { ...belt_config, overrides: { ...belt_config.overrides, derive_clock_windows: false } },
        { ...options, verify_as_built: true, lane_hand_room: "always", fuel_hand_room, onProgressDetail: report, takt_window_room: { call: "primary" } });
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
        : " Made for a backed-up belt. Each belt inserter gets the enable windows it needs with backpressure at the pickup. "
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
    return definitions.map(definition => ({ ...definition, ...(definition.no_shared_windows !== true && { sharedWindows: () => {
        shared ??= alternativeDefinitionsWithFuelHandRoom(config, context, { ...quiet, shared_windows: true });
        return shared.find(it => it.id === definition.id);
    } }), withoutLoopWindows: () => {
        without_loop ??= alternativeDefinitionsWithFuelHandRoom(config, context, { ...quiet, loop_windows: false });
        return without_loop.find(it => it.id === definition.id);
    }, withoutInLoopWindows: () => {
        without_in_loop ??= alternativeDefinitionsWithFuelHandRoom(config, context, { ...quiet, loop_windows: "out-of-loop" });
        return without_in_loop.find(it => it.id === definition.id);
    } }));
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
    const fallbacks = (["one tick longer", "always enabled"] as const).map(fallback => {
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
const EVEN_HANDS_DESCRIPTION = "One enable window for each hand an inserter moves in the window cycle, the enable windows spread evenly over the window cycle "
    + "and each a tick shorter than the inserter's swing time, so an enable window moves one hand whenever in it the source "
    + "has the hand and the sink takes it. Inserters that move the same hands each window cycle, such as those of two "
    + "halves of a build that do the same thing, get the same enable windows and share an enable window decider. Only offered "
    + "where every inserter takes from a machine or a chest and moves a whole number of hands each window cycle.";



/** Try longer repeats at the same planner swing count, before any of them reaches simulation. */
export type RepeatWindows = Pick<BlueprintGenerationResult, "clock_windows" | "unplanned_inserter_clocks">;



export const TILED_LCM_REPEAT = Symbol("tiled LCM repeat");


export class SkippedWindowVariant extends Error {}



/** Compare enable windows and separate fuel clocks. Ignore only the specified entity windows. */
function tilesPrimary(primary: RepeatWindows, repeat: RepeatWindows, ticks: number, multiplier: number,
    ignored_windows?: ReadonlySet<string>): boolean {
    const ownClocks = (clock: RepeatWindows) => Object.entries(clock.unplanned_inserter_clocks ?? {})
        .filter(([, control]) => control.own_clock);
    const primary_own = ownClocks(primary);
    const repeat_own = ownClocks(repeat);
    if (primary_own.length !== repeat_own.length || primary_own.some(([id, control]) => {
        const other = repeat.unplanned_inserter_clocks?.[id];
        return other?.own_clock !== true || other.modulus !== control.modulus
            || other.window.start !== control.window.start || other.window.end !== control.window.end;
    })) return false;

    const reduce = (ranges: SerializableClockWindows[string]) =>
        OpenRange.reduceRanges(ranges.map(({ start, end }) => OpenRange.from(start, end)));
    const usedWindows = (clock: RepeatWindows) => Object.entries(clock.clock_windows)
        .filter(([id, ranges]) => !ignored_windows?.has(id) && ranges.length > 0);
    const primary_windows = usedWindows(primary);
    if (primary_windows.length !== usedWindows(repeat).length) return false;
    return primary_windows.every(([id, ranges]) => {
        const tiled = reduce(Array.from({ length: multiplier }, (_, index) => ranges.map(({ start, end }) =>
            ({ start: start + index * ticks, end: end + index * ticks }))).flat());
        const actual = reduce(repeat.clock_windows[id] ?? []);
        return tiled.length === actual.length && tiled.every((range, index) =>
            range.start_inclusive === actual[index].start_inclusive && range.end_inclusive === actual[index].end_inclusive);
    });
}



export function uncheckedRepeatWindows(config: Config, options: GenerateClockOptions): BlueprintGenerationResult {
    // Compare the planned clock with room for belt pickups before the starts used to choose that room or shape the windows.
    return generateClockForConfig(config, { ...options, verify_as_built: false, lane_hand_room: "always",
        fuel_consumption_view: false, modulo_blueprint: false });
}



export function repeatWindowsOf(result: BlueprintGenerationResult): RepeatWindows {
    return { clock_windows: result.clock_windows, unplanned_inserter_clocks: result.unplanned_inserter_clocks };
}



function lcmRepeatDefinitions(config: Config, context: ClockAlternativeContext, quiet: QuietAlternativeOptions): AlternativeDefinition[] {
    const plan = context.lcm_repeat;
    if (plan === undefined || planningPeriodOf(config) !== undefined || config.overrides?.terminal_swing_count !== undefined) return [];
    const { terminal_swing_count, computed_lcm } = plan;
    if (!swingCountAllowed(context.output_swing_pass, terminal_swing_count)) return [];
    const container_drills = new Set(config.drills?.configs
        .filter(drill => drill.target.type === "chest").map(drill => EntityId.forDrill(drill.id).id));
    return [2, 3].flatMap(multiplier => {
        const ticks = context.window_cycle_ticks * multiplier;
        if (observedWindowCycleExceedsLimit(ticks)) return [];
        const lcm = computed_lcm * multiplier;
        const repeated: PlanningConfig = { ...config, overrides: { ...config.overrides, derive_clock_windows: false, lcm } };
        const planned_on = withInternalTerminalSwingCount(repeated, terminal_swing_count);
        return [{
            id: `lcm-${lcm}`,
            label: `${TAKT_BATCHES}, ${multiplier}× repeat`,
            description: `${TAKT_BATCHES} with a clock that repeats after ${lcm} output cycles, keeping the number of output swings each cycle.`,
            strategy: "batched_swings",
            repeat_lcm: lcm,
            planned_on,
            run: () => {
                const requireRepeatPlan = (result: BlueprintGenerationResult) => {
                    const planned_ticks = result.simulation_duration.ticks;
                    const planned_swings = plannedTerminalSwingCount(result.output_cycle_plan) ?? null;
                    if (planned_ticks === ticks && result.computed_lcm === computed_lcm && planned_swings === terminal_swing_count) return;
                    throw new CodedError("The longer repeat did not preserve the primary output cycle plan.", reasonOf("lcm_repeat_plan_changed", {
                        expected_ticks: ticks, planned_ticks,
                        expected_swings: terminal_swing_count, planned_swings,
                        expected_computed_lcm: computed_lcm, planned_computed_lcm: result.computed_lcm,
                    }));
                };
                if (plan.primary_plan !== undefined && quiet.shared_windows !== true
                    && quiet.lane_hand_room !== "never" && quiet.lane_hand_room !== "inside") {
                    const unchecked = uncheckedRepeatWindows(planned_on, quiet);
                    requireRepeatPlan(unchecked);
                    if (tilesPrimary(plan.primary_plan, unchecked, context.window_cycle_ticks, multiplier)) throw TILED_LCM_REPEAT;
                }
                const result = generateClockForConfig(planned_on, {
                    ...quiet, takt_window_room: { call: "higher_swings", swings: terminal_swing_count },
                });
                requireRepeatPlan(result);
                // A different drill pulse alone does not justify a longer clock for a container-fed build.
                if (tilesPrimary(plan.primary, result, context.window_cycle_ticks, multiplier, container_drills)) throw TILED_LCM_REPEAT;
                return { ...result, used_terminal_swing_count: terminal_swing_count };
            },
            no_shared_windows: true,
        }];
    });
}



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
 * The swing counts whose wake-ups the long run cannot count (`wake_less_fallback`) to make after every other clock but the
 * per-branch one: all of them while no stable clock with counted wake-ups is on offer in `runs` (`stableClockOnOffer`, by the
 * search's own ranking), none once one is, as it ranks above each of them. Node's generation and the site's coordinator alike.
 */
export function wakeLessFallbacksToRun<T extends { id: string; label: string }, D>(
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    waiting: D[],
): D[] {
    return wakeLessFallbacksToRunWithModel(openOrdinaryModel(), runs, rankingOf, waiting);
}

export function wakeLessFallbacksToRunWithModel<T extends { id: string; label: string }, D>(
    model: PreferenceModel,
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    waiting: D[],
): D[] {
    return stableClockOnOfferWithModel(model, runs, rankingOf) === undefined ? waiting : [];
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
    // the counts the build plan lists its main-period choices for (planner/periods.ts)
    const { lower: lower_counts, higher: higher_counts } = swingCountsListed(swings, context.planned_swings ?? swings, swings_forced, context.window_cycle_ticks, context.output_swing_pass);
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
            description: `${TAKT_BATCHES} with fractional swings turned on: an inserter that needs e.g. 3/2 swings each output cycle alternates `
                + "between 1 and 2 swings instead of rounding, which can need fewer or shorter enable windows.",
            strategy: "euclidean_swings" as const,
            // planned with fractional swings asked for: its clock's runs are planned so too, as its cycle plan says
            run: () => generateClockWithSwingBackoff(base_config, { ...quiet, fractional_swings: true },
                quiet[quiet_fractional_generator]),
            // the config it is checked on is the alternatives' own, as with the other definitions, and stays so for its
            // chest drill fallbacks, whose own configs would otherwise take its place (withChestDrillFallbacks)
            planned_on: config,
            no_shared_windows: true as const,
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
                + "spaced. A machine only has to make up for what the output inserter takes over the whole window cycle, so it can "
                + "craft more between one pair of swings than the next and carry the difference in its output slot. The swing is "
                + "tried at positions a craft apart and every other inserter's enable windows are observed again for each; a position "
                + "whose neighbours work too is used, the smallest move of those. Only offered when the window cycle has more than one "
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
                + "window cycle: an output swing and the input swings planned with it. The plan spaces these rounds evenly, but a "
                + "machine takes a swing whenever its limits allow: an input hand once it is below its insertion limit and before "
                + "it runs out of that ingredient, an output hand once a full one is ready and before the output fills up. Within "
                + "those limits a round can run earlier or later. Enable window lengths and their spacing within the round are kept, so "
                + "swings stay as batched as planned. Every shift is checked with the clock-only check and a shift whose "
                + "neighbours work too is used, the smallest of those. Only offered when the window cycle has more than one round "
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
            label: `${TAKT_BATCHES}: ${higher} output swings each output cycle`,
            strategy: "batched_swings" as const,
            offers_output_count: true as const,
            description: `${TAKT_BATCHES} with a longer output cycle: the output inserter takes ${higher} hands each output cycle instead of `
                + `${swings} while the machine keeps crafting between swings. Batches more swings into fewer, longer enable windows.`,
            run: () => withSwings(higher, { ...quiet, takt_window_room: { call: "higher_swings", swings: higher } }),
            no_shared_windows: true as const,
            ...(isWakeLessSwingsCandidate(config, higher) && { fallback: true, wake_less_fallback: true as const }),
        })),
        ...lower_counts.map(lower => ({
            id: `swings-${lower}`,
            label: `${TAKT_BATCHES}: ${lower} output swing${lower === 1 ? "" : "s"} each output cycle`,
            strategy: "batched_swings" as const,
            offers_output_count: true as const,
            description: `${TAKT_BATCHES} with the output inserter limited to ${lower} swing${lower === 1 ? "" : "s"} each output cycle `
                + `instead of ${swings}. The output machine buffers more between swings; useful when the higher swing count `
                + "is unstable.",
            run: () => withSwings(lower, { ...quiet, takt_window_room: { call: "lower_swings", swings: lower } }),
            lower_swing_count: lower,
            no_shared_windows: true as const,
            ...(isWakeLessSwingsCandidate(config, lower) && { fallback: true, wake_less_fallback: true as const }),
        })),
        ...lcmRepeatDefinitions(config, context, quiet),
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
                + "The window cycle is the shortest on which each taker moves whole hands and whole crafts of its machine.",
            run: () => meteredTakersClock(config, quiet.logger ?? default_logger),
            fallback: true,
        },
    ];
}



/** Sentences for an alternative's description about what the clock-only check found beyond the output count */
export function asBuiltNotes(as_built: AsBuiltStabilityCheck | undefined, expected_output_items: number): string {
    if (as_built === undefined) {
        return "";
    }
    let notes = "";
    if (as_built.repeat_window_cycles !== undefined && as_built.repeat_output_items !== undefined) {
        const expected = expected_output_items * as_built.repeat_window_cycles;
        notes += ` In the clock-only check the build repeats every ${as_built.repeat_window_cycles} window cycles instead of every window cycle, `
            + `moving ${as_built.repeat_output_items} of ${expected} items over them.`;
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
 * wake-ups depend on the start: the mean it is ranked by, the cold start's figure and the range.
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
