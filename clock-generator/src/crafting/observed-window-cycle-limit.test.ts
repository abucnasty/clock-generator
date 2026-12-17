import { expect, it } from "vitest";
import { gearSetpoint } from "../../tests/configs/fractional-setpoint";
import { generateClockAlternatives } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";
import type { MakerLogEvent } from "./maker-log";
import type { NotMadeClock } from "./why-not-stable";

// One gear assembler at 1/41 items a second has a 2,460-tick primary window cycle, just over the 2,400-tick limit, so the two
// observed-window makers are left out. That a large build reaches the limit too is a per-job check of the record on utility
// science 320 (tests/game/builds/job-checks/samples.ts)
it("leaves both observed-window makers out of a generation whose primary window cycle is over the limit", () => {
    const base = gearSetpoint({ numerator: 1, denominator: 41 }, 1, 1);
    const config = { ...base, overrides: { ...base.overrides, search_for_fewer_wake_ups: true } };
    const makers = [{ id: "derived", label: "Time-Study Windows" }, { id: "uneven-output", label: "Moved Output Swing" }];
    const observed = (id: unknown) => makers.some(maker => maker.id === id);
    const hasObservedLabel = (label: string) => makers.some(maker => maker.label === label);
    const events: MakerLogEvent[] = [];
    const callbacks: NotMadeClock[] = [];
    const steps = new Set<string>();
    const logs: string[] = [];
    const result = generateClockAlternatives(config, {
        logger: { ...quiet, log: (message: string) => { logs.push(message); } },
        maker_log: event => events.push(event),
        on_not_made: entry => callbacks.push(entry),
        on_progress: ({ step }) => steps.add(step),
        factorio_states: false,
        fuel_consumption_view: false,
    });

    const reason = "The primary clock's 2,460-tick window cycle exceeds the 2,400-tick limit.";
    expect(result.why_not_stable).toBeNull();
    expect(result.alternatives.filter(clock => observed(clock.maker))).toEqual([]);
    expect(result.skipped_searches.filter(hasObservedLabel)).toEqual([]);
    expect([...steps].filter(hasObservedLabel)).toEqual([]);
    expect(result.not_made.filter(entry => observed(entry.id))).toEqual(makers.map(maker => ({ ...maker, reason })));
    expect(callbacks.filter(entry => observed(entry.id))).toEqual(makers.map(maker => ({ ...maker, reason })));
    expect(events.filter(event => event.event === "not_made" && observed(event.id))).toEqual(makers.map(({ id }) => ({
        event: "not_made", id, reason: { code: "observed_window_cycle_limit", window_cycle_ticks: 2_460, limit_ticks: 2_400 },
    })));
    for (const { label } of makers) {
        expect(logs.filter(message => message.includes(label) && /2,400.+limit/i.test(message))).toHaveLength(1);
    }
});
