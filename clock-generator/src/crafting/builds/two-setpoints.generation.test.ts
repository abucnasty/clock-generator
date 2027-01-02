import { beforeAll, describe, expect, it } from "vitest";
import { gearsAndSticksOfTwoMachines, reversed, STICK_OUTPUTS, twoProductBuild, type Setpoint, type TwoProductBuild } from "../../../tests/configs/gears-and-sticks";
import { config_paths } from "../../config/config-paths";
import { parseConfigFromObject } from "../../config/config-browser";
import type { Config } from "../../config/schema";
import { rateDecimal, type SetpointRate } from "../../config/setpoint-rate";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import { clockFromWindows } from "../plan/unclocked-run";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";

/** The rate of each product that one copy must make: its setpoint over the copies */
const expectedOf = (raw: TwoProductBuild) => Object.fromEntries(raw.setpoints.map(({ item, items_per_second }) => [item.name, rateDecimal(items_per_second) / raw.copies]));

/** The inserters that drop onto a belt: the output inserters of both products */
const outputIdsOf = (raw: TwoProductBuild) => raw.inserters.filter(it => it.sink.type === "belt").map(it => `inserter:${it.id}`);

/** What the output inserters moved of each product a second over the window cycle, in the run on the clock's windows alone, or where the clock has none in its own run */
function movedPerSecond(raw: TwoProductBuild, { clock_only_run, serializable_transfer_history, simulation_duration }: BlueprintGenerationResult): Record<string, number> {
    const ids = outputIdsOf(raw);
    const moved = Object.fromEntries(raw.setpoints.map(({ item }) => [item.name, 0]));
    for (const entity of (clock_only_run?.transfer_history ?? serializable_transfer_history).entities.filter(it => ids.includes(it.entity_id))) {
        for (const { item_name, amount } of entity.transfers) if (item_name.name in moved) moved[item_name.name] += amount;
    }
    return Object.fromEntries(Object.entries(moved).map(([name, items]) => [name, items * 60 / simulation_duration.ticks]));
}

function generated(raw: TwoProductBuild) {
    const config = parseConfigFromObject(raw);
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    const { verdict, result } = alternatives[selected_index];
    return { config, result, verdict, ticks: result.simulation_duration.ticks, rates: movedPerSecond(raw, result) };
}

describe.each([
    ["direct", config_paths.IRON_GEAR_WHEEL_AND_IRON_STICK_DIRECT],
    ["sideloaded", config_paths.INSERTER_AND_TRANSPORT_BELT_SIDELOADED],
])("the %s sample of two products on one belt", (_name, file) => {
    it("gets a stable clock that makes each product at its own rate", () => {
        const raw = twoProductBuild(file);
        const { verdict, rates } = generated(raw);
        expect({ verdict, rates }).toEqual({ verdict: "stable", rates: expectedOf(raw) });
    });
});

describe("the direct sample", () => {
    const base = twoProductBuild(config_paths.IRON_GEAR_WHEEL_AND_IRON_STICK_DIRECT);
    const setpoints = (gears: SetpointRate, sticks: SetpointRate): Setpoint[] => [
        { ...base.setpoints[0], items_per_second: gears }, { ...base.setpoints[1], items_per_second: sticks }];

    it.each([
        ["at equal rates", { ...base, setpoints: setpoints(2, 2) }],
        ["at unequal rates", { ...base, setpoints: setpoints(1, 3) }],
        ["at a rate that is no short decimal", { ...base, setpoints: setpoints(2, { numerator: 10, denominator: 3 }) }],
        ["of two copies at twice the rates", { ...base, setpoints: setpoints(4, 8), copies: 2 }],
    ])("%s gets the same verdict and rates in both orders of the list", (_name, raw: TwoProductBuild) => {
        const [first, second] = [raw, reversed(raw)].map(generated);
        expect({ first: { verdict: first.verdict, rates: first.rates }, second: { verdict: second.verdict, rates: second.rates } })
            .toEqual({ first: { verdict: "stable", rates: expectedOf(raw) }, second: { verdict: "stable", rates: expectedOf(raw) } });
    });

    describe.each([["as written", base], ["in the other order", reversed(base)]])("%s, with one product short", (_order, raw) => {
        let made: ReturnType<typeof generated>;
        beforeAll(() => {
            made = generated(raw);
        });

        // inserter 2 drops the gears, inserter 4 the sticks; without every second window of one, it moves half of its product
        it.each([["gears", "inserter:2"], ["sticks", "inserter:4"]])("is not stable with the %s short", (_product, id) => {
            const windows = made.result.clock_windows;
            const short = { ...windows, [id]: windows[id].filter((_window, index) => index % 2 === 0) };
            expect(windows[id].length).toBeGreaterThan(1);
            const judged = clockFromWindows(made.config as Config, short, made.ticks, quiet);
            expect(judged.stability_check.holds).toBe(false);
        });
    });
});

// the machines make at most 5 and, at half the speed, 2.5 sticks a second: an even share of 4 fits, and one of 6 or 7 does not
describe.each(STICK_OUTPUTS.flatMap(output => [1, 1 / 2].map(speed => ({ output, speed }))))("gears and the sticks of two machines, one $speed times as fast, onto $output", ({ output, speed }) => {
    it.each([4, 6, 7])("get the same stable verdict and rates in both orders of the list, at %d sticks a second", sticks => {
        const raw = gearsAndSticksOfTwoMachines(output, speed, 2, sticks);
        expect([raw, reversed(raw)].map(generated).map(({ verdict, rates }) => ({ verdict, rates })))
            .toEqual([{ verdict: "stable", rates: expectedOf(raw) }, { verdict: "stable", rates: expectedOf(raw) }]);
    });
});
