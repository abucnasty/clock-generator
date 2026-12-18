/**
 * What a pasted line's lane is known to hold where a feed of it moves nothing, a circuit sets a feed's filters or recipe,
 * or a drill upstream of a splitter is not answered; and the supply and export fields that read it. Each mock is the
 * blueprint's JSON, encoded to a blueprint string as the game writes one.
 *
 * Belts 2 and 1 run south. Inserter 3 takes from belt 1 into infinity chest 4 (no filter, removal off: a belt-fed chest),
 * and inserter 5 takes from the chest into stone furnace 6, which has no recipe.
 */
import { itemRef as fixtureItem } from "../data/item-ref";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

const belt = (entity_number: number, x: number, y: number) => ({ entity_number, name: "turbo-transport-belt", position: { x, y }, direction: 8 });
const arm = (entity_number: number, x: number, y: number, direction: number, extra: object = {}) => ({ entity_number, name: "stack-inserter", position: { x, y }, direction, ...extra });
const stock = (name: string) => ({ filters: [{ index: 1, name, count: 1, mode: "at-least" }], remove_unfiltered_items: false });
const infinity = (entity_number: number, x: number, y: number, infinity_settings: object) => ({ entity_number, name: "infinity-chest", position: { x, y }, infinity_settings });
const chest = (entity_number: number, x: number, y: number) => ({ entity_number, name: "steel-chest", position: { x, y } });
const only = (name: string) => ({ use_filters: true, filters: [{ index: 1, name }] });

const LINE = [belt(1, 0.5, 0.5), belt(2, 0.5, 1.5)];
const base = (taker: object = {}) => [
    ...LINE,
    arm(3, 1.5, 0.5, 12, taker),
    infinity(4, 2.5, 0.5, { filters: [], remove_unfiltered_items: false }),
    arm(5, 3.5, 0.5, 12),
    { entity_number: 6, name: "stone-furnace", position: { x: 5, y: 1 } },
];
/** Inserter 22 drops from assembling machine 23, whose recipe constant combinator 50 sets by wire, onto belt 21, which runs through splitter 20 onto belt 1 */
const WIRED = [
    { entity_number: 20, name: "turbo-splitter", position: { x: 1, y: -0.5 }, direction: 8 },
    belt(21, 0.5, -1.5),
    arm(22, -0.5, -1.5, 12),
    { entity_number: 23, name: "assembling-machine-3", position: { x: -2.5, y: -1.5 }, control_behavior: { set_recipe: true } },
];
/** Inserter 41 drops iron ore from infinity chest 42 onto belt 40, which runs onto belt 1 */
const UPSTREAM_IRON = [belt(40, 0.5, -0.5), arm(41, -0.5, -0.5, 12), infinity(42, -1.5, -0.5, stock("iron-ore")), chest(44, 0.5, -1.5)];
/**
 * Inserter 68 takes iron plate (its whitelist) off belt 2 into steel chest 70; inserter 71 takes from the chest into gear
 * machine 67. Machine 69 stands apart, so that machine 67's unit can be selected alone.
 */
const IN_CHEST = [
    { entity_number: 67, name: "assembling-machine-3", position: { x: -4.5, y: 2.5 }, recipe: "iron-gear-wheel" },
    arm(68, -0.5, 1.5, 4, only("iron-plate")),
    { entity_number: 70, name: "steel-chest", position: { x: -1.5, y: 1.5 } },
    arm(71, -2.5, 1.5, 4),
    { entity_number: 69, name: "assembling-machine-3", position: { x: 20.5, y: 20.5 }, recipe: "copper-cable" },
];

const paste = (entities: object[], answers: ImportInputs['answers'] = {}, { selection, wires = [[23, 1, 50, 1]] }: { selection?: number[]; wires?: number[][] } = {}): ImportBuild => {
    const all = [...entities, { entity_number: 50, name: "constant-combinator", position: { x: -4.5, y: -1.5 } }];
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities: all, wires } as unknown as FactorioBlueprint });
    const build = importBlueprint(text, { research: RESEARCH, answers, ...(selection !== undefined && { selection }) }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
};
const keys = (build: ImportBuild) => build.questions.map(q => q.key);
const recipeOf = (build: ImportBuild) => {
    const row = build.entities.find(e => e.entity_number === 6)?.row;
    return row?.list === "machines" ? build.machines.find(m => m.id === row.id)?.recipe.name : undefined;
};
const allLanes = (build: ImportBuild) => [...build.belts, ...build.layout.held_back.belts].flatMap(b => b.lanes as unknown as Record<string, unknown>[]);
const supplyKeys = (build: ImportBuild) => (build.selection?.lanes ?? []).flatMap(l => (l.supply_key === undefined ? [] : [l.supply_key]));
const supplied = (build: ImportBuild) => allLanes(build).filter(l => "supply_rate" in l).map(l => [l.ingredient, l.supply_rate]);

