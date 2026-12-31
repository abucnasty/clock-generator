import { describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { hasStockTheClockDoesNotSet, meanInserterCounters, START_PLACES, startPlaces, wakeUpsFromStarts } from "./wake-ups-from-starts";
import { partHandWaitTicksOf, rememberPartHandWaitTicks, type InserterCounters } from "./inserter-counters";

describe("the places a clock is started from", () => {
    it("are twelve evenly spaced places in whole ticks, the cold start first, as the as-built check's start phases", () => {
        expect(startPlaces(480)).toEqual([0, 40, 80, 120, 160, 200, 240, 280, 320, 360, 400, 440]);
        expect(startPlaces(1728 / 19)).toEqual([0, 7, 14, 21, 28, 35, 42, 49, 56, 63, 70, 77]);
        expect(startPlaces(5)).toEqual([0, 1, 2, 3, 4]);
        expect(startPlaces(480)).toHaveLength(START_PLACES);
    });
});

describe("the wake-ups of a clock from the starts", () => {
    it("are the mean over every place", () => {
        const figures = [1258.3, 1258.3, 1257.9, 1278.2, 1277.5, 1207.7, 1207.7, 1207.5, 1277.5, 1277.5, 1226.3, 1226.5];
        const asked: number[] = [];
        const from_starts = wakeUpsFromStarts(480, place => { asked.push(place); return figures[place / 40]; })!;
        expect(asked).toEqual(startPlaces(480));
        expect(from_starts.places).toEqual(startPlaces(480));
        expect(from_starts.wake_ups_per_minute).toEqual(figures);
        expect(from_starts.mean).toBeCloseTo(figures.reduce((sum, it) => sum + it, 0) / 12, 9);
    });

    it("are not taken where a start has no long run, or the period has one place", () => {
        expect(wakeUpsFromStarts(480, place => place === 200 ? null : 10)).toBeNull();
        expect(wakeUpsFromStarts(1, () => 10)).toBeNull();
    });
});

describe("a stock the clock does not set", () => {
    it("is a loop of machines or a machine that makes its own ingredient", async () => {
        const registryOf = async (path: string) => createEntityRegistryFromConfig(await loadConfigFromFile(path));
        expect(hasStockTheClockDoesNotSet(await registryOf(config_paths.AGRICULTURAL_SCIENCE_250))).toBe(true);
        expect(hasStockTheClockDoesNotSet(await registryOf(config_paths.IRON_BACTERIA_380_CULTIVATION))).toBe(true);
        expect(hasStockTheClockDoesNotSet(await registryOf(config_paths.ELECTRIC_FURNACE_20))).toBe(false);
    });
});

describe("meanInserterCounters", () => {
    const startCounters = (scale: number): InserterCounters => {
        const counters: InserterCounters = {
            ticks: 3600,
            wired_inserters: 1,
            unwired_inserters: 0,
            copies: 1,
            deciders: 2,
            inserters: [{
                inserter_id: "inserter:1",
                pickup_kind: "machine",
                drop_kind: "belt",
                input_wake_ups_per_minute: 10 * scale,
                output_wake_ups_per_minute: 20 * scale,
                working_ticks_per_minute: 100 * scale,
                waiting_for_items: { end: "source", kind: "machine", ticks_per_minute: 30 * scale },
                waiting_for_space: { end: "sink", kind: "belt", ticks_per_minute: 40 * scale },
                grabs_per_minute: 50 * scale,
                swings_per_minute: 25 * scale,
                part_hand_swings_per_minute: 5 * scale,
                extra_grabs_per_minute: 25 * scale,
                switch_ons_per_minute: 60 * scale,
                switch_offs_per_minute: 60 * scale,
                switch_ons_at_rest_per_minute: 45 * scale,
                switch_ons_moving_per_minute: 15 * scale,
                network_width: 1,
                merged_crafts_per_minute: 2 * scale,
            }],
        };
        rememberPartHandWaitTicks(counters, new Map([["inserter:1", 12 * scale]]));
        return counters;
    };

    it("averages every per-minute counter across starts and returns null on mismatched inserter sets", () => {
        const mean = meanInserterCounters([startCounters(1), startCounters(3)])!;
        expect(mean.inserters).toHaveLength(1);
        const [ins] = mean.inserters;
        expect(ins.input_wake_ups_per_minute).toBe(20);
        expect(ins.output_wake_ups_per_minute).toBe(40);
        expect(ins.waiting_for_items.ticks_per_minute).toBe(60);
        expect(ins.waiting_for_space.ticks_per_minute).toBe(80);
        expect(partHandWaitTicksOf(mean)?.get("inserter:1")).toBe(24);
        expect(ins.extra_grabs_per_minute).toBe(50);
        expect(ins.switch_ons_per_minute).toBe(120);
        expect(ins.switch_offs_per_minute).toBe(120);
        expect(ins.switch_ons_at_rest_per_minute).toBe(90);
        expect(ins.switch_ons_moving_per_minute).toBe(30);
        expect(ins.merged_crafts_per_minute).toBe(4);
        expect(meanInserterCounters([])).toBeNull();
        expect(meanInserterCounters([startCounters(1), { ...startCounters(2), inserters: [] }])).toBeNull();
    });
});
