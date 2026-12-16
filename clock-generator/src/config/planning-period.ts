import type { Config, ConfigOverrides } from "./schema";

/**
 * The planner's own period: the number of output cycles in one window cycle, where one of the generator's searches sets
 * it (the `lcm-N` repeat, Coordinated Sources, Round-Robin's shorter replan, primitive verification, the selected clock's
 * tightening, Region Lift, the short-period clocks). It is no setting of the user's configuration: the schema refuses
 * `overrides.lcm` with the retirement message (config/format.ts), so only the generator writes it.
 *
 * It travels on the planner's copy of the build, which the core reads as its request's config text (an internal protocol,
 * not the user schema). So every cache keyed on that text keeps two periods of one build apart: the core's prepared plan
 * (`prepared_key`), the run memo and the disturbance memo (`disturbanceTrialKey`, which drops it only where it sets nothing).
 */
export type PlanningOverrides = ConfigOverrides & {
    /** The planner's period, set by the generator's searches only; without it the planner computes the period */
    lcm?: number;
};

/** A build as the planner takes it: the user's configuration, and the period one of the generator's searches gave it */
export type PlanningConfig = Omit<Config, "overrides"> & { overrides?: PlanningOverrides };

/** The period a search gave the planner's build; undefined where none did and the planner computes it */
export function planningPeriodOf(config: PlanningConfig): number | undefined {
    return config.overrides?.lcm;
}

/** `config` planned on `period` output cycles a window cycle; `undefined` takes the period away again */
export function withPlanningPeriod(config: PlanningConfig, period: number | undefined): PlanningConfig {
    return { ...config, overrides: { ...config.overrides, lcm: period } };
}
