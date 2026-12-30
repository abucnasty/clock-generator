import { describe, expect, it } from "vitest";
import { plantIntoCars, stack } from "../../tests/crafting/container-output.fixture";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import { configForSimulator } from "../crafting/plan/core-config";
import { itemRef } from "../data/item-ref";
import { ConfigSchema, type Config } from "./schema";
import { aContainerMayFill } from "./used-up";

const issuesOf = (config: unknown) => ConfigSchema.safeParse(config).error?.issues.map(({ path, message }) => ({ path: path.join("."), message })) ?? [];
const withInserter = (config: Config, inserter: object) => ({ ...config, inserters: [...config.inserters, inserter] });

describe("a rocket silo whose cargo is taken out continuously", () => {
    it("does not fill with what a drill puts into it, as one that keeps its cargo does", () => {
        const drills = { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: itemRef("iron-ore"), speed_bonus: 0, productivity: 0, target: { type: "chest", id: 3 } }] };
        const mayFill = (silo: object) => aContainerMayFill(ConfigSchema.parse({ ...plantIntoCars(10, silo), drills }));
        expect(mayFill({})).toBe(true);
        expect(mayFill({ remove_cargo: true })).toBe(false);
    });

    it("stays a rocket silo in the configuration and in its name", () => {
        const config = plantIntoCars(10);
        expect(config.chests?.[2]).toEqual({ type: "rocket-silo", id: 3, remove_cargo: true });
        const silo = createEntityRegistryFromConfig(config).getAll().find(entity => entity.entity_id.id === "chest:3");
        expect(silo).toMatchObject({ chest_type: "rocket-silo" });
    });

    it("reaches the simulator without the setting, on or off", () => {
        for (const remove_cargo of [true, false]) {
            for (const chest of configForSimulator(plantIntoCars(10, { remove_cargo })).chests!) {
                expect(chest).not.toHaveProperty("remove_cargo");
                expect(chest).not.toHaveProperty("stands_for");
            }
        }
    });

    it("cannot have an inserter that takes from it", () => {
        const [issue] = issuesOf(withInserter(plantIntoCars(10), stack({ type: "chest", id: 3 }, { type: "chest", id: 1 }, ["quantum-processor"])));
        expect(issue).toEqual({ path: "chests.2.remove_cargo", message: "An inserter takes items out of rocket silo 3, so nothing else can take its cargo out. "
            + "Turn off continuous cargo removal for this rocket silo." });
    });

    it("cannot have an inserter that brings cargo from a belt", () => {
        const issues = issuesOf(withInserter(plantIntoCars(10), stack({ type: "belt", id: 1 }, { type: "chest", id: 3 }, ["carbon-fiber"])));
        expect(issues.find(({ path }) => path === "chests.2.remove_cargo")?.message).toBe("An inserter puts items from a belt into rocket silo 3. "
            + "Its cargo cannot be taken out continuously yet. Turn off continuous cargo removal for this rocket silo.");
    });

    it("must start empty, as one that keeps its cargo", () => {
        const config = plantIntoCars(10, { remove_cargo: true, contents: [{ item: itemRef("rocket-fuel"), count: 1 }] });
        expect(() => createEntityRegistryFromConfig(config)).toThrow("Rocket silo 3 has contents at the start, which is not supported yet: the silo must start empty.");
    });

    it("refuses the ingredients of rocket parts, which are no cargo", () => {
        const config = plantIntoCars(10);
        const fed = ConfigSchema.parse({ ...withInserter(config, stack({ type: "chest", id: 7 }, { type: "chest", id: 3 }, ["low-density-structure"])),
            chests: [...config.chests!, { type: "infinity-chest", id: 7, item_filter: [{ item_name: itemRef("low-density-structure"), request_count: 100 }] }] });
        expect(() => createEntityRegistryFromConfig(fed)).toThrow("Rocket silo 3 uses low-density-structure for rocket parts, which is not modelled yet.");
    });
});