describe("ruling 1: a selected pickup's supply field and rate", () => {
    /** Inserter 41 drops copper plate from infinity chest 42 onto lane 2 of belt 1, the near lane of pickup 68; lane 1 is asked */
    const COPPER_NEAR = [arm(41, 1.5, 0.5, 4), infinity(42, 2.5, 0.5, stock("copper-plate"))];
    const near_lane = [...LINE, ...WIRED, ...IN_CHEST, ...COPPER_NEAR];

    it("shows no supply field on the near lane whose copper plate its iron-plate whitelist blocks, while lane 1 is asked", () => {
        const build = paste(near_lane, { "lane-supply:1:2": "12" }, { selection: [67] });
        expect(keys(build)).toEqual(["lane-item:1:1"]);
        expect(supplyKeys(build)).toEqual([]);
        expect(supplied(build)).toEqual([]);
    });

    it("shows lane 1's supply field once lane 1 is answered iron plate, and writes the rate there (control)", () => {
        const build = paste(near_lane, { "lane-item:1:1": { name: "iron-plate", quality: "normal" }, "lane-supply:1:1": "12" }, { selection: [67] });
        expect(supplyKeys(build)).toEqual(["lane-supply:1:1"]);
        expect(supplied(build)).toEqual([[fixtureItem("iron-plate"), 12]]);
    });

    /** Inserter 41 drops copper plate onto lane 1 of belt 1, so that lane 2, the near lane of pickup 68, is settled empty */
    const COPPER_FAR = [arm(41, -0.5, 0.5, 12), infinity(42, -1.5, 0.5, stock("copper-plate"))];

    it("shows no supply field and writes no rate on a settled empty near lane", () => {
        const build = paste([...LINE, ...COPPER_FAR, ...IN_CHEST], { "lane-supply:1:2": "12" }, { selection: [67], wires: [] });
        expect(keys(build)).toEqual([]);
        expect(supplyKeys(build)).toEqual([]);
        expect(supplied(build)).toEqual([]);
    });

    it("marks the settled empty near lane as empty in the selection, where no question asks its item", () => {
        const build = paste([...LINE, ...COPPER_FAR, ...IN_CHEST], {}, { selection: [67], wires: [] });
        expect(keys(build)).toEqual([]);
        expect(build.selection?.lanes.filter(l => l.role === "takes").map(l => [l.lane, l.item, l.empty])).toEqual([[2, null, true]]);
    });

    /** Steel chest 32 at the east of belt 1, from which inserter 33 drops onto lane 2 of belt 1, the near lane of pickup 68 */
    const PLAIN_NEAR = [{ entity_number: 32, name: "steel-chest", position: { x: 2.5, y: 0.5 } }, arm(33, 1.5, 0.5, 4)];
    /** Electric mining drill 31 puts its ore into chest 32 */
    const DRILL = { entity_number: 31, name: "electric-mining-drill", position: { x: 2.5, y: 2.5 } };
    /** Drill 35 feeds the chest that drops onto lane 1; chest 32 still feeds lane 2 independently. */
    const FAR_DRILL = [chest(42, -1.5, 0.5), arm(41, -0.5, 0.5, 12),
        { entity_number: 35, name: "electric-mining-drill", position: { x: -1.5, y: -1.5 }, direction: 8 }];

    const nearCut = (build: ImportBuild) => build.selection?.lanes.find(l => l.role === "takes" && l.line === 1 && l.lane === 2);

    it("marks the near lane as waiting for the drill whose ore reaches it", () => {
        const entities = [...LINE, ...COPPER_FAR, ...IN_CHEST, ...PLAIN_NEAR, DRILL];
        const selection = { selection: [67], wires: [] };
        const waiting = paste(entities, {}, selection);
        expect(keys(waiting)).toEqual(["drill-ore:31"]);
        expect.soft(nearCut(waiting)).toMatchObject({ item: null, awaits_drill_ore: true });
        expect(nearCut(waiting)).not.toHaveProperty("empty");
        const answered = paste(entities, { "drill-ore:31": { name: "iron-ore", quality: "normal" } }, selection);
        expect(nearCut(answered)).toMatchObject({ item: { name: "iron-ore", quality: "normal" } });
        expect(nearCut(answered)).not.toHaveProperty("awaits_drill_ore");
    });

    it("does not mark the near lane empty where a chest of unknown items feeds it", () => {
        const build = paste([...LINE, ...COPPER_FAR, ...IN_CHEST, ...PLAIN_NEAR], {}, { selection: [67], wires: [] });
        expect(keys(build)).toEqual([]);
        expect(nearCut(build)).toMatchObject({ item: null });
        expect(nearCut(build)).not.toHaveProperty("empty");
        expect(nearCut(build)).not.toHaveProperty("supply_key");
        expect(nearCut(build)).not.toHaveProperty("awaits_drill_ore");
    });

    it("leaves the near lane unknown when the open drill reaches only the other lane", () => {
        const build = paste([...LINE, ...FAR_DRILL, ...IN_CHEST, ...PLAIN_NEAR], {}, { selection: [67], wires: [] });
        expect(keys(build)).toEqual(["drill-ore:35"]);
        expect(nearCut(build)).toMatchObject({ item: null });
        expect(nearCut(build)).not.toHaveProperty("empty");
        expect(nearCut(build)).not.toHaveProperty("supply_key");
        expect(nearCut(build)).not.toHaveProperty("awaits_drill_ore");
    });

    it("does not mark the takes lane empty while lane 1 is asked (control)", () => {
        const build = paste(near_lane, {}, { selection: [67] });
        expect(keys(build)).toEqual(["lane-item:1:1"]);
        expect(build.selection?.lanes.filter(l => l.item === null && l.empty === true)).toEqual([]);
    });
});

