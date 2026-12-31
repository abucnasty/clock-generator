import { expect, test } from "vitest";
import type { ClockAlternative } from "../../alternatives/alternatives-types";
import { bindOutputControls, ordinaryOutputControls } from "./worker-controls";
import type { Config } from "../../../config";

test("equal IDs preserve producer route order, rounded timing and settled replacements", () => {
    const config = { inserters: [] } as unknown as Config;
    const clock = (ticks: number) => ({
        id: "same", assessment: {}, rounded: { window_cycle_ticks: ticks, tried_on_its_window_cycle: false },
        result: { clock_windows: {}, simulation_duration: { ticks: 7.5, exact_ticks: { numerator: 15, denominator: 2 } },
            fuel_hand_room_ticks: { arm: ticks }, chest_drills: [{ enabled_ticks: ticks }], output_cycle_plan: {},
            schedule: { inserter_combinators: [] } },
    }) as unknown as ClockAlternative;
    const first = clock(7);
    const second = clock(6);
    const route = { _tag: "Left", left: { kind: "override" } } as const;
    const routes = new Map([["z", route], ["a", route]]);
    bindOutputControls(first, config, routes, new Set(["z"]));
    routes.delete("z");
    bindOutputControls(second, config, routes, new Set());
    const before = ordinaryOutputControls(first, config);
    expect(before.routes).toEqual([["z", route], ["a", route]]);
    expect(before.period).toEqual(7);
    expect(before.counter).toBeNull();
    expect(before.timed).toMatchObject({ fuel: { arm: 7 }, drills: [{ enabled_ticks: 7 }], clocked: ["z"] });
    expect(ordinaryOutputControls(second, config).routes).toEqual([["a", route]]);
    expect(ordinaryOutputControls(second, config).timed).toMatchObject({ fuel: { arm: 6 } });
});

test("a fractional output keeps the exact pair", () => {
    const config = { inserters: [] } as unknown as Config;
    const clock = { assessment: {}, result: { clock_windows: {}, output_cycle_plan: {},
        simulation_duration: { ticks: 7.5, exact_ticks: { numerator: 15, denominator: 2 } } } } as unknown as ClockAlternative;
    bindOutputControls(clock, config, new Map(), new Set());
    expect(ordinaryOutputControls(clock, config).period).toEqual({ numerator: 15, denominator: 2 });
    expect(() => ordinaryOutputControls({ ...clock, result: { ...clock.result } }, config)).toThrow();
    expect(() => ordinaryOutputControls(structuredClone(clock), config)).toThrow();
});
