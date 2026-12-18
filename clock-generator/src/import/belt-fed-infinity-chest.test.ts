/**
 * A pasted infinity chest with no filters that a belt pickup fills and a taker empties into a machine. The mock is the
 * blueprint's JSON, encoded to a blueprint string as the game writes one: two units that differ, so that the import keeps
 * them as two parts.
 */
import { itemRef as fixtureItem } from "../data/item-ref";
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
const LANES: NonNullable<ImportInputs['answers']> = { "lane-item:1:1": { name: "iron-plate", quality: "normal" }, "lane-item:1:2": { name: "iron-plate", quality: "normal" }, "lane-item:11:1": { name: "copper-plate", quality: "normal" }, "lane-item:11:2": { name: "copper-plate", quality: "normal" } };

const run = (second: object = {}): ImportBuild => {
    const entities = [...unit(1, 5, "iron-gear-wheel"), ...unit(11, 15, "copper-cable", second)];
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities } as unknown as FactorioBlueprint });
    const answers: Record<string, ImportInputs['answers'][string]> = { ...LANES };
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
        expect(chestOf(zero, 14)).toMatchObject({ type: "infinity-chest", item_filter: [{ item_name: { name: "copper-cable", quality: "normal" }, request_count: 0 }] });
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
    const answers: NonNullable<ImportInputs['answers']> = { "lane-item:1:1": { name: "copper-plate", quality: "normal" }, "lane-item:1:2": { name: "iron-plate", quality: "normal" }, "lane-item:11:1": { name: "copper-plate", quality: "normal" }, "lane-item:11:2": { name: "copper-plate", quality: "normal" }, "lane-supply:1:2": "12" };

    it("asks the supply of the far lane and writes it on that lane", () => {
        const build = importBlueprint(text(), { research: RESEARCH, answers, selection: [6] }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        expect(build.selection?.lanes.filter(l => l.role === "takes").map(l => [l.line, l.lane, l.item])).toEqual([[1, 2, fixtureItem("iron-plate")]]);
        const line = build.layout.lines.find(l => l.first === 1)!;
        const belt = build.belts.find(b => b.id === line.belt)!;
        expect(belt.lanes[line.lane_lines?.indexOf(2) ?? -1]).toMatchObject({ ingredient: { name: "iron-plate", quality: "normal" }, supply_rate: 12 });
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
        const build = importBlueprint(text, { research: RESEARCH, answers: { "lane-item:1:1": { name: "iron-ore", quality: "normal" }, "lane-item:1:2": { name: "iron-ore", quality: "normal" } } }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        expect(build.questions).toEqual([]);
        const row = build.entities.find(e => e.entity_number === 6)?.row;
        expect(row?.list).toBe("machines");
        expect(build.machines.find(m => m.id === row?.id)?.recipe?.name).toBe("iron-plate");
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
    const iron_stock = { filters: [{ index: 1, name: "iron-ore", count: 1, mode: "at-least" }], remove_unfiltered_items: false };
    /** Inserter 41 drops iron ore from infinity chest 42 onto lane 1 of belt 1, the lane the wired drop reaches */
    const same_lane = [
        { entity_number: 41, name: "stack-inserter", position: { x: -0.5, y: 0.5 }, direction: 12 },
        { entity_number: 42, name: "infinity-chest", position: { x: -1.5, y: 0.5 }, infinity_settings: iron_stock },
        // Close the inlet of belt 21 so only the shared lane can feed the chest.
        { entity_number: 43, name: "steel-chest", position: { x: 0.5, y: -2.5 } },
    ];
    /** Inserter 41 drops iron ore from infinity chest 42 onto lane 2 of belt 2, the other lane */
    const other_lane = [
        { entity_number: 41, name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 4 },
        { entity_number: 42, name: "infinity-chest", position: { x: 2.5, y: 1.5 }, infinity_settings: iron_stock },
    ];
    /** Electric mining drill 31 puts its ore into steel chest 32; inserter 33 drops from it onto lane 2 of belt 2 */
    const drill = [
        { entity_number: 31, name: "electric-mining-drill", position: { x: 2.5, y: 3.5 } },
        { entity_number: 32, name: "steel-chest", position: { x: 2.5, y: 1.5 } },
        { entity_number: 33, name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 4 },
    ];
    const paste = (entities: object[], answers: ImportInputs['answers'] = {}, { selection, wires = [[23, 1, 50, 1]] }: { selection?: number[]; wires?: number[][] } = {}): ImportBuild => {
        const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities, wires } as unknown as FactorioBlueprint });
        const build = importBlueprint(text, { research: RESEARCH, answers, ...(selection !== undefined && { selection }) }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        return build;
    };
    const keys = (build: ImportBuild) => build.questions.map(q => q.key);
    const recipeOf = (build: ImportBuild) => {
        const row = build.entities.find(e => e.entity_number === 6)?.row;
        return row?.list === "machines" ? build.machines.find(m => m.id === row.id)?.recipe?.name : undefined;
    };
    const LANE_1: NonNullable<ImportInputs['answers']> = { "lane-item:1:1": { name: "iron-ore", quality: "normal" } };

    describe("where inserter 3 whitelists iron ore, the one item its taker can take", () => {
        it("asks lane 1, which the wired drop reaches, and writes no belt for it", () => {
            const build = paste(base(true));
            expect(keys(build)).toContain("lane-item:1:1");
            expect(build.belts).toEqual([]);
        });

        it("holds the belt back with no item on lane 1 while it is asked, nor on lane 2, whose item its answer decides", () => {
            const held = paste(base(true)).layout.held_back.belts;
            expect(held.map(b => b.lanes.map(l => l.ingredient))).toEqual([[null, null]]);
        });

        it("uses the answer for lane 1: the furnace takes the iron plate recipe", () => {
            const build = paste(base(true), LANE_1);
            expect(keys(build)).not.toContain("lane-item:1:1");
            expect(recipeOf(build)).toBe("iron-plate");
        });
    });

    describe("where inserter 41 drops known iron ore onto the same lane", () => {
        it("asks lane 1, with the known drop's item as its candidate, and writes no belt for it", () => {
            const build = paste([...base(), ...same_lane]);
            expect(build.questions.find(q => q.key === "lane-item:1:1")?.candidates).toEqual([fixtureItem("iron-ore")]);
            expect(build.belts).toEqual([]);
        });

        it("uses the answer for lane 1: the furnace takes the iron plate recipe", () => {
            const build = paste([...base(), ...same_lane], LANE_1);
            expect(keys(build)).not.toContain("lane-item:1:1");
            expect(recipeOf(build)).toBe("iron-plate");
        });

        it("asks lane 1 also where inserter 3 whitelists iron ore", () => {
            const build = paste([...base(true), ...same_lane]);
            expect(keys(build)).toContain("lane-item:1:1");
            expect(build.belts).toEqual([]);
        });

        describe("and the line also waits for drill 31", () => {
            it("asks only the drill's ore first, and writes no belt", () => {
                const build = paste([...base(), ...same_lane, ...drill]);
                expect(keys(build)).toEqual(["drill-ore:31"]);
                expect(build.belts).toEqual([]);
            });

            it("asks lane 1 once the drill's ore is answered", () => {
                const build = paste([...base(), ...same_lane, ...drill], { "drill-ore:31": { name: "iron-ore", quality: "normal" } });
                expect(keys(build)).toContain("lane-item:1:1");
                expect(build.belts).toEqual([]);
            });

            it("uses both answers: the furnace takes the iron plate recipe", () => {
                const build = paste([...base(), ...same_lane, ...drill], { "drill-ore:31": { name: "iron-ore", quality: "normal" }, ...LANE_1 });
                expect(keys(build)).toEqual([]);
                expect(recipeOf(build)).toBe("iron-plate");
            });
        });
    });

    describe("where inserter 41 drops known iron ore onto the other lane (control)", () => {
        it("asks lane 1 only", () => {
            const build = paste([...base(), ...other_lane]);
            expect(keys(build).filter(k => k.startsWith("lane-item:"))).toEqual(["lane-item:1:1"]);
        });

        it("uses the answer for lane 1: the furnace takes the iron plate recipe", () => {
            const build = paste([...base(), ...other_lane], LANE_1);
            expect(keys(build)).toEqual([]);
            expect(recipeOf(build)).toBe("iron-plate");
        });
    });

    /** The belts, the inserters and the chest of the unit, with no wired drop: inserter 3 takes from belt 1 into chest 4 */
    const plain = () => base().filter(e => e.entity_number < 20);

    describe("where wired assembling machine 43 also drops directly onto lane 1", () => {
        /** Long-handed inserter 41 drops from assembling machine 43, whose recipe constant combinator 50 also sets, onto lane 1 of belt 1 */
        const local = [
            { entity_number: 43, name: "assembling-machine-3", position: { x: -4.5, y: 1.5 }, control_behavior: { set_recipe: true } },
            { entity_number: 41, name: "long-handed-inserter", position: { x: -1.5, y: 0.5 }, direction: 12 },
        ];
        const wires = [[23, 1, 50, 1], [43, 1, 50, 1]];

        it("asks lane 1, which the wired drop through the splitter reaches, and writes no belt for it", () => {
            const build = paste([...base(), ...local], { "lane-item:1:2": { name: "iron-ore", quality: "normal" } }, { wires });
            expect(keys(build)).toContain("lane-item:1:1");
            expect(build.belts).toEqual([]);
        });

        it("uses the answer for lane 1: the furnace takes the iron plate recipe", () => {
            const build = paste([...base(), ...local], { "lane-item:1:2": { name: "iron-ore", quality: "normal" }, ...LANE_1 }, { wires });
            expect(keys(build)).toEqual([]);
            expect(recipeOf(build)).toBe("iron-plate");
        });

        it("asks only the drill's ore first where the line also waits for drill 31", () => {
            const build = paste([...base(), ...local, ...drill], {}, { wires });
            expect(keys(build)).toEqual(["drill-ore:31"]);
            expect(build.belts).toEqual([]);
        });

        it("asks lane 1 once the drill's ore is answered, and then uses its answer", () => {
            expect(keys(paste([...base(), ...local, ...drill], { "drill-ore:31": { name: "iron-ore", quality: "normal" } }, { wires }))).toContain("lane-item:1:1");
            const build = paste([...base(), ...local, ...drill], { "drill-ore:31": { name: "iron-ore", quality: "normal" }, ...LANE_1 }, { wires });
            expect(keys(build)).toEqual([]);
            expect(recipeOf(build)).toBe("iron-plate");
        });

        it("asks lane 1 where only the wired drop on its own line reaches it", () => {
            const build = paste([...plain(), { entity_number: 50, name: "constant-combinator", position: { x: -4.5, y: -1.5 } }, ...local], { "lane-item:1:2": { name: "iron-ore", quality: "normal" } }, { wires: [[43, 1, 50, 1]] });
            expect(keys(build)).toContain("lane-item:1:1");
        });
    });
});

