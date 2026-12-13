import { beforeAll, describe, expect, test } from "vitest";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { OpenRange } from "../data-types";
import { GameFixturePaths } from "../../tests/game/helpers/fixture-paths";
import { rotateRanges, type SerializableClockWindows } from "./clock";
import { signalsPerMinuteOf } from "./clock-signals";
import { generateClockAlternatives, simulateClockOnly } from "./generate-blueprint";
import { quiet } from "./generate-blueprint-test-helpers";
import { inserterEnds } from "./inserter-counters";
import { runAsBuiltCheck, wakeUpsFromStartsOf } from "./trial";
import { wakeUpsOfStock } from "./wake-ups";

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
        config = await loadConfigFromFile(ConfigPaths.COPPER_CABLE_FAST);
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
        expect(signalsPerMinuteOf(counters, copper.result.blueprint, undefined, ticks)).toBe(30);
    });
});

describe("same-item straight belt pickup", () => {
    const period = 160;
    let config: Awaited<ReturnType<typeof loadConfigFromFile>>;
    let windows: SerializableClockWindows;
    beforeAll(async () => {
        config = await loadConfigFromFile(GameFixturePaths.SAME_ITEM_STRAIGHT_CONFIG);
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
    const sample = await loadConfigFromFile(ConfigPaths.IRON_BACTERIA_380_CULTIVATION);
    const config = { ...sample, setpoint: { ...sample.setpoint, items_per_second: 360 } };
    const { alternatives } = generateClockAlternatives(config, { logger: quiet });
    const { result } = alternatives.find(clock => clock.id === "time_study_windows")!;
    expect(result.simulation_duration.ticks).toBe(96);
    const fromStarts = wakeUpsFromStartsOf(config, result.clock_windows, 96, 576, 7200, quiet);
    expect(fromStarts?.places).toEqual([0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88]);
    expect(fromStarts?.wake_ups_per_minute).toEqual([462.1875, 462.1875, 460.3125, 530.625, 528.75, 528.75, 528.75, 528.75, 528.75, 528.75, 462.1875, 462.1875]);
    expect(fromStarts?.mean).toBe(501.015625);
});
