import { itemRef as fixtureItem, sameItem, type ItemRef } from '../data/item-ref';
import fs from "node:fs";
import path from "node:path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../config/loader";
import { validateConfig } from "../crafting/plan/validate-config";
import { FactorioDataService } from "../data/factorio-data-service";
import type { FactorioData } from "../data/factorio-data-types";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const textOf = (file: string) => fs.readFileSync(path.join(ENGINE, file), "utf8").trim();
const MADE = textOf("src/import/fixtures/parts/chemical-blade.scaffold");
const BEACON = textOf("src/import/fixtures/parts/chemical-blade-beacon.scaffold");
const PUBLIC = textOf("resources/config-samples/science/automation/automation-120-foundries-feed-belt-to-assembler.scaffold");
const RESEARCH = JSON.parse(textOf("src/import/fixtures/parts/all-research.json")) as ImportInputs["research"];
const INPUTS: ImportInputs = { research: RESEARCH, answers: {} };
type PasteChanges = Partial<ImportInputs>;
function run(text = MADE, change: PasteChanges = {}, data = DATA): ImportBuild {
    const build = importBlueprint(text, { ...INPUTS, ...change }, data);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
}
function settleRun(text = MADE, change: Partial<ImportInputs> = {}): { build: ImportBuild; answers: ImportInputs['answers'] } {
    const answers = { ...change.answers };
    for (let round = 0; round < 20; round++) {
        const build = run(text, { ...change, answers });
        if (build.questions.length === 0) return { build, answers };
        for (const q of build.questions) answers[q.key] = q.kind === "lane-export" ? "10" : q.kind === "lane-sharing" ? "per_copy" : q.candidates[0];
    }
    throw new Error("questions did not settle");
}
const settle = (text = MADE, change: Partial<ImportInputs> = {}) => settleRun(text, change).build;
const numbers = (b: ImportBuild, list: string) => b.entities.filter(e => e.row?.list === list).map(e => e.entity_number);
const inputLane = (b: ImportBuild, first = 24, lane = 2) => b.selection?.lanes.find(l => l.line === first && l.lane === lane);
const beltLane = (b: ImportBuild, first = 24, lane: 1 | 2 = 2): { ingredient: ItemRef | null; stack_size: number; supply_rate?: number; consumption_per_second?: number } | undefined => {
    const line = b.layout.lines.find(l => l.first === first)!;
    const belt = b.belts.find(b => b.id === line.belt);
    return belt?.lanes[line.lane_lines?.indexOf(lane) ?? -1];
};
const keysets = [[63, 68, 73, 78], [100, 105, 110]];
const encode = (raw: unknown) => "0" + Buffer.from(pako.deflate(JSON.stringify(raw))).toString("base64");

const entitiesBlueprint = (entities: object[]) => encode({ blueprint: { item: "blueprint", entities } });
const entity = (entity_number: number, name: string, x: number, y: number, fields: object = {}) =>
    ({ entity_number, name, position: { x, y }, ...fields });
const source = (n: number, x: number, y: number, item: string) => entity(n, "infinity-chest", x, y, {
    infinity_settings: { filters: [{ index: 1, name: item, count: 50, mode: "at-least" }] },
});
const arm = (n: number, x: number, y: number, direction = 0, item?: string) => entity(n, "fast-inserter", x, y, {
    direction, ...(item !== undefined && { use_filters: true, filters: [{ index: 1, name: item }] }),
});
const assembler = (n: number, x: number, y: number, recipe: string) => entity(n, "assembling-machine-2", x, y, { recipe });
const independent = [
    assembler(1, 1.5, 1.5, "iron-gear-wheel"), source(11, 1.5, -1.5, "iron-plate"), arm(12, 1.5, -0.5),
    arm(13, 1.5, 3.5), entity(14, "steel-chest", 1.5, 4.5),
    assembler(2, 9.5, 1.5, "copper-cable"), source(21, 9.5, -1.5, "copper-plate"), arm(22, 9.5, -0.5),
    arm(23, 9.5, 3.5), entity(24, "steel-chest", 9.5, 4.5),
];
const same_belt = [
    ...independent.slice(0, 4),
    assembler(2, 4.5, 7.5, "copper-cable"), source(21, 4.5, 10.5, "copper-plate"), arm(22, 4.5, 9.5, 8),
    arm(23, 4.5, 5.5, 8),
    ...[0.5, 1.5, 2.5, 3.5, 4.5, 5.5].map((x, i) => entity(30 + i, "fast-transport-belt", x, 4.5, { direction: 4 })),
];
// Gear and pipe feed the steam-engine section from opposite lanes of the same belt.
const engine_section = [
    ...same_belt.slice(0, 4),
    entity(2, "assembling-machine-1", 4.5, 7.5, { recipe: "pipe" }),
    source(21, 4.5, 10.5, "iron-plate"), arm(22, 4.5, 9.5, 8), arm(23, 4.5, 5.5, 8),
    ...Array.from({ length: 10 }, (_, i) => entity(30 + i, "fast-transport-belt", i + 0.5, 4.5, { direction: 4 })),
    entity(3, "assembling-machine-1", 8.5, 1.5, { recipe: "steam-engine" }),
    source(41, 5.5, 1.5, "iron-plate"), arm(42, 6.5, 1.5, 12),
    arm(43, 7.5, 3.5, 8, "pipe"), arm(44, 9.5, 3.5, 8, "iron-gear-wheel"),
    arm(45, 8.5, -0.5, 8), entity(46, "steel-chest", 8.5, -1.5),
];
const bacteria_producer = [
    entity(1, "biochamber", 1.5, 1.5, { recipe: "iron-bacteria" }),
    source(11, 0.5, -1.5, "jelly"), arm(12, 0.5, -0.5),
    source(17, 2.5, -1.5, "nutrients"), arm(18, 2.5, -0.5),
    arm(13, 0.5, 3.5, 0, "spoilage"), entity(14, "steel-chest", 0.5, 4.5),
    arm(15, 2.5, 3.5, 0, "iron-bacteria"), entity(16, "steel-chest", 2.5, 4.5),
];
function voidRoute(n: number, x: number, recipe: string, fruit: string, item: string) {
    return [
        entity(n, "biochamber", x, 3.5, { recipe }), source(n + 1, x, 0.5, fruit), arm(n + 2, x, 1.5),
        source(n + 3, x, 6.5, "nutrients"), arm(n + 4, x, 5.5, 8), arm(n + 5, x + 2, 2.5, 12, item),
        arm(n + 8, x + 2, 4.5, 12, item), entity(n + 6, "recycler", x + 3.5, 2, { direction: 8 }),
        entity(n + 7, "recycler", x + 3.5, 6),
    ];
}