describe("a known drop shares a lane with another feed", () => {
    const FIRST_DRILL = [
        { entity_number: 31, name: "electric-mining-drill", position: { x: 2.5, y: 2.5 } },
        chest(32, 2.5, 0.5), arm(33, 1.5, 0.5, 4),
    ];
    // Inserter 38 drops onto lane 2 upstream of inserter 33, on the same straight line.
    const chestFeed = (filters: object = {}) => [belt(40, 0.5, -0.5), chest(37, 2.5, -0.5), arm(38, 1.5, -0.5, 4, filters)];
    const SECOND_DRILL = { entity_number: 36, name: "electric-mining-drill", position: { x: 2.5, y: -2.5 }, direction: 8 };
    const COPPER_FEED = [arm(41, -0.5, 0.5, 12), infinity(42, -1.5, 0.5, stock("copper-ore"))];
    const first_answer: ImportInputs["answers"] = { "drill-ore:31": { name: "iron-ore", quality: "normal" } };
    const selection = { selection: [67], wires: [] };
    const single_drill = [...LINE, ...FIRST_DRILL, ...COPPER_FEED, ...IN_CHEST];
    const drill_and_chest = [...single_drill, ...chestFeed()];
    const two_drills = [...drill_and_chest, SECOND_DRILL];
    const nearCut = (build: ImportBuild) => build.selection?.lanes.find(l => l.role === "takes" && l.line === 1 && l.lane === 2);

    function beltIngredients(build: ImportBuild) {
        const line = build.layout.lines.find(l => l.first === 1)!;
        expect(line.place).toBe(1);
        const row = line.belt === null
            ? build.layout.held_back.belts.find(b => b.id === line.place)
            : build.belts.find(b => b.id === line.belt);
        expect(row).toBeDefined();
        expect(line.lane_lines).toEqual([1, 2]);
        return row?.lanes.map(l => l.ingredient);
    }

    it.each([
        { answered: 31, open: 36 },
        { answered: 36, open: 31 },
    ])("withholds the item after drill $answered is answered while drill $open still reaches the lane", ({ answered, open }) => {
        const build = paste(two_drills, { [`drill-ore:${answered}`]: fixtureItem("iron-ore") }, selection);
        expect(keys(build)).toEqual([`drill-ore:${open}`]);
        expect.soft(nearCut(build)?.item).toBe(null);
        expect.soft(nearCut(build)).toHaveProperty("awaits_drill_ore", true);
        expect(nearCut(build)).not.toHaveProperty("empty");
        expect(nearCut(build)).not.toHaveProperty("supply_key");
        expect(beltIngredients(build)).toEqual([{ name: "copper-ore", quality: "normal" }, null]);
    });

    it.each([
        { name: "through an unfiltered inserter", entities: drill_and_chest },
        { name: "through a multi-item filter", entities: [...single_drill, ...chestFeed({
            use_filters: true, filters: [{ index: 1, name: "iron-ore" }, { index: 2, name: "stone" }],
        })] },
    ])("withholds the drill's item while an unknown chest still feeds the lane $name", ({ entities }) => {
        const build = paste(entities, first_answer, selection);
        expect(build.layout.drop_lanes).toContainEqual({ inserter: 38, piece: 40, line: 2 });
        expect(build.layout.lines.find(l => l.first === 1)?.pieces).toEqual([
            { entity_number: 1, x: 0.5, y: 0.5, direction: 8, shape: "straight" },
            { entity_number: 2, x: 0.5, y: 1.5, direction: 8, shape: "straight" },
            { entity_number: 40, x: 0.5, y: -0.5, direction: 8, shape: "straight" },
        ]);
        expect(keys(build)).toEqual([]);
        expect.soft(nearCut(build)?.item).toBe(null);
        expect(nearCut(build)).not.toHaveProperty("empty");
        expect(nearCut(build)).not.toHaveProperty("awaits_drill_ore");
        expect(nearCut(build)).not.toHaveProperty("supply_key");
        expect(beltIngredients(build)).toEqual([{ name: "copper-ore", quality: "normal" }, null]);
    });

    it("keeps the provisional item out of the assembled belts when neither lane has a settled item", () => {
        const build = paste([...LINE, ...FIRST_DRILL, ...chestFeed(), ...IN_CHEST], first_answer, selection);
        expect(keys(build)).toEqual([]);
        expect.soft(nearCut(build)?.item).toBe(null);
        expect(allLanes(build).map(l => l.ingredient)).not.toContain("iron-ore");
    });

    it("settles matching answers and asks for the lane item when the two answers differ", () => {
        const matching = paste(two_drills, { ...first_answer, "drill-ore:36": { name: "iron-ore", quality: "normal" } }, selection);
        expect(keys(matching)).toEqual([]);
        expect(nearCut(matching)).toMatchObject({ item: { name: "iron-ore", quality: "normal" } });
        expect(beltIngredients(matching)).toEqual([{ name: "copper-ore", quality: "normal" }, { name: "iron-ore", quality: "normal" }]);

        const different = paste(two_drills, { ...first_answer, "drill-ore:36": { name: "stone", quality: "normal" } }, selection);
        expect(different.questions.map(q => [q.key, q.candidates])).toEqual([["lane-item:1:2", [fixtureItem("iron-ore"), fixtureItem("stone")]]]);
        expect(nearCut(different)).toMatchObject({ item: null });
        expect(beltIngredients(different)).toEqual([{ name: "copper-ore", quality: "normal" }, null]);
    });

    const orePickup = (entities: object[]) => entities.map(e =>
        "entity_number" in e && e.entity_number === 68 ? arm(68, -0.5, 1.5, 4, only("iron-ore")) : e);
    const rate_answer = { ...first_answer, "lane-supply:1:2": "12" };

    it.each([
        { name: "an unanswered drill", entities: two_drills },
        { name: "a chest of unknown items", entities: drill_and_chest },
    ])("withholds the supply field and ignores its answer while $name feeds the lane", ({ entities }) => {
        const build = paste(orePickup(entities), rate_answer, selection);
        expect.soft(supplyKeys(build)).toEqual([]);
        expect(supplied(build)).toEqual([]);
    });

    it("shows the supply field and applies its answer after the only drill is answered", () => {
        const build = paste(orePickup(single_drill), rate_answer, selection);
        expect(keys(build)).toEqual([]);
        expect(nearCut(build)).toMatchObject({ item: { name: "iron-ore", quality: "normal" }, supply_key: "lane-supply:1:2" });
        expect(beltIngredients(build)).toEqual([{ name: "copper-ore", quality: "normal" }, { name: "iron-ore", quality: "normal" }]);
        expect(supplied(build)).toEqual([[fixtureItem("iron-ore"), 12]]);
    });
});

