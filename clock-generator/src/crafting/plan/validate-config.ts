import { Config, type TargetCounts } from "../../config";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { assertLaneCapacity } from "../../config/lane-capacity-validator";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { SerializableTransferPlan } from "../sequence/cycle/swing-counts";
import { OutputCyclePlan, plannedTerminalSwingCount } from "../sequence/cycle/output-cycle";
import { evenOutputSwings } from "../sequence/cycle/target-ends";
import { Logger } from "../../common/logger";
import type { ReadableEntityRegistry } from "../../entities";
import { outputSwingsPerCycleOf, skippedOutputShareError } from "./allocation";
import { plannedOutputCycleOf, transferPlanOf, type PreparedCrafts } from "./unclocked-run-helpers";
import { withTickPurpose } from "../run-log/tick-ledger";
import { assertCanClock, coreFluidCheck, corePrepare, planningRefusedError } from "./core-check";
import { ClockWindowCycleLimitError, SIMULATION_BUDGET_TICKS } from "./clock-window-cycle-limit";
import { assertBuildChecks } from "./unclocked-run-build";
import { isFluidSetpoint } from "../../config/setpoint-check";
import { hasShorterWindowCycle } from "../generate/shorter-window-cycle";
import { withEntityNames } from "../names/entity-keys-in-text";
import { splitterRouteNoteOf } from "../../config/splitter-feeds";
import type { FluidBalance, FluidTopology } from "../../config/fluid-topology";

/** What validating a config finds out before any clock is generated */
export interface ConfigValidation {
    /** Hands each inserter and drill moves per crafting cycle */
    transfer_plan: SerializableTransferPlan;
    /** Crafting cycles in one window cycle: the computed LCM, or the config's override */
    used_lcm: number;
    /**
     * Hands each output inserter takes per crafting cycle, before any duration or stability backoff; for a target that
     * counts an item destroyed, the hands brought into the machine that destroys it
     */
    output_swings_per_cycle: number;
    /** `output_swings_per_cycle`, where every output machine makes this same whole count (`evenOutputSwings`) */
    even_output_swings?: number;
    /** What the target's rate counts: the item made and taken out, or the item brought in and destroyed */
    counts: TargetCounts;
    cycle_ticks: number;
    window_cycle_ticks: number;
    fluid_balance?: FluidBalance;
    fluid_topology?: FluidTopology;
    splitter_route_note?: string;
}

/**
 * Checks that a clock can be planned for the config and returns that plan, without generating any clock: every
 * ingredient and output has an inserter, no belt states a flow direction across the copy spacing, the machines can reach
 * the target rate, no belt lane is asked for more than it carries, and every belt that is filled is planned for. Costs one prepare run (the machines crafting until output blocked; a second with the belts backed up
 * where they move, which the output swings are counted on), and one more for a fluid target, for a build with outside supply and for one with fewer
 * output swings than first planned, where a generation clocks another build than the first run prepared, instead of the hundreds of simulations a generation does. Throws with the reason when the config is not valid.
 *
 * A generation can still end up with another plan than this one: it lowers the output swings when the planned
 * count is unstable, and offers other counts as potential clocks.
 */
export function validateConfig(config: Config, options: { logger?: Logger; fractional_swings?: true } = {}): ConfigValidation {
    try {
        return checkedPlanOf(config, options);
    } catch (error) {
        // the plan, the simulator and the build checks name an entity by its key: the error stays the same, its text is for the user
        if (error instanceof Error) error.message = withEntityNames(error.message, config.chests);
        throw error;
    }
}