describe("a shared input belt with an unused coal lane", () => {
    const coal_feeder = 52;
    const iron_feeder = 54;
    const entities = [
        ...Array.from({ length: 9 }, (_, i) => entity(30 + i, "turbo-transport-belt", i + 0.5, 4.5, { direction: 4 })),
        source(51, 1.5, 2.5, "coal"), arm(coal_feeder, 1.5, 3.5),
        source(53, 1.5, 6.5, "iron-plate"), arm(iron_feeder, 1.5, 5.5, 8),
        assembler(1, 4.5, 1.5, "iron-gear-wheel"), arm(11, 4.5, 3.5, 8, "iron-plate"),
        arm(12, 4.5, -0.5, 8), entity(13, "steel-chest", 4.5, -1.5),
        assembler(2, 7.5, 1.5, "pipe"), arm(21, 7.5, 3.5, 8, "iron-plate"),
        arm(22, 7.5, -0.5, 8), entity(23, "steel-chest", 7.5, -1.5),
    ];
    const text = entitiesBlueprint(entities);

    it.each([[1, "iron-gear-wheel"], [2, "pipe"]] as const)("plans a clock for section %i alone", async (section, product) => {
        const whole = run(text);
        expect(whole.parts.map(part => part.units)).toEqual([[1], [2]]);
        expect(numbers(whole, "inserters")).toContain(coal_feeder);
        const build = run(text, { selection: [section] });
        expect(build.selection?.units).toEqual([section]);
        expect(build.questions).toEqual([]);
        const config = await parseConfig(JSON.stringify(pasteConfigOf(build, { item: fixtureItem(product), copies: 1, items_per_second: 0.5 })));
        expect(() => validateConfig(config)).not.toThrow();
        expect(numbers(build, "inserters")).not.toContain(coal_feeder);
        expect(numbers(build, "inserters")).toContain(iron_feeder);
        expect(build.notes).toContainEqual({ code: "inserter-left-out:unused-supply", entity_number: coal_feeder, please_check: false });
        expect(build.notes).not.toContainEqual(expect.objectContaining({ code: "chest:untouched", entity_number: 51 }));
        expect(numbers(build, "chests")).not.toContain(51);
    });

    it("explains the omitted feeder while a lane item is still open", () => {
        const open = entitiesBlueprint(entities.map(e => {
            if (e.entity_number === 53) return source(53, 2.5, 2.5, "iron-plate");
            if (e.entity_number === iron_feeder) return arm(iron_feeder, 2.5, 3.5);
            return e;
        }));
        const build = run(open, { selection: [1] });
        expect(build.questions.some(q => q.kind === "lane-item" && q.subject.entity_number === 30)).toBe(true);
        expect(numbers(build, "inserters")).not.toContain(coal_feeder);
        expect(build.notes.filter(n => n.entity_number === coal_feeder && n.code.startsWith("inserter-left-out:")).map(n => n.code))
            .toEqual(["inserter-left-out:unused-supply"]);
        expect(build.notes).not.toContainEqual(expect.objectContaining({ code: "chest:untouched", entity_number: 51 }));
    });

    const plastic = entities.map(e => {
        if (e.entity_number === 2) return entity(2, "chemical-plant", 7.5, 1.5, { recipe: "plastic-bar" });
        if (e.entity_number === 21) return arm(21, 7.5, 3.5, 8);
        return e;
    });

    it("keeps the coal supply only in the section that takes coal", () => {
        const shared = entitiesBlueprint(plastic);
        const gears = run(shared, { selection: [1] });
        const plastics = run(shared, { selection: [2] });
        expect(numbers(gears, "inserters")).not.toContain(coal_feeder);
        expect(numbers(plastics, "inserters")).toContain(coal_feeder);
        expect(numbers(plastics, "inserters")).not.toContain(iron_feeder);
    });

    const withSplitter = (settings: object) => entitiesBlueprint(plastic.map(e => e.entity_number === 32
        ? entity(32, "turbo-splitter", 2.5, 5, { direction: 4, ...settings }) : e));

    it("keeps the coal supply through a splitter the planner can link", () => {
        const build = run(withSplitter({}), { selection: [2] });
        expect(build.selection?.units).toEqual([2]);
        expect(numbers(build, "inserters")).toContain(coal_feeder);
        expect(build.notes.some(n => n.code === "inserter-left-out:splitter-supply")).toBe(false);
    });

    it.each([
        ["output priority", { output_priority: "left" }],
        ["a filter alone", { filter: { name: "coal" } }],
        ["a filter", { filter: { name: "coal" }, output_priority: "left" }],
    ] as const)("explains the omitted coal supply when its route crosses a splitter with %s", async (_, settings) => {
        const build = run(withSplitter(settings), { selection: [2] });
        expect(build.questions).toEqual([]);
        expect(numbers(build, "inserters")).not.toContain(coal_feeder);
        expect(numbers(build, "inserters")).not.toContain(iron_feeder);
        expect(build.notes).toContainEqual({ code: "inserter-left-out:splitter-supply", entity_number: coal_feeder, please_check: true });
        expect(build.notes).toContainEqual({ code: "inserter-left-out:unused-supply", entity_number: iron_feeder, please_check: false });
        expect(build.selection?.lanes).toContainEqual(expect.objectContaining({ role: "takes", item: fixtureItem("coal") }));
        const config = await parseConfig(JSON.stringify(pasteConfigOf(build, { item: fixtureItem("plastic-bar"), copies: 1, items_per_second: 0.5 })));
        expect(() => validateConfig(config)).not.toThrow();
    });
});

