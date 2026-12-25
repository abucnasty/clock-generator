import { describe, expect, it } from "vitest";
import { beltNameInText, chestNameInText, drillNameInText, entityNameOf, inserterNameInText, insertersInSentence, laneNameInText, lanesInSentence, setGameWords, textWords, type BuildToName, type ItemWords, type TextWords } from "./entity-name";
import { machineNameOf } from "./machine-name";

const build = (part: Partial<BuildToName>): BuildToName => ({ belts: [], inserters: [], chests: [], drills: [], ...part });

describe("the name a text gives a lane", () => {
    it("is its item, with no number, where it is the only lane of the item", () => {
        const one = build({ belts: [{ id: 1, lanes: [{ name: "iron-gear-wheel", quality: "normal" }, { name: "copper-plate", quality: "normal" }] }] });
        expect(laneNameInText(1, 1, one)).toBe("iron gear wheel lane");
        expect(laneNameInText(1, 2, one)).toBe("copper plate lane");
    });

    it("has its number where two lanes of one copy carry the same item", () => {
        const alike = build({ belts: [{ id: 1, lanes: [{ name: "tungsten-ore", quality: "normal" }, { name: "tungsten-ore", quality: "normal" }] }] });
        expect(laneNameInText(1, 2, alike)).toBe("tungsten ore lane (lane 2 of belt 1)");
    });

    it("has no number where the lanes of one belt carry different items", () => {
        const two = build({ belts: [{ id: 3, lanes: [{ name: "stone-wall", quality: "normal" }, { name: "piercing-rounds-magazine", quality: "normal" }] }] });
        expect([laneNameInText(3, 1, two), laneNameInText(3, 2, two)]).toEqual(["wall lane", "piercing rounds magazine lane"]);
    });

    it("is by its belt where it has no item, and has its number always where it is to find a row of the form", () => {
        const empty = build({ belts: [{ id: 2, lanes: [{ name: "automation-science-pack", quality: "normal" }] }] });
        expect(laneNameInText(2, 2, empty)).toBe("lane 2 of the automation science pack belt");
        expect(laneNameInText(2, 1, empty, { numbered: true })).toBe("automation science pack lane (lane 1 of belt 2)");
    });

    it("names lanes together", () => {
        const lanes = build({ belts: [{ id: 1, lanes: [{ name: "iron-gear-wheel", quality: "normal" }, { name: "copper-plate", quality: "normal" }] }, { id: 5, lanes: [{ name: "coal", quality: "normal" }, { name: "coal", quality: "normal" }] }, { id: 6, lanes: [{ name: "coal", quality: "normal" }, { name: "coal", quality: "normal" }] }] });
        expect(lanesInSentence([{ belt_id: 1, lane: 1 }], lanes)).toBe("the iron gear wheel lane");
        expect(lanesInSentence([{ belt_id: 1, lane: 1 }, { belt_id: 1, lane: 2 }], lanes)).toBe("both lanes of the iron gear wheel and copper plate belt");
        expect(lanesInSentence([{ belt_id: 5, lane: 1 }, { belt_id: 5, lane: 2 }], lanes)).toBe("both lanes of the coal belt (belt 5)");
        expect(lanesInSentence([{ belt_id: 5, lane: 1 }, { belt_id: 6, lane: 1 }], lanes)).toBe("the coal lanes (lane 1 of belt 5 and lane 1 of belt 6)");
        const apart = build({ belts: [{ id: 1, lanes: [{ name: "low-density-structure", quality: "normal" }, { name: "flying-robot-frame", quality: "normal" }] }, { id: 2, lanes: [{ name: "processing-unit", quality: "normal" }] }] });
        expect(lanesInSentence([{ belt_id: 1, lane: 1 }, { belt_id: 2, lane: 1 }], apart)).toBe("the low density structure and processing unit lanes");
    });
});

