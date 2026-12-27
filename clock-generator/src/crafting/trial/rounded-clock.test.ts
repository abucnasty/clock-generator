import { beforeAll, describe, expect, it, vi } from "vitest";
import { ConfigSchema, type Config, type EnableControlOverrideConfig } from "../../config";
import { isClockOffControl } from "../../config/outside-supply";
import { itemRef } from "../../data/item-ref";
import { automationRow } from "../../test-data/automation-row";
import type { SerializableClockWindows } from "../clock/clock";
import { quiet } from "../generate-blueprint-test-helpers";
import { windowMap } from "../installation";
import { clockFromWindows } from "../plan/unclocked-run";
import * as planningBuild from "../plan/unclocked-run-build";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { roundedClockTrial } from "./trial";
import { checkFinishedClock, finishedClockOf } from "./selected-clock-check";
import { buildAsBuiltConfig, runClockOnBuild, withExportedWiring } from "./trial-core";

/** The exact ticks of one assembler at 25.01 a second, which the blueprint counts as 76 */
const EXACT_TICKS = 76.76929228308677;
const WHOLE_TICKS = 76;

const row = automationRow({ machines: 1, pitch: 9, items_per_second: 25.01 });
const drillInto = (id: number) => ({ id, type: "big-mining-drill", mined_item_name: itemRef("iron-ore"), speed_bonus: 0, productivity: 0, target: { type: "chest", id } });
/** Inserter 1 fills the assembler, inserter 2 empties it, and each drill fills a chest that nothing takes from */
const config = ConfigSchema.parse({ ...row, chests: [1, 2, 3].map(id => ({ id, type: "car" })), drills: { configs: [1, 2, 3].map(drillInto) },
    overrides: { ...row.overrides, terminal_swing_count: 1 } }) as Config;

function controlsOf(built: Config): Record<string, EnableControlOverrideConfig> {
    return Object.fromEntries([
        ...built.inserters.map((inserter, index) => [`inserter:${inserter.id ?? index + 1}`, inserter.overrides!.enable_control!] as const),
        ...built.drills!.configs.map(drill => [`drill:${drill.id}`, drill.overrides!.enable_control!] as const),
    ]);
}

let made: BlueprintGenerationResult;
beforeAll(() => {
    made = clockFromWindows(config, { "inserter:1": [{ start: 1, end: 30 }], "inserter:2": [{ start: 21, end: 40 }] }, EXACT_TICKS, quiet);
});

/** The engine's check of the rounded clock on these windows: what it gives, and the controls of every run it makes */
function checked(windows: SerializableClockWindows) {
    const run = vi.spyOn(planningBuild, "runBuild");
    try {
        const { result } = roundedClockTrial(config, { ...made, clock_windows: windows }, WHOLE_TICKS, quiet);
        return { result, controls: run.mock.calls.map(([built]) => controlsOf(built)) };
    } finally {
        run.mockRestore();
    }
}

/** One repeat of a run of the checked clock */
function recordingOf(result: BlueprintGenerationResult) {
    const { timeline_recording } = runClockOnBuild({ ...withExportedWiring(config, result, true), overrides: { ...config.overrides, derive_clock_windows: false } },
        windowMap(result.clock_windows), WHOLE_TICKS, quiet, { timeline_recording: { window_cycle_ticks: WHOLE_TICKS }, factorio_states: false });
    return timeline_recording!;
}

/** The ticks of that repeat on which the inserter is enabled */
function enabledTicks(result: BlueprintGenerationResult, id: string): number[] {
    const { ticks, values } = recordingOf(result).entities.find(entity => entity.id === id)!.signals.find(signal => signal.id === "enabled")!;
    return Array.from({ length: WHOLE_TICKS }, (_, tick) => tick).filter(tick => values[ticks.filter(from => from <= tick).length - 1] === 1);
}