describe("a belt-fed infinity chest whose belt an inserter that can move nothing drops onto", () => {
    const base = [
        { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 8 },
        { entity_number: 2, name: "turbo-transport-belt", position: { x: 0.5, y: 1.5 }, direction: 8 },
        { entity_number: 3, name: "stack-inserter", position: { x: 1.5, y: 0.5 }, direction: 12 },
        { entity_number: 4, name: "infinity-chest", position: { x: 2.5, y: 0.5 }, infinity_settings: { filters: [], remove_unfiltered_items: false } },
        { entity_number: 5, name: "stack-inserter", position: { x: 3.5, y: 0.5 }, direction: 12 },
        { entity_number: 6, name: "stone-furnace", position: { x: 5, y: 1 } },
    ];
    const stock = (name: string) => ({ filters: [{ index: 1, name, count: 1, mode: "at-least" }], remove_unfiltered_items: false });
    /** Inserter 41 drops iron ore from infinity chest 42 onto belt 40, which runs onto belt 1 */
    const iron = [
        { entity_number: 40, name: "turbo-transport-belt", position: { x: 0.5, y: -0.5 }, direction: 8 },
        { entity_number: 41, name: "stack-inserter", position: { x: -0.5, y: -0.5 }, direction: 12 },
        { entity_number: 42, name: "infinity-chest", position: { x: -1.5, y: -0.5 }, infinity_settings: stock("iron-ore") },
        { entity_number: 44, name: "steel-chest", position: { x: 0.5, y: -1.5 } },
    ];
    /** Inserter 45 drops onto belt 1, the same lane, from infinity chest 46 */
    const second = (filters: object, settings: object) => [
        { entity_number: 45, name: "stack-inserter", position: { x: -0.5, y: 0.5 }, direction: 12, ...filters },
        { entity_number: 46, name: "infinity-chest", position: { x: -1.5, y: 0.5 }, infinity_settings: settings },
    ];
    const iron_only = { use_filters: true, filters: [{ index: 1, name: "iron-ore" }] };
    const paste = (entities: object[]): ImportBuild => {
        const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities } as unknown as FactorioBlueprint });
        const build = importBlueprint(text, { research: RESEARCH, answers: {} }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        return build;
    };
    const recipeOf = (build: ImportBuild) => {
        const row = build.entities.find(e => e.entity_number === 6)?.row;
        return row?.list === "machines" ? build.machines.find(m => m.id === row.id)?.recipe?.name : undefined;
    };

    it("infers the iron plate recipe from the known iron ore alone (control)", () => {
        const build = paste([...base, ...iron]);
        expect(build.questions).toEqual([]);
        expect(recipeOf(build)).toBe("iron-plate");
    });

    it("keeps the recipe where inserter 45 whitelists iron ore and its chest holds only copper ore: it moves nothing", () => {
        const build = paste([...base, ...iron, ...second(iron_only, stock("copper-ore"))]);
        expect(build.questions).toEqual([]);
        expect(recipeOf(build)).toBe("iron-plate");
    });

    it("reads inserter 45 as an unknown feed where its chest's items are not known (control)", () => {
        const build = paste([...base, ...iron, ...second({}, { filters: [], remove_unfiltered_items: false })]);
        expect(recipeOf(build)).not.toBe("iron-plate");
    });
});

