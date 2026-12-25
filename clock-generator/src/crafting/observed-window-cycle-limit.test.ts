import { expect, it } from "vitest";
import { gearSetpoint } from "../../tests/configs/fractional-setpoint";
import { generateClockAlternatives } from "./alternatives/alternatives";
import { quiet } from "./generate-blueprint-test-helpers";
import type { MakerLogEvent } from "./run-log/maker-log";
import type { NotMadeClock } from "./explain/why-not-stable";

// One gear assembler at 1/41 items a second has a 2,460-tick primary window cycle, just over the 2,400-tick limit, so the two
// observed-window makers are left out. That a large build reaches the limit too is a per-job check of the record on utility
// science 320 (tests/game/builds/job-checks/samples.ts)
it.each([false, true])("leaves observed-window makers out once per stage over the cycle limit (deeper: %s)", deeper => {
    const base = gearSetpoint({ numerator: 1, denominator: 41 }, 1, 1);
    const config = { ...base, overrides: { ...base.overrides, search_for_fewer_wake_ups: deeper } };
    const makers = [{ id: "derived", label: "Time-Study Windows" }, { id: "uneven-output", label: "Moved Output Swing" }];
    const observed = (id: unknown) => makers.some(maker => maker.id === id);
    const hasObservedLabel = (label: string) => makers.some(maker => maker.label === label);
    const events: MakerLogEvent[] = [];
    const callbacks: NotMadeClock[] = [];
    const steps = new Set<string>();
    const logs: string[] = [];
    const result = generateClockAlternatives(config, {
        logger: { ...quiet, log: (message: string) => { logs.push(message); } },
        makerLog: event => events.push(event),
        onNotMade: entry => callbacks.push(entry),
        onProgress: ({ step }) => steps.add(step),
        factorio_states: false,
        fuel_consumption_view: false,
    });

    const reason = "The primary clock's 2,460-tick window cycle exceeds the 2,400-tick limit.";
    expect(result.why_not_stable).toBeNull();
    expect(result.alternatives.filter(clock => observed(clock.maker))).toEqual([]);
    expect(result.skipped_searches.filter(hasObservedLabel)).toEqual([]);
    expect([...steps].filter(hasObservedLabel)).toEqual([]);
    expect(result.not_made.filter(entry => observed(entry.id))).toEqual(makers.map(maker => ({ ...maker, reason })));
    // The deeper option reports both Find and Improve. The returned listing describes the last stage alone.
    const reported = deeper ? [...makers, ...makers] : makers;
    expect(callbacks.filter(entry => observed(entry.id))).toEqual(reported.map(maker => ({ ...maker, reason })));
    expect(events.filter(event => event.event === "not_made" && observed(event.id))).toEqual(reported.map(({ id }) => ({
        event: "not_made", id, reason: { code: "observed_window_cycle_limit", window_cycle_ticks: 2_460, limit_ticks: 2_400 },
    })));
    for (const { label } of makers) {
        expect(logs.filter(message => message.includes(label) && /2,400.+limit/i.test(message))).toHaveLength(deeper ? 2 : 1);
    }
});
