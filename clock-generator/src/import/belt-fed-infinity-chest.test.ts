/**
 * A pasted infinity chest with no filters that a belt pickup fills and a taker empties into a machine. The mock is the
 * blueprint's JSON, encoded to a blueprint string as the game writes one: two units that differ, so that the import keeps
 * them as two parts.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { beltPickupSinkRefusal } from "../config/inserter-scope";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

/** A unit at row y: a belt of two pieces running south, an inserter into an infinity chest, an inserter into a machine */
const unit = (first: number, y: number, recipe: string, infinity_settings: object = {}) => [
    { entity_number: first, name: "turbo-transport-belt", position: { x: 20.5, y: y + 0.5 }, direction: 8 },
    { entity_number: first + 1, name: "turbo-transport-belt", position: { x: 20.5, y: y + 1.5 }, direction: 8 },
    { entity_number: first + 2, name: "stack-inserter", position: { x: 21.5, y: y + 0.5 }, direction: 12 },
    { entity_number: first + 3, name: "infinity-chest", position: { x: 22.5, y: y + 0.5 }, infinity_settings },
    { entity_number: first + 4, name: "stack-inserter", position: { x: 23.5, y: y + 0.5 }, direction: 12 },
    { entity_number: first + 5, name: "assembling-machine-3", position: { x: 25.5, y: y + 0.5 }, recipe },
];
const LANES = { "lane-item:1:1": "iron-plate", "lane-item:1:2": "iron-plate", "lane-item:11:1": "copper-plate", "lane-item:11:2": "copper-plate" };

const run = (second: object = {}): ImportBuild => {
    const entities = [...unit(1, 5, "iron-gear-wheel"), ...unit(11, 15, "copper-cable", second)];
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities } as unknown as FactorioBlueprint });
    const answers: Record<string, string> = { ...LANES };
    for (let round = 0; round < 20; round++) {
        const build = importBlueprint(text, { research: RESEARCH, answers }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        const open = build.questions.filter(q => !(q.key in answers));
        if (open.length === 0) return build;
        for (const q of open) answers[q.key] = q.kind === "lane-export" ? "10" : q.kind === "lane-sharing" ? "per_copy" : q.candidates[0];
    }
    throw new Error("questions did not settle");
};
const chestOf = (build: ImportBuild, n: number) => {
    const row = build.entities.find(e => e.entity_number === n)?.row;
    return row?.list === "chests" ? build.chests.find(c => c.id === row.id) : undefined;
};

describe("a pasted infinity chest that a belt pickup fills", () => {
    const build = run();

    it("keeps each chest an infinity chest with an empty item filter", () => {
        expect(chestOf(build, 4)).toMatchObject({ type: "infinity-chest", item_filter: [], remove_unfiltered_items: false });
        expect(chestOf(build, 14)).toMatchObject({ type: "infinity-chest", item_filter: [], remove_unfiltered_items: false });
    });

    it("puts each chest into its unit, and the two units into two parts", () => {
        expect(build.units.map(u => [u.machines, u.chests])).toEqual([[[6], [4]], [[16], [14]]]);
        expect(build.parts).toEqual([{ key: 6, units: [6] }, { key: 16, units: [16] }]);
    });

    it("keeps a filter row of zero stock, and the build is refused for the chest's filters", () => {
        const zero = run({ filters: [{ index: 1, name: "copper-cable", count: 0, mode: "at-least" }] });
        expect(chestOf(zero, 14)).toMatchObject({ type: "infinity-chest", item_filter: [{ item_name: "copper-cable", request_count: 0 }] });
        expect(beltPickupSinkRefusal(zero)?.message).toMatch(/drops into Chest \d+, an infinity chest with filters\. .* Clear the filters of Chest \d+\.$/);
    });
});

