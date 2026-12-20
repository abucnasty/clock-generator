import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { importBlueprint, type ImportInputs } from "./index";
import { FactorioDataService } from "../data/factorio-data-service";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { ConfigSchema } from "../config/schema";
import { validateConfig } from "../crafting/plan/validate-config";
import { quiet } from "../crafting/generate-blueprint-test-helpers";

const data: FactorioData = JSON.parse(readFileSync(resolve(__dirname, "../../resources/data-filtered.json"), "utf8"));
const research: ImportInputs["research"] = JSON.parse(readFileSync(resolve(__dirname, "./fixtures/parts/all-research.json"), "utf8"));
const at = (name: string, x: number, y: number, direction = 0, extra = {}) => ({ name, position: { x, y }, direction, ...extra });
const belt = (x: number, y: number, direction: number) => at("turbo-transport-belt", x, y, direction);
const arm = (x: number, y: number, direction: number) => at("stack-inserter", x, y, direction, { quality: "legendary" });
const foundry = (x: number, y: number, recipe: string) => at("foundry", x, y, 0, { recipe });

// The two foundries drop onto opposite incoming lanes. Each branch side-loads onto a separate lane of belt 9.
const merge = [
    foundry(0.5, -1.5, "casting-iron-gear-wheel"), arm(0.5, 0.5, 0),
    belt(0.5, 1.5, 4), belt(1.5, 1.5, 8),
    foundry(0.5, 6.5, "casting-steel"), arm(0.5, 4.5, 8),
    belt(0.5, 3.5, 4), belt(1.5, 3.5, 0),
    belt(1.5, 2.5, 4),
];

function paste(with_pipe = false, prototypes = data) {
    return importEntities([
        ...merge, at("turbo-splitter", 2.5, 3, 4),
        belt(3.5, 2.5, 4), belt(4.5, 2.5, 4),
        arm(4.5, 1.5, 8), at("assembling-machine-3", 4.5, -0.5, 0, { recipe: "engine-unit" }),
        arm(4.5, -2.5, 8), at("infinity-chest", 4.5, -3.5, 0, { infinity_settings: { remove_unfiltered_items: true } }),
        arm(6.5, -0.5, 4), at("infinity-chest", 7.5, -0.5, 0, {
            infinity_settings: { filters: [{ index: 1, name: "pipe", count: 100, mode: "at-least" }] },
        }),
        ...(with_pipe ? [foundry(-3.5, -1.5, "casting-pipe"), arm(-3.5, 0.5, 0),
            ...[-3.5, -2.5, -1.5, -0.5].map(x => belt(x, 1.5, 4))] : []),
    ], {}, prototypes);
}

function importEntities(placed: ReturnType<typeof at>[], inputs: Partial<ImportInputs> = {}, prototypes = data, wires: number[][] = []) {
    const entities = placed.map((entity, index) => ({ ...entity, entity_number: index + 1 }));
    const text = "0" + deflateSync(JSON.stringify({ blueprint: { entities, wires } })).toString("base64");
    const build = importBlueprint(text, { research, answers: {}, ...inputs }, prototypes);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
}

it("reads each merged lane at the outlet and keeps both foundry feeds through the splitter", () => {
    const build = paste();
    expect(build.questions).toEqual([]);
    const belt_ids = [3, 11].map(first => build.layout.lines.find(line => line.first === first)?.belt);
    for (const id of belt_ids) {
        expect(build.belts.find(b => b.id === id)?.lanes.map(lane => lane.ingredient)).toEqual([itemRef("iron-gear-wheel"), itemRef("steel-plate")]);
    }
    const pickup = build.inserters.find(inserter => inserter.source.type === "belt" && inserter.source.id === belt_ids[1]);
    expect(pickup?.source).toMatchObject({
        splitter_feeds: [
            expect.objectContaining({ belt: belt_ids[0], lane: 1, item: itemRef("iron-gear-wheel") }),
            expect.objectContaining({ belt: belt_ids[0], lane: 2, item: itemRef("steel-plate") }),
        ],
    });
    const config = ConfigSchema.parse({
        setpoint: { item: itemRef("engine-unit"), items_per_second: 0.125, copies: 1 },
        machines: build.machines, inserters: build.inserters, belts: build.belts, chests: build.chests,
    });
    const plan = validateConfig(config, { logger: quiet }).transfer_plan;
    for (const item of ["iron-gear-wheel", "steel-plate"]) {
        expect(plan.entities).toContainEqual(expect.objectContaining({
            item_transfers: [expect.objectContaining({ item_name: itemRef(item), numerator: 1, denominator: 1 })],
        }));
    }
});

