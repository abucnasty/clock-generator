import { expect, it } from "vitest";
import { gearSetpoint } from "../../tests/configs/fractional-setpoint";
import { openNativeSession } from "../core-node";
import { unclockedRun } from "../crafting/plan/unclocked-run-build";
import { validateConfig } from "../crafting/plan/validate-config";
import { planningPeriodOf, withPlanningPeriod, type PlanningConfig } from "./planning-period";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

/** What a period plans: its window cycle, the windows of the planning run, and the period the plan used */
function plannedOn(config: PlanningConfig): string {
    const validation = validateConfig(config, { logger: quiet });
    const plan = unclockedRun(config, { logger: quiet });
    const windows = [...plan.unslacked_windows].map(([id, ranges]) => [id, ranges.map(range => range.toString())]);
    return JSON.stringify({ used_lcm: validation.used_lcm, window_cycle_ticks: validation.window_cycle_ticks, windows });
}

/** `plan` in a native session of its own, closed after it */
function inFreshSession<T>(plan: () => T): T {
    const close = openNativeSession();
    try { return plan(); } finally { close(); }
}

// The period is set by the planner, not by the user config: it travels on the planner's copy of the config, which the core
// keeps apart by its text (`prepared_key` starts with the config's world), and the run memo by its key.
it("plans two periods of one build in one session as each plans in a fresh session", () => {
    const build = gearSetpoint();
    const [one, two] = [withPlanningPeriod(build, 1), withPlanningPeriod(build, 2)];
    expect([planningPeriodOf(one), planningPeriodOf(two)]).toEqual([1, 2]);
    const fresh = [one, two].map(config => inFreshSession(() => plannedOn(config)));
    expect(fresh[0]).not.toBe(fresh[1]);
    const shared = inFreshSession(() => [one, two, one, two].map(plannedOn));
    expect(shared).toEqual([fresh[0], fresh[1], fresh[0], fresh[1]]);
});

it("sets the period on a copy: the config it is given is unchanged", () => {
    const build = gearSetpoint();
    const before = JSON.stringify(build);
    const planned = withPlanningPeriod(build, 3);
    expect([planningPeriodOf(planned), planningPeriodOf(withPlanningPeriod(planned, 2)), planningPeriodOf(build)]).toEqual([3, 2, 1]);
    expect(JSON.stringify(build)).toBe(before);
});
