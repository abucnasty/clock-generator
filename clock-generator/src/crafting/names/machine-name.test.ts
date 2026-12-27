import { describe, expect, it } from "vitest";
import { itemRef } from "../../data/item-ref";
import { setGameWords, type TextWords } from "./entity-name";
import { machineNameInText, machineNameOf, theMachine, type MachineToName } from "./machine-name";

const plant = (id: number, recipe: string): MachineToName => ({ id, prototype: "electromagnetic-plant", recipe: { name: recipe, quality: "normal" } });

describe("the name a text gives a machine", () => {
    it("is its kind and its recipe, with no number, where it is the only one of its kind and recipe", () => {
        const machines = [plant(1, "accumulator"), { id: 3, prototype: "foundry", recipe: { name: "casting-iron", quality: 'normal' as const } }];
        expect(machineNameInText(machines[1], machines)).toBe("foundry that makes casting iron");
    });

    it("has its number where one copy holds two machines of the same kind and recipe", () => {
        const machines = [plant(1, "accumulator"), plant(2, "accumulator")];
        expect(machineNameInText(machines[0], machines)).toBe("electromagnetic plant (machine 1) that makes accumulator");
        expect(machineNameInText(machines[1], machines)).toBe("electromagnetic plant (machine 2) that makes accumulator");
    });

    it("has no number where the machines of one kind make different recipes", () => {
        const machines = [plant(1, "accumulator"), plant(2, "supercapacitor")];
        expect(machineNameInText(machines[0], machines)).toBe("electromagnetic plant that makes accumulator");
        expect(machineNameInText(machines[1], machines)).toBe("electromagnetic plant that makes supercapacitor");
    });

    it("has no number where machines of different kinds make one recipe", () => {
        const machines = [plant(1, "electronic-circuit"), { id: 2, prototype: "assembling-machine-3", recipe: { name: "electronic-circuit", quality: 'normal' as const } }];
        expect(machineNameInText(machines[1], machines)).toBe("assembling machine 3 that makes electronic circuit");
    });

    it("is a machine that makes its recipe without a prototype, with its number after the word where two are alike", () => {
        const machines: MachineToName[] = [{ id: 1, recipe: { name: "military-science-pack", quality: 'normal' as const } }, { id: 2, recipe: { name: "military-science-pack", quality: 'normal' as const } }, { id: 5, recipe: { name: "casting-iron", quality: 'normal' as const } }];
        expect(machineNameInText(machines[0], machines)).toBe("machine 1 that makes military science pack");
        expect(machineNameInText(machines[2], machines)).toBe("machine that makes casting iron");
    });

    it("writes the kind and the recipe in the words a text uses without the game data", () => {
        const machines = [plant(1, "accumulator"), plant(2, "accumulator")];
        const words = { kind: (id: string) => id.replace(/-/g, " "), recipe: (id: string) => id.toUpperCase() };
        const previous = setGameWords((): TextWords | undefined => undefined);
        try {
            expect(machineNameInText(machines[1], machines, words)).toBe("electromagnetic plant (machine 2) that makes ACCUMULATOR");
        } finally {
            setGameWords(previous);
        }
    });
});

describe("the name of a machine by its id", () => {
    const machines = [plant(1, "accumulator"), plant(2, "accumulator"), { id: 3, prototype: "foundry", recipe: { name: "casting-iron", quality: 'normal' as const } }];

    it("is found by the entity's id or the configuration's number", () => {
        expect(machineNameOf("machine:3", machines)).toBe("foundry that makes casting iron");
        expect(machineNameOf(2, machines)).toBe("electromagnetic plant (machine 2) that makes accumulator");
    });

    it("is undefined for an id that is no machine of the configuration", () => {
        expect(machineNameOf("machine:9", machines)).toBeUndefined();
        expect(machineNameOf("inserter:1", machines)).toBeUndefined();
    });
});

it('distinguishes machines of the same kind making different qualities of a recipe', () => {
    const normal = plant(1, "accumulator");
    const uncommon = plant(2, "accumulator");
    Object.assign(normal, { recipe: { name: "accumulator", quality: "normal" } });
    Object.assign(uncommon, { recipe: { name: "accumulator", quality: "uncommon" } });
    expect(machineNameInText(normal, [normal, uncommon])).toBe("electromagnetic plant that makes accumulator");
    expect(machineNameInText(uncommon, [normal, uncommon])).toBe("electromagnetic plant that makes uncommon accumulator");
});

it("is named by its number in a sentence where the number is all that tells it from another, and in a table cell as before", () => {
    const [first, , last] = [1, 2, 3].map(id => ({ id, recipe: itemRef(id < 3 ? "iron-plate" : "casting-iron") }));
    const name = machineNameInText(first, [first, { ...first, id: 2 }, last]);
    expect(name).toBe("machine 1 that makes iron plate");
    expect(theMachine(name, true)).toBe("machine 1, which makes iron plate");
    expect(`${theMachine(name)} has 9 ticks`).toBe("machine 1, which makes iron plate, has 9 ticks");
    expect(theMachine(machineNameInText(last, [first, last]))).toBe("the machine that makes casting iron");
    expect(theMachine("foundry (machine 2) that makes casting iron")).toBe("the foundry (machine 2) that makes casting iron");
});
