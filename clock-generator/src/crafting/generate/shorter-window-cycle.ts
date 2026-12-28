import type { Config } from "../../config";
import { constructPrimitiveRoundRobinPolling } from "../candidates/round-robin-polling-primitive";
import { RoundRobinPollingNotApplicable } from "../candidates/round-robin-polling-plan";
import { ClockWindowCycleLimitError, SIMULATION_BUDGET_TICKS } from "../plan/clock-window-cycle-limit";
import { reasonOfError } from "../run-log/maker-log";
import { wholeSwingWindowCyclesBelow } from "./whole-swing-window-cycles";

/**
 * Whether a generation has a clock to try for a made target whose window cycle is over the limit at `terminal_swing_count`
 * whole output swings: one with fewer (`generateClockWithSwingBackoff`), or a grouped one of a single output swing
 * (`verifiedPrimitiveRoundRobinPollingClock`). Arithmetic only: whether that clock holds is the generation's to find out.
 */
export function hasShorterWindowCycle(config: Config, terminal_swing_count: number): boolean {
    for (const { at_limit, window_cycle_ticks, limit_ticks } of wholeSwingWindowCyclesBelow({ config_json: JSON.stringify(config), terminal_swing_count }, SIMULATION_BUDGET_TICKS)) {
        if (!(at_limit ?? window_cycle_ticks >= limit_ticks)) return true;
    }
    try {
        return constructPrimitiveRoundRobinPolling(config).attempts.some(it => it.options.share_windows !== true && it.result.kind === "constructed");
    } catch (error) {
        if (error instanceof RoundRobinPollingNotApplicable || error instanceof ClockWindowCycleLimitError
            || (error instanceof Error && reasonOfError(error).code === "output_share_limit")) return false;
        throw error;
    }
}
