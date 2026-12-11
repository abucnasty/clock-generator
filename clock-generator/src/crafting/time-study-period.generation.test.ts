import { expect, it } from "vitest";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";
import type { MakerLogEvent } from "./maker-log";
import type { NotMadeClock } from "./why-not-stable";

it("reports both observed-window makers left out by the primary's long window cycle", async () => {
    const config = await loadConfigFromFile(ConfigPaths.UTILITY_SCIENCE_320_METERED_TAKERS);
    const makers = [
        { id: "derived", label: "Time-Study Windows" },
        { id: "uneven-output", label: "Moved Output Swing" },
    ];
    const observed = (id: unknown) => makers.some(maker => maker.id === id);
    const hasObservedLabel = (label: string) => makers.some(maker => maker.label === label);
    const events: MakerLogEvent[] = [];
    const callbacks: NotMadeClock[] = [];
    const steps = new Set<string>();
    const logs: string[] = [];
    const result = generateClockAlternatives(config, {
        logger: { ...quiet, log: message => logs.push(message) },
        maker_log: event => events.push(event),
        on_not_made: entry => callbacks.push(entry),
        on_progress: ({ step }) => steps.add(step),
    });

    const primary = result.alternatives.find(clock => clock.maker === "planned-belt-slack");
    expect(primary?.result.simulation_duration.ticks).toBe(5_184);
    expect(result.why_not_stable).toBeNull();
    expect(result.alternatives.filter(clock => observed(clock.maker))).toEqual([]);
    expect(result.skipped_searches.filter(hasObservedLabel)).toEqual([]);
    expect([...steps].filter(hasObservedLabel)).toEqual([]);
    const expectedEntries = makers.map(maker => ({
        ...maker, reason: expect.stringMatching(/primary.+5,184.+cycle.+2,400.+limit/i),
    }));
    const expectedEvents = makers.map(({ id }) => ({
        event: "not_made", id,
        reason: { code: "observed_window_cycle_limit", window_cycle_ticks: 5_184, limit_ticks: 2_400 },
    }));
    expect.soft(result.not_made.filter(entry => observed(entry.id))).toEqual(expectedEntries);
    expect.soft(callbacks.filter(entry => observed(entry.id))).toEqual(expectedEntries);
    expect.soft(events.filter(event => event.event === "not_made" && observed(event.id))).toEqual(expectedEvents);
    for (const { label } of makers) {
        expect.soft(logs.filter(message => message.includes(label) && /2,400.+limit/i.test(message))).toHaveLength(1);
    }
}, 600_000);