describe("ruling 2: an inserter with a known empty hand is no feed", () => {
    /** Inserter 45 whitelists iron ore and takes off belt 46, onto which inserter 47 drops copper ore from infinity chest 48 */
    const BELT_FEED = [arm(45, -0.5, 0.5, 12, only("iron-ore")), belt(46, -1.5, 0.5), arm(47, -2.5, 0.5, 12), infinity(48, -3.5, 0.5, stock("copper-ore"))];

    it("infers the iron plate recipe from the known iron ore alone (control)", () => {
        const build = paste([...base(), ...UPSTREAM_IRON], {}, { wires: [] });
        expect(keys(build)).toEqual([]);
        expect(recipeOf(build)).toBe("iron-plate");
    });

    it("puts no blocked item on the lane where inserter 45 blacklists the only item of its infinity chest", () => {
        const blacklist = [arm(45, -0.5, 0.5, 12, { use_filters: true, filter_mode: "blacklist", filters: [{ index: 1, name: "copper-ore" }] }), infinity(46, -1.5, 0.5, stock("copper-ore"))];
        const build = paste([...base(), ...UPSTREAM_IRON, ...blacklist], {}, { wires: [] });
        expect(keys(build)).toEqual([]);
        expect(allLanes(build).map(l => l.ingredient)).not.toContain("copper-ore");
        expect(recipeOf(build)).toBe("iron-plate");
    });

    it("keeps the recipe where inserter 45 whitelists iron ore and takes from a belt known to carry only copper ore", () => {
        const build = paste([...base(), ...UPSTREAM_IRON, ...BELT_FEED], {}, { wires: [] });
        expect(keys(build)).toEqual([]);
        expect(recipeOf(build)).toBe("iron-plate");
    });

    it("reads inserter 45 as an unknown feed where a chest of unknown items also drops onto its belt (control)", () => {
        // inserter 49 drops onto belt 46 from steel chest 52, whose items nothing shows
        const unknown = [arm(49, -1.5, 1.5, 8), { entity_number: 52, name: "steel-chest", position: { x: -1.5, y: 2.5 } }];
        const build = paste([...base(), ...UPSTREAM_IRON, ...BELT_FEED, ...unknown], {}, { wires: [] });
        expect(recipeOf(build)).not.toBe("iron-plate");
    });

    it("reads inserter 45 as an unknown feed while a lane of its belt is asked (control)", () => {
        // nothing drops onto belt 46; inserter 49 takes copper ore and stone off it, so lane 2 stays asked once lane 1 is answered
        const bare = [arm(45, -0.5, 0.5, 12, only("iron-ore")), belt(46, -1.5, 0.5), arm(49, -1.5, 1.5, 0, { use_filters: true, filters: [{ index: 1, name: "copper-ore" }, { index: 2, name: "stone" }] }),
            { entity_number: 52, name: "steel-chest", position: { x: -1.5, y: 2.5 } }];
        const build = paste([...base(), ...UPSTREAM_IRON, ...bare], { "lane-item:46:1": { name: "copper-ore", quality: "normal" } }, { wires: [] });
        expect(keys(build)).toContain("lane-item:46:2");
        expect(recipeOf(build)).not.toBe("iron-plate");
    });
});