describe("a selected pickup into a chest of the belt's far lane item", () => {
    /** Unit 1 takes iron plate off the far lane of a belt of copper and iron into a steel chest, which feeds a gear machine */
    const text = () => {
        const first = unit(1, 5, "iron-gear-wheel").map(e => e.entity_number === 3 ? { ...e, use_filters: true, filters: [{ index: 1, name: "iron-plate" }] }
            : e.entity_number === 4 ? { entity_number: 4, name: "steel-chest", position: e.position } : e);
        // an inserter takes copper plate off the belt into a chest on its west side, so that the belt's lanes are asked
        const copper = [{ entity_number: 30, name: "stack-inserter", position: { x: 19.5, y: 6.5 }, direction: 4, use_filters: true, filters: [{ index: 1, name: "copper-plate" }] },
            { entity_number: 31, name: "steel-chest", position: { x: 18.5, y: 6.5 } }];
        const entities = [...first, ...copper, ...unit(11, 15, "copper-cable")];
        return encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities } as unknown as FactorioBlueprint });
    };
    const answers = { "lane-item:1:1": "copper-plate", "lane-item:1:2": "iron-plate", "lane-item:11:1": "copper-plate", "lane-item:11:2": "copper-plate", "lane-supply:1:2": "12" };

    it("asks the supply of the far lane and writes it on that lane", () => {
        const build = importBlueprint(text(), { research: RESEARCH, answers, selection: [6] }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        expect(build.selection?.lanes.filter(l => l.role === "takes").map(l => [l.line, l.lane, l.item])).toEqual([[1, 2, "iron-plate"]]);
        const line = build.layout.lines.find(l => l.first === 1)!;
        const belt = build.belts.find(b => b.id === line.belt)!;
        expect(belt.lanes[line.lane_lines?.indexOf(2) ?? -1]).toMatchObject({ ingredient: "iron-plate", supply_rate: 12 });
    });
});

describe("a pasted stone furnace with no recipe fed through a belt-fed infinity chest", () => {
    /** A belt of iron ore, an inserter into an infinity chest with no filters, and an inserter into a stone furnace with no recipe */
    const entities = [
        ...unit(1, 5, "").filter(e => e.entity_number !== 6),
        { entity_number: 6, name: "stone-furnace", position: { x: 25, y: 6 } },
    ];

    it("imports the furnace with the recipe of the belt's item, with only the belt's lanes answered", () => {
        const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities } as unknown as FactorioBlueprint });
        const build = importBlueprint(text, { research: RESEARCH, answers: { "lane-item:1:1": "iron-ore", "lane-item:1:2": "iron-ore" } }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        expect(build.questions).toEqual([]);
        const row = build.entities.find(e => e.entity_number === 6)?.row;
        expect(row?.list).toBe("machines");
        expect(build.machines.find(m => m.id === row?.id)?.recipe).toBe("iron-plate");
    });
});

