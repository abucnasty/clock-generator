import { beforeAll, describe, expect, test } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { OpenRange } from "../../data-types";
import { game_fixture_paths } from "../../../tests/game/helpers/fixture-paths";
import { rotateRanges, type SerializableClockWindows } from "../clock/clock";
import { signalsPerMinuteOf } from "../clock/clock-signals";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { planClockAlternatives, runClockAlternativeTask } from "../alternatives/alternatives-plan";
import { simulateClockOnly, wakeUpsFromStartsOf } from "../trial/trial-long-run";
import { quiet } from "../generate-blueprint-test-helpers";
import { inserterEnds } from "../wake-ups/inserter-counters";
import { runAsBuiltCheck } from "../trial/trial-as-built";
import { wakeUpsOfStock } from "../wake-ups/wake-ups";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

function tiled(windows: SerializableClockWindows, period: number, copies: number, offset = 0): Map<string, OpenRange[]> {
    return new Map(Object.entries(windows).map(([id, ranges]) => [
        id, Array.from({ length: copies }, (_, copy) =>
            rotateRanges(ranges.map(({ start, end }) => OpenRange.from(start, end)), offset, period)
                .map(range => OpenRange.from(range.start_inclusive + copy * period, range.end_inclusive + copy * period))).flat(),
    ]));
}

describe("Copper Cable Fast", () => {
    const period = 240;
    let config: Awaited<ReturnType<typeof loadConfigFromFile>>;
    let copper: ReturnType<typeof generateClockAlternatives>["alternatives"][number];
    beforeAll(async () => {
        config = await loadConfigFromFile(config_paths.COPPER_CABLE_FAST);
        const { alternatives } = generateClockAlternatives(config, { logger: quiet });
        copper = alternatives.find(clock => clock.id === "takt_batches_observed")!;
        expect(copper.result.simulation_duration.ticks).toBe(period);
    });

    test("reports 30 signals per minute from generation", () => {
        expect(copper.ranking.signals_per_minute).toBe(30);
    });

    test.each([[1, 240, 2], [3, 720, 6]])("counts the openings of %i explicitly tiled window sets", (copies, ticks, openings) => {
        const windows = tiled(copper.result.clock_windows, period, copies);
        const replay = { ...config, overrides: {
            ...config.overrides, terminal_swing_count: copper.result.used_terminal_swing_count * copies,
        } };
        const { check } = runAsBuiltCheck(replay, windows, ticks, quiet, 1, undefined, undefined,
            undefined, false, "full", {}, "long-run");
        expect(check).toMatchObject({ holds: true, long_run_proven: true });
        const counters = check.counters!;
        expect(check.wake_ups?.ticks).toBe(ticks);
        expect(counters.ticks).toBe(ticks);
        expect(counters.inserters.reduce((sum, it) => sum + it.switch_ons_per_minute * ticks / 3600, 0)).toBe(openings);
        expect(signalsPerMinuteOf(counters, copper.result.blueprint, ticks, copper.result)).toBe(30);
    });
});

describe("same-item straight belt pickup", () => {
    const period = 160;
    let config: Awaited<ReturnType<typeof loadConfigFromFile>>;
    let windows: SerializableClockWindows;
    beforeAll(async () => {
        config = await loadConfigFromFile(game_fixture_paths.SAME_ITEM_STRAIGHT_CONFIG);
        const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
        const selected = alternatives[selected_index];
        expect(selected.result.simulation_duration.ticks).toBe(period);
        windows = selected.result.clock_windows;
    });

    test("includes a boundary wake with steady lead-in", () => {
        const stock = simulateClockOnly(config, windows, period, 12, quiet);
        const from = 975;
        const ends = inserterEnds(config);
        for (const [ticks, expected] of [[160, [1134]], [480, [1134, 1294, 1454]]] as const) {
            const events: number[] = [];
            const counted = wakeUpsOfStock({ ...stock, ticks: from + ticks }, ends, from,
                (_id, tick) => events.push(tick));
            expect(events).toEqual(expected);
            expect(counted.ticks).toBe(ticks);
            expect(counted.wake_ups_per_minute).toBe(22.5);
        }
    });

    test.each([[1, 160], [3, 480]])("reports 22.5 wakes per minute for %i window sets", (copies, ticks) => {
        const replay = { ...config, overrides: { ...config.overrides, terminal_swing_count: copies } };
        // This clock's source wake falls on the repeat boundary at this phase.
        const { check } = runAsBuiltCheck(replay, tiled(windows, period, copies, 146), ticks, quiet, 1, undefined,
            undefined, undefined, false, "full", {}, "long-run");
        expect(check).toMatchObject({ holds: true, long_run_proven: true, wake_ups: { ticks, wake_ups_per_minute: 22.5 } });
    });
});

test("counts the settled whole-bin samples at every start of an iron-bacteria loop", async () => {
    const sample = await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION);
    const config = { ...sample, setpoint: { ...sample.setpoint, items_per_second: 360 } };
    const spans = (...ranges: [number, number][]) => ranges.map(([start, end]) => ({ start, end }));
    // the enable windows Time Study gives this loop at 360 a second, on a window cycle of 96 ticks
    const outputs = spans([0, 4], [10, 14], [21, 25], [32, 36], [42, 46], [53, 57], [64, 68], [74, 78], [85, 89]);
    const belt_feeders = spans([11, 21], [60, 81]);
    const loop_inserters = spans([5, 13], [53, 61]);
    const windows: SerializableClockWindows = {
        "inserter:1": outputs, "inserter:3": outputs, "inserter:4": outputs, "inserter:6": outputs,
        "inserter:7": loop_inserters, "inserter:8": loop_inserters, "inserter:9": belt_feeders, "inserter:10": belt_feeders,
    };
    const { context } = planClockAlternatives(config, { logger: quiet });
    const made = runClockAlternativeTask(config, context, "derived", { logger: quiet })!.alternatives.find(clock => clock.id === "time_study_windows")!;
    expect(made.result.simulation_duration.ticks).toBe(96);
    expect(made.result.clock_windows).toEqual(windows);
    const from_starts = wakeUpsFromStartsOf(config, windows, 96, 576, 7200, quiet);
    expect(from_starts?.places).toEqual([0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88]);
    expect(from_starts?.wake_ups_per_minute).toEqual([355.5, 355.5, 357, 534, 525, 525, 525, 525, 525, 525, 357, 355.5]);
    expect(from_starts?.mean).toBe(455.375);
});