describe("a hand-cut section with two products", () => {
    const text = entitiesBlueprint(engine_section);
    const research = { ...RESEARCH, bonuses: { ...RESEARCH.bonuses, mining_drill_productivity_bonus: 0,
        bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} } };
    const selection = [1, 2];
    const setpoint: ImportInputs["setpoint"] = { item: { name: "iron-gear-wheel", quality: "normal" }, copies: 1 };
    const answers = { "lane-export:30:1": "1", "lane-export:30:2": "1" };

    it("offers the cut's products without inferring a setpoint", () => {
        const whole = run(text, { research });
        expect(whole.questions).toEqual([]);
        expect(whole.products).toEqual([{ item: { name: "steam-engine", quality: "normal" }, units: [3] }]);
        expect(whole.parts).toEqual([{ key: 1, units: selection }, { key: 3, units: [3] }]);
        const cut = run(text, { research, selection, setpoint, answers });
        expect(cut.selection?.units).toEqual(selection);
        expect(numbers(cut, "machines")).toEqual(selection);
        expect.soft(cut.suggested_target).toBeNull();
        expect.soft(cut.products).toEqual([{ item: { name: "iron-gear-wheel", quality: "normal" }, units: [1] }, { item: { name: "pipe", quality: "normal" }, units: [2] }]);
        const pending = run(text, { research, selection, setpoint: { item: { name: "steam-engine", quality: "normal" } } });
        expect(pending.questions.filter(question => question.kind === "lane-export")).toEqual([]);
        const outside = run(text, { research, selection, sectionProduct: { name: "steam-engine", quality: "normal" } });
        expect(outside.selection).toMatchObject({ units: selection });
        expect(outside.selection?.product).toBeUndefined();
        expect(outside.suggested_target).toBeNull();
        const pipe = run(text, { research, selection: [2] });
        expect(pipe.products?.map(product => product.item)).toEqual([{ name: "pipe", quality: "normal" }]);
        expect(pipe.suggested_target?.target).toEqual({ item: { name: "pipe", quality: "normal" }, items_per_second: 1, copies: 1 });
    });

    it("takes only the chosen product's units, arms and output lane", () => {
        for (const [name, machine, inserters, lane, rate] of [
            ["pipe", 2, [22, 23], 1, 1], ["iron-gear-wheel", 1, [12, 13], 2, 1.5],
        ] as const) {
            const item = fixtureItem(name);
            const choice = { research, selection, setpoint, sectionProduct: item };
            const cut = run(text, choice);
            expect.soft(cut.selection).toMatchObject({ units: [machine], product: item,
                lanes: [{ line: 30, lane, item, target: true }] });
            expect.soft(numbers(cut, "machines")).toEqual([machine]);
            expect.soft(numbers(cut, "inserters")).toEqual(inserters);
            expect.soft(cut.layout.lines.find(line => line.first === 30)?.lane_lines).toContain(lane);
            expect.soft(cut.suggested_target?.target).toEqual({ item, items_per_second: rate, copies: 1 });
            expect.soft(cut.output_lines_item).toBeNull();
            expect.soft(cut.questions).toEqual([]);
        }
    });
});

