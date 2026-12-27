import { afterEach, expect, it, vi } from "vitest";
import { containerClockCases, containerClockConfig } from "../../../tests/game/builds/container-clock-fixtures";
import { OpenRange } from "../../data-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { seamOptionsOf } from "./unclocked-run-build";
import { withTickPurpose } from "../run-log/tick-ledger";
import { runAsBuiltCheck } from "../trial/trial-as-built";
import { automationRow } from "../../test-data/automation-row";
import { copiesLossSeamInput, copiesSpanSeamInput, ladderSeamInput } from "../shared-lanes/shared-lane-model";
import { sharedLaneRunsOf } from "../shared-lanes/shared-lane-verdict";

afterEach(() => vi.unstubAllEnvs());

const wagon = () => containerClockConfig(containerClockCases().find(it => it.name === "container-wagon-legendary")!);

it("judges an unproved wagon's output and counters over the same whole bins ending at the cap", () => {
    vi.stubEnv("CLOCK_ORBIT_JUDGING", "1");
    const windows = new Map([
        ["inserter:4", [OpenRange.from(1, 8)]],
        ["inserter:3", [OpenRange.from(12, 25)]],
        ["inserter:1", [OpenRange.from(12, 28)]],
    ]);
    const { check, stock } = runAsBuiltCheck(wagon(), windows, 192, quiet, 1, undefined, 36_000, undefined, false, "full", undefined, "long-run");
    expect(check).toMatchObject({ holds: true, long_run_proven: false, long_run_limit: "no_repeat",
        first_judged_tick: 12_000, actual_output_items: 16 });
    expect(stock?.ticks).toBe(36_000);
    expect(check.wake_ups?.ticks).toBe(24_000);
    expect(check.counters?.ticks).toBe(24_000);
    expect(check.counters?.inserters.reduce((sum, it) => sum + it.switch_ons_per_minute, 0)).toBe(56.25);
});

it.each(["planning", "margin_check", "window_derivation", "pitch_pickups", "fuel_view"] as const)(
    "pins the %s warm-up without changing the requested span",
    purpose => {
        vi.stubEnv("CLOCK_ORBIT_JUDGING", "1");
        const asked = { warmup_window_cycles: 3, simulate_window_cycles: 7 };
        expect(withTickPurpose(purpose, () => seamOptionsOf(wagon(), asked))).toMatchObject({
            orbit_judging: true, warmup_window_cycles: 10, simulate_window_cycles: 7,
        });
        expect(withTickPurpose("long_run", () => seamOptionsOf(wagon(), asked))).toMatchObject({
            orbit_judging: true, ...asked,
        });
    },
);

it("judges whole repeats in the loss trials on the copies, and not in the runs that the shared-lane check reads for its rate", () => {
    const { under, layouts } = sharedLaneRunsOf(automationRow({ machines: 1, pitch: 9, copies: 2, copy_offset: { x: 9, y: 0 } })).readings[0];
    const windows = new Map([["inserter:1", [OpenRange.from(1, 60)]]]);
    const optionsOf = () => ({
        ladder: ladderSeamInput(under, windows, 240, layouts[0], 4, quiet, { window_cycles: [1, 2], stop_at: null }).options,
        span: copiesSpanSeamInput(under, windows, 240, layouts[0], 1, quiet).options,
        loss: copiesLossSeamInput(under, windows, 240, layouts[0], 1, quiet, { loss: { kind: "none" }, window_cycle_ticks: 240, expected_output_items: 96 }).options,
    });
    vi.stubEnv("CLOCK_ORBIT_JUDGING", "0");
    for (const options of Object.values(optionsOf())) expect(options).not.toHaveProperty("orbit_judging");
    vi.stubEnv("CLOCK_ORBIT_JUDGING", "1");
    const whole = optionsOf();
    expect(whole.loss.orbit_judging).toBe(true);
    expect(whole.ladder.orbit_judging).toBe(false);
    expect(whole.span.orbit_judging).toBe(false);
});