it("offers possible machine drops that the taker's recipe does not name", () => {
    const first = data.recipe["casting-iron-gear-wheel"];
    const second = data.recipe["casting-steel"];
    const build = paste(false, { ...data, recipe: { ...data.recipe,
        "casting-iron-gear-wheel": { ...first, results: [...first.results, { type: "item", name: "copper-cable", amount: 1 }] },
        "casting-steel": { ...second, results: [...second.results, { type: "item", name: "iron-plate", amount: 1 }] },
    } });
    expect(build.questions).toContainEqual(expect.objectContaining({
        key: "lane-item:11:1", candidates: expect.arrayContaining([itemRef("copper-cable"), itemRef("iron-gear-wheel")]),
    }));
    expect(build.questions).toContainEqual(expect.objectContaining({
        key: "lane-item:11:2", candidates: expect.arrayContaining([itemRef("iron-plate"), itemRef("steel-plate")]),
    }));
});

it("offers both products that reach the ambiguous lane and settles the other lane", () => {
    const build = paste(true);
    expect(build.questions.map(question => [question.key, question.candidates])).toEqual([
        ["lane-item:3:1", [itemRef("iron-gear-wheel"), itemRef("pipe")]],
        ["lane-item:11:1", [itemRef("iron-gear-wheel"), itemRef("pipe")]],
    ]);
});

it("keeps the cut's output lane and its terminal on the side of the merged outlet that the drop reaches", () => {
    const item = itemRef("iron-gear-wheel");
    const build = importEntities([...merge, belt(2.5, 2.5, 4)], { product: item });
    expect(build.selection).toMatchObject({
        product: item, units: [1], lanes: [
            { line: 3, lane: 1, role: "drops", item, target: true, terminal_lanes: [{ lane: 1 }] },
        ],
    });
});

it("keeps a co-product route that starts on a different physical lane from its merged outlet lane", () => {
    const gear = data.recipe["casting-iron-gear-wheel"];
    const prototypes: FactorioData = { ...data, recipe: { ...data.recipe, "casting-iron-gear-wheel": {
        ...gear, results: [...gear.results, { type: "item", name: "copper-cable", amount: 1 }],
    } } };
    const branch = [...merge];
    branch[1] = at("stack-inserter", 0.5, 0.5, 0, {
        quality: "legendary", use_filters: true, filters: [{ index: 1, name: "copper-cable" }],
    });
    const entities = [...branch, belt(2.5, 2.5, 4),
        at("assembling-machine-3", 9.5, 0.5, 0, { recipe: "copper-cable" }),
    ];
    FactorioDataService.initialize(prototypes);
    try {
        const build = importEntities(entities, {}, prototypes);
        expect(build.products).toContainEqual({ item: itemRef("copper-cable"), units: [1, 11] });
    } finally {
        FactorioDataService.initialize(data);
    }
});

it("does not let an unread wired drop on one branch unsettle the other outlet lane", () => {
    const branch = [...merge];
    branch[0] = at("foundry", 0.5, -1.5, 0, { recipe: "casting-iron-gear-wheel", control_behavior: { set_recipe: true } });
    const build = importEntities([...branch, belt(2.5, 2.5, 4), at("constant-combinator", 2.5, -1.5)], {}, data, [[11, 1, 1, 1]]);
    expect(build.notes).toContainEqual(expect.objectContaining({ entity_number: 1, code: "circuit:wired-recipe" }));
    expect(build.questions).toEqual([]);
    const belt_id = build.layout.lines.find(line => line.first === 3)?.belt;
    expect(build.belts.find(belt => belt.id === belt_id)?.lanes.map(lane => lane.ingredient)).toContainEqual(itemRef("steel-plate"));
});
