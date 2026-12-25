import { describe, expect, it } from "vitest";
import { askCorePart, type PartDrill, type PartStep } from "../../../tests/core/core-part";
import { loadConfigFromFile } from "../../config/loader";
import { type MiningDrillConfig } from "../../config";
import { config_paths } from "../../config/config-paths";
import { Config, ConfigSchema } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { Chest, MiningDrill } from "../../entities";
import { ChestDrillPrediction, stockForDrill } from "./chest-drill-prediction";

/** The mining and the bonus step of each drill of the sample configs, in the order of its config: the game's doubles */
const SAMPLE_STEPS: [keyof typeof config_paths, [number, number][]][] = [
    ["ELECTRIC_FURNACE_20", [[0.1358958333333333, 108.7030770833333], [0.1125, 89.98875], [0.12479166666666666, 99.82085416666666]]],
    // drills 1 and 3: electric mining drills on coal with a speed bonus of 17.725
    ["GRENADE_240_FILLS_BELT_EXACTLY", [[0.1560416666666667, 124.8489375000177], [0.16714583333333333, 133.73338125001894],
        [0.1560416666666667, 124.8489375000177], [0.16714583333333333, 133.73338125001894]]],
    ["PRODUCTION_SCIENCE_120_TWO_BELTS", [[0.08199000000000001, 65.58380100000001]]],
    ["IRON_PLATE_80_CAR_CHEST", [[0.7708333333333334, 616.5895833333334]]],
    ["STEEL_PLATE_26_WAGON_CHEST", [[0.7010166666666666, 560.7432316666666]]],
    ["STONE_BRICK_120_DRILL_DIRECT_INSERT", [[0.1358958333333333, 108.73025625001536]]],
    ["STONE_BRICK_HALF_DRILL_BELT", [[0.041666666666666664, 0]]],
];

/** The drill alone, into a buffer chest */
function intoChest(drill: MiningDrillConfig): Config {
    return ConfigSchema.parse({
        setpoint: { item: itemRef("iron-plate"), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: itemRef("iron-plate"), crafting_speed: 1, productivity: 0, prototype: "electric-furnace" }],
        drills: { configs: [{ ...drill, id: 1, target: { type: "chest", id: 1 } }] },
        inserters: [], belts: [], chests: [{ id: 1, type: "buffer-chest", storage_size: 120, item_filter: drill.mined_item_name }],
    });
}

/** What the drill holds and both its bars after each tick: predicted, and in the core */
function bars(drill: MiningDrillConfig, ticks: number) {
    const config = intoChest(drill);
    const chest = Chest.fromConfig(config.chests![0], []);
    const prediction = new ChestDrillPrediction(MiningDrill.fromConfig(config.drills!.configs[0]), chest);
    const stock = stockForDrill(chest, drill.mined_item_name);
    const predicted = Array.from({ length: ticks }, () => {
        prediction.work(stock);
        return prediction.key().split(";").slice(0, 3).map(Number);
    });
    const { answers } = askCorePart(config, Array.from({ length: ticks }, (_, i): PartStep =>
        ({ drill_tick: { drill: "drill:1", tick: i + 1, enabled: true, bonus_progress: true } })));
    return { predicted, simulated: (answers as (PartDrill & { bonus: number })[]).map(it => [it.held, it.progress, it.bonus]) };
}

describe("a drill's bars move by the game's product of doubles", () => {
    it.each(SAMPLE_STEPS)("%s: both steps, and the same bars predicted as simulated", async (sample, steps) => {
        const drills = (await loadConfigFromFile(config_paths[sample])).drills!.configs;
        expect(drills.map(drill => MiningDrill.fromConfig(drill)).map(drill => [drill.mining_step, drill.bonus_step])).toEqual(steps);
        for (const drill of drills) {
            const { predicted, simulated } = bars(drill, 500);
            expect(predicted).toEqual(simulated);
        }
    });

    it("finishes an electric drill's items in the ticks of the game's sum, over 20,000 ticks", () => {
        const { predicted, simulated } = bars({ id: 1, type: "electric-mining-drill", mined_item_name: itemRef("coal"), speed_bonus: 17.725,
            productivity: 0, target: { type: "chest", id: 1 } }, 20_000);
        const finished = (rows: number[][]) => rows.flatMap(([held], i) => held > 0 ? [i + 1] : []);
        const expected: number[] = [];
        for (let tick = 1, bar = 0; tick <= 20_000; tick++) {
            bar += (17.725 + 1) * 0.5 * 0.016666666666666666;
            if (bar >= 1) {
                bar -= 1;
                expected.push(tick);
            }
        }
        expect(expected.length).toBeGreaterThan(3000);
        expect(finished(predicted)).toEqual(expected);
        expect(finished(simulated)).toEqual(expected);
    });
});