describe("a belt-fed infinity chest whose belt a wired circuit-recipe machine feeds through a splitter", () => {
    /**
     * Belt 2 and 1 run south; inserter 3 takes from belt 1 into infinity chest 4, and inserter 5 takes from the chest into
     * stone furnace 6, which has no recipe. Inserter 22 drops from assembling machine 23, whose recipe constant combinator 50
     * sets by wire, onto lane 1 of belt 21, which runs through splitter 20 onto belt 1.
     */
    const base = (whitelist = false) => [
        { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 8 },
        { entity_number: 2, name: "turbo-transport-belt", position: { x: 0.5, y: 1.5 }, direction: 8 },
        { entity_number: 3, name: "stack-inserter", position: { x: 1.5, y: 0.5 }, direction: 12, ...(whitelist ? { use_filters: true, filters: [{ index: 1, name: "iron-ore" }] } : {}) },
        { entity_number: 4, name: "infinity-chest", position: { x: 2.5, y: 0.5 }, infinity_settings: { filters: [], remove_unfiltered_items: false } },
        { entity_number: 5, name: "stack-inserter", position: { x: 3.5, y: 0.5 }, direction: 12 },
        { entity_number: 6, name: "stone-furnace", position: { x: 5, y: 1 } },
        { entity_number: 20, name: "turbo-splitter", position: { x: 1, y: -0.5 }, direction: 8 },
        { entity_number: 21, name: "turbo-transport-belt", position: { x: 0.5, y: -1.5 }, direction: 8 },
        { entity_number: 22, name: "stack-inserter", position: { x: -0.5, y: -1.5 }, direction: 12 },
        { entity_number: 23, name: "assembling-machine-3", position: { x: -2.5, y: -1.5 }, control_behavior: { set_recipe: true } },
        { entity_number: 50, name: "constant-combinator", position: { x: -4.5, y: -1.5 } },
    ];
    const ironStock = { filters: [{ index: 1, name: "iron-ore", count: 1, mode: "at-least" }], remove_unfiltered_items: false };
    /** Inserter 41 drops iron ore from infinity chest 42 onto lane 1 of belt 1, the lane the wired drop reaches */
    const sameLane = [
        { entity_number: 41, name: "stack-inserter", position: { x: -0.5, y: 0.5 }, direction: 12 },
        { entity_number: 42, name: "infinity-chest", position: { x: -1.5, y: 0.5 }, infinity_settings: ironStock },
    ];
    /** Inserter 41 drops iron ore from infinity chest 42 onto lane 2 of belt 2, the other lane */
    const otherLane = [
        { entity_number: 41, name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 4 },
        { entity_number: 42, name: "infinity-chest", position: { x: 2.5, y: 1.5 }, infinity_settings: ironStock },
    ];
    /** Electric mining drill 31 puts its ore into steel chest 32; inserter 33 drops from it onto lane 2 of belt 2 */
    const drill = [
        { entity_number: 31, name: "electric-mining-drill", position: { x: 2.5, y: 3.5 } },
        { entity_number: 32, name: "steel-chest", position: { x: 2.5, y: 1.5 } },
        { entity_number: 33, name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 4 },
    ];
    const paste = (entities: object[], answers: Record<string, string> = {}): ImportBuild => {
        const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities, wires: [[23, 1, 50, 1]] } as unknown as FactorioBlueprint });
        const build = importBlueprint(text, { research: RESEARCH, answers }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        return build;
    };
    const keys = (build: ImportBuild) => build.questions.map(q => q.key);
    const recipeOf = (build: ImportBuild) => {
        const row = build.entities.find(e => e.entity_number === 6)?.row;
        return row?.list === "machines" ? build.machines.find(m => m.id === row.id)?.recipe : undefined;
    };
    const LANE_1 = { "lane-item:1:1": "iron-ore" };

    describe("where inserter 3 whitelists iron ore, the one item its taker can take", () => {
        it("asks lane 1, which the wired drop reaches, and writes no belt for it", () => {
            const build = paste(base(true));
            expect(keys(build)).toContain("lane-item:1:1");
            expect(build.belts).toEqual([]);
        });

        it("holds the belt back with no item on lane 1 while it is asked", () => {
            const held = paste(base(true)).layout.held_back.belts;
            expect(held.map(b => b.lanes.map(l => l.ingredient))).toEqual([["", "iron-ore"]]);
        });

        it("uses the answer for lane 1: the furnace takes the iron plate recipe", () => {
            const build = paste(base(true), LANE_1);
            expect(keys(build)).not.toContain("lane-item:1:1");
            expect(recipeOf(build)).toBe("iron-plate");
        });
    });

    describe("where inserter 41 drops known iron ore onto the same lane", () => {
        it("asks lane 1, with the known drop's item as its candidate, and writes no belt for it", () => {
            const build = paste([...base(), ...sameLane]);
            expect(build.questions.find(q => q.key === "lane-item:1:1")?.candidates).toEqual(["iron-ore"]);
            expect(build.belts).toEqual([]);
        });

        it("uses the answer for lane 1: the furnace takes the iron plate recipe", () => {
            const build = paste([...base(), ...sameLane], LANE_1);
            expect(keys(build)).not.toContain("lane-item:1:1");
            expect(recipeOf(build)).toBe("iron-plate");
        });

        it("asks lane 1 also where inserter 3 whitelists iron ore", () => {
            const build = paste([...base(true), ...sameLane]);
            expect(keys(build)).toContain("lane-item:1:1");
            expect(build.belts).toEqual([]);
        });

        describe("and the line also waits for drill 31", () => {
            it("asks only the drill's ore first, and writes no belt", () => {
                const build = paste([...base(), ...sameLane, ...drill]);
                expect(keys(build)).toEqual(["drill-ore:31"]);
                expect(build.belts).toEqual([]);
            });

            it("asks lane 1 once the drill's ore is answered", () => {
                const build = paste([...base(), ...sameLane, ...drill], { "drill-ore:31": "iron-ore" });
                expect(keys(build)).toContain("lane-item:1:1");
                expect(build.belts).toEqual([]);
            });

            it("uses both answers: the furnace takes the iron plate recipe", () => {
                const build = paste([...base(), ...sameLane, ...drill], { "drill-ore:31": "iron-ore", ...LANE_1 });
                expect(keys(build)).toEqual([]);
                expect(recipeOf(build)).toBe("iron-plate");
            });
        });
    });

    describe("where inserter 41 drops known iron ore onto the other lane (control)", () => {
        it("asks lane 1 only", () => {
            const build = paste([...base(), ...otherLane]);
            expect(keys(build).filter(k => k.startsWith("lane-item:"))).toEqual(["lane-item:1:1"]);
        });

        it("uses the answer for lane 1: the furnace takes the iron plate recipe", () => {
            const build = paste([...base(), ...otherLane], LANE_1);
            expect(keys(build)).toEqual([]);
            expect(recipeOf(build)).toBe("iron-plate");
        });
    });
});
