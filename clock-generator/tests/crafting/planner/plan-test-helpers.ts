/**
 * What the build plan's tests share: a sample's plan as a generation would make it, with the cycle arithmetic of its
 * planning run (one prepare step on the config with fractional swings on and one with them off, as validateConfig
 * makes it), and the validation of the config that the plan's window cycles are held to.
 */
import type { Config } from "../../../src/config/schema";
import { loadConfigFromFile } from "../../../src/config/loader";
import type { BuildPlan } from "../../../src/data-types/build-plan";
import type Fraction from "../../../src/data-types/fraction";
import { toPlannerFacts } from "../../../src/crafting/facts/to-planner-facts";
import { feasibilityOf, type Feasibility } from "../../../src/crafting/plan/feasibility/assert-feasible";
import { plannerGraphOf } from "../../../src/crafting/graph/build-graph";
import { maxSwingsOfPreparedBuild } from "../../../src/crafting/plan/unclocked-run";
import { ConfigValidation, validateConfig } from "../../../src/crafting/plan/validate-config";
import { createEntityRegistryFromConfig } from "../../../src/crafting/sequence/config-registry";
import { planBuild } from "../../../src/crafting/planner/plan-build";

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

/** The output swings a cycle the prepare step finds on the config with fractional swings on or off */
export function maxSwingsOf(config: Config, fractional: boolean): Fraction {
    return maxSwingsOfPreparedBuild(config, quiet, fractional);
}

export interface PlannedSample {
    readonly config: Config;
    readonly feasibility: Feasibility;
    readonly plan: BuildPlan;
    /** What validating the config finds (its planning run's window cycle); null where it is refused */
    readonly validation: ConfigValidation | null;
}

/** The plan of a config; without a cycle where validating it fails (a refused config) */
export function planOfConfig(config: Config): PlannedSample {
    const facts = toPlannerFacts(config);
    const graph = plannerGraphOf(facts);
    const feasibility = feasibilityOf(facts, graph);
    let validation: ConfigValidation | null = null;
    try {
        validation = validateConfig(config, { logger: quiet });
    } catch {
        validation = null;
    }
    const memo = new Map<boolean, Fraction>();
    const maxSwings = (fractional: boolean) => {
        if (!memo.has(fractional)) memo.set(fractional, maxSwingsOf(config, fractional));
        return memo.get(fractional)!;
    };
    const cycle = validation === null ? null : {
        config,
        registry: createEntityRegistryFromConfig(config),
        maxSwings: config.setpoint.counts === "destroyed" ? null : maxSwings,
    };
    return { config, feasibility, plan: planBuild(facts, graph, feasibility, cycle), validation };
}

export async function planOfSample(file: string): Promise<PlannedSample> {
    return planOfConfig(await loadConfigFromFile(file) as Config);
}