describe("ruling 3: a circuit-set inserter uses its imported filter to supply a lane", () => {
    /** Inserter 45, whose filters constant combinator 50 sets by wire, drops onto lane 1 of belt 2 from infinity chest 46 of iron ore */
    const circuit = (filter: object = {}) => [
        arm(45, -0.5, 1.5, 12, { ...filter, control_behavior: { circuit_set_filters: true } }),
        infinity(46, -1.5, 1.5, stock("iron-ore")),
    ];

    it("reads the shared lane as iron ore and infers the iron plate recipe with automatic filtering", () => {
        const build = paste([...base(), ...UPSTREAM_IRON, ...circuit()], {}, { wires: [[45, 1, 50, 1]] });
        expect(keys(build)).toEqual([]);
        expect(build.belts[0]?.lanes[0]?.ingredient).toEqual({ name: "iron-ore", quality: "normal" });
        expect(recipeOf(build)).toBe("iron-plate");
    });

    it("reads the chest's iron ore from the only drop and flags inserter 45's filters for checking", () => {
        const build = paste([...base(), ...circuit(), chest(44, 0.5, -0.5)], {}, { wires: [[45, 1, 50, 1]] });
        expect(keys(build)).toEqual([]);
        expect(build.belts[0]?.lanes[0]?.ingredient).toEqual({ name: "iron-ore", quality: "normal" });
        expect(build.notes).toContainEqual({ code: "circuit:filters", entity_number: 45, please_check: true });
    });

    it("uses the answer for lane 1: the furnace takes the iron plate recipe (control)", () => {
        const build = paste([...base(), ...UPSTREAM_IRON, ...circuit()], { "lane-item:1:1": { name: "iron-ore", quality: "normal" } }, { wires: [[45, 1, 50, 1]] });
        expect(keys(build)).toEqual([]);
        expect(recipeOf(build)).toBe("iron-plate");
    });

    it("supplies nothing when the stored whitelist excludes the chest's iron ore (control)", () => {
        const build = paste([...base(), ...circuit(only("copper-ore"))], {}, { wires: [[45, 1, 50, 1]] });
        expect(allLanes(build).map(lane => lane.ingredient)).toEqual([null, null]);
    });
});

