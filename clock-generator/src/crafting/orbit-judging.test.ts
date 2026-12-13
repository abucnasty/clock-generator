import { afterEach, expect, it, vi } from "vitest";
import { containerClockCases, containerClockConfig } from "../../tests/game/builds/container-clock-fixtures";
import { OpenRange } from "../data-types";
import { quiet } from "./generate-blueprint-test-helpers";
import { seamOptionsOf } from "./plan/unclocked-run";
import { withTickPurpose } from "./tick-ledger";
import { LOOP_WINDOW_CHECK_TICKS, orbitHorizon, runAsBuiltCheck } from "./trial";

afterEach(() => vi.unstubAllEnvs());

const wagon = () => containerClockConfig(containerClockCases().find(it => it.name === "container-wagon-legendary")!);

const fixedControls = { ...wagon(), inserters: [] };

it.each([
    { ticks: 24, end: 2_880, seek: 2_880, seek_repeat: true, limit: "no_repeat" },
    { ticks: 48, end: 5_760, seek: 5_760, seek_repeat: true, limit: "no_repeat" },
    { ticks: 192, end: 23_040, seek: 14_400, seek_repeat: true, limit: "no_repeat" },
    { ticks: 300, end: 36_000, seek: 14_400, seek_repeat: true, limit: "no_repeat" },
    { ticks: 2_572, end: 108_000, seek: 102_880, seek_repeat: true, limit: "budget_cap" },
    { ticks: 96_960, end: 108_000, seek: 108_000, seek_repeat: false, limit: "budget_cap" },
])("bounds the orbit and repeat seek for a $ticks-tick bin", ({ ticks, ...expected }) => {
    expect(orbitHorizon(fixedControls, ticks, null)).toEqual({
        bin: { ticks, window_cycles: 1 },
        ...expected,
    });
});

it("keeps the full explicit loop-window check for a short bin", () => {
    expect(orbitHorizon(fixedControls, 24, null, undefined, LOOP_WINDOW_CHECK_TICKS)).toMatchObject({
        end: 72_000, seek: 14_400, seek_repeat: true, limit: "no_repeat",
    });
});

it("judges an unproved wagon's output and counters over the same whole bins ending at the cap", () => {
    vi.stubEnv("CLOCK_ORBIT_JUDGING", undefined);
    const windows = new Map([
        ["inserter:4", [OpenRange.from(1, 8)]],
        ["inserter:3", [OpenRange.from(12, 25)]],
        ["inserter:1", [OpenRange.from(12, 28)]],
    ]);
    const { check, stock } = runAsBuiltCheck(wagon(), windows, 192, quiet, 1, undefined, 36_000, undefined, false, "full", undefined, "long-run");
    expect(check).toMatchObject({ holds: true, long_run_proven: false, long_run_limit: "no_repeat",
        first_judged_tick: 7_680, actual_output_items: 16 });
    expect(stock?.ticks).toBe(23_040);
    expect(check.wake_ups?.ticks).toBe(15_360);
    expect(check.counters?.ticks).toBe(15_360);
    expect(check.counters?.inserters.reduce((sum, it) => sum + it.switch_ons_per_minute, 0)).toBe(56.25);
});

it.each(["planning", "margin_check", "window_derivation", "pitch_pickups", "fuel_view"] as const)(
    "honors the requested %s warm-up and enables orbit judging only on request",
    purpose => {
        vi.stubEnv("CLOCK_ORBIT_JUDGING", undefined);
        const config = wagon();
        for (const warmup_window_cycles of [3, 4, undefined, 0]) {
            const asked = { warmup_window_cycles, simulate_window_cycles: 7 };
            expect.soft(withTickPurpose(purpose, () => seamOptionsOf(config, asked))).toEqual(asked);
            const explicit = { ...asked, orbit_judging: true };
            expect.soft(withTickPurpose(purpose, () => seamOptionsOf(config, explicit))).toEqual(explicit);
        }
    },
);

it.each(["first_span", "long_run", "start_phase", "quick_trial", "trial_one_copy", "trial_copies", "shared_lane_check"] as const)(
    "uses orbit judging by default for %s",
    purpose => {
        vi.stubEnv("CLOCK_ORBIT_JUDGING", undefined);
        const asked = { warmup_window_cycles: 3, simulate_window_cycles: 7 };
        expect(withTickPurpose(purpose, () => seamOptionsOf(wagon(), asked))).toEqual({ ...asked, orbit_judging: true });
    },
);

it("leaves the requested warm-up and span alone when orbit judging is disabled", () => {
    vi.stubEnv("CLOCK_ORBIT_JUDGING", "0");
    const asked = { warmup_window_cycles: 3, simulate_window_cycles: 7 };
    const options = withTickPurpose("planning", () => seamOptionsOf(wagon(), asked));
    expect(options).toMatchObject(asked);
    expect(options).not.toHaveProperty("orbit_judging");
});
