import { describe, expect, it } from "vitest";
import type { Lane } from "../belt/belt";
import { inserterEndItems, type InserterEndView } from "./inserter";

/** Belt 1 with iron plates on lane 1 and an empty lane 2; chest 1 accepts anything */
const view: InserterEndView = {
    beltLanes: () => [{ ingredient_name: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient_name: null, stack_size: 4 }] as Lane[],
    machineOutputs: () => [],
    machineInputs: () => [],
    chestGives: () => [],
    chestAccepts: () => true,
    chestIsSilo: () => false,
};

describe("the items at an inserter's ends", () => {
    it("leave out the empty lane of a belt it takes from", () => {
        const into_chest = inserterEndItems({ type: "belt", id: 1 }, { type: "chest", id: 1 }, view);
        expect([...into_chest.source_items]).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect([...into_chest.sink_items]).toEqual([{ name: "iron-plate", quality: "normal" }]);
        const onto_belt = inserterEndItems({ type: "belt", id: 1 }, { type: "belt", id: 2 }, view);
        expect([...onto_belt.sink_items]).toEqual([{ name: "iron-plate", quality: "normal" }]);
    });
});