describe("ruling 4: the export rate of a throttled lane", () => {
    /** Inserter 44 drops from assembling machine 43, whose recipe constant combinator 50 sets by wire, onto lane 1 of belt 1 */
    const LOCAL = [{ entity_number: 43, name: "assembling-machine-3", position: { x: -4.5, y: 1.5 }, control_behavior: { set_recipe: true } },
        { entity_number: 44, name: "long-handed-inserter", position: { x: -1.5, y: 0.5 }, direction: 12 }];
    /** Inserter 61 empties lane 1 of belt 2 into voiding infinity chest 62 */
    const THROTTLE = [arm(61, 1.5, 1.5, 12), infinity(62, 2.5, 1.5, { filters: [], remove_unfiltered_items: true })];
    const answers: ImportInputs["answers"] = { "lane-item:1:2": { name: "copper-ore", quality: "normal" } };

    const localPaste = (additional: ImportInputs['answers'] = {}) =>
        paste([...base(only("iron-ore")), ...LOCAL, ...THROTTLE], { ...answers, ...additional }, { wires: [[43, 1, 50, 1]] });

    it("asks no item when a local wired drop and a known drop feed opposite lanes with no taker", () => {
        const far_drop = [arm(3, 1.5, 1.5, 4), infinity(4, 2.5, 1.5, stock("iron-ore"))];
        const build = paste([...LINE, ...LOCAL, ...far_drop], {}, { wires: [[43, 1, 50, 1]] });
        expect(keys(build)).toEqual([]);
    });

    it("asks only for the item when the local wired drop is the only feed, even with one candidate", () => {
        expect(localPaste().questions).toEqual([
            { key: "lane-item:1:1", kind: "lane-item", subject: { label: "Belt 1", entity_number: 1, lane: 1 }, candidates: [fixtureItem("iron-ore")] },
        ]);
    });

    it("asks the local wired lane's export with its answered item, then writes the answered rate", () => {
        const item: ImportInputs["answers"] = { "lane-item:1:1": { name: "iron-ore", quality: "normal" } };
        const without_rate = localPaste(item);
        expect.soft(without_rate.questions).toEqual([
            { key: "lane-export:1:1", kind: "lane-export", subject: { label: "Belt 1", entity_number: 1, lane: 1, item: { name: "iron-ore", quality: "normal" } }, candidates: [] },
        ]);
        expect(without_rate.belts[0]?.lanes[0]?.ingredient).toEqual({ name: "iron-ore", quality: "normal" });
        expect(allLanes(without_rate).filter(l => "consumption_per_second" in l)).toEqual([]);
        const with_rate = localPaste({ ...item, "lane-export:1:1": "12" });
        expect(keys(with_rate)).toEqual([]);
        expect(allLanes(with_rate).filter(l => "consumption_per_second" in l).map(l => [l.ingredient, l.consumption_per_second])).toEqual([[fixtureItem("iron-ore"), 12]]);
    });

    /** The wider reading (manager, round 5): inserter 41 drops known iron ore onto the lane that the wired drop of inserter 44 also reaches */
    const SHARED = [...base(only("iron-ore")), ...LOCAL, ...THROTTLE, ...UPSTREAM_IRON];

    it("asks lane 1 and no export where a known iron-ore drop and the wired drop share it", () => {
        const build = paste(SHARED, {}, { wires: [[43, 1, 50, 1]] });
        expect(keys(build).filter(k => k.startsWith("lane-export:"))).toEqual([]);
        expect(build.questions.filter(q => q.key === "lane-item:1:1").map(q => q.candidates)).toEqual([[fixtureItem("iron-ore")]]);
        expect(build.belts.flatMap(b => b.lanes)).toEqual([]);
    });

    it("asks the export of lane 1 with the answered item once lane 1 is answered", () => {
        const build = paste(SHARED, { "lane-item:1:1": { name: "iron-ore", quality: "normal" } }, { wires: [[43, 1, 50, 1]] });
        expect(build.questions.map(q => [q.key, q.subject.item])).toEqual([["lane-export:1:1", fixtureItem("iron-ore")]]);
    });

    it("writes the answered export rate on lane 1 once lane 1 and its rate are answered", () => {
        const build = paste(SHARED, { "lane-item:1:1": { name: "iron-ore", quality: "normal" }, "lane-export:1:1": "12" }, { wires: [[43, 1, 50, 1]] });
        expect(keys(build)).toEqual([]);
        expect(allLanes(build).filter(l => "consumption_per_second" in l).map(l => [l.ingredient, l.consumption_per_second])).toEqual([[fixtureItem("iron-ore"), 12]]);
    });

    it("asks the export of lane 1 where no wired drop reaches it (control)", () => {
        const build = paste([...base(only("iron-ore")), ...THROTTLE], answers, { wires: [] });
        expect(build.questions.filter(q => q.kind === "lane-export").map(q => [q.key, q.subject.item])).toEqual([["lane-export:1:1", fixtureItem("iron-ore")]]);
    });
});