describe("terminal product sections", () => {
    it("asks for one product from independent routes and takes all of its producers", () => {
        const whole = run(entitiesBlueprint(independent));
        expect(whole.questions).toEqual([]);
        expect(whole.machines.map(m => m.recipe.name)).toEqual(["iron-gear-wheel", "copper-cable"]);
        expect(numbers(whole, "inserters")).toEqual([12, 13, 22, 23]);
        expect(whole.suggested_target).toBeNull();
        expect(whole).toMatchObject({ products: [{ item: { name: "copper-cable", quality: "normal" }, units: [2] }, { item: { name: "iron-gear-wheel", quality: "normal" }, units: [1] }] });
        const extra = [...independent, assembler(3, 17.5, 1.5, "iron-gear-wheel")];
        expect(run(entitiesBlueprint(extra))).toMatchObject({ products: expect.arrayContaining([{ item: { name: "iron-gear-wheel", quality: "normal" }, units: [1, 3] }]) });
        expect(run(entitiesBlueprint(independent), { product: { name: "unknown", quality: "normal" }, selection: [1] }).selection).toBeNull();
        expect(run(entitiesBlueprint(independent), { product: { name: "iron-gear-wheel", quality: "normal" }, selection: [2] }).selection).toMatchObject({ product: { name: "iron-gear-wheel", quality: "normal" }, units: [1] });
    });

    it("offers two products even when the drops share a physical belt", () => {
        const text = entitiesBlueprint(same_belt);
        const whole = run(text);
        expect(whole.questions).toEqual([]);
        expect(whole.parts).toEqual([]);
        expect(whole).toMatchObject({ products: [{ item: { name: "copper-cable", quality: "normal" }, units: [2] }, { item: { name: "iron-gear-wheel", quality: "normal" }, units: [1] }] });
        for (const [name, machine, inserters] of [["iron-gear-wheel", 1, [12, 13]], ["copper-cable", 2, [22, 23]]] as const) {
            const item = fixtureItem(name);
            const cut = run(text, { product: item, setpoint: { item: { name: "stone", quality: "normal" } } });
            expect(numbers(cut, "machines")).toEqual([machine]);
            expect(numbers(cut, "inserters")).toEqual(inserters);
            expect(cut.selection).toMatchObject({ product: item, units: [machine], lanes: [{ line: 30, item, target: true }] });
            expect(cut.suggested_target?.target.item).toEqual(item);
            if (cut.output_lines !== null) expect(cut.output_lines_item).toEqual(item);
        }
    });

    it("does not offer the product that returns to another machine on its belt", () => {
        const text = entitiesBlueprint([
            ...same_belt.filter(e => ![2, 21, 22, 23].includes(e.entity_number)),
            assembler(2, 4.5, 7.5, "transport-belt"), arm(23, 4.5, 5.5),
            source(21, 4.5, 10.5, "iron-plate"), arm(22, 4.5, 9.5, 8),
            arm(24, 6.5, 7.5, 12), entity(25, "steel-chest", 7.5, 7.5),
        ]);
        const whole = run(text);
        expect(whole.suggested_target?.target.item).toEqual({ name: "transport-belt", quality: "normal" });
        expect(whole).toMatchObject({ products: [{ item: { name: "transport-belt", quality: "normal" }, units: [2] }] });
    });

    it("offers a co-product with a proved route and uses its own rate on the same unit", () => {
        // The stick producer keeps that setpoint supported while the gear producer contributes its co-product.
        const gear = DATA.recipe["iron-gear-wheel"];
        const data: FactorioData = { ...DATA, recipe: { ...DATA.recipe, "iron-gear-wheel": {
            ...gear, results: [...gear.results, { type: "item", name: "iron-stick", amount: 1, independent_probability: 0.25 }],
        } } };
        const entities = [
            assembler(1, 1.5, 1.5, "iron-gear-wheel"), assembler(2, 7.5, 1.5, "iron-stick"),
            source(11, 4.5, -0.5, "iron-plate"), arm(12, 4.5, 0.5), entity(13, "steel-chest", 4.5, 1.5),
            arm(14, 3.5, 1.5, 4), arm(15, 5.5, 1.5, 12),
            arm(21, 0.5, 3.5, 0, "iron-gear-wheel"), entity(22, "steel-chest", 0.5, 4.5),
            arm(23, 7.5, 3.5, 0, "iron-stick"), entity(24, "steel-chest", 7.5, 4.5),
        ];
        const co_product_route = [arm(25, 2.5, 3.5, 0, "iron-stick"), entity(26, "steel-chest", 2.5, 4.5)];
        const text = entitiesBlueprint([...entities, ...co_product_route]);
        FactorioDataService.initialize(data);
        try {
            const whole = run(text, {}, data);
            expect(whole.questions).toEqual([]);
            expect(numbers(whole, "machines")).toEqual([1, 2]);
            expect(whole.products).toEqual([{ item: { name: "iron-gear-wheel", quality: "normal" }, units: [1] }, { item: { name: "iron-stick", quality: "normal" }, units: [1] }]);
            const sticks = run(text, { product: { name: "iron-stick", quality: "normal" } }, data);
            const gears = run(text, { product: { name: "iron-gear-wheel", quality: "normal" } }, data);
            const control = run(entitiesBlueprint(entities), { product: { name: "iron-stick", quality: "normal" } }, data);
            expect(sticks.selection).toMatchObject({ product: { name: "iron-stick", quality: "normal" }, units: [1] });
            expect(gears.selection).toMatchObject({ product: { name: "iron-gear-wheel", quality: "normal" }, units: [1] });
            expect(sticks.suggested_target?.target.item).toEqual({ name: "iron-stick", quality: "normal" });
            expect(gears.suggested_target?.target.item).toEqual({ name: "iron-gear-wheel", quality: "normal" });
            // The stick recipe gives 3/s. The gear machine contributes 0.25 sticks per craft at 1.5 crafts/s.
            expect(control.suggested_target?.target.items_per_second).toBeCloseTo(3);
            expect(sticks.suggested_target?.target.items_per_second).toBeCloseTo(3.375);

            // The extra section adds a whole-paste choice. Both co-products still require the shared unit of this cut.
            const scoped_text = entitiesBlueprint([...entities, ...co_product_route,
                assembler(3, 18.5, 1.5, "pipe"), source(31, 18.5, -1.5, "iron-plate"), arm(32, 18.5, -0.5),
                arm(33, 18.5, 3.5), entity(34, "steel-chest", 18.5, 4.5),
            ]);
            const scope = run(scoped_text, { selection: [1] }, data);
            expect(scope.parts.map(part => part.units)).toEqual([[1], [3]]);
            expect(scope.products).toEqual(whole.products);
            for (const name of ["iron-gear-wheel", "iron-stick"]) {
                const item = fixtureItem(name);
                const picked = run(scoped_text, { selection: [1], sectionProduct: item }, data);
                expect(picked.selection).toMatchObject({ units: [1], product: item });
                expect(numbers(picked, "machines")).toEqual([1, 2]);
                expect(numbers(picked, "inserters")).toEqual([12, 14, 15, 21, 23, 25]);
                expect(picked.suggested_target?.target.item).toEqual(item);
            }
        } finally {
            FactorioDataService.initialize(DATA);
        }
    });

    it("does not offer a routed item that the setpoint path normalizes to another item", () => {
        const text = entitiesBlueprint(bacteria_producer);
        const whole = run(text);
        expect(numbers(whole, "inserters")).toContain(15);
        expect(whole.products).toEqual([{ item: { name: "spoilage", quality: "normal" }, units: [1] }]);
        expect(run(text, { product: { name: "iron-bacteria", quality: "normal" } }).selection).toBeNull();
    });

    it("retains both recycler links and the incoming feed of each terminal void loop", () => {
        const jelly = voidRoute(1, 1.5, "jellynut-processing", "jellynut", "jelly");
        const mash = voidRoute(21, 13.5, "yumako-processing", "yumako", "yumako-mash");
        const text = entitiesBlueprint([...jelly, ...mash]);
        const edges = (build: ImportBuild) => {
            const by_id = new Map(build.entities.filter(e => e.row?.list === "machines").map(e => [e.row!.id, e.entity_number]));
            return build.machines.flatMap(m => m.result_target?.type === "machine" ? [[by_id.get(m.id), by_id.get(m.result_target.id)]] : []);
        };
        const whole = run(text);
        expect(edges(whole)).toEqual([[7, 8], [8, 7], [27, 28], [28, 27]]);
        expect(whole).toMatchObject({ products: [{ item: { name: "jelly", quality: "normal" }, units: [1] }, { item: { name: "yumako-mash", quality: "normal" }, units: [21] }] });
        for (const [product, n] of [["jelly", 1], ["yumako-mash", 21]] as const) {
            const cut = run(text, { product: fixtureItem(product) });
            expect(numbers(cut, "machines")).toEqual([n, n + 6, n + 7]);
            expect(numbers(cut, "inserters")).toEqual([n + 2, n + 4, n + 5, n + 8]);
            expect(edges(cut)).toEqual([[n + 6, n + 7], [n + 7, n + 6]]);
            expect(cut.suggested_target?.target.item).toEqual(fixtureItem(product));
        }
        const productive_target = entity(8, "biochamber", 5.5, 5.5, { recipe: "iron-bacteria" });
        const control = run(entitiesBlueprint([...jelly.slice(0, -1), productive_target, ...mash]));
        expect(edges(control)).toContainEqual([7, 8]);
        expect(control).toMatchObject({ products: expect.arrayContaining([expect.objectContaining({ item: { name: "yumako-mash", quality: "normal" } })]) });
        expect(control).not.toMatchObject({ products: expect.arrayContaining([expect.objectContaining({ item: { name: "jelly", quality: "normal" } })]) });
    });

    it("does not suggest the returns of a closed void loop with no producer", () => {
        const route = voidRoute(1, 1.5, "jellynut-processing", "jellynut", "jelly");
        const loop = [
            ...route.filter(e => [6, 7, 8, 9].includes(e.entity_number)),
            source(11, 2.5, 2.5, "jelly"), source(12, 2.5, 4.5, "jelly"),
        ];
        const whole = run(entitiesBlueprint(loop));
        expect(numbers(whole, "machines")).toEqual([7, 8]);
        expect(whole).toMatchObject({ products: [] });
        expect(whole.suggested_target).toBeNull();
        const cut = run(entitiesBlueprint([...loop, assembler(41, 16.5, 1.5, "pipe")]), { selection: [7, 8] });
        expect(numbers(cut, "machines")).toEqual([7, 8]);
        expect(cut.products).toEqual([]);
        expect(cut.suggested_target).toBeNull();
    });
});

