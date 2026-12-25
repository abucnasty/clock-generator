import { expect, it, vi } from "vitest";
import { sample } from "../../../../tests/configs/kepler-chest";
import { parseConfigFromObject } from "../../../config/config-browser";
import { OpenRange } from "../../../data-types";
import { planClockAlternatives } from "../../alternatives/alternatives-plan";
import { runCoordinatedSourcesTask } from "../../alternatives/alternatives-tasks";
import { quiet, sharedPlan } from "../../candidates/coordinated-sources-groups";
import type { CoordinatedSourcesPart } from "../../candidates/coordinated-sources-parts";
import * as polling from "../../candidates/round-robin-polling";
import type { SerializableClockWindows } from "../../clock/clock";
import { proposeChest } from "../../kepler/propose";
import { withMakerLog, type MakerLogEvent } from "../../run-log/maker-log";

it("keeps the comparison out of the ordinary task plan even on the supported chest build", () => {
    const build = parseConfigFromObject(sample());
    expect(proposeChest(build).kind).toBe("proposal");
    const plan = planClockAlternatives(build, { logger: quiet, explore_strategies: true });
    expect(plan.tasks.length).toBeGreaterThan(0);
    expect(plan.tasks.map(task => task.id)).not.toContain("kepler_chest_v1");
    expect(plan.primary?.alternatives.length).toBeGreaterThan(0);
    expect(plan.primary?.alternatives.map(clock => clock.strategy.id) ?? []).not.toContain("kepler_chest_v1");
});

it("checks the two short cable allocations together and drops them despite both complete parents holding", () => {
    // Split the eight pickups between two identical arms supplied by independent chests.
    // Chest 2 is tried first. Its donor allocation plus chest 4's original one supplies only two hands.
    const input = sample();
    input.chests.push({ ...structuredClone(input.chests[0]), id: 4 });
    input.inserters.push({ ...structuredClone(input.inserters[1]), id: 5, source: { type: "chest", id: 4 } });
    const build = parseConfigFromObject(input);
    const ranges = (starts: number[]) => starts.map(start => ({ start, end: start + 3 }));
    const cable = ranges([0, 56, 112, 168, 224, 280, 336, 392]);
    const common = { "inserter:1": [{ start: 0, end: 7 }],
        "inserter:4": ranges([68, 124, 180, 236, 292, 348, 404, 460]) };
    const options = { logger: quiet, verify_as_built: true, loop_windows: false, modulo_blueprint: false, fuel_consumption_view: false };
    function parent(name: string, split: number): CoordinatedSourcesPart {
        const windows = { ...common, "inserter:3": cable.slice(0, split), "inserter:5": cable.slice(split) };
        const part: CoordinatedSourcesPart = { name, alternative_id: name, windows, window_cycle_ticks: 480,
            plan: { terminal_swing_count: 1 }, strategy: { id: "round_robin_polling", tuning_method: "calculated" } };
        const plan = sharedPlan(build, part);
        const map = new Map(Object.entries(windows).map(([id, rows]) => [id, rows.map(r => OpenRange.from(r.start, r.end))] as const));
        const checked = polling.finishedClock(plan, map, [], options, new Map());
        expect(checked.clock_windows).toEqual(windows);
        expect(checked.stability_check.expected_output_items).toBe(16);
        const proof = checked.stability_check.as_built;
        expect(proof).toMatchObject({ holds: true, actual_output_items: 16, long_run_proven: true });
        expect(proof?.start_phases_checked).toBe(12);
        expect(proof?.start_up_shortfall).toBeUndefined();
        expect(proof?.wake_ups).toBeDefined();
        // Do not claim a stable verdict from an as-built trial alone.
        return { ...part, holds: proof?.holds, counted: proof?.wake_ups !== undefined,
            wake_ups_per_minute: proof?.wake_ups?.wake_ups_per_minute };
    }
    const parts = [parent("seven-first", 7), parent("one-first", 1)];
    const events: MakerLogEvent[] = [];
    const trials: { windows: SerializableClockWindows; holds?: boolean; output?: number }[] = [];
    const finish = polling.finishedClock;
    const spy = vi.spyOn(polling, "finishedClock").mockImplementation((...args) => {
        const result = finish(...args);
        if (args[6]?.through === "long-run") {
            const check = result.stability_check.as_built;
            trials.push({ windows: result.clock_windows, holds: check?.holds, output: check?.actual_output_items });
        }
        return result;
    });
    try {
        const reasons: string[] = [];
        const run = withMakerLog(event => { events.push(event); }, () =>
            runCoordinatedSourcesTask(build, { recommended_id: "seven-first", parts },
                { ...options, onNotMade(clock) { reasons.push(clock.reason); } }));
        const hybrid = { ...common, "inserter:3": ranges([0]), "inserter:5": ranges([392]) };
        const checked = trials.filter(({ windows }) => windows["inserter:3"]?.length === 1 && windows["inserter:5"]?.length === 1);
        expect(checked).toHaveLength(1);
        expect(checked[0].windows).toEqual(hybrid);
        expect(checked[0].holds).toBe(false);
        expect(checked[0].output).toBeLessThan(16);
        const chosen = { "machine:1": "seven-first", "belt:1": "seven-first", "chest:2": "one-first", "chest:4": "seven-first" };
        expect(events).toContainEqual(expect.objectContaining({
            event: "composition", parts: chosen, window_cycle_ticks: 480, outcome: "dropped",
            reason: { code: "does_not_hold", stage: "long_run" },
        }));
        expect(events).not.toContainEqual(expect.objectContaining({ event: "composition", parts: chosen, outcome: "taken" }));
        // One start and two variable sources. The original allocation is charged only once.
        expect(trials.map(({ windows }) => [windows["inserter:3"].length, windows["inserter:5"].length]))
            .toEqual([[7, 1], [1, 1], [7, 7]]);
        expect(run).toBeNull();
        expect(reasons).toEqual([expect.stringContaining("keeps the recommended clock")]);
        expect(events).toContainEqual(expect.objectContaining({
            event: "not_made", reason: { code: "keeps_recommended_clock" },
        }));
    } finally {
        spy.mockRestore();
    }
});
