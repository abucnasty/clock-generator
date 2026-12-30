import { beforeAll, describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { modelOf, type BuildModel } from "./build-model";
import { joinedHands, withSpareWindows } from "./spare-windows";

/** A machine that makes gears, with a swing of plates that takes 10 ticks and one of gears that takes 28 */
let model: BuildModel;
beforeAll(async () => {
    model = modelOf(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK));
});

describe("withSpareWindows", () => {
    const planWith = (own_windows: Record<string, [number, number][]> = {}) => ({ model, period_ticks: 360, own_windows, terminals: ["inserter:2"] });
    const exact = (): Record<string, [number, number][]> => ({ "inserter:1": [[2, 9], [76, 83]], "inserter:2": [[297, 302]] });

    it("gives each inserter one in the longest gap of the last period", () => {
        const { windows, window_cycle_ticks } = withSpareWindows(planWith(), exact(), { kind: "one_in", periods: 2 });
        expect(window_cycle_ticks).toBe(720);
        // plates: 139 ticks after the window at 436, as long as a pickup and a tick; gears: 177 ticks after 657, so in the next window cycle
        expect(windows).toEqual({ "inserter:1": [[2, 9], [76, 83], [362, 369], [436, 443], [575, 578]], "inserter:2": [[114, 115], [297, 302], [657, 662]] });
    });

    it("gives one after each hand to an inserter that can lose a hand only", () => {
        // the machine takes no more plates from 4 gears on, so the inserter of the gears can come too early
        const { windows, window_cycle_ticks } = withSpareWindows(planWith(), exact(), { kind: "after_every_hand" });
        expect(window_cycle_ticks).toBe(360);
        expect(windows).toEqual({ "inserter:1": exact()["inserter:1"], "inserter:2": [[114, 115], [297, 302]] });
    });

    it("leaves the windows that the config gives as they are", () => {
        const own = { "inserter:2": exact()["inserter:2"] };
        expect(withSpareWindows(planWith(own), exact(), { kind: "one_in", periods: 1 }).windows["inserter:2"]).toEqual(own["inserter:2"]);
    });
});

describe("joinedHands", () => {
    const joined = (plates: number[], gears: number[]) =>
        joinedHands({ model, period_ticks: 360 }, new Map([["inserter:1", { hands: plates, parts: [] }], ["inserter:2", { hands: gears, parts: [] }]])).get("inserter:1")!.hands;

    it("moves a hand to the end of the swing before it only where the machine has room for it then", () => {
        const swing_ticks = model.inserters[0].items[0].cycle;
        // of 24 plates 17 are too many: 9 crafts of 24 ticks, and 2 ticks more, have to be over
        expect(joined([2, 2 + 9 * 24 + 1], [340])).toEqual([2, 219]);
        expect(joined([2, 2 + swing_ticks], [340])).toEqual([2, 2 + swing_ticks]);
    });
});
