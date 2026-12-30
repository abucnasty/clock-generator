import { describe, expect, it } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { backwardSchedulingClocks } from "../candidates/backward-scheduling";
import { quiet } from "../generate-blueprint-test-helpers";
import type { TickRange } from "./clock-parts";
import { onFractionalPeriod } from "./fractional-period";
import { proposeClocks, type ProposedClock } from "./propose";

/** The whole ticks on which windows on p/q ticks are open, by the simulator's rule (`clock_ask` in control.rs) */
function openTicks(ranges: readonly TickRange[], numerator: number, denominator: number): number[] {
    const places = ranges.map(range => range.map(it => Math.round(it * denominator)));
    return Array.from({ length: numerator }, (_, tick) => tick).filter(tick => places.some(([first, last]) => tick * denominator % numerator >= first && tick * denominator % numerator <= last));
}
const ticksIn = (ranges: readonly TickRange[]) => ranges.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, index) => first + index));

describe("a clock over 768 ticks on its period of 768/5 ticks", () => {
    const exact_ticks = { numerator: 768, denominator: 5 };

    it("opens on the same ticks, also where a window goes over the end", () => {
        const one_tick: TickRange[] = [[0, 0], [154, 154], [308, 308], [461, 461], [615, 615]];
        const over_end: TickRange[] = [[0, 3], [152, 157], [306, 311], [459, 464], [613, 618], [766, 767]];
        const folded = onFractionalPeriod({ "inserter:1": one_tick, "inserter:2": over_end }, exact_ticks)!;
        expect(folded["inserter:1"]).toEqual([[0, 0.8]]);
        expect(folded["inserter:2"]).toHaveLength(2);
        expect(openTicks(folded["inserter:1"], 768, 5)).toEqual(ticksIn(one_tick));
        expect(openTicks(folded["inserter:2"], 768, 5)).toEqual(ticksIn(over_end));
    });

    it("is none where one hand comes two ticks late in one of the 5 window cycles", () => {
        expect(onFractionalPeriod({ "inserter:1": [[0, 0], [154, 154], [310, 310], [461, 461], [615, 615]] }, exact_ticks)).toBeNull();
    });
});

describe("a build whose period of whole ticks is too long for a wakeup count", () => {
    const atRate = async (path: string, numerator: number, denominator: number): Promise<Config> => {
        const config = withoutOutsideSupply(await loadConfigFromFile(path));
        return { ...config, setpoint: { ...config.setpoint, items_per_second: { numerator, denominator } } };
    };
    const clocksOf = (config: Config, plansPeriod: Parameters<typeof proposeClocks>[1]) => {
        const proposal = proposeClocks(config, plansPeriod);
        if ("refusal" in proposal) throw new Error(proposal.refusal.code);
        return proposal;
    };

    it("gets stable clocks on parts of a tick, with a count", async () => {
        const [first] = backwardSchedulingClocks(await atRate(config_paths.COPPER_CABLE_FAST, 397, 100), { logger: quiet });
        const { stability_check: { holds, as_built }, simulation_duration } = first.run();
        expect(simulation_duration.exact_ticks).toEqual({ numerator: 48_000, denominator: 397 });
        expect(holds).toBe(true);
        expect(as_built?.wake_ups?.wake_ups_per_minute).toEqual(expect.any(Number));
    });

    it("keeps each clock in its place, on whole ticks where it does not repeat sooner or cannot be planned", async () => {
        const config = await atRate(config_paths.IRON_GEAR_WHEEL_BULK, 97, 50);
        const mixed = clocksOf(config, () => true), whole = clocksOf(config, cycle => typeof cycle === "number");
        const isWhole = (clock: ProposedClock) => clock.exact_ticks === undefined;
        expect(new Set(mixed.clocks.map(isWhole))).toEqual(new Set([true, false]));
        expect(whole.clocks.every(isWhole)).toBe(true);
        expect(mixed.work).toEqual(whole.work);
        expect(mixed.clocks).toHaveLength(whole.clocks.length);
        mixed.clocks.forEach((clock, index) => {
            if (isWhole(clock)) expect(clock).toEqual(whole.clocks[index]);
            else for (const [id, ranges] of Object.entries(clock.windows)) expect(openTicks(ranges, 36_000, 97), id).toEqual(ticksIn(whole.clocks[index].windows[id]));
        });
    });
});
