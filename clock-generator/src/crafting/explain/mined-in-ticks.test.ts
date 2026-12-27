import { describe, expect, it } from "vitest";
import type { Config } from "../../config/schema";
import { MiningDrill } from "../../entities";
import { moveBonusBar, moveMiningBar } from "../generate/drill-bonus-bar";
import { minedInTicks } from "./mined-in-ticks";

type DrillConfig = NonNullable<Config["drills"]>["configs"][number];
const drill = (speed_bonus: number, productivity: number, mined = "stone", type: DrillConfig["type"] = "electric-mining-drill") => MiningDrill.fromConfig({
    id: 1, type, mined_item_name: { name: mined, quality: "normal" }, speed_bonus, productivity, target: { type: "machine", id: 1 } } as DrillConfig);

/** The items of each enabled tick, one after another */
function minedOf({ mining_step, bonus_step, resource }: MiningDrill, ticks: number): number[] {
    const mining = { bar: 0 }, bonus = { bar: 0 }, { mining_time } = resource.minable;
    return Array.from({ length: ticks }, () => moveMiningBar(mining, mining_step, mining_time) + moveBonusBar(bonus, bonus_step, mining_time));
}

describe("what a drill mines in its enabled ticks", () => {
    it("pays a bonus bar just below a whole item in every tick", () => {
        const mined = minedInTicks(drill(14, 799.928))!;
        expect(mined.per_tick * 56).toBe(63);
        expect(mined.most(56)).toBe(63);
    });

    it("leaves out what the bonus bar drops after an item", () => {
        // 0.0875 a tick at +82%: the bonus bar makes 16 items in 223 ticks, where its rate gives 16.00025
        const mined = minedInTicks(drill(9.5, 82))!;
        expect(mined.per_tick).toBeCloseTo(0.0875 + 16 / 223, 12);
    });

    it("tells the most of one repeat from the average", () => {
        const mined = minedInTicks(drill(14, 1100))!;
        expect([mined.per_tick * 4, mined.most(4), mined.most(8), mined.most(Infinity)]).toEqual([6, 7, 12, Infinity]);
    });

    it("is never passed, on any resource, by the bars followed tick by tick", () => {
        for (const [speed_bonus, productivity, item, type] of [[0, 0], [15.3075, 80010], [0, 0.5], [14, 1100], [3.17, 82], [2, 45, "scrap"], [5000, 190, "scrap"], [60, 799.928, "tungsten-ore", "big-mining-drill"], [0, 10, "coal", "burner-mining-drill"]] as [number, number, string?, DrillConfig["type"]?][]) {
            const tested = drill(speed_bonus, productivity, item, type), mined = minedInTicks(tested)!, items = minedOf(tested, 60_000);
            const total = items.reduce((sum, it) => sum + it, 0);
            expect(Math.abs(total - mined.per_tick * items.length)).toBeLessThanOrEqual(mined.most(1) + 2);
            for (const ticks of [1, 3, 8, 56, 1000]) {
                let row = items.slice(0, ticks).reduce((sum, it) => sum + it, 0), most = row;
                for (let tick = ticks; tick < items.length; tick++) most = Math.max(most, row += items[tick] - items[tick - ticks]);
                expect(mined.most(ticks)).toBeGreaterThanOrEqual(most);
            }
        }
    });
});