function checkedPlanOf(config: Config, options: { logger?: Logger; fractional_swings?: true }): ConfigValidation {
    const logger = options.logger ?? { log: () => { }, warn: () => { }, error: () => { }, debug: () => { } };
    assertBuildChecks(config);
    const splitter_route_note = splitterRouteNoteOf(config);
    const notes = splitter_route_note === undefined ? {} : { splitter_route_note };

    if (isFluidSetpoint(config)) {
        const plan = withTickPurpose("config_check", () => coreFluidCheck(config), { claim: true });
        assertLaneCapacity(config);
        assertPlanningRun(config, false);
        assertWithinLimit(plan);
        return { ...plan, ...notes };
    }
    const fractional = options.fractional_swings === true;
    const { entity_registry, crafts, controls_refused } = preparedBuildOf(config, fractional);

    const forced = config.overrides?.terminal_swing_count !== undefined;
    let candidate = config;
    const { output_cycle_plan, output_inserters, all_output_inserters } = withTickPurpose("config_check", () => {
        let first_refusal: Error | undefined;
        for (;;) {
            try {
                return plannedOutputCycleOf(candidate, entity_registry, crafts, logger, fractional);
            } catch (error) {
                const skipped = skippedOutputShareError(config, error, { forced, fractional });
                if (skipped === null) throw error;
                first_refusal ??= skipped;
                if (skipped.terminal_swing_count <= 1) throw first_refusal;
                candidate = { ...config, overrides: { ...config.overrides, terminal_swing_count: skipped.terminal_swing_count - 1 } };
            }
        }
    }, { claim: true });
    // the planner has accepted the target: now no belt lane may be asked for more than it carries
    assertLaneCapacity(config);
    const { recipe_lcm, serializable_transfer_plan } = transferPlanOf(config, output_cycle_plan, entity_registry);
    const cycle_ticks = output_cycle_plan.total_duration.ticks;
    // the hands one output machine gives up a cycle, over all the inserters that take from it; for a target that counts an
    // item destroyed, the hands brought into one machine that destroys it, over all the inserters that bring them (as the
    // clocks are named)
    const output_swings_per_cycle = outputSwingsPerCycleOf(output_cycle_plan, output_inserters[0], all_output_inserters);
    const even_output_swings = evenOutputSwings(config, output_cycle_plan);
    const validation: ConfigValidation = {
        ...notes,
        transfer_plan: serializable_transfer_plan,
        used_lcm: recipe_lcm,
        output_swings_per_cycle,
        ...(even_output_swings !== undefined && { even_output_swings }),
        counts: config.setpoint.counts ?? "made",
        cycle_ticks,
        window_cycle_ticks: OutputCyclePlan.ticksOfCycles(output_cycle_plan, recipe_lcm),
    };
    assertPlanningRun(candidate, fractional, withoutOutsideSupply(candidate) === config ? { refused: controls_refused } : undefined);
    // a generation answers a longer window cycle with fewer output swings only where it may choose their count. It starts
    // below the count of the plan, which is not the sum of hands above where inserters share a machine's output
    const planned_count = forced || fractional || validation.counts === "destroyed" ? undefined : plannedTerminalSwingCount(output_cycle_plan);
    if (planned_count === undefined || validation.window_cycle_ticks >= SIMULATION_BUDGET_TICKS && !hasShorterWindowCycle(withoutOutsideSupply(config), planned_count)) assertWithinLimit(validation);
    return validation;
}

/** Throws the refusal of the first planning run where the plan's window cycle is over the limit and stays the only one */
function assertWithinLimit({ window_cycle_ticks, cycle_ticks, used_lcm, output_swings_per_cycle }: ConfigValidation): void {
    if (window_cycle_ticks < SIMULATION_BUDGET_TICKS) return;
    throw new ClockWindowCycleLimitError({ terminal_swing_count: output_swings_per_cycle, base_cycle_ticks: cycle_ticks, computed_lcm: used_lcm,
        effective_lcm: used_lcm, window_cycle_ticks, limit_ticks: SIMULATION_BUDGET_TICKS });
}

/**
 * A destroyed target is planned arithmetically, and the simulator only says whether it refuses the build that a
 * generation clocks, in words for the user. Every other build uses the simulator's prepare. `controls_refused` is of the
 * whole build at its first count of output swings: `assertPlanningRun` asks for any other that a generation clocks.
 */
function preparedBuildOf(config: Config, fractional: boolean): { entity_registry: ReadableEntityRegistry; crafts: PreparedCrafts; controls_refused?: string } {
    const entity_registry = createEntityRegistryFromConfig(config);
    const clocked = withoutOutsideSupply(config);
    if (config.setpoint.counts === "destroyed") {
        return { entity_registry, crafts: new Map(), controls_refused: withTickPurpose("config_check", () => assertCanClock(clocked), { claim: true }) };
    }
    const { crafts, controls_refused } = withTickPurpose("config_check", () => corePrepare(config, false, clocked === config ? controlsAsked(fractional) : {}), { claim: true });
    return { entity_registry, crafts: new Map(crafts), controls_refused };
}

const controlsAsked = (fractional: boolean): { controls: true; fractional_swings?: true } => fractional ? { controls: true, fractional_swings: true } : { controls: true };

/**
 * Throws, in words for the user, where the first planning run of a generation refuses its plan, inserter clocks or
 * controls. `known`: what the simulator already answered for this build.
 */
function assertPlanningRun(config: Config, fractional: boolean, known?: { refused?: string }): void {
    const clocked = withoutOutsideSupply(config);
    const { refused } = known ?? { refused: withTickPurpose("config_check", () => clocked.setpoint.counts === "destroyed"
        ? assertCanClock(clocked) : corePrepare(clocked, false, controlsAsked(fractional)).controls_refused, { claim: true }) };
    if (refused !== undefined) throw planningRefusedError(refused);
}
