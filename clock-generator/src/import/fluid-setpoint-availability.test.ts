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
    expect(build).toMatchObject({ kind: "build", suggested_target: null, setpoint_refusal: refusal });
    if (build.kind !== "build") throw new Error(build.problem);
    for (const name of [recipe, item]) {
        const result = ConfigSchema.safeParse({
            machines: build.machines, inserters: [], belts: [], chests: [],
            setpoint: { item: itemRef(name), items_per_second: 1, copies: 1 },
        });
        expect(result.error?.issues).toContainEqual(expect.objectContaining({
            path: ["setpoint", "item"], params: { reason: refusal },
        }));
    }
});