describe("sections with no clocked machine", () => {
    const gear = { entity_number: 1, name: "assembling-machine-2", position: { x: 1.5, y: 1.5 }, recipe: "iron-gear-wheel" };
    const cable = { entity_number: 2, name: "assembling-machine-2", position: { x: 8.5, y: 1.5 }, recipe: "copper-cable" };
    const no_recipe = { entity_number: 3, name: "assembling-machine-2", position: { x: 15.5, y: 1.5 } };
    const blueprint = (entities: object[]) => encode({ blueprint: { item: "blueprint", entities } });
    const text = blueprint([gear, cable, no_recipe]);

    it("offers the two clocked sections and draws the other machine only in the whole layout", () => {
        const whole = run(text);
        expect(whole.parts).toEqual([{ key: 1, units: [1] }, { key: 2, units: [2] }]);
        expect(whole.layout.not_clocked).toMatchObject([{ entity_number: 3, code: "machine:no-recipe" }]);
        for (const machine of [gear, cable]) {
            const cut = run(text, { selection: [machine.entity_number] });
            expect(cut.selection?.units).toEqual([machine.entity_number]);
            expect(numbers(cut, "machines")).toEqual([machine.entity_number]);
            expect(cut.machines).toMatchObject([{ recipe: { name: machine.recipe, quality: "normal" }, position: machine.position }]);
            expect(cut.entities.some(e => e.entity_number === 3)).toBe(false);
            expect(cut.whole).toMatchObject({ layout: whole.layout, machines: whole.machines, entities: whole.entities });
        }
    });

    it("returns the whole paste for a direct or stale request for a section without rows", () => {
        const request = run(text, { selection: [3] });
        expect(request.selection).toBeNull();
        expect(request).toEqual(run(text));
        expect(run(text, { selection: [1, 3] })).toEqual(run(text, { selection: [1] }));
    });

    it("offers only the whole paste when only one section has a row", () => {
        const single = blueprint([gear, no_recipe]);
        const whole = run(single);
        expect(whole.parts).toEqual([]);
        expect(run(single, { selection: [1] })).toEqual(whole);
    });

    it("makes a drill and furnace section selectable when an ore answer gives it a machine row", () => {
        const pending = blueprint([gear, cable,
            { ...no_recipe, name: "electric-furnace" },
            { entity_number: 4, name: "electric-mining-drill", position: { x: 15.5, y: 4.5 } },
        ]);
        const before = run(pending);
        expect(before.parts.map(part => part.key)).toEqual([1, 2]);
        expect(before.questions.map(question => question.key)).toContain("drill-ore:4");
        expect(run(pending, { selection: [4] })).toEqual(before);
        const answers: ImportInputs["answers"] = { "drill-ore:4": { name: "iron-ore", quality: "normal" } };
        const after = run(pending, { answers });
        expect(after.parts.map(part => part.key)).toEqual([1, 2, 3]);
        expect(after.units.find(unit => unit.key === 3)).toMatchObject({ machines: [3], drills: [4] });
        const cut = run(pending, { answers, selection: [4] });
        expect(cut.selection?.units).toEqual([3]);
        expect(numbers(cut, "machines")).toEqual([3]);
    });

    it("keeps a rowless unit with its shared-belt section but cannot cut it alone", () => {
        const shared = blueprint([gear, { ...cable, position: { x: 12.5, y: 1.5 } },
            { ...no_recipe, position: { x: 5.5, y: 1.5 } },
            { entity_number: 4, name: "inserter", position: { x: 1.5, y: 3.5 } },
            { entity_number: 5, name: "inserter", position: { x: 5.5, y: 3.5 } },
            ...[1.5, 2.5, 3.5, 4.5, 5.5].map((x, index) =>
                ({ entity_number: 10 + index, name: "transport-belt", position: { x, y: 4.5 }, direction: 4 })),
        ]);
        const whole = run(shared);
        expect(whole.parts).toEqual([{ key: 1, units: [1, 3] }, { key: 2, units: [2] }]);
        expect(run(shared, { selection: [3] }).selection).toBeNull();
        const cut = run(shared, { selection: [1, 3] });
        expect(cut.selection?.units).toEqual([1, 3]);
        expect(numbers(cut, "machines")).toEqual([1]);
        expect(cut.layout.not_clocked).toMatchObject([{ entity_number: 3, code: "machine:no-recipe" }]);
    });
});