describe("the name a text gives a belt", () => {
    it("is its items, with no number, where no other belt carries the same items", () => {
        const one = build({ belts: [{ id: 1, lanes: [{ name: "iron-gear-wheel", quality: "normal" }, { name: "copper-plate", quality: "normal" }] }, { id: 2, lanes: [{ name: "automation-science-pack", quality: "normal" }] }] });
        expect(beltNameInText(1, one)).toBe("iron gear wheel and copper plate belt");
        expect(beltNameInText(2, one)).toBe("automation science pack belt");
    });

    it("has its number where two belts of one copy carry the same items", () => {
        const alike = build({ belts: [{ id: 1, lanes: [{ name: "accumulator", quality: "normal" }] }, { id: 2, lanes: [{ name: "accumulator", quality: "normal" }] }] });
        expect(beltNameInText(2, alike)).toBe("accumulator belt (belt 2)");
    });

    it("has no number where two belts carry different items, and its item once where both lanes carry it", () => {
        const two = build({ belts: [{ id: 1, lanes: [{ name: "tungsten-ore", quality: "normal" }, { name: "tungsten-ore", quality: "normal" }] }, { id: 2, lanes: [{ name: "coal", quality: "normal" }, { name: "coal", quality: "normal" }] }] });
        expect([beltNameInText(1, two), beltNameInText(2, two)]).toEqual(["tungsten ore belt", "coal belt"]);
        expect(beltNameInText(1, two, { numbered: true })).toBe("tungsten ore belt (belt 1)");
    });
});

describe("the name a text gives an inserter", () => {
    const inserters = build({ inserters: [
        { id: 1, from: "belt", to: "machine", items: [{ name: "iron-gear-wheel", quality: "normal" }, { name: "copper-plate", quality: "normal" }] },
        { id: 2, from: "machine", to: "belt", items: [{ name: "automation-science-pack", quality: "normal" }] },
        { id: 3, from: "machine", to: "chest", items: [{ name: "grenade", quality: "normal" }] },
        { id: 4, from: "chest", to: "machine", items: [{ name: "coal", quality: "normal" }] },
        { id: 6, from: "machine", to: "machine", items: [{ name: "battery", quality: "normal" }] },
        { id: 8, from: "machine", to: "machine", items: [{ name: "battery", quality: "normal" }] },
        { id: 9, from: "belt", to: "machine", items: [{ name: "coal", quality: "normal" }] },
    ] });

    it("is what it takes or drops, with no number, where it is the only one", () => {
        expect(inserterNameInText(1, inserters)).toBe("inserter that takes iron gear wheel and copper plate");
        expect(inserterNameInText(2, inserters)).toBe("inserter that drops automation science pack");
        expect(inserterNameInText(3, inserters)).toBe("inserter that drops grenade into a chest");
    });

    it("has its number where two of one copy do the same", () => {
        expect(inserterNameInText(6, inserters)).toBe("inserter (inserter 6) that moves battery");
        expect(insertersInSentence([6, 8], inserters)).toEqual({ text: "the inserters (6 and 8) that move battery", plural: true });
    });

    it("has no number where two take the same item from different places", () => {
        expect([inserterNameInText(4, inserters), inserterNameInText(9, inserters)]).toEqual(["inserter that takes coal out of a chest", "inserter that takes coal"]);
    });

    it("has no number where two take from the same place different items", () => {
        expect([inserterNameInText(1, inserters), inserterNameInText(9, inserters)]).toEqual(["inserter that takes iron gear wheel and copper plate", "inserter that takes coal"]);
    });

    it("has its number always where it is to find a row of the form, and is its number where its items are not known", () => {
        expect(inserterNameInText(9, inserters, { numbered: true })).toBe("inserter (inserter 9) that takes coal");
        expect(inserterNameInText(12, inserters)).toBe("inserter 12");
    });
});

describe("the name a text gives a chest and a drill", () => {
    const chests = build({
        chests: [{ id: 1, kind: "buffer-chest", holds: [{ name: "iron-plate", quality: "normal" }] }, { id: 2, kind: "car", holds: [] }, { id: 3, kind: "car", holds: [] },
            { id: 4, kind: "infinity-chest", holds: [] }],
        drills: [{ id: 1, mines: { name: "stone", quality: "normal" } }, { id: 2, mines: { name: "iron-ore", quality: "normal" } }, { id: 3, mines: { name: "iron-ore", quality: "normal" } }],
    });

    it("is a chest's kind and what it holds, a car's kind, with the number where two read the same", () => {
        expect(chestNameInText(1, chests)).toBe("buffer chest that holds iron plate");
        expect(chestNameInText(4, chests)).toBe("infinity chest");
        expect(chestNameInText(2, chests)).toBe("car (car 2)");
        expect(chestNameInText(1, chests, { numbered: true })).toBe("buffer chest (chest 1) that holds iron plate");
    });

    it("is what a drill mines, with the number where two mine the same", () => {
        expect(drillNameInText(1, chests)).toBe("drill that mines stone");
        expect(drillNameInText(3, chests)).toBe("drill (drill 3) that mines iron ore");
    });

    it("is found by the entity's id, in the words a text uses", () => {
        expect(entityNameOf("chest:1", chests, { words: { item: id => (typeof id === "string" ? id : id.name).replace(/-/g, " ") } })).toBe("buffer chest that holds iron plate");
        expect(entityNameOf("machine:1", chests)).toBeUndefined();
    });
});

