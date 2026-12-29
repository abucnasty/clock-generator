import { describe, expect, it } from "vitest";
import type { Config } from "../../config/schema";
import { configOfLanePhaseControl, readControls, type LanePhaseConfig } from "../../../tests/game/builds/clock-controls";
import { startDependenceSummary } from "./alternatives-tasks";

// docs/stability.md, "How a clock is started": `overrides.judged_start` "backpressure" runs the part of the build that no
// clock controls until it settles, and the clock starts there (the default); "cold" starts it on an empty build.
// The runs from both starts are in tests/core/replays/judged-start.test.ts

// the over-the-hood turbo build of the lane phase controls: one machine, an output inserter and an input inserter that takes
// from an independent moving lane (a turbo belt, whose stacks stand in the same place every 2 ticks)
const { over_hood_turbo_trace: native } = readControls<{ over_hood_turbo_trace: { config: LanePhaseConfig; terminal_swings: number } }>("lane-phase-controls.json");

const configOf = (judged_start?: "cold" | "backpressure"): Config => ({
    ...configOfLanePhaseControl(native.config),
    overrides: { ...native.config.overrides, terminal_swing_count: native.terminal_swings, ...(judged_start !== undefined && { judged_start }) },
});

describe("the result's start sentence", () => {
    it("names the start the clocks were judged from, and how to choose the other", () => {
        const by_default = startDependenceSummary(configOf(), []).start_dependence_note;
        expect(by_default).toContain("judged from the backpressure start alone");
        expect(by_default).toContain("overrides.judged_start");
        expect(by_default).toMatch(/ Only the selected clock is also checked over a longer run and from 16 starts of a full build\.$/);
        expect(startDependenceSummary(configOf("backpressure"), []).start_dependence_note).toBe(by_default);
        expect(startDependenceSummary(configOf("cold"), []).start_dependence_note).toContain("judged from the cold start of the scaffold alone");
    });
});
