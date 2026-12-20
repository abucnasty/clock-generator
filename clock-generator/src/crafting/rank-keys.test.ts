import { describe, expect, it } from "vitest";
import type { ClockAlternative } from "./alternatives-types";
import { costKey, distanceFromSetpointKey, isListedOrdinaryClock, legacyRecoveryKey, periodKey, recoveryKey, SHORT_PERIOD_CLOCK_ID, signalsKey, type ClockRanking } from "./search";
import { holdsOutputKey, tierKey, windowsKey } from "./search/rank";

/** A clock that meets the target rate exactly and was tried, unless told otherwise */
const ranking = (overrides: Partial<ClockRanking> = {}): ClockRanking => ({
    meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: 100, window_count: 10, ...overrides,
});

describe("whether a clock is a listed ordinary clock", () => {
    type ListedClock = Pick<ClockAlternative, "id" | "verdict" | "ranking"> & {
        assessment: Pick<ClockAlternative["assessment"], "holds">;
    };
    const clock: ListedClock = { id: "ordinary", verdict: "stable", ranking: ranking(), assessment: { holds: true } };
    const cases: [string, Partial<ListedClock>, boolean][] = [
        ["a stable clock that holds", {}, true],
        ["a stable clock with an off-target rate", { ranking: ranking({ meets_target_rate: false, rate_off_target: 2 }) }, true],
        ["a holding clock with no recovery", { verdict: "no recovery" }, true],
        ["an unstable clock", { verdict: "unstable", assessment: { holds: false } }, true],
        ["a clock with no enable windows", { ranking: ranking({ no_enable_windows: true }) }, false],
        ["a short clock", { id: SHORT_PERIOD_CLOCK_ID }, false],
    ];

    it.each(cases)("%s", (_name, fields, expected) => {
        expect(isListedOrdinaryClock({ ...clock, ...fields })).toBe(expected);
    });
});

describe("the keys of the selection's order, each alone", () => {
    it("tierKey: exact and tried, rounded, recovery not tried, stable over the setpoint, the rest", () => {
        expect([
            ranking(),
            ranking({ runs_fast: 0.0002 }),
            ranking({ recovery_untried: true }),
            ranking({ meets_target_rate: false, stable_above_target: true, rate_off_target: 2 }),
            ranking({ meets_target_rate: false, rate_off_target: -1 }),
        ].map(tierKey)).toEqual([0, 1, 2, 3, 4]);
    });

    it("distanceFromSetpointKey: none for a clock that meets the target, else the distance to a thousandth, above as below", () => {
        expect(distanceFromSetpointKey(ranking({ rate_off_target: 0.5 }))).toBe(0);
        expect(distanceFromSetpointKey(ranking({ meets_target_rate: false, rate_off_target: -0.4004 }))).toBe(400);
        expect(distanceFromSetpointKey(ranking({ meets_target_rate: false, rate_off_target: 0.4 }))).toBe(400);
    });

    it("holdsOutputKey: 1 only for a clock that neither meets the target nor holds its output", () => {
        expect(holdsOutputKey(ranking({ holds_expected_output: false }))).toBe(0);
        expect(holdsOutputKey(ranking({ meets_target_rate: false }))).toBe(0);
        expect(holdsOutputKey(ranking({ meets_target_rate: false, holds_expected_output: false }))).toBe(1);
    });

    it("costKey: the wake-ups to a thousandth, none counted last", () => {
        expect(costKey(ranking({ wake_ups_per_minute: 452.0004 }))).toBe(452000);
        expect(costKey(ranking({ wake_ups_per_minute: null }))).toBe(Infinity);
    });

    it("signalsKey: the signals to a thousandth, none counted or none kept last", () => {
        expect(signalsKey(ranking({ signals_per_minute: 100.0004 }))).toBe(100000);
        expect(signalsKey(ranking({ signals_per_minute: null }))).toBe(Infinity);
        expect(signalsKey(ranking())).toBe(Infinity);
    });

    it("recoveryKey: the elapsed ticks to recover, none last", () => {
        expect(recoveryKey(ranking({ recovery_ticks: 480, recovery_window_cycles: 6 }))).toBe(480);
        expect(recoveryKey(ranking({ recovery_ticks: null }))).toBe(Infinity);
        expect(recoveryKey(ranking({ recovery_window_cycles: 6 }))).toBe(Infinity);
        expect(recoveryKey(ranking())).toBe(Infinity);
    });

    it("legacyRecoveryKey: reads window cycles only from a ranking without a tick figure", () => {
        expect(legacyRecoveryKey(ranking({ recovery_window_cycles: 6 }))).toBe(6);
        expect(legacyRecoveryKey(ranking({ recovery_ticks: 480, recovery_window_cycles: 6 }))).toBe(Infinity);
        expect(legacyRecoveryKey(ranking({ recovery_ticks: null, recovery_window_cycles: 6 }))).toBe(Infinity);
    });

    it("periodKey: compares the measured window cycle, missing last", () => {
        expect(periodKey(ranking({ window_cycle_ticks: 119.5 }))).toBe(119.5);
        expect(periodKey(ranking())).toBe(Infinity);
    });

    it("windowsKey: the window count", () => {
        expect(windowsKey(ranking({ window_count: 7 }))).toBe(7);
    });
});