/** Runs `test` as the light entry does, with no game data to read the names from; the source is put back after it */
function withoutGameData(test: () => void): void {
    const previous = setGameWords((): TextWords | undefined => undefined);
    try {
        test();
    } finally {
        setGameWords(previous);
    }
}

describe("the words of a text", () => {
    const one = build({ belts: [{ id: 1, lanes: [{ name: "iron-gear-wheel", quality: "normal" }, { name: "copper-plate", quality: "normal" }] }], inserters: [{ id: 1, from: "belt", to: "machine", items: [{ name: "iron-gear-wheel", quality: "normal" }, { name: "copper-plate", quality: "normal" }] }] });
    const machines = [{ id: 1, prototype: "biochamber", recipe: { name: "rocket-fuel-from-jelly", quality: 'normal' as const } }];

    it("are the game's names in a sentence where the game data is loaded, without the caller asking for them", () => {
        expect(textWords().item("iron-gear-wheel")).toBe("iron gear wheel");
        expect(textWords().item("assembling-machine-3")).toBe("assembling machine 3");
        expect(textWords().item("power-armor-mk2")).toBe("power armor MK2");
        expect(textWords().recipe("rocket-fuel-from-jelly")).toBe("rocket fuel from jelly");
        expect(laneNameInText(1, 1, one)).toBe("iron gear wheel lane");
        expect(inserterNameInText(1, one)).toBe("inserter that takes iron gear wheel and copper plate");
        expect(machineNameOf(1, machines)).toBe("biochamber that makes rocket fuel from jelly");
    });

    it("are the game's names where the game data is loaded, whatever words the caller passes", () => {
        expect(laneNameInText(1, 1, one, { words: { item: id => (typeof id === "string" ? id : id.name).toUpperCase() } })).toBe("iron gear wheel lane");
        expect(machineNameOf(1, machines, { kind: id => id.toUpperCase(), recipe: id => id.toUpperCase() })).toBe("biochamber that makes rocket fuel from jelly");
    });

    it("are the words the caller passes without the game data", () => {
        withoutGameData(() => {
            const labels: ItemWords = { item: value => {
                const id = typeof value === "string" ? value : value.name;
                return ({ "iron-gear-wheel": "iron gear wheel", "copper-plate": "copper plate" })[id] ?? id;
            } };
            expect(laneNameInText(1, 2, one, { words: labels })).toBe("copper plate lane");
            expect(inserterNameInText(1, one, { words: labels })).toBe("inserter that takes iron gear wheel and copper plate");
            expect(machineNameOf(1, machines, { kind: () => "biochamber", recipe: () => "rocket fuel from jelly" })).toBe("biochamber that makes rocket fuel from jelly");
        });
    });

    it("are the ids without the game data where the caller passes none", () => {
        withoutGameData(() => {
            expect(textWords().item("iron-gear-wheel")).toBe("iron-gear-wheel");
            expect(textWords().recipe("rocket-fuel-from-jelly")).toBe("rocket-fuel-from-jelly");
            expect(laneNameInText(1, 1, one)).toBe("iron-gear-wheel lane");
            expect(machineNameOf(1, machines)).toBe("biochamber that makes rocket-fuel-from-jelly");
        });
    });

    it("decide whether two read the same by their ids, not by their words", () => {
        // two items the words write alike stay apart: no number is added for them
        const two = build({ belts: [{ id: 1, lanes: [{ name: "iron-plate", quality: "normal" }] }, { id: 2, lanes: [{ name: "copper-plate", quality: "normal" }] }],
            inserters: [{ id: 1, from: "belt", to: "machine", items: [{ name: "iron-plate", quality: "normal" }] }, { id: 2, from: "belt", to: "machine", items: [{ name: "copper-plate", quality: "normal" }] }] });
        withoutGameData(() => {
            const plate = { item: () => "plate" };
            expect([beltNameInText(1, two, { words: plate }), beltNameInText(2, two, { words: plate })]).toEqual(["plate belt", "plate belt"]);
            expect(insertersInSentence([1, 2], two, { words: plate }).text).toBe("the inserter that takes plate and the inserter that takes plate");
        });
    });
});
