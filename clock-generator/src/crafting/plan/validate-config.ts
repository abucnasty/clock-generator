import { planningPeriodOf } from "../../config/planning-period";
import { assertOutputTransferGenerationSupported } from "../../config/output-transfer-generation";
import { Config } from "../../config";
import type { TargetCounts } from "../../config/schema";
import { assertInserterCoverage } from "../../config/inserter-coverage-validator";
import { validateCopies } from "../../config/copies-validator";
import { assertFlowAlongCopySpacing } from "../shared-lane-lanes";
import { assertFeasible } from "../feasibility/assert-feasible";
import { assertLaneCapacity } from "../../config/lane-capacity-validator";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { SerializableTransferPlan } from "../sequence/cycle/swing-counts";
import { OutputCyclePlan, plannedTerminalSwingCount, usesMachineOutputShares } from "../sequence/cycle/output-cycle";
import { OutputShareAllocationError } from "../sequence/cycle/output-shares";
import { Logger } from "../../common/logger";
import { Inserter, type ReadableEntityRegistry } from "../../entities";
import { plannedOutputCycleOf, transferPlanOf, type PreparedCrafts } from "../plan/unclocked-run";
import { withTickPurpose } from "../tick-ledger";
import { coreFluidCheck, corePrepare } from "./core-check";
import { isFluidSetpoint } from "../../config/setpoint-check";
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
 * where they move, which the output swings are counted on) instead of the hundreds of simulations a generation does. Throws with the reason when the config is not valid.
 *
 * A generation can still end up with another plan than this one: it lowers the output swings when the planned
 * count is unstable, and offers other counts as potential clocks.
 */
export function validateConfig(config: Config, options: { logger?: Logger; fractional_swings?: true } = {}): ConfigValidation {
    const logger = options.logger ?? { log: () => { }, warn: () => { }, error: () => { }, debug: () => { } };
    assertOutputTransferGenerationSupported(config);
    assertInserterCoverage(config);
    validateCopies(config);
    assertFlowAlongCopySpacing(config);
    assertFeasible(config);
    const splitter_route_note = splitterRouteNoteOf(config);
    const notes = splitter_route_note === undefined ? {} : { splitter_route_note };

    if (isFluidSetpoint(config)) {
        const plan = withTickPurpose("config_check", () => coreFluidCheck(config), { claim: true });
        assertLaneCapacity(config);
        return { ...plan, ...notes };
    }
    const { entity_registry, crafts } = preparedBuildOf(config);

    const fractional = options.fractional_swings === true;
    const can_lower_output_shares = !fractional && config.overrides?.terminal_swing_count === undefined && planningPeriodOf(config) === undefined;
    const { output_cycle_plan, output_inserters, all_output_inserters } = withTickPurpose("config_check", () => {
        let candidate = config;
        let first_refusal: OutputShareAllocationError | undefined;
        for (;;) {
            try {
                return plannedOutputCycleOf(candidate, entity_registry, crafts, logger, fractional);
            } catch (error) {
                if (!can_lower_output_shares || !(error instanceof OutputShareAllocationError)) throw error;
                first_refusal ??= error;
                if (error.terminal_swing_count <= 1) throw first_refusal;
                candidate = { ...config, overrides: { ...config.overrides, terminal_swing_count: error.terminal_swing_count - 1 } };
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
    const destroyed = output_cycle_plan.production_rate.counts === "destroyed";
    const machine_of = (inserter: Inserter) => (destroyed ? inserter.sink : inserter.source).entity_id.id;
    const first_output_machine_id = machine_of(output_inserters[0]);
    const output_ids = new Set(all_output_inserters
        .filter(it => machine_of(it) === first_output_machine_id)
        .map(it => it.entity_id.id));
    const output_swings_per_cycle = usesMachineOutputShares(output_cycle_plan) ? plannedTerminalSwingCount(output_cycle_plan)! : output_cycle_plan.entity_transfer_map.entries_array()
        .filter(([entity_id]) => output_ids.has(entity_id.id))
        .reduce((sum, [, planned]) => sum + planned.total_transfer_count.toDecimal(), 0) || 1;
    return {
        ...notes,
        transfer_plan: serializable_transfer_plan,
        used_lcm: recipe_lcm,
        output_swings_per_cycle,
        counts: config.setpoint.counts ?? "made",
        cycle_ticks,
        window_cycle_ticks: OutputCyclePlan.ticksOfCycles(output_cycle_plan, recipe_lcm),
    };
}

/** A destroyed target is planned arithmetically. Every other build uses the simulator's prepare. */
function preparedBuildOf(config: Config): { entity_registry: ReadableEntityRegistry; crafts: PreparedCrafts } {
    const entity_registry = createEntityRegistryFromConfig(config);
    if (config.setpoint.counts === "destroyed") return { entity_registry, crafts: new Map() };
    const { crafts } = withTickPurpose("config_check", () => corePrepare(config, false), { claim: true });
    return { entity_registry, crafts: new Map(crafts) };
}
