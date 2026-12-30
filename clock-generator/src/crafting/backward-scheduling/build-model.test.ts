import { describe, expect, it } from "vitest";
import { itemRef } from "../../data/item-ref";
import { fraction } from "../../data-types/fraction";
import type { PlannerNode } from "../../data-types/planner-facts";
import { balance, type BuildModel, type TransfersByItem, type ModelInserter } from "./build-model";

const ORE = "iron-ore|normal", PLATE = "iron-plate|normal";

const inserter = (id: string, from: string, to: string, key: string) =>
    ({ id, items: [{ key, hand: 1, from, to }] }) as unknown as ModelInserter;
const chest = (key: string, constant_supply = false) => ({ key, kind: "container", storage: { constant_supply } }) as unknown as PlannerNode;
/** A machine that makes a plate of two ore */
const machine = (looping_ingredients: unknown[] = []) => ({
    key: "machine:1", kind: "machine",
    production: { inputs: [{ item: itemRef("iron-ore"), per_craft: 2 }] },
    yield: { results: [{ item: itemRef("iron-plate"), main: true, per_craft: { numerator: 1, denominator: 1 } }] },
    loop: { looping_ingredients },
}) as unknown as PlannerNode;

/** Ore out of an endless chest into a machine, its plates into a chest, and out of that into another one */
const lineWith = (maker: PlannerNode): Pick<BuildModel, "nodes" | "inserters"> => ({
    nodes: new Map([chest("chest:1", true), maker, chest("chest:2"), chest("chest:3", true)].map(node => [node.key, node])),
    inserters: [
        inserter("inserter:1", "chest:1", "machine:1", ORE),
        inserter("inserter:2", "machine:1", "chest:2", PLATE),
        inserter("inserter:3", "chest:2", "chest:3", PLATE),
    ],
});
const handsOf = (ore: number, made: number, taken: number): TransfersByItem => new Map([
    ["inserter:1", new Map([[ORE, fraction(ore)]])], ["inserter:2", new Map([[PLATE, fraction(made)]])], ["inserter:3", new Map([[PLATE, fraction(taken)]])],
]);

describe("balance", () => {
    it("scales what comes into a chest, and then what comes into the machine behind it", () => {
        const hands = handsOf(8, 5, 10);
        expect(balance(lineWith(machine()), hands)).toEqual([`chest:2 ${PLATE} x2`, `machine:1 ${ORE} x2.5`]);
        expect(hands).toEqual(handsOf(20, 10, 10));
    });

    it("changes nothing where all is even", () => {
        const hands = handsOf(20, 10, 10);
        expect(balance(lineWith(machine()), hands)).toEqual([]);
        expect(hands).toEqual(handsOf(20, 10, 10));
    });

    it("stops at a machine that makes its own ingredient", () => {
        const hands = handsOf(8, 5, 10);
        expect(balance(lineWith(machine([itemRef("iron-ore")])), hands)).toEqual([`chest:2 ${PLATE} x2`]);
        expect(hands).toEqual(handsOf(8, 10, 10));
    });
});