describe("ruling 5: a lane reached through a splitter waits for the drills upstream of it", () => {
    /** Electric mining drill 31 puts its ore into steel chest 32; inserter 33 drops from it onto belt 25, a line that runs through splitter 20 onto belt 1 */
    const SAME_LANE = [
        { entity_number: 31, name: "electric-mining-drill", position: { x: -1.5, y: -3.5 } },
        { entity_number: 32, name: "steel-chest", position: { x: -1.5, y: -5.5 } },
        arm(33, -0.5, -5.5, 12),
        belt(25, 0.5, -5.5), belt(24, 0.5, -4.5), belt(26, 0.5, -3.5), belt(27, 0.5, -2.5),
    ];
    const OTHER_LANE = [
        { entity_number: 31, name: "electric-mining-drill", position: { x: 2.5, y: -3.5 } },
        { entity_number: 32, name: "steel-chest", position: { x: 2.5, y: -5.5 } },
        arm(33, 1.5, -5.5, 4),
        belt(25, 0.5, -5.5), belt(24, 0.5, -4.5), belt(26, 0.5, -3.5), belt(27, 0.5, -2.5),
    ];

    it("asks only the drill's ore first where the drill and the wired drop reach lane 1 through the splitter", () => {
        const build = paste([...base(only("iron-ore")), ...WIRED, ...SAME_LANE]);
        expect(keys(build)).toEqual(["drill-ore:31"]);
    });

    it("asks lane 1 with the drill's ore among its candidates once the drill is answered, and the lane the drill's ore shares with the wired drop (control)", () => {
        const build = paste([...base(only("iron-ore")), ...WIRED, ...SAME_LANE], { "drill-ore:31": { name: "copper-ore", quality: "normal" } });
        expect(build.questions.map(q => [q.key, q.candidates])).toEqual([["lane-item:1:1", [fixtureItem("copper-ore"), fixtureItem("iron-ore")]], ["lane-item:21:1", [fixtureItem("copper-ore")]]]);
    });

    it("asks only the drill's ore first where the drill reaches lane 2 through the splitter", () => {
        const build = paste([...base(), ...WIRED, ...OTHER_LANE]);
        expect(keys(build)).toEqual(["drill-ore:31"]);
    });
});
