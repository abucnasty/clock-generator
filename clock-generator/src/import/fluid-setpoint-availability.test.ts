import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import type { FactorioData } from "../data/factorio-data-types";
import { ConfigSchema } from "../config/schema";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportInputs } from "./index";

const data: FactorioData = JSON.parse(readFileSync(resolve(__dirname, "../../resources/data-filtered.json"), "utf8"));
const research: ImportInputs["research"] = JSON.parse(readFileSync(resolve(__dirname, "./fixtures/parts/all-research.json"), "utf8"));

it("explains why an oil refinery cannot suggest petroleum gas as its setpoint", () => {
    const recipe = "basic-oil-processing";
    const item = "petroleum-gas";
    const entities = [{ entity_number: 1, name: "oil-refinery", position: { x: 0.5, y: 0.5 }, recipe }];
    const text = "0" + deflateSync(JSON.stringify({ blueprint: { entities } })).toString("base64");
    const build = importBlueprint(text, { research, answers: {} }, data);
    const refusal = { code: "unsupported-fluid-output", recipe, item: itemRef(item) };
    expect(build).toMatchObject({
        kind: "build", suggested_target: null, setpoint_refusal: { code: "unsupported-fluid-recipe", recipe },
    });
    if (build.kind !== "build") throw new Error(build.problem);
    const result = ConfigSchema.safeParse({
        machines: build.machines, inserters: [], belts: [], chests: [],
        setpoint: { item: itemRef(item), items_per_second: 1, copies: 1 },
    });
    expect(result.error?.issues).toContainEqual(expect.objectContaining({
        path: ["setpoint", "item"], params: { reason: refusal },
    }));
});

it.each([
    ["oil-refinery", "basic-oil-processing", "petroleum-gas"],
    ["chemical-plant", "sulfuric-acid", "sulfuric-acid"],
    ["oil-refinery", "advanced-oil-processing", "light-oil"],
])("points to the %s recipe %s for a setpoint from another machine", (name, recipe, fluid) => {
    const entities = [
        { entity_number: 1, name, position: { x: 0.5, y: 0.5 }, recipe },
        { entity_number: 2, name: "assembling-machine-3", position: { x: 6.5, y: 0.5 }, recipe: "iron-gear-wheel" },
    ];
    const text = "0" + deflateSync(JSON.stringify({ blueprint: { entities } })).toString("base64");
    for (const [target, refusal] of [
        ["iron-gear-wheel", { code: "unsupported-fluid-recipe", recipe }],
        [fluid, { code: "unsupported-fluid-output", recipe, item: itemRef(fluid) }],
    ] as const) {
        const item = itemRef(target);
        const build = importBlueprint(text, { research, answers: {}, setpoint: { item } }, data);
        expect(build).toMatchObject({ kind: "build", setpoint_refusal: refusal });
        if (build.kind !== "build") throw new Error(build.problem);
        const result = ConfigSchema.safeParse({
            machines: build.machines, inserters: [], belts: [], chests: [],
            setpoint: { item, items_per_second: 1, copies: 1 },
        });
        expect(result.error?.issues).toContainEqual(expect.objectContaining({
            path: ["setpoint", "item"], params: { reason: refusal },
        }));
    }
});
