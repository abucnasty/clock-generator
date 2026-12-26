import { describe, expect, it } from "vitest";
import { chestName, ChestType } from "../../common/entity-types";
import { Duration } from "../../data-types";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigSchema } from "../../config/schema";
import { chestDrillClockLine, chestDrillWindows } from "../generate/chest-drill-windows";
import { chestDrillInsights } from "./insights";

describe("the names of the chests", () => {
    it("say what a container is, and a buffer or infinity chest is a chest", () => {
        expect(chestName(ChestType.CAR, 1)).toBe("Car 1");
        expect(chestName(ChestType.TANK, 4)).toBe("Tank 4");
        expect(chestName(ChestType.CARGO_WAGON, 2)).toBe("Cargo wagon 2");
        expect(chestName(ChestType.ROCKET_SILO, 3)).toBe("Rocket silo 3");
        expect(chestName(ChestType.BUFFER_CHEST, 5)).toBe("Chest 5");
        expect(chestName(ChestType.INFINITY_CHEST, 6)).toBe("Chest 6");
    });
});

describe("the note on the drills into containers", () => {
    it("names the container the drill drops into by what it is", () => {
        const [insight] = chestDrillInsights({
            simulation_duration: Duration.ofTicks(72),
            chest_drills: [{ drill_id: 1, chest_id: 1, chest_type: ChestType.CAR, item: { name: "iron-ore", quality: "normal" }, planned: true, enabled_ticks: 1, window_count: 1 }],
        });
        expect(insight.title).toBe("The drills into containers are enabled just in time");
        expect(insight.what).toBe("Drill 1 drops iron ore into Car 1 and is enabled 1 tick of the 72-tick window cycle, in 1 enable window.");
    });

    const of = async (cycle: number, ...controls: object[]) => {
        const sample = structuredClone(await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST)), [drill] = sample.drills!.configs;
        const config = ConfigSchema.parse({ ...sample, drills: { ...sample.drills, configs: controls.map((enable_control, index) => ({ ...drill, id: index + 1, overrides: { enable_control } })) } });
        const { drills } = chestDrillWindows(config, new Map(), cycle);
        return { drills, insight: chestDrillInsights({ simulation_duration: Duration.ofTicks(cycle), chest_drills: drills })[0] };
    };
    const user = (window_cycle_ticks?: number) => ({ mode: "CLOCKED", ranges: [{ start: 0, end: 0 }, { start: 0, end: 1 }, { start: 9, end: 9 }], window_cycle_ticks });

    it.each([[5000, "3 ticks of every 5000 ticks"], [36, "3 ticks of every 36 ticks"], [undefined, "3 ticks of every 72 ticks"]])(
        "gives the user's own enable windows with their repeat: %s", async (repeat, says) => {
            const { drills, insight } = await of(72, user(repeat));
            expect(insight.title).toBe("The drills into containers use your enable windows");
            expect(insight.what).toBe(`Drill 1 drops iron ore into Car 1 and is enabled in your own enable windows, for ${says}.`);
            expect(insight.explanation).toBe("The generator changes none of your enable windows. A clock that does not hold with them is listed as unstable.");
            expect(chestDrillClockLine(drills[0])).toBe(`Drill 1 into Car 1: enabled in your own enable windows, for ${says}`);
            // the averages in a window cycle of the clock, which the signals are counted from
            const repeats = 72 / (repeat ?? 72);
            expect(drills[0]).toMatchObject({ planned: false, enabled_ticks: 3 * repeats, window_count: 2 * repeats });
        });

    // the last cycle is no whole number of ticks after 1000 window cycles either, and its blueprint counts 78
    it.each([[76.8, [0, 0], "1 tick of every 384 ticks"], [76.8, [0, 9], "46 ticks of every 384 ticks"], [76.8, [70, 90], "34 ticks of every 384 ticks"],
        [76 + 1 / 997, [0, 1], "998 ticks of every 75773 ticks"], [25 * Math.PI, [0, 90], "78 ticks of every 78 ticks"]] as const)(
        "counts the ticks of a fractional window cycle until it repeats: %s, %s", async (cycle, [start, end], says) => {
            const { insight } = await of(cycle, { mode: "CLOCKED", ranges: [{ start, end }] });
            expect(insight.what).toContain(`in your own enable windows, for ${says}.`);
        });

    it("counts the ticks over the exact window cycle, not over the nearest one that a counter can count", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        config.drills!.configs[0].overrides = { enable_control: { mode: "CLOCKED", ranges: [{ start: 0, end: 4 }] } };
        const near = { numerator: 209_999_999, denominator: 2_000_000 };
        const ownWindows = (exact?: typeof near) => chestDrillWindows(config, new Map(), 104.9999995, exact).drills[0].own_windows;
        expect(ownWindows()).toEqual({ enabled_ticks: 9, repeat_ticks: 210 });
        expect(ownWindows(near)).toEqual({ enabled_ticks: 5, repeat_ticks: 104 });
    });

    it("says how the generator times the other drills beside one with the user's own", async () => {
        const { insight } = await of(72, user(5000), { mode: "ALWAYS" });
        expect(insight.title).toBe("Some drills into containers are always enabled");
        expect(insight.explanation).toMatch(/listed as unstable\. For the other drills, each enable window ends the tick before/);
    });
});