describe("a wired drop's lane that is asked, beside a lane whose item depends on its answer", () => {
    /**
     * Belt 2 and 1 run south. Inserter 22 drops from assembling machine 23, whose recipe constant combinator 50 sets by wire,
     * onto lane 1 of belt 21, which runs through splitter 20 onto belt 1; lane 1 of belt 1 is asked.
     */
    const wired = [
        { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 8 },
        { entity_number: 2, name: "turbo-transport-belt", position: { x: 0.5, y: 1.5 }, direction: 8 },
        { entity_number: 20, name: "turbo-splitter", position: { x: 1, y: -0.5 }, direction: 8 },
        { entity_number: 21, name: "turbo-transport-belt", position: { x: 0.5, y: -1.5 }, direction: 8 },
        { entity_number: 22, name: "stack-inserter", position: { x: -0.5, y: -1.5 }, direction: 12 },
        { entity_number: 23, name: "assembling-machine-3", position: { x: -2.5, y: -1.5 }, control_behavior: { set_recipe: true } },
        { entity_number: 50, name: "constant-combinator", position: { x: -4.5, y: -1.5 } },
    ];
    const paste = (entities: object[], answers: ImportInputs['answers'] = {}, selection?: number[]): ImportBuild => {
        const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities, wires: [[23, 1, 50, 1]] } as unknown as FactorioBlueprint });
        const build = importBlueprint(text, { research: RESEARCH, answers, ...(selection !== undefined && { selection }) }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        return build;
    };
    const keys = (build: ImportBuild) => build.questions.map(q => q.key);
    const takes = (build: ImportBuild) => build.selection?.lanes.filter(l => l.role === "takes").map(l => [l.line, l.lane, l.item]);
    const laneOf = (build: ImportBuild, lane: 1 | 2) => {
        const line = build.layout.lines.find(l => l.first === 1)!;
        return build.belts.find(b => b.id === line.belt)?.lanes[line.lane_lines?.indexOf(lane) ?? -1];
    };

    describe("a selected steel-chest pickup", () => {
        /** Inserter 68 takes iron plate off belt 2 into steel chest 70; inserter 71 takes from it into gear machine 67. Machine 69 stands apart */
        const chest = [
            { entity_number: 67, name: "assembling-machine-3", position: { x: -4.5, y: 2.5 }, recipe: "iron-gear-wheel" },
            { entity_number: 68, name: "stack-inserter", position: { x: -0.5, y: 1.5 }, direction: 4, use_filters: true, filters: [{ index: 1, name: "iron-plate" }] },
            { entity_number: 70, name: "steel-chest", position: { x: -1.5, y: 1.5 } },
            { entity_number: 71, name: "stack-inserter", position: { x: -2.5, y: 1.5 }, direction: 4 },
            { entity_number: 69, name: "assembling-machine-3", position: { x: 20.5, y: 20.5 }, recipe: "copper-cable" },
        ];

        it("names no item for its lane while lane 1 is asked: lane 2's item depends on that answer", () => {
            const build = paste([...wired, ...chest], {}, [67]);
            expect(keys(build)).toContain("lane-item:1:1");
            expect(takes(build)?.some(([, , item]) => item !== null)).toBe(false);
        });

        it("takes iron plate from lane 1 once lane 1 is answered, and writes its supply there (control)", () => {
            const build = paste([...wired, ...chest], { "lane-item:1:1": { name: "iron-plate", quality: "normal" }, "lane-supply:1:1": "12" }, [67]);
            expect(takes(build)).toEqual([[1, 1, fixtureItem("iron-plate")]]);
            expect(laneOf(build, 1)).toMatchObject({ ingredient: { name: "iron-plate", quality: "normal" }, supply_rate: 12 });
        });

        const supplyKeys = (build: ImportBuild) => build.selection?.lanes.filter(l => l.role === "takes").map(l => l.supply_key);
        /** Drill 31 drops through steel chest 32 and inserter 33 onto belt 2: the line waits for the drill's ore */
        const drill = [
            { entity_number: 31, name: "electric-mining-drill", position: { x: 2.5, y: 3.5 } },
            { entity_number: 32, name: "steel-chest", position: { x: 2.5, y: 1.5 } },
            { entity_number: 33, name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 4 },
        ];

        it("shows no supply field while lane 1 is asked: the lane it takes from is not known", () => {
            const build = paste([...wired, ...chest], {}, [67]);
            expect(supplyKeys(build)?.length).toBeGreaterThan(0);
            expect(supplyKeys(build)?.every(k => k === undefined)).toBe(true);
        });

        it("writes no supply from an answer while lane 1 is asked, also on the held-back belt", () => {
            const build = paste([...wired, ...chest], { "lane-supply:1:1": "12", "lane-supply:1:2": "12" }, [67]);
            expect(build.layout.held_back.belts.length).toBeGreaterThan(0);
            expect([...build.belts, ...build.layout.held_back.belts].flatMap(b => b.lanes).some(l => "supply_rate" in l)).toBe(false);
        });

        it("shows no supply field while the line waits for drill 31", () => {
            const build = paste([...wired, ...chest, ...drill], {}, [67]);
            expect(keys(build)).toEqual(["drill-ore:31"]);
            expect(supplyKeys(build)?.length).toBeGreaterThan(0);
            expect(supplyKeys(build)?.every(k => k === undefined)).toBe(true);
        });

        it("shows the supply field of lane 1 once lane 1 is answered (control)", () => {
            const build = paste([...wired, ...chest], { "lane-item:1:1": { name: "iron-plate", quality: "normal" } }, [67]);
            expect(supplyKeys(build)).toEqual(["lane-supply:1:1"]);
        });
    });

    describe("an export from a lane by inserter 61 into a voiding infinity chest 62", () => {
        /** Inserter 3 takes iron ore off belt 1 into infinity chest 4, which feeds stone furnace 6 */
        const unit = [
            { entity_number: 3, name: "stack-inserter", position: { x: 1.5, y: 0.5 }, direction: 12, use_filters: true, filters: [{ index: 1, name: "iron-ore" }] },
            { entity_number: 4, name: "infinity-chest", position: { x: 2.5, y: 0.5 }, infinity_settings: { filters: [], remove_unfiltered_items: false } },
            { entity_number: 5, name: "stack-inserter", position: { x: 3.5, y: 0.5 }, direction: 12 },
            { entity_number: 6, name: "stone-furnace", position: { x: 5, y: 1 } },
        ];
        const voiding = { filters: [], remove_unfiltered_items: true };
        /** Inserter 61 empties lane 2, the lane on the west side */
        const lane2 = [
            { entity_number: 61, name: "stack-inserter", position: { x: -0.5, y: 1.5 }, direction: 4 },
            { entity_number: 62, name: "infinity-chest", position: { x: -1.5, y: 1.5 }, infinity_settings: voiding },
        ];
        /** Inserter 61 empties lane 1, the lane on the east side */
        const lane1 = [
            { entity_number: 61, name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 12 },
            { entity_number: 62, name: "infinity-chest", position: { x: 2.5, y: 1.5 }, infinity_settings: voiding },
        ];
        const LANE_1: NonNullable<ImportInputs['answers']> = { "lane-item:1:1": { name: "iron-ore", quality: "normal" } };

        it("asks no export of lane 2 while lane 1 is asked", () => {
            expect(keys(paste([...wired, ...unit, ...lane2]))).toEqual(["lane-item:1:1"]);
        });

        it("asks no export of lane 2 once lane 1 is answered: lane 2 is empty", () => {
            expect(keys(paste([...wired, ...unit, ...lane2], LANE_1))).toEqual([]);
        });

        it("writes no rate beside an empty ingredient", () => {
            const build = paste([...wired, ...unit, ...lane2], { ...LANE_1, "lane-export:1:2": "12" });
            expect(build.belts.flatMap(b => b.lanes).filter(l => "consumption_per_second" in l && l.ingredient === null)).toEqual([]);
        });

        it("asks no export of lane 1 while its item is asked", () => {
            expect(keys(paste([...wired, ...unit, ...lane1]))).toEqual(["lane-item:1:1"]);
        });

        it("asks the export of lane 1 once its item is answered, and writes the rate (control)", () => {
            const asked = paste([...wired, ...unit, ...lane1], LANE_1);
            expect(asked.questions.map(q => [q.key, q.subject.item])).toEqual([["lane-export:1:1", fixtureItem("iron-ore")]]);
            const build = paste([...wired, ...unit, ...lane1], { ...LANE_1, "lane-export:1:1": "12" });
            expect(laneOf(build, 1)).toMatchObject({ ingredient: { name: "iron-ore", quality: "normal" }, consumption_per_second: 12 });
        });
    });
});

