import fs from "node:fs";
import path from "node:path";
import pako from "pako";
import { expect, it } from "vitest";
import { parseConfig } from "../config/loader";
import { generateClockAlternatives } from "../crafting/alternatives";
import { clocksOfTasks } from "../crafting/generate-blueprint-test-helpers";
import { FactorioDataService } from "../data/factorio-data-service";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";
import { pasteConfigOf, summaryOf, type ClockSummary, type PasteAnswers } from "../../tests/import/paste-clock/paste-clock-helpers";

const ENGINE = path.resolve(__dirname, "../..");
const TEXT = fs.readFileSync(path.join(ENGINE, "src/import/fixtures/parts/chemical-blade.scaffold"), "utf8");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(ENGINE, "src/import/fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
function settled(supply?: string): ImportBuild {
    const answers: PasteAnswers = {
        "lane-item:83:1": { name: "engine-unit", quality: "normal" }, "lane-item:83:2": { name: "sulfur", quality: "normal" },
        ...(supply !== undefined && { "lane-supply:24:2": supply }),
    };
    for (let round = 0; round < 20; round++) {
        const build = importBlueprint(TEXT, { research: RESEARCH, answers, selection: [100, 105, 110] }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        if (build.questions.length === 0) return build;
        for (const q of build.questions) answers[q.key] = q.kind === "lane-export" ? "10" : q.kind === "lane-sharing" ? "per_copy" : q.candidates[0];
    }
    throw new Error("questions did not settle");
}

it("generates identical chemical-science cut clocks at capacity and one tenth capacity", async () => {
    const base = settled();
    expect(base.selection?.units).toEqual([100, 105, 110]);
    const capacity = base.selection!.lanes.find(l => l.line === 24 && l.lane === 2)!.capacity;
    expect(capacity).toBe(120); // All research, turbo belt, stacks 4: the stated rate below is 12/s.
    const results: { supply: number | null; clock: ClockSummary | null; refusal: string | null }[] = [];
    for (const supply of [undefined, String(capacity / 10)]) {
        const build = supply === undefined ? base : settled(supply);
        let clock: ClockSummary | null = null;
        let refusal: string | null = null;
        try {
            const config = await parseConfig(JSON.stringify(pasteConfigOf(build, { item: { name: "chemical-science-pack", quality: "normal" }, copies: 1, items_per_second: 0.5 })));
            clock = summaryOf(generateClockAlternatives(config, { logger: quiet }));
        } catch (error) {
            refusal = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        }
        results.push({ supply: supply === undefined ? null : Number(supply), clock, refusal });
        expect(clock !== null || (refusal !== null && refusal.length > 0)).toBe(true);
    }
    console.log(JSON.stringify({ capacity, results, equalClocks: results.every(r => r.clock !== null) ? JSON.stringify(results[0].clock) === JSON.stringify(results[1].clock) : null }));
    expect(results).toHaveLength(2);
    expect(results.map(r => r.refusal)).toEqual([null, null]);
    expect(results[0].clock).not.toBeNull();
    expect(results[1].clock).toEqual(results[0].clock);
});

const entity = (entity_number: number, name: string, x: number, y: number, fields: object = {}) =>
    ({ entity_number, name, position: { x, y }, ...fields });
const source = (n: number, x: number, y: number, item: string) => entity(n, "infinity-chest", x, y, {
    infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: item, count: 50, mode: "at-least" }] },
});
const arm = (n: number, x: number, y: number, direction: number, item?: string) => entity(n, "fast-inserter", x, y, {
    direction, ...(item !== undefined && { use_filters: true, filters: [{ index: 1, name: item }] }),
});
const sink = (n: number, x: number, y: number) =>
    entity(n, "infinity-chest", x, y, { infinity_settings: { remove_unfiltered_items: true } });
