import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { config_paths } from "../../../config/config-paths";
import type { PlanComposition } from "../../../data-types/build-plan";
import { SIMULATION_BUDGET_TICKS } from "../clock-window-cycle-limit";
import { wholeSwingWindowCyclesBelow } from "../../generate/whole-swing-window-cycles";
import { planOfSample } from "../../../../tests/crafting/plan/plan-test-helpers";
import { planSnapshotOf } from "./snapshot";

const SNAPSHOTS = path.join(__dirname, "__snapshots__");

const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b);

/** The window cycle of the planning run's own count: the first tried where the planned one is over the limit */
const plannedWindowCycleOf = (composition: PlanComposition): number => composition.over_limit_action.action === "none"
    ? composition.main_window_cycle.ticks : composition.over_limit_action.terms.tried[0].window_cycle_ticks;

describe("the build plan", () => {
    describe.each(Object.entries(config_paths))("of %s", (key, file) => {
        it("matches its snapshot, its main period is the planning run's, and its utilization is the feasibility pass's", async () => {
            const { config, feasibility, plan, validation } = await planOfSample(file);
            await expect(planSnapshotOf(plan, key)).toMatchFileSnapshot(path.join(SNAPSHOTS, `${key}.plan.json`));

            // the utilization of every machine group, in the groups that hold its machines, with the feasibility pass's figures
            const listed = plan.groups.flatMap(group => group.utilization);
            for (const utilization of feasibility.utilizations) {
                const entries = listed.filter(entry => entry.producer === utilization.group);
                expect(entries.flatMap(entry => entry.members).map(member => Number(member.split(":")[1])).sort((a, b) => a - b))
                    .toEqual([...utilization.machines].sort((a, b) => a - b));
                for (const entry of entries) {
                    expect([entry.crafts_needed, entry.crafts_capacity, entry.utilization].map(it => `${it.numerator}/${it.denominator}`))
                        .toEqual([utilization.crafts_needed, utilization.crafts_capacity, utilization.utilization].map(it => `${it.get_numerator}/${it.get_denominator}`));
                }
            }
            expect(listed.length).toBeGreaterThanOrEqual(feasibility.utilizations.length);

            expect(validation).not.toBeNull();
            const composition = plan.composition!;
            // the planning run's window cycle and lcm, as validating the config makes them
            expect(plannedWindowCycleOf(composition)).toBe(validation!.window_cycle_ticks);
            if (composition.over_limit_action.action === "none") {
                expect(composition.lcm_terms.effective_lcm).toBe(validation!.used_lcm);
            }
            // the main window cycle is the lcm of the group window cycles: the groups' cycles make the build's lcm
            const cycles = composition.lcm_terms.group_cycles.reduce((lcm, group) => lcm / gcd(lcm, group.cycles) * group.cycles, 1);
            expect(cycles).toBe(composition.lcm_terms.computed_lcm);
            // a window cycle over the limit backs off to the count today's whole-swing arithmetic finds
            if (composition.over_limit_action.action === "swing-backoff") {
                const below = [...wholeSwingWindowCyclesBelow({ config_json: JSON.stringify(config), terminal_swing_count: composition.over_limit_action.terms.requested_swings },
                    SIMULATION_BUDGET_TICKS)];
                const found = below.find(window_cycle => window_cycle.window_cycle_ticks < SIMULATION_BUDGET_TICKS)!;
                expect([composition.swings, composition.main_window_cycle.ticks]).toEqual([found.terminal_swing_count, found.window_cycle_ticks]);
            }
        });
    });

    it("keeps no snapshot of a sample that is gone", () => {
        const keys = new Set(Object.keys(config_paths));
        const files = fs.existsSync(SNAPSHOTS) ? fs.readdirSync(SNAPSHOTS).filter(file => file.endsWith(".plan.json")) : [];
        expect(files.filter(file => !keys.has(file.replace(/\.plan\.json$/, "")))).toEqual([]);
    });
});
