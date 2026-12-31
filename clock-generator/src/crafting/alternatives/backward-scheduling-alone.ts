import type { Config } from "../../config";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { isFluidSetpoint } from "../../config/setpoint-check";
import { default_logger } from "../../common/logger";
import { withOutputWaitEvidence } from "../generate/output-swing-pass";
import { buildRegionsOf, withBuildRegions } from "../graph/build-regions";
import { SimulatorExecutionError, withSimulatorFailuresThrown } from "../plan/run-backend";
import { withRunMemo } from "../plan/run-memo";
import type { GenerateClockOptions } from "../plan/unclocked-run-types";
import { CodedError } from "../run-log/maker-log";
import { eachRun } from "../search";
import { withBuildFeeders } from "../shared-lanes/copies-verdict";
import { backwardSchedulingDefinition } from "./alternatives-definitions";
import { runAlternative } from "./alternatives-plan";
import type { AlternativeDefinition, ClockAlternativeRun } from "./alternatives-types";

const FLUID_SETPOINT = "Backward Scheduling made no clock: it makes none for a setpoint that counts a fluid.";

const BUILT_IN_ERRORS = [TypeError, ReferenceError, RangeError, SyntaxError, EvalError, URIError];

/** An error of the program or the simulator. The generator refuses a build or a clock with other errors. */
const isProgramError = (error: unknown): boolean => !(error instanceof Error) || error instanceof SimulatorExecutionError
    || BUILT_IN_ERRORS.some(it => error instanceof it);

/** The clocks of the strategy, or its own reason for none. Any other error is thrown. */
function clocksOf(config: Config, options: GenerateClockOptions): AlternativeDefinition[] | string {
    try {
        return backwardSchedulingDefinition(config, options).clocks!();
    } catch (error) {
        if (!(error instanceof CodedError) || (error.cause !== undefined && isProgramError(error.cause))) throw error;
        return error.message;
    }
}

/**
 * Makes the clocks of Backward Scheduling without a generation: nothing that another run made is read. Each clock goes to `onRun`
 * as soon as it is checked. Returns why there is none, or null where there is one. An error that is no refusal is thrown, also a
 * failure of the simulator that the strategy takes for a period it cannot plan.
 */
export function runBackwardSchedulingAlone(configuration: Config, options: GenerateClockOptions, onRun: (run: ClockAlternativeRun) => void): string | null {
    return withSimulatorFailuresThrown(() => withRunMemo(() => withBuildFeeders(configuration, () => {
        const config = withoutOutsideSupply(configuration);
        if (isFluidSetpoint(config)) return FLUID_SETPOINT;
        return withBuildRegions(buildRegionsOf(config), () => withOutputWaitEvidence(config, () => {
            const clocks = clocksOf(config, options);
            if (typeof clocks === "string") return clocks;
            const known = new Set<string>(), verification_cache = new Map();
            let first_reason: string | null = null, is_any_listed = false;
            for (const clock of clocks) {
                let failure: { error: unknown } | undefined;
                const wrap = (def: AlternativeDefinition): AlternativeDefinition => ({
                    ...def,
                    run: () => {
                        try {
                            return def.run();
                        } catch (error) {
                            if (isProgramError(error)) failure = { error };
                            throw error;
                        }
                    },
                    ...(def.chest_drill_fallbacks && { chest_drill_fallbacks: def.chest_drill_fallbacks.map(of => () => {
                        const next = of();
                        return next === undefined ? undefined : wrap(next);
                    }) }),
                    ...(def.machine_drill_fallbacks && { machine_drill_fallbacks: def.machine_drill_fallbacks.map(of => failed_checks => {
                        const next = of(failed_checks);
                        return next === undefined ? undefined : wrap(next);
                    }) }),
                });
                const { run: made } = runAlternative(wrap(clock), config, options.logger ?? default_logger, options.onProgressDetail, known, verification_cache,
                    ({ reason }) => { first_reason ??= reason; }, false);
                // the maker of a clock takes every error for a clock that cannot be made
                if (failure) throw failure.error;
                if (made === null) continue;
                for (const { signature, alternatives } of eachRun([made])) {
                    known.add(signature);
                    is_any_listed ||= alternatives.length > 0;
                }
                onRun(made);
            }
            return is_any_listed ? null : first_reason;
        }));
    })));
}