describe("parts and canonical unit selections", () => {
    it("marks a section as copies only when every member has the same modeled signature", () => {
        const first = assembler(10, 1.5, 1.5, "iron-gear-wheel");
        const second = assembler(20, 6.5, 1.5, "iron-gear-wheel");
        const other = assembler(30, 11.5, 1.5, "copper-cable");
        const same = entitiesBlueprint([first, second, other]);
        expect(run(same).parts).toEqual([{ key: 10, units: [10, 20], copies: 2 }, { key: 30, units: [30] }]);
        expect(run(same, { selection: [10, 20] }).parts).toEqual(run(same).parts);
        const slower = entitiesBlueprint([first, { ...second, name: "assembling-machine-1" }, other]);
        expect(run(slower).parts).toEqual([{ key: 10, units: [10, 20] }, { key: 30, units: [30] }]);
    });

    it("keeps groups when only one has an inserter to an output chest", () => {
        const made = run(entitiesBlueprint([
            assembler(10, 1.5, 1.5, "iron-gear-wheel"), assembler(20, 6.5, 1.5, "iron-gear-wheel"),
            assembler(30, 11.5, 1.5, "copper-cable"), arm(40, 1.5, 3.5), entity(41, "steel-chest", 1.5, 4.5),
        ]));
        expect(made.units[0]).toMatchObject({ machines: [10], chests: [41], inserters: [40] });
        expect(numbers(made, "inserters")).toContain(40);
        expect(made.parts).toEqual([{ key: 10, units: [10, 20] }, { key: 30, units: [30] }]);
    });

    it("keeps groups when the machines of a physical group have no exact modeled match", () => {
        const made = run(entitiesBlueprint([
            assembler(10, 1.5, 1.5, "iron-gear-wheel"), assembler(20, 6.5, 1.5, "iron-gear-wheel"),
            assembler(30, 11.5, 1.5, "copper-cable"), arm(40, 1.5, 3.5), arm(50, 6.5, 3.5),
            entity(41, "assembling-machine-2", 1.5, 5.5), entity(51, "assembling-machine-2", 6.5, 5.5),
        ]));
        expect(made.units.slice(0, 2).map(unit => unit.machines)).toEqual([[10, 41], [20, 51]]);
        expect(numbers(made, "machines")).toEqual([10, 20, 30]);
        expect(made.parts).toEqual([{ key: 10, units: [10, 20] }, { key: 30, units: [30] }]);
    });

    it("keeps the container a recycler places into, and what empties it, in the recycler's unit", () => {
        const recyclerSection = (n: number, x: number, bar?: number) => [
            source(n + 10, x + 0.5, -1.5, "iron-gear-wheel"), arm(n + 11, x + 0.5, -0.5),
            entity(n, "recycler", x + 1, 2, { direction: 8 }), entity(n + 2, "steel-chest", x + 1.5, 4.5, { bar }),
            arm(n + 3, x + 1.5, 5.5, 0, "iron-plate"),
            entity(n + 4, "infinity-chest", x + 1.5, 6.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
        ];
        const cable = [assembler(2, 12.5, 1.5, "copper-cable"), source(21, 12.5, -1.5, "copper-plate"), arm(22, 12.5, -0.5),
            arm(23, 12.5, 3.5), entity(24, "steel-chest", 12.5, 4.5)];
        const listsOf = (selection: number[]) => {
            const cut = run(entitiesBlueprint([...recyclerSection(1, 0), ...cable]), { selection });
            return ["machines", "inserters", "chests"].map(list => numbers(cut, list).sort((a, b) => a - b));
        };
        expect.soft(listsOf([2])).toEqual([[2], [22, 23], [21, 24]]);
        expect.soft(listsOf([1])).toEqual([[1], [4, 12], [3, 5, 11]]);
        const partsWith = (bar?: number) => run(entitiesBlueprint([...recyclerSection(1, 0), ...recyclerSection(31, 5, bar), ...cable])).parts;
        expect.soft(partsWith()).toEqual([{ key: 1, units: [1, 31], copies: 2 }, { key: 2, units: [2] }]);
        expect.soft(partsWith(1)).toEqual([{ key: 1, units: [1, 31] }, { key: 2, units: [2] }]);
    });

    it("pins the made build's original machine keys before answers and after answers", () => {
        for (const b of [run(), settle()]) {
            expect(b.units.map(u => u.key)).toEqual(keysets.flat());
            expect(b.parts.map(part => part.units)).toEqual(keysets);
            expect(b.parts.map(part => part.key)).toEqual([63, 100]);
            expect(b.units.map(u => u.machines)).toEqual(keysets.flat().map(n => [n]));
        }
    });
    it("merges producers on opposite lanes of the public build's common belt", () => {
        expect(settle(PUBLIC).parts).toEqual([{ key: 5, units: [5, 6] }, { key: 30, units: [30] }]);
    });
    it.each([
        "resources/config-samples/science/utility/utility-120-processing-unit-and-lds-on-one-belt.scaffold",
        "tests/game/mechanics/input-lane-gap/fixtures/gear-row-2-at-3.scaffold",
    ])("offers no picker for one part: %s", file => {
        const b = settle(textOf(file));
        expect(b.parts).toEqual([]);
        expect(b.units).toEqual([]);
    });
    it.each([[], [999999], [1], keysets.flat()].map(selection => ({ selection })))("normalises $selection to the unchanged whole paste", ({ selection }) => {
        expect(run(MADE, { selection })).toEqual(run());
    });
    it("takes a whole unit from any of its entities and removes unknowns and duplicates", () => {
        const unit = run().units.find(u => u.key === 63)!;
        expect(unit?.inserters.length).toBe(3);
        expect(run(MADE, { selection: [unit.inserters[0], 63, 99999, 1] }).selection?.units).toEqual([63]);
    });
    it.each(keysets)("cuts exactly the requested machines %j", (...selection) => {
        const { build: cut, answers } = settleRun(MADE, { selection });
        const whole = run(MADE, { answers });
        expect(numbers(cut, "machines")).toEqual(selection);
        expect(cut.selection?.units).toEqual(selection);
        expect(cut.selection?.parts).toEqual([selection[0]]);
        expect(cut.whole?.machines).toEqual(whole.machines);
        expect(cut.whole?.entities).toEqual(whole.entities);
        const removed = whole.units.filter(u => !selection.includes(u.key)).flatMap(u => [...u.machines, ...u.drills, ...u.chests, ...u.inserters]);
        expect(cut.entities.filter(e => removed.includes(e.entity_number))).toEqual([]);
        const outside = whole.entities.filter(e => !whole.units.some(u => [...u.machines, ...u.drills, ...u.chests, ...u.inserters].includes(e.entity_number)));
        expect(outside.every(e => cut.entities.some(k => k.entity_number === e.entity_number))).toBe(true);
    });
    it("cuts a sub-part and treats its circuit output as the target", () => {
        const cut = settle(MADE, { selection: [68, 63] });
        expect(numbers(cut, "machines")).toEqual([63, 68]);
        expect(cut.selection?.units).toEqual([63, 68]);
        expect(inputLane(cut)).toMatchObject({ role: "drops", item: { name: "advanced-circuit", quality: "normal" }, target: true });
        expect(cut.suggested_target?.target.item).toEqual({ name: "advanced-circuit", quality: "normal" });
    });
    it("treats a mixed cross-part lane as closed after both outside suppliers and consumers are removed", () => {
        const cut = settle(MADE, { selection: [100, 78, 73] });
        expect(numbers(cut, "machines")).toEqual([73, 78, 100]);
        expect(cut.selection?.parts).toEqual([63, 100]);
        expect(inputLane(cut)).toBeUndefined();
        expect(cut.questions.find(q => q.key === "lane-export:24:2")).toBeUndefined();
        expect(beltLane(cut)?.supply_rate).toBeUndefined();
        expect(beltLane(cut)?.consumption_per_second).toBeUndefined();
    });
    it("preserves the whole's shared beacon effects on both sides of the cut", () => {
        const whole = settle(BEACON);
        expect(whole.speeds.filter(s => s.list === "machines" && s.beacons > 0).length).toBeGreaterThanOrEqual(2);
        for (const selection of keysets) {
            const cut = settle(BEACON, { selection });
            expect(numbers(cut, "machines")).toEqual(selection);
            expect(cut.entities.filter(e => e.name === "beacon")).toEqual(whole.entities.filter(e => e.name === "beacon"));
            for (const n of selection) {
                const machine = (b: ImportBuild) => b.machines.find(m => m.id === b.entities.find(e => e.entity_number === n)?.row?.id)!;
                expect(machine(cut).crafting_speed).toBe(machine(whole).crafting_speed);
                expect(machine(cut).productivity).toBe(machine(whole).productivity);
            }
        }
    });
    it("takes a buffer chest's whole unit by its entity number", () => {
        const raw = JSON.parse(pako.inflate(Buffer.from(MADE.slice(1), "base64"), { toText: true }));
        raw.blueprint.entities.find((e: { entity_number: number }) => e.entity_number === 66).name = "steel-chest";
        const b = run(encode(raw), { selection: [66] });
        expect(b.selection?.units).toEqual([63]);
        expect(b.units.find(u => u.key === 63)?.chests).toEqual([66]);
        // The chest's unknown item can keep its config row out; it still belongs to, and is kept with, this unit.
        expect(b.entities.some(e => e.entity_number === 66)).toBe(true);
    });
    it("keeps drill labels while removing another unit's drill from the cut layout", () => {
        const text = encode({ blueprint: { item: "blueprint", version: 562949957025793, entities: [
            { entity_number: 1, name: "electric-furnace", position: { x: 1.5, y: 1.5 } },
            { entity_number: 2, name: "electric-furnace", position: { x: 11.5, y: 1.5 } },
            { entity_number: 3, name: "electric-mining-drill", position: { x: 1.5, y: 4.5 } },
            { entity_number: 4, name: "electric-mining-drill", position: { x: 11.5, y: 4.5 } },
        ] } });
        const answers: ImportInputs["answers"] = { "drill-ore:3": { name: "iron-ore", quality: "normal" }, "drill-ore:4": { name: "copper-ore", quality: "normal" } };
        const whole = run(text, { answers });
        expect(whole.units.map(u => u.drills)).toEqual([[3], [4]]);
        const cut = run(text, { answers, selection: [4] });
        expect(cut.selection?.units).toEqual([2]);
        expect(numbers(cut, "drills")).toEqual([4]);
        expect(cut.layout.drills.map(d => [d.entity_number, d.place])).toEqual([[4, 2]]);
        const open = run(text, { selection: [4] });
        expect(open.questions.find(q => q.key === "drill-ore:4")?.subject.label).toBe("Drill 2");
    });
    it("keeps a pending-ore drill and furnace in their physical unit before and after the ore answer", () => {
        const raw = JSON.parse(pako.inflate(Buffer.from(MADE.slice(1), "base64"), { toText: true }));
        const at = raw.blueprint.entities.findIndex((e: { entity_number: number }) => e.entity_number === 66);
        raw.blueprint.entities[at] = { entity_number: 66, name: "electric-furnace", position: { x: -2.5, y: 1.5 } };
        raw.blueprint.entities.push({ entity_number: 200, name: "electric-mining-drill", position: { x: -5.5, y: 1.5 }, direction: 4 });
        const text = encode(raw);
        const answer_sets: ImportInputs["answers"][] = [{}, { "drill-ore:200": { name: "iron-ore", quality: "normal" } }];
        for (const answers of answer_sets) {
            const whole = run(text, { answers });
            expect(whole.notes.filter(n => n.code === "world:overlap" || n.code === "world:off-grid")).toEqual([]);
            const unit = whole.units.find(u => u.key === 63);
            expect(unit?.machines).toEqual([63, 66]);
            expect(unit?.drills).toEqual([200]);
            expect(unit?.inserters).toContain(67);
            for (const member of [63, 66, 67, 200]) {
                const cut = run(text, { answers, selection: [member] });
                expect(cut.selection?.units).toEqual([63]);
                expect(cut.entities.filter(e => [63, 66, 67, 200].includes(e.entity_number)).map(e => e.entity_number)).toEqual([63, 66, 67, 200]);
                expect(cut.questions.some(q => q.key === "drill-ore:200")).toBe(answers["drill-ore:200"] === undefined);
            }
            const other = run(text, { answers, selection: [100] });
            expect(other.selection?.units).toEqual([100]);
            expect(other.entities.filter(e => [63, 66, 67, 200].includes(e.entity_number))).toEqual([]);
            expect(other.questions.some(q => q.key === "drill-ore:200")).toBe(false);
        }
    });
});

describe("cut lane protocol", () => {
    it("carries known lane items, retaining the empty lane's ordinary question", () => {
        const b = run(MADE, { selection: [100] });
        expect(inputLane(b)).toMatchObject({ role: "takes", item: { name: "advanced-circuit", quality: "normal" }, capacity: 120, supply_key: "lane-supply:24:2" });
        expect(b.questions.filter(q => q.kind === "lane-item").map(q => q.key)).toContain("lane-item:24:1");
        expect(b.questions.map(q => q.key)).not.toContain("lane-item:24:2");
    });
    it("uses the current research for lane capacity: turbo stacks 4 then stacks 1", () => {
        expect(inputLane(settle(MADE, { selection: [100] }))?.capacity).toBe(120);
        const research = { ...RESEARCH, bonuses: { ...RESEARCH.bonuses, belt_stack_size_bonus: 0 } };
        expect(inputLane(settle(MADE, { selection: [100], research }))?.capacity).toBe(30);
    });
    it.each(["", "0", "-1", "NaN", "Infinity"])("ignores invalid supply %s", answer => {
        expect(beltLane(settle(MADE, { selection: [100], answers: { "lane-supply:24:2": answer } }))?.supply_rate).toBeUndefined();
    });
    it("writes positive supply, including above capacity, only on a taking lane", () => {
        expect(beltLane(settle(MADE, { selection: [100], answers: { "lane-supply:24:2": "150" } }))?.supply_rate).toBe(150);
        for (const selection of [[63, 68], [73, 78, 100], undefined]) {
            expect(beltLane(settle(MADE, { selection, answers: { "lane-supply:24:2": "12" } }))?.supply_rate).toBeUndefined();
        }
    });
    it("asks only the public cut's non-target output, applying and then dropping an export answer when its target changes", () => {
        const b = run(PUBLIC, { selection: [5], setpoint: { item: { name: "iron-gear-wheel", quality: "normal" } } });
        const q = b.questions.find(q => q.kind === "lane-export")!;
        expect(q?.subject.item).toEqual({ name: "copper-plate", quality: "normal" });
        const cut = settle(PUBLIC, { selection: [5], setpoint: { item: { name: "iron-gear-wheel", quality: "normal" } }, answers: { [q.key]: "17" } });
        const lane = cut.selection!.lanes.find(l => sameItem(l.item, fixtureItem('copper-plate')))!;
        expect(beltLane(cut, lane.line, lane.lane)?.consumption_per_second).toBe(17);
        expect(cut.belts.find(b => b.id === cut.layout.lines.find(l => l.first === lane.line)?.belt)?.strategy).toBe("export");
        const changed = settle(PUBLIC, { selection: [5], setpoint: { item: { name: "copper-plate", quality: "normal" } }, answers: { [q.key]: "17" } });
        expect(beltLane(changed, lane.line, lane.lane)?.consumption_per_second).toBeUndefined();
        expect(run(PUBLIC).questions.filter(q => q.kind === "lane-export")).toEqual([]);
        expect(settle(PUBLIC, { selection: [30] }).selection?.lanes.filter(l => l.role === "takes" && l.place === 1).map(l => l.lane)).toEqual([1, 2]);
    });
    it("uses each cut's suggestion unless the user has chosen an item", () => {
        expect(settle(MADE, { selection: keysets[0] }).suggested_target?.target.item).toEqual({ name: "advanced-circuit", quality: "normal" });
        expect(settle(MADE, { selection: keysets[1] }).suggested_target?.target.item).toEqual({ name: "chemical-science-pack", quality: "normal" });
        const cut = run(MADE, { selection: keysets[0], setpoint: { item: { name: "chemical-science-pack", quality: "normal" } } });
        expect(inputLane(cut)?.target).toBe(false);
        expect(cut.questions.map(q => q.key)).toContain("lane-export:24:2");
    });
    it.each([MADE, PUBLIC])("keeps whole belt labels while sharing follows only the cut's arms", text => {
        const whole = run(text, { setpoint: { copies: 2 } });
        const cut = run(text, { selection: [text === MADE ? 63 : 30], setpoint: { copies: 2 } });
        expect(cut.selection).not.toBeNull();
        for (const line of cut.layout.lines) expect(line.place).toBe(whole.layout.lines.find(l => l.first === line.first)?.place);
        const reached = new Set(cut.layout.inserter_lines.flatMap(i => [i.source_line, i.sink_line]).filter(n => n !== null));
        expect(cut.questions.filter(q => q.kind === "lane-sharing").map(q => q.subject.entity_number)).toEqual([...reached].sort((a, b) => a! - b!));
        expect(whole.questions.filter(q => q.kind === "lane-sharing").length).toBeGreaterThanOrEqual(reached.size);
        if (text === MADE) expect(whole.questions.filter(q => q.kind === "lane-sharing").length).toBeGreaterThan(reached.size);
        for (const q of cut.questions) expect(q.subject.label).toBe(`Belt ${whole.layout.lines.find(l => l.first === q.subject.entity_number)?.place}`);
        for (const lane of cut.selection!.lanes) expect(lane.place).toBe(whole.layout.lines.find(l => l.first === lane.line)?.place);
    });
    it("ignores a beacon entity as a requested unit", () => {
        const whole = run(BEACON);
        const beacon = whole.entities.find(e => e.name === "beacon")!;
        expect(run(BEACON, { selection: [beacon.entity_number] })).toEqual(whole);
    });
    it("keeps machine-free drill/chest groups and belt-to-belt arms in every cut", () => {
        const raw = JSON.parse(pako.inflate(Buffer.from(MADE.slice(1), "base64"), { toText: true }));
        raw.blueprint.entities.push(
            { entity_number: 200, name: "electric-mining-drill", position: { x: -20.5, y: 1.5 }, direction: 0 },
            { entity_number: 201, name: "steel-chest", position: { x: -20.5, y: -0.5 } },
            { entity_number: 202, name: "stack-inserter", position: { x: 0.5, y: -1.5 }, direction: 8 },
            { entity_number: 203, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
        );
        const text = "0" + Buffer.from(pako.deflate(JSON.stringify(raw))).toString("base64");
        const cut = run(text, { selection: [100] });
        expect(cut.selection?.units).toEqual([100]);
        expect(cut.entities.filter(e => e.entity_number >= 200).map(e => e.entity_number)).toEqual([200, 201, 202, 203]);
        expect(cut.units.flatMap(u => [...u.drills, ...u.chests, ...u.inserters])).not.toContain(200);
    });
    it("omits an independent supply inserter without calling its belt a boundary of the selected units", () => {
        const raw = JSON.parse(pako.inflate(Buffer.from(MADE.slice(1), "base64"), { toText: true }));
        raw.blueprint.entities.push(
            { entity_number: 200, name: "infinity-chest", position: { x: -30.5, y: 0.5 }, infinity_settings: { filters: [{ name: "iron-plate", count: 100, index: 1, mode: "at-least" }] } },
            { entity_number: 201, name: "stack-inserter", position: { x: -29.5, y: 0.5 }, direction: 12 },
            { entity_number: 202, name: "turbo-transport-belt", position: { x: -28.5, y: 0.5 }, direction: 8 },
        );
        const cut = run(encode(raw), { selection: [100, 105, 110] });
        expect(cut.selection?.units).toEqual([100, 105, 110]);
        expect(cut.entities.filter(e => e.entity_number >= 200).map(e => e.entity_number)).toEqual([200, 201, 202]);
        expect(numbers(cut, "inserters")).not.toContain(201);
        expect(cut.units.flatMap(u => [...u.machines, ...u.drills, ...u.chests, ...u.inserters]).filter(n => n >= 200)).toEqual([]);
        expect(cut.selection?.lanes.filter(l => l.line === 202)).toEqual([]);
        expect(cut.questions.filter(q => q.key.startsWith("lane-export:202:"))).toEqual([]);
        expect(cut.selection?.lanes).toEqual(run(MADE, { selection: [100, 105, 110] }).selection?.lanes);
    });
});
