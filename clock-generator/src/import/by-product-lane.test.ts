import { describe, expect, it } from "vitest";
import { itemRef, type ItemRef } from "../data/item-ref";
import { encodeBlueprintFile } from "../blueprints/serde";
import data from "../../resources/data-filtered.json";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportInputs } from "./index";
import fixture from "./fixtures/by-product.json";

const SEED_RATE = "lane-export:11:2";
const JELLY = itemRef("jelly"), GEAR = itemRef("iron-gear-wheel");
const GEAR_RATE = "lane-export:21:2";

const THROTTLED = [...fixture.jellynut, ...fixture.jellynut_throttle];

/** The rates that the import asks of the jellynut build, with the gears beside it or not, and the belt of the seeds */
function read(beside: boolean, inputs: Partial<ImportInputs> = {}, entities: object[] = [...THROTTLED, ...beside ? [...fixture.gears, ...fixture.gears_throttle] : []]) {
    const text = encodeBlueprintFile({ blueprint: { item: "blueprint", version: 562949954076673, entities } } as never);
    const research = { profile: "", template: "no-research" as const, bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} } };
    const build = importBlueprint(text, { research, answers: {}, ...inputs }, data as unknown as FactorioData);
    if (build.kind !== "build") throw new Error(JSON.stringify(build));
    const id = build.layout.lines.find(line => line.first === 11)?.belt;
    return { asked: build.questions.filter(it => it.kind === "lane-export").map(it => it.key), seeds: build.belts.find(it => it.id === id)!, build };
}
const setpoint = (item: ItemRef) => ({ setpoint: { item } });
const SEEDS_GO = { ingredient: itemRef("jellynut-seed"), lane_end: { kind: "infinite" } };

describe("a lane of a by-product that a throttle empties", () => {
    it("asks no rate for the item that the import suggests, and gives the lane an infinite end", () => {
        const { build, seeds } = read(false);
        expect(build.questions).toEqual([]);
        expect(build.suggested_target?.target.item).toEqual(JELLY);
        expect(seeds.strategy).toBeUndefined();
        expect(seeds.lanes[1]).toMatchObject(SEEDS_GO);
        expect(seeds.lanes[1]).not.toHaveProperty("consumption_per_second");
    });

    it("follows the chosen setpoint both ways, with an answer that counts only where the rate is asked", () => {
        const answers = { [SEED_RATE]: "7.5", [GEAR_RATE]: "1" };
        // two products, and none is chosen yet
        expect(read(true).asked).toEqual([SEED_RATE, GEAR_RATE]);
        for (let round = 0; round < 2; round++) {
            expect(read(true, setpoint(JELLY)).asked).toEqual([GEAR_RATE]);
            expect(read(true, setpoint(GEAR)).asked).toEqual([SEED_RATE, GEAR_RATE]);
        }
        const by_product = read(true, { ...setpoint(JELLY), answers });
        expect(by_product.asked).toEqual([]);
        expect(by_product.seeds.strategy).toBeUndefined();
        expect(by_product.seeds.lanes[1]).toMatchObject(SEEDS_GO);
        const demand = read(true, { ...setpoint(GEAR), answers }).seeds;
        expect(demand.strategy).toBe("export");
        expect(demand.lanes[1]).toMatchObject({ ingredient: itemRef("jellynut-seed"), consumption_per_second: 7.5 });
        expect(demand.lanes[1]).not.toHaveProperty("lane_end");
    });

    it("follows the chosen product and section", () => {
        for (const cut of [{ product: JELLY }, { selection: [1] }]) {
            expect(read(true, cut).asked).toEqual([]);
            expect(read(true, cut).seeds.lanes[1]).toMatchObject(SEEDS_GO);
        }
        expect(read(true, { selection: [1, 2], ...setpoint(GEAR) }).asked).toEqual([SEED_RATE, GEAR_RATE]);
    });

    it("asks no rate of a belt that leaves a chosen section without a throttle", () => {
        const plain = [...fixture.jellynut, ...fixture.gears];
        expect(read(true, { selection: [1] }, plain).build.questions).toEqual([]);
        expect(read(true, { selection: [1], ...setpoint(GEAR) }, plain).asked).toEqual(["lane-export:8:1", SEED_RATE]);
    });

    it("asks no rate while the item of the belt's other lane is still asked", () => {
        const unfed = THROTTLED.filter(entity => entity.entity_number < 31);
        expect(read(false, {}, unfed).build.questions.map(it => it.key)).toEqual(["lane-item:11:1"]);
        expect(read(false, setpoint(GEAR), unfed).asked).toEqual([SEED_RATE]);
        expect(read(false, { answers: { "lane-item:11:1": null } }, unfed).seeds.lanes[1]).toMatchObject(SEEDS_GO);
    });
});
