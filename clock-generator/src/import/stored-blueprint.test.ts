import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, storedBlueprint, type ImportBuild, type ImportInputs } from "./index";

const RESOURCES = path.resolve(__dirname, "../../resources");
const SAMPLES = path.join(RESOURCES, "config-samples");
const DATA = JSON.parse(fs.readFileSync(path.join(RESOURCES, "data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const COMBINATORS = ["arithmetic-combinator", "decider-combinator", "constant-combinator", "selector-combinator"];
const LISTS = ["machines", "drills", "inserters", "belts", "chests"] as const;

type Raw = Record<string, unknown>;
type RawEntity = Raw & { entity_number: number; name: string };
type RawBlueprint = Raw & { entities: RawEntity[]; wires?: number[][] };

const encode = (blueprint: Raw) => encodeBlueprintFileBrowser({ blueprint } as never);
const decode = (text: string) => decodeBlueprintFileBrowser(text).blueprint as unknown as RawBlueprint;
const isPower = (wire: number[]) => wire[1] >= 5;

function run(text: string, change: Partial<ImportInputs> = {}): ImportBuild {
    const build = importBlueprint(text, { research: RESEARCH, answers: {}, ...change }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
}

/** The import of a text once each question has an answer, and those answers */
function settle(text: string): { build: ImportBuild; answers: ImportInputs["answers"] } {
    const answers: Record<string, ImportInputs["answers"][string]> = {};
    for (let round = 0; round < 30; round++) {
        const build = run(text, { answers });
        const open = build.questions.filter(question => !(question.key in answers));
        if (open.length === 0) return { build, answers };
        for (const { key, kind, candidates } of open) answers[key] = kind === "lane-export" ? "10" : candidates[0] ?? null;
    }
    throw new Error("questions did not settle");
}

const listsOf = (build: ImportBuild) => Object.fromEntries(LISTS.map(list => [list, build[list]]));

const samples = (fs.readdirSync(SAMPLES, { recursive: true }) as string[]).filter(file => /\.(scaffold|blueprint)$/.test(file)).sort();

describe("the stored blueprint of a sample", () => {
    it.each(samples)("%s imports to the same lists, with only its circuits gone", file => {
        const text = fs.readFileSync(path.join(SAMPLES, file), "utf8").trim();
        const { build, answers } = settle(text);
        const stored = storedBlueprint(text, build);

        expect(listsOf(run(stored, { answers }))).toEqual(listsOf(build));
        const pasted = decode(text);
        expect(decode(stored)).toEqual({
            ...pasted,
            entities: pasted.entities.filter(entity => !COMBINATORS.includes(entity.name))
                .map(entity => Object.fromEntries(Object.entries(entity).filter(([key]) => key !== "control_behavior"))),
            ...(pasted.wires && { wires: pasted.wires.filter(isPower) }),
        });
    });
});

const at = (entity_number: number, name: string, x: number, y: number, more: Raw = {}): RawEntity => ({ entity_number, name, position: { x, y }, ...more });
const source = (n: number, x: number, item: string) => at(n, "infinity-chest", x, -1.5, {
    infinity_settings: { filters: [{ index: 1, name: item, count: 50, mode: "at-least" }] },
});
/** Two units: gears (1) into a wagon (14), cable (2) into a wagon (24); the rest is in no unit */
const wagon = (n: number, x: number) => at(n, "cargo-wagon", x, 7, { orientation: 0, inventory: null });
const PASTE: RawBlueprint = {
    item: "blueprint", label: "two parts", description: "kept", version: 562954248388608,
    icons: [{ index: 1, signal: { name: "iron-gear-wheel" } }], "snap-to-grid": { x: 40, y: 20 }, "absolute-snapping": true,
    entities: [
        at(1, "assembling-machine-2", 1.5, 1.5, { recipe: "iron-gear-wheel", mirror: true, quality: "rare", control_behavior: { read_contents: true },
            items: [{ id: { name: "speed-module" }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } }] }),
        source(11, 1.5, "iron-plate"), at(12, "fast-inserter", 1.5, -0.5), at(13, "fast-inserter", 1.5, 3.5, {
            use_filters: true, filters: [{ index: 1, name: "iron-gear-wheel" }], control_behavior: { circuit_enabled: true } }),
        wagon(14, 1.5),
        at(2, "assembling-machine-2", 9.5, 1.5, { recipe: "copper-cable" }),
        source(21, 9.5, "copper-plate"), at(22, "fast-inserter", 9.5, -0.5), at(23, "fast-inserter", 9.5, 3.5),
        wagon(24, 9.5),
        at(50, "locomotive", 1.5, 14, { orientation: 0 }), at(51, "locomotive", 9.5, 14, { orientation: 0 }), at(52, "fluid-wagon", 38.5, 14, { orientation: 0 }),
        at(60, "medium-electric-pole", 5.5, 1.5), at(61, "medium-electric-pole", 5.5, 8.5),
        at(62, "small-lamp", 6.5, 1.5, { control_behavior: { use_colors: true }, unread_key: { kept: true } }),
        at(63, "beacon", 25.5, 1.5), at(64, "pipe", 20.5, 5.5), at(65, "splitter", 21, 9.5), at(66, "fast-transport-belt", 30.5, 9.5, { control_behavior: {} }),
        ...COMBINATORS.map((name, i) => at(70 + i, name, 14.5 + i * 2, 1, { control_behavior: { sections: {} } })),
    ],
    wires: [[60, 5, 61, 5], [60, 1, 70, 1], [71, 3, 72, 4], [13, 2, 62, 2], [22, 1, 62, 1], [60, 5, 2, 5]],
    tiles: [{ name: "concrete", position: { x: 0, y: 0 } }],
    stock_connections: [{ stock: 14, front: 50 }, { stock: 24, front: 51 }, { stock: 50, back: 14 }, { stock: 51, front: 50, back: 24 }, { stock: 52, front: 24 }],
    schedules: [{ locomotives: [50, 51], schedule: { records: [{ station: "A" }] } }],
};
const TEXT = encode(PASTE);
const missing = (stored: string) => {
    const kept = new Set(decode(stored).entities.map(entity => entity.entity_number));
    return PASTE.entities.map(entity => entity.entity_number).filter(n => !kept.has(n));
};

describe("the stored blueprint of a paste", () => {
    it("keeps the whole paste but its circuits, field for field", () => {
        const { entities, ...rest } = PASTE;
        expect(decode(storedBlueprint(` ${TEXT}\n`, run(TEXT)))).toEqual({
            ...rest,
            entities: entities.filter(entity => entity.entity_number < 70).map(({ control_behavior, ...entity }) => entity),
            wires: [[60, 5, 61, 5], [60, 5, 2, 5]],
        });
    });

    it.each<[string, Partial<ImportInputs>]>([
        ["one part", { selection: [1] }],
        ["one product", { product: { name: "iron-gear-wheel", quality: "normal" } }],
    ])("leaves out exactly what the import of %s took out, and what refers to it", (_, change) => {
        const build = run(TEXT, change);
        expect(build.selection?.units).toEqual([1]);
        const stored = storedBlueprint(TEXT, build);
        // the machine, its inserters and its wagon; its infinity chest is in no unit, so it stays
        expect(missing(stored)).toEqual([2, 22, 23, 24, 70, 71, 72, 73]);
        const { wires, stock_connections, schedules } = decode(stored);
        expect({ wires, stock_connections, schedules }).toEqual({
            wires: [[60, 5, 61, 5]],
            stock_connections: [{ stock: 14, front: 50 }, { stock: 50, back: 14 }, { stock: 51, front: 50 }, { stock: 52 }],
            schedules: PASTE.schedules,
        });
    });

    it("leaves out what the import took out though it is in no unit on offer", () => {
        // a recipe-less machine with its inserter: a unit of its own that the import does not offer
        const idle = [at(3, "assembling-machine-2", 35.5, 1.5), source(31, 35.5, "coal"), at(32, "fast-inserter", 35.5, -0.5)];
        const text = encode({ ...PASTE, entities: [...PASTE.entities, ...idle] });
        const build = run(text, { selection: [1] });
        expect(build.units.map(unit => unit.key)).toEqual([1, 2]);
        const kept = decode(storedBlueprint(text, build)).entities.map(entity => entity.entity_number);
        expect(kept).toContain(1);
        expect(kept.filter(n => [3, 32].includes(n))).toEqual([]);
    });
});

describe("the note that circuits were removed", () => {
    const plain = PASTE.entities.filter(entity => entity.entity_number < 70);
    const bare = plain.map(({ control_behavior, ...entity }) => entity);
    const noted = (entities: Raw[], wires?: unknown, change: Partial<ImportInputs> = {}) =>
        run(encode({ ...PASTE, entities, wires }), change).notes.filter(note => note.code === "circuit:removed");
    const once = [{ code: "circuit:removed", entity_number: 0, please_check: false }];

    it("comes once with circuit wires, also where a part without them is imported", () => {
        expect(noted(bare, [[60, 5, 61, 5], [22, 1, 23, 1], [22, 2, 23, 2]])).toEqual(once);
        expect(noted(bare, [[22, 1, 23, 1]], { selection: [1] })).toEqual(once);
    });

    it.each(COMBINATORS)("comes with only a %s", name => {
        expect(noted([...bare, at(70, name, 14.5, 1)])).toEqual(once);
    });

    it("does not come with only power wires, only an inserter condition, or none of these", () => {
        expect(noted(bare, [[60, 5, 61, 5]])).toEqual([]);
        expect(noted(plain)).toEqual([]);
        expect(noted(bare)).toEqual([]);
    });
});
