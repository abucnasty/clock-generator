import { expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config/schema";
import { withPlanningPeriod } from "../../config/planning-period";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { planClockAlternatives, runClockAlternativeTask } from "../alternatives/alternatives-plan";
import { quiet } from "../generate-blueprint-test-helpers";
import { MAKER_REASON_CODES, type MakerLogEvent, withMakerLog } from "../run-log/maker-log";

/**
 * The circuit sample with long-handed inserters at 2.4 circuits a second, with input hands of 16 and an output hand of 2. A window cycle of
 * 200 ticks makes 8 circuits, half a hand of iron plates: the plate inserter (1) swings in every second one only. One of 400 ticks takes a
 * whole hand.
 */
async function platesEverySecondCycle(): Promise<Config> {
    const config = structuredClone(await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_LONG_HANDED));
    for (const inserter of config.inserters) inserter.stack_size = inserter.source.type === "machine" ? 2 : 16;
    config.setpoint = { ...config.setpoint, items_per_second: 2.4 };
    return config;
}

function capture() {
    const events: MakerLogEvent[] = [];
    const refusals: { id: string; reason: string }[] = [];
    const makerLog = (event: MakerLogEvent) => { events.push(event); };
    const onNotMade = (clock: typeof refusals[number]) => { refusals.push(clock); };
    return { events, refusals, options: { logger: quiet, makerLog, onNotMade } };
}

function expectMissingWindow({ events, refusals }: ReturnType<typeof capture>, repeat: number, named: string) {
    expect(refusals.filter(it => it.id === "derived")).toMatchObject([{ reason: expect.stringMatching(new RegExp(` ${named} at repeat ${repeat} `)) }]);
    expect(events.filter(it => it.event === "not_made" && it.id === "derived")).toMatchObject([{
        reason: { code: "time_study_missing_window", inserter: "inserter:1", lcm: repeat, window_cycle_ticks: 200 },
    }]);
}

it("observes the plate inserter at repeat 4 and refuses repeat 2 at two swings", async () => {
    const base = await platesEverySecondCycle();
    const { context } = planClockAlternatives(base, { logger: quiet });
    const config = { ...base, overrides: { ...base.overrides, terminal_swing_count: 2 } };
    const log = capture();
    const run = (repeat: number) => withMakerLog(log.options.makerLog,
        () => runClockAlternativeTask(withPlanningPeriod(config, repeat), context, "derived", log.options));
    expect(run(4)?.alternatives).toContainEqual(expect.objectContaining({
        id: "time_study_windows", result: expect.objectContaining({
            used_terminal_swing_count: 2, used_lcm: 4, stability_check: expect.objectContaining({ holds: true }),
        }),
    }));
    expect(log.refusals).toHaveLength(0);
    expect(log.events.filter(it => it.event === "not_made")).toHaveLength(0);
    expect(run(2)).toBeNull();
    expect(log.refusals).toHaveLength(1);
    expect(log.events.filter(it => it.event === "not_made")).toHaveLength(1);
    expectMissingWindow(log, 2, "inserter:1");
});

it("keeps other clocks when swing backoff reaches an incomplete Time Study", async () => {
    const base = await platesEverySecondCycle();
    const log = capture();
    const result = generateClockAlternatives(withPlanningPeriod(base, 1), log.options);
    expect(result.alternatives.length).toBeGreaterThan(0);
    expectMissingWindow(log, 1, "inserter 1");
    const events = log.events;
    const reasons = events.flatMap(it => (it.reasons as unknown[] | undefined) ?? (it.reason ? [it.reason] : [])).filter(Boolean) as { code: string }[];
    const codes = MAKER_REASON_CODES as Record<string, readonly string[]>;
    for (const reason of reasons) {
        expect(Object.keys(codes), JSON.stringify(reason)).toContain(reason.code);
        expect(reason.code, "a reason no site gave a code").not.toBe("other");
        expect(Object.keys(reason).filter(field => field !== "code").sort()).toEqual([...codes[reason.code]].sort());
    }
});