describe("a selected pickup from an ordinary line whose lanes are asked", () => {
    /**
     * Belt 1 and 2 run south and carry two items, so both lanes are asked. Inserter 68 takes off belt 2 into gear machine 67
     * on the west side; inserter 70 into cable machine 69 on the east side. Machine 80 stands apart, so the selection is a cut.
     */
    const entities = [
        { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 8 },
        { entity_number: 2, name: "turbo-transport-belt", position: { x: 0.5, y: 1.5 }, direction: 8 },
        { entity_number: 67, name: "assembling-machine-3", position: { x: -2.5, y: 2.5 }, recipe: "iron-gear-wheel" },
        { entity_number: 68, name: "stack-inserter", position: { x: -0.5, y: 1.5 }, direction: 4 },
        { entity_number: 69, name: "assembling-machine-3", position: { x: 3.5, y: 0.5 }, recipe: "copper-cable" },
        { entity_number: 70, name: "stack-inserter", position: { x: 1.5, y: 0.5 }, direction: 12 },
        { entity_number: 80, name: "assembling-machine-3", position: { x: 20.5, y: 20.5 }, recipe: "copper-cable" },
    ];
    const paste = (answers: ImportInputs['answers']): ImportBuild => {
        const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities } as unknown as FactorioBlueprint });
        const build = importBlueprint(text, { research: RESEARCH, answers, selection: [67, 69] }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        return build;
    };
    const takes = (build: ImportBuild) => build.selection?.lanes.filter(l => l.role === "takes").map(l => [l.lane, l.item, l.supply_key]);

    it("shows no supply field on a lane while its item is asked", () => {
        expect(takes(paste({}))).toEqual([[1, null, undefined], [2, null, undefined]]);
    });

    it("shows each lane's supply field once the lanes are answered, and writes the supply (control)", () => {
        const build = paste({ "lane-item:1:1": { name: "iron-plate", quality: "normal" }, "lane-item:1:2": { name: "copper-plate", quality: "normal" }, "lane-supply:1:2": "12" });
        expect(takes(build)).toEqual([[1, fixtureItem("iron-plate"), "lane-supply:1:1"], [2, fixtureItem("copper-plate"), "lane-supply:1:2"]]);
        expect(build.belts.flatMap(b => b.lanes)).toContainEqual(expect.objectContaining({ ingredient: { name: "copper-plate", quality: "normal" }, supply_rate: 12 }));
    });
});
