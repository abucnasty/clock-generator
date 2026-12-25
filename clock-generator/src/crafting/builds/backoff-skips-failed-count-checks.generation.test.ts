import { beforeAll, describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config/schema";
import type { Logger } from "../../common/logger";
import { generateClockForConfig, generateClockWithSwingBackoff } from "../generate/generate-clock";
import { clockOfPlan } from "../plan/unclocked-run";
import { unclockedRun } from "../plan/unclocked-run-build";
import { type GenerateClockOptions } from "../plan/unclocked-run-types";
import { loopWindowsMargin } from "../trial/trial-windows";

// The swing backoff stops checking a count it tries after the first where the planning run does not hold and no maker of
// the planned clock can make a clock that holds from it (generate-clock.ts, noPlannedMakerCanHold): the count's verdict is
// false whatever the as-built checks find, so they do not run. Agricultural science is such a build at every count below
// its first: its planning run makes more than the target with the egg loop running free, it has no windows by arithmetic,
// the grouped hands' clock refuses it (inserters outside the plan), and its pickups counted from their entry plan no
// better. Counts 2 and 1 pass the as-built check, so before the skip they ran every check, the loop's margin and the
// ghost rounds among them, for a verdict that was false already.

/** Every progress line and log line of a run, in the order they came */
function recorded(): { events: string[]; options: Pick<GenerateClockOptions, "logger" | "onProgressDetail"> } {
    const events: string[] = [];
    const logger: Logger = { log: m => events.push(`log ${m}`), warn: () => { }, error: () => { }, debug: () => { } };
    return { events, options: { logger, onProgressDetail: detail => events.push(`detail ${detail}`) } };
}

const details = (events: readonly string[]) => events.filter(it => it.startsWith("detail "));

/** The options the primary clock's backoff is run with (alternatives.ts, primaryDefinition) */
const primary = (extra: GenerateClockOptions = {}): GenerateClockOptions => ({ verify_as_built: true, lane_hand_room: "always", fuel_hand_room: false, ...extra });
const atCount = (config: Config, count: number): Config => ({ ...config, overrides: { ...config.overrides, derive_clock_windows: false, terminal_swing_count: count } });

describe("the swing backoff skips the checks of a count whose planning run does not hold", () => {
    let agricultural: Config;
    beforeAll(async () => {
        agricultural = await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250);
    });

    it("runs no as-built check, no margin and no ghost round at agricultural science's count 2, and gives the planning run's verdict", () => {
        const { events, options } = recorded();
        const result = generateClockForConfig(atCount(agricultural, 2), primary({ ...options, backoff_count: true }));
        expect(details(events)).toEqual([]);
        expect(result.stability_check.as_built).toBeUndefined();
        expect(result.stability_check.holds).toBe(false);
        expect([result.stability_check.actual_output_items, result.stability_check.expected_output_items]).toEqual([816, 800]);
        expect(events.some(it => it.includes("its clocks are not checked as built"))).toBe(true);
    }, 120_000);

    it("checks a forced count as built: the backoff tries no other", () => {
        const { events, options } = recorded();
        const result = generateClockWithSwingBackoff(atCount(agricultural, 3), primary(options));
        expect(result.swing_backoff_report?.triggered).toBe(false);
        expect(details(events).length).toBeGreaterThan(0);
        expect(result.stability_check.as_built).toBeDefined();
        expect(result.stability_check.holds).toBe(false);
    }, 120_000);

    it("checks the first count and skips counts 4 to 1, whose attempts read as before", () => {
        const { events, options } = recorded();
        const result = generateClockWithSwingBackoff(agricultural, primary(options));
        const first_lower = events.findIndex(it => it.startsWith("log Attempting terminal_swing_count="));
        expect(first_lower).toBeGreaterThan(0);
        // the first count, 5, is checked as built before the backoff tries a lower one
        expect(details(events.slice(0, first_lower)).length).toBeGreaterThan(0);
        expect(details(events.slice(first_lower))).toEqual([]);
        expect(events.filter(it => it.includes("its clocks are not checked as built"))).toHaveLength(4);
        const report = result.swing_backoff_report!;
        expect(report.triggered).toBe(true);
        expect(report.initial_terminal_swing_count).toBe(5);
        expect(report.stable_terminal_swing_count).toBeNull();
        // the attempts of the backoff as they were with every check run (the base's census of the record job)
        expect(report.attempts).toEqual([
            { terminal_swing_count: 4, holds: false, actual_output_items: 1616, expected_output_items: 1600 },
            { terminal_swing_count: 3, holds: false, actual_output_items: 1216, expected_output_items: 1200 },
            { terminal_swing_count: 2, holds: false, actual_output_items: 816, expected_output_items: 800 },
            { terminal_swing_count: 1, holds: false, actual_output_items: 416, expected_output_items: 400 },
        ]);
        // the initial count's result is returned, checked as built
        expect(result.used_terminal_swing_count).toBe(5);
        expect(result.stability_check.as_built).toBeDefined();
    }, 300_000);
});