describe("the engine's check of a clock rounded down to whole ticks", () => {
    it("starts a window from 6 ticks before the exact end at tick 71 and ends it at tick 75", () => {
        const { result, controls } = checked({ "inserter:1": [{ start: 1, end: 30 }], "inserter:2": [{ start: EXACT_TICKS - 6, end: EXACT_TICKS }] });
        expect(result.clock_windows["inserter:2"]).toEqual([{ start: 71, end: 75 }]);
        expect(controls.length).toBeGreaterThan(0);
        // the control is 2 ticks later, as the circuit network is
        expect(controls[0]["inserter:2"]).toMatchObject({ mode: "CLOCKED", ranges: [{ start: 73, end: 75 }, { start: 0, end: 1 }] });
        expect(enabledTicks(result, "inserter:2")).toHaveLength(5);
    });

    it.each([
        ["after the last tick", { start: 76, end: 76.7 }],
        ["with no whole tick inside", { start: 20.3, end: 20.6 }],
    ])("keeps an inserter and a drill off whose windows are all cut away: %s", (_, window) => {
        const { result, controls } = checked({ "inserter:1": [window], "inserter:2": [{ start: 21, end: 40 }], "drill:1": [window], "drill:3": [] });
        expect(result.clock_windows).toMatchObject({ "inserter:1": [], "drill:1": [] });
        expect(controls.length).toBeGreaterThan(0);
        for (const control of controls) {
            for (const id of ["inserter:1", "drill:1"]) {
                expect(control[id]).toMatchObject({ mode: "CLOCKED", ranges: [] });
                expect(isClockOffControl(control[id])).toBe(true);
            }
            // a drill that is not on the clock, and one whose list was empty before the cut, stay as they were
            expect(control["drill:2"]).toEqual({ mode: "ALWAYS" });
            expect(control["drill:3"]).toEqual({ mode: "ALWAYS" });
        }
        // the trials that follow build the checked result again
        const again = controlsOf(buildAsBuiltConfig(withExportedWiring(config, result), windowMap(result.clock_windows), WHOLE_TICKS));
        expect(isClockOffControl(again["inserter:1"])).toBe(true);
        expect(isClockOffControl(again["drill:1"])).toBe(true);
        expect(enabledTicks(result, "inserter:1")).toEqual([]);
        const statesOf = (id: string) => recordingOf(result).entities.find(entity => entity.id === id)!.signals.find(signal => signal.id === "state")!.values;
        expect(statesOf("drill:1")).toEqual(["DISABLED"]);
        expect(statesOf("drill:2")).toEqual(["WORKING"]);
    });

    describe("in the longer check of the finished clock", () => {
        const rounded = { window_cycle_ticks: WHOLE_TICKS, runs_fast: 0.01, within_machines: true, tried_on_its_window_cycle: true };
        const cut = { "inserter:1": [{ start: 76, end: 76.7 }], "inserter:2": [{ start: 21, end: 40 }], "drill:1": [{ start: 20.3, end: 20.6 }], "drill:3": [] };

        it.each<[string, (result: BlueprintGenerationResult) => BlueprintGenerationResult]>([
            ["as it was made", result => result],
            ["after structuredClone", result => structuredClone(result)],
        ])("keeps an inserter and a drill off whose windows are all cut away, %s", (_, copied) => {
            const { result } = checked(cut);
            // the finished clock goes to a worker as plain data
            const finished = structuredClone(finishedClockOf({ result: copied(result), rounded })!);
            const run = vi.spyOn(planningBuild, "runBuild");
            try {
                // nothing fills the assembler, so it makes nothing
                expect(checkFinishedClock(config, finished, quiet)).toMatchObject({ answer: "falls_short", loss: { start: "judged", output_items_per_window_cycle: 0 } });
                expect(run).toHaveBeenCalled();
                for (const [built] of run.mock.calls) {
                    const controls = controlsOf(built);
                    expect(isClockOffControl(controls["inserter:1"])).toBe(true);
                    expect(isClockOffControl(controls["drill:1"])).toBe(true);
                    expect(controls["drill:2"]).toEqual({ mode: "ALWAYS" });
                    expect(controls["drill:3"]).toEqual({ mode: "ALWAYS" });
                }
            } finally {
                run.mockRestore();
            }
            expect(finished.windows_cut_away).toEqual(["inserter:1", "drill:1"]);
        });

        it("names none where no windows were all cut away", () => {
            const { result } = checked({ "inserter:1": [{ start: 1, end: 30 }], "inserter:2": [{ start: 70.5, end: 76.5 }], "drill:3": [] });
            expect(result).not.toHaveProperty("windows_cut_away");
            expect(finishedClockOf({ result, rounded })).not.toHaveProperty("windows_cut_away");
        });
    });

    it("leaves an inserter that no combinator is wired to always enabled, though its windows are cut away", () => {
        const schedule = { ...made.schedule, inserter_combinators: made.schedule.inserter_combinators.filter(it => !it.inserter_ids.includes(1)) };
        const { result } = roundedClockTrial(config, { ...made, schedule, clock_windows: { "inserter:1": [{ start: 76, end: 76 }], "inserter:2": [{ start: 21, end: 40 }] } }, WHOLE_TICKS, quiet);
        expect(controlsOf(buildAsBuiltConfig(withExportedWiring(config, result), windowMap(result.clock_windows), WHOLE_TICKS))["inserter:1"]).toEqual({ mode: "ALWAYS" });
    });

    it("runs whole windows exactly as they are", () => {
        const windows = { "inserter:1": [{ start: 0, end: 13 }, { start: 40, end: 52 }], "inserter:2": [{ start: 21, end: 40 }, { start: 74, end: 75 }] };
        const { result, controls } = checked(windows);
        expect(result.clock_windows).toStrictEqual(windows);
        expect(controls[0]).toStrictEqual(controlsOf(buildAsBuiltConfig(config, windowMap(windows), WHOLE_TICKS)));
        expect(controls[0]["inserter:1"]).toMatchObject({ ranges: [{ start: 2, end: 15 }, { start: 42, end: 54 }] });
    });
});