const unit = (n: number, x: number, item: string, input: string) => [
    entity(n, "assembling-machine-2", x, 1.5, { recipe: item }), source(n + 1, x, -1.5, input), arm(n + 2, x, -0.5, 0),
    arm(n + 3, x, 3.5, 0),
];
const gears = unit(1, 1.5, "iron-gear-wheel", "iron-plate");
const cable = unit(11, 7.5, "copper-cable", "copper-plate");
const independent = [...gears, sink(5, 1.5, 4.5), ...cable, sink(15, 7.5, 4.5)];
const shared = [
    ...gears, ...cable.map(e => ({
        ...e, position: { x: e.position.x, y: 9 - e.position.y },
        ...("direction" in e && { direction: 8 }),
    })),
    ...Array.from({ length: 10 }, (_, i) => entity(21 + i, "fast-transport-belt", i + 0.5, 4.5, { direction: 4 })),
];
const coproduct = [
    entity(1, "assembling-machine-2", 1.5, 1.5, { recipe: "iron-gear-wheel" }),
    entity(2, "assembling-machine-2", 7.5, 1.5, { recipe: "iron-stick" }),
    source(11, 4.5, -0.5, "iron-plate"), arm(12, 4.5, 0.5, 0), entity(13, "steel-chest", 4.5, 1.5),
    arm(14, 3.5, 1.5, 4), arm(15, 5.5, 1.5, 12),
    arm(21, 0.5, 3.5, 0, "iron-gear-wheel"),
    entity(22, "fast-transport-belt", 0.5, 4.5, { direction: 8 }),
    entity(27, "fast-transport-belt", 0.5, 5.5, { direction: 8 }),
    arm(23, 7.5, 3.5, 0, "iron-stick"),
    entity(24, "fast-transport-belt", 7.5, 4.5, { direction: 8 }),
    entity(28, "fast-transport-belt", 7.5, 5.5, { direction: 8 }),
    arm(25, 2.5, 3.5, 0, "iron-stick"), sink(26, 2.5, 4.5),
];
const gear = DATA.recipe["iron-gear-wheel"];
const COPRODUCT_DATA: FactorioData = { ...DATA, recipe: { ...DATA.recipe, "iron-gear-wheel": {
    ...gear, results: [...gear.results, { type: "item", name: "iron-stick", amount: 1, independent_probability: 0.25 }],
} } };
function voidRoute(n: number, x: number, recipe: string, fruit: string, item: string) {
    const seed = `${fruit}-seed`;
    return [
        entity(n, "biochamber", x, 3.5, { recipe }), source(n + 1, x, 0.5, fruit), arm(n + 2, x, 1.5, 0),
        source(n + 3, x, 6.5, "nutrients"), arm(n + 4, x, 5.5, 8), arm(n + 5, x + 2, 2.5, 12, item),
        arm(n + 8, x + 2, 4.5, 12, item), entity(n + 6, "recycler", x + 3.5, 2, { direction: 8 }),
        entity(n + 7, "recycler", x + 3.5, 6),
        arm(n + 9, x - 2, 3.5, 4, seed), sink(n + 10, x - 3, 3.5),
    ];
}
const voiding = [...voidRoute(1, 1.5, "jellynut-processing", "jellynut", "jelly"), ...voidRoute(21, 13.5, "yumako-processing", "yumako", "yumako-mash")];

it.each([
    { name: "independent", entities: independent, item: "iron-gear-wheel", rate: 0.5 },
    { name: "independent", entities: independent, item: "copper-cable", rate: 0.5 },
    { name: "shared belt", entities: shared, item: "iron-gear-wheel", rate: 0.5 },
    { name: "shared belt", entities: shared, item: "copper-cable", rate: 0.5 },
    { name: "co-product", entities: coproduct, item: "iron-gear-wheel", rate: 0.5, data: COPRODUCT_DATA },
    { name: "co-product", entities: coproduct, item: "iron-stick", rate: 0.5, data: COPRODUCT_DATA },
    { name: "void route", entities: voiding, item: "jelly", rate: 0.5, refused: true },
    { name: "void route", entities: voiding, item: "yumako-mash", rate: 0.5, refused: true },
])("checks generation of the $item cut of the $name paste", async ({ entities, item, rate, refused, data }) => {
    const text = "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: { item: "blueprint", entities } }))).toString("base64");
    if (data !== undefined) FactorioDataService.initialize(data);
    try {
        const product = itemRef(item);
        const inputs = { research: RESEARCH, answers: {}, product };
        let cut = importBlueprint(text, inputs, data ?? DATA);
        if (data !== undefined && cut.kind === "build") {
            const answers = Object.fromEntries(cut.questions.filter(q => q.kind === "lane-export").map(q => [q.key, "0.1"]));
            cut = importBlueprint(text, { ...inputs, answers }, data);
        }
        if (cut.kind !== "build") throw new Error(cut.problem);
        expect(cut.selection?.product).toEqual(product);
        expect(cut.questions).toEqual([]);
        const config = await parseConfig(JSON.stringify(pasteConfigOf(cut, { item: product, copies: 1, items_per_second: rate })));
        expect(config.setpoint.item).toEqual(product);
        const plan = () => clocksOfTasks(config);
        if (refused) expect(plan).toThrow("A clock for several sources of an item placed directly into a machine is not planned yet.");
        else expect(plan()[0]).toBeDefined();
    } finally {
        if (data !== undefined) FactorioDataService.initialize(DATA);
    }
});