describe("the swing backoff checks a count whose planning run does not hold where a maker can hold", () => {
    // the productivity module chain: at count 1 the planning run does not hold, and the grouped hands' clock, which the
    // build does not refuse, holds as built (the base's census of the record job)
    it("keeps the grouped hands' clock that holds at the productivity module chain's count 1", async () => {
        const config = atCount(await loadConfigFromFile(config_paths.PRODUCTIVITY_MODULE_80_CHEST_CHAIN), 1);
        const asked = recorded();
        const result = generateClockForConfig(config, primary({ ...asked.options, backoff_count: true }));
        const whole = generateClockForConfig(config, primary());
        expect(details(asked.events).length).toBeGreaterThan(0);
        expect(asked.events.some(it => it.includes("its clocks are not checked as built"))).toBe(false);
        expect(result.stability_check.holds).toBe(true);
        expect(result.round_robin_polling).toBeDefined();
        expect(result.clock_windows).toEqual(whole.clock_windows);
        expect(result.stability_check.holds).toBe(whole.stability_check.holds);
    }, 300_000);
});

describe("the progress lines of the silent stages", () => {
    let config: Config;
    beforeAll(async () => {
        config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
    });

    it("numbers each move of the margin, of at most two for each set of identical windows", () => {
        const plan = unclockedRun(config, { logger: recorded().options.logger });
        const { windows } = clockOfPlan(plan, { lane_hand_room: "always" });
        const ticks = plan.run.duration.ticks;
        const shorter = Array.from(windows).filter(([, ranges]) => ranges.length > 0
            && ranges.reduce((sum, range) => sum + range.end_inclusive - range.start_inclusive + 1, 0) < ticks);
        const key = (ranges: readonly { start_inclusive: number; end_inclusive: number }[]) => ranges.map(it => `${it.start_inclusive}-${it.end_inclusive}`).join(",");
        const [first, ...rest] = shorter;
        const other = rest.find(([, ranges]) => key(ranges) !== key(first[1]));
        expect(first).toBeDefined();
        expect(other).toBeDefined();
        for (const [ids, most] of [[[first[0]], 2], [[first[0], other![0]], 4]] as const) {
            const lines: string[] = [];
            loopWindowsMargin(config, windows, ids, ticks, recorded().options.logger!, false, {}, line => lines.push(line));
            expect(lines.length).toBeGreaterThan(0);
            expect(lines.length).toBeLessThanOrEqual(most);
            lines.forEach((line, at) => expect(line).toBe(`Checking the loop's enable windows moved a tick, margin move ${at + 1} of at most ${most}`));
        }
    }, 120_000);

    it("numbers each ghost round, of at most one and one for each shaped inserter", () => {
        // the fractional clock of the sample at count 1 is shaped against ghost wakeups (the base's census of the record job)
        const { events, options } = recorded();
        const result = generateClockForConfig(atCount(config, 1), { verify_as_built: true, fractional_swings: true, ...options });
        expect(result.ghost_wakeup_windows?.length ?? 0).toBeGreaterThan(0);
        // each line of a round's check says which round it is
        const rounds = details(events).map(it => it.slice("detail ".length)).flatMap(line => {
            const read = /^Ghost round (\d+) of at most (\d+): Checking /.exec(line);
            return read === null ? [] : [[Number(read[1]), Number(read[2])] as const];
        });
        expect(rounds.length).toBeGreaterThan(0);
        const most = rounds[0][1];
        expect(rounds[0][0]).toBe(1);
        rounds.forEach(([round, of], at) => {
            expect(of).toBe(most);
            expect(round).toBeLessThanOrEqual(most);
            if (at > 0) expect(round - rounds[at - 1][0]).toBeGreaterThanOrEqual(0);
            if (at > 0) expect(round - rounds[at - 1][0]).toBeLessThanOrEqual(1);
        });
        expect(most === 1 || most >= 3).toBe(true);
    }, 120_000);
});
