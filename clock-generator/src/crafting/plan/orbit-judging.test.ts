import { afterEach, expect, it, vi } from "vitest";
import { containerClockCases, containerClockConfig } from "../../../tests/game/builds/container-clock-fixtures";
import { OpenRange } from "../../data-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { seamOptionsOf } from "./unclocked-run-build";
import { withTickPurpose } from "../run-log/tick-ledger";
import { runAsBuiltCheck } from "../trial/trial-as-built";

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
