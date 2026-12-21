import { expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { withPlanningPeriod } from "../config/planning-period";
import { generateClockAlternatives } from "./alternatives";
import { planClockAlternatives, runClockAlternativeTask } from "./alternatives-plan";
import { quiet } from "./generate-blueprint-test-helpers";
import { MAKER_REASON_CODES, type MakerLogEvent, withMakerLog } from "./maker-log";

function capture() {
    const events: MakerLogEvent[] = [];
    const refusals: { id: string; reason: string }[] = [];
    const makerLog = (event: MakerLogEvent) => { events.push(event); };
    const onNotMade = (clock: typeof refusals[number]) => { refusals.push(clock); };
    return { events, refusals, options: { logger: quiet, makerLog, onNotMade } };
}

function expectMissingWindow({ events, refusals }: ReturnType<typeof capture>) {
    expect(refusals.filter(it => it.id === "derived")).toMatchObject([{ reason: expect.stringMatching(/inserter:9.*repeat 3/) }]);
    expect(events.filter(it => it.event === "not_made" && it.id === "derived")).toMatchObject([{
        reason: { code: "time_study_missing_window", inserter: "inserter:9", lcm: 3, window_cycle_ticks: expect.closeTo(30.316, 3) },
    }]);
}

it("observes both feeders at repeat 9 and refuses repeat 3 at two swings", async () => {
    const base = await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION);
    const { context } = planClockAlternatives(base, { logger: quiet });
    const config = { ...base, overrides: { ...base.overrides, terminal_swing_count: 2 } };
    const log = capture();
    const run = (repeat: number) => withMakerLog(log.options.makerLog,
        () => runClockAlternativeTask(withPlanningPeriod(config, repeat), context, "derived", log.options));
    expect(run(9)?.alternatives).toContainEqual(expect.objectContaining({
        id: "time_study_windows_subtick", result: expect.objectContaining({
            used_terminal_swing_count: 2, used_lcm: 9, stability_check: expect.objectContaining({ holds: true }),
        }),
    }));
    expect(log.refusals).toHaveLength(0);
    expect(log.events.filter(it => it.event === "not_made")).toHaveLength(0);
    expect(run(3)).toBeNull();
    expect(log.refusals).toHaveLength(1);
    expect(log.events.filter(it => it.event === "not_made")).toHaveLength(1);
    expectMissingWindow(log);
});

it("keeps other clocks when swing backoff reaches an incomplete Time Study", async () => {
    const base = await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION);
    const log = capture();
    const result = generateClockAlternatives(withPlanningPeriod(base, 3), log.options);
    expect(result.alternatives.length).toBeGreaterThan(0);
    expectMissingWindow(log);
    const events = log.events;
    const reasons = events.flatMap(it => (it.reasons as unknown[] | undefined) ?? (it.reason ? [it.reason] : [])).filter(Boolean) as { code: string }[];
    const codes = MAKER_REASON_CODES as Record<string, readonly string[]>;
    for (const reason of reasons) {
        expect(Object.keys(codes), JSON.stringify(reason)).toContain(reason.code);
        expect(reason.code, "a reason no site gave a code").not.toBe("other");
        expect(Object.keys(reason).filter(field => field !== "code").sort()).toEqual([...codes[reason.code]].sort());
    }
});
