import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprintFile } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(ENGINE, "src/import/fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

const at = (entity_number: number, name: string, x: number, recipe?: string) =>
    ({ entity_number, name, position: { x, y: 0.5 }, recipe });
function paste(entities: object[], selection?: number[]) {
    const file = { blueprint: { item: "blueprint", version: 562954250027018, entities } } as FactorioBlueprintFile;
    const result = importBlueprint(encodeBlueprintFileBrowser(file), { research: RESEARCH, answers: {}, selection }, DATA);
    if (result.kind !== "build") throw new Error(result.problem);
    return result;
}

describe("unrecognized recipe IDs in pasted builds", () => {
    it.each(["iron", "copper"])("retains the raw molten-%s name and flags the incomplete fluid chain", metal => {
        const recipe = "molten-" + metal;
        const casting = at(21, "foundry", 7.5, "casting-" + metal);
        const build = paste([at(11, "foundry", 0.5, recipe), casting]);
        expect(build.machines.map(m => m.recipe.name)).toContain(recipe);
        expect(build.paste_causes).toMatchObject([{ code: "unknown-recipe", entity_number: 11, recipe, dependencies: [21] }]);
        expect(paste([at(11, "foundry", 0.5, metal + "-ore-melting"), casting]).paste_causes).toEqual([]);
    });

    it("keeps the owner and downstream evidence but excludes an independent gear unit", () => {
        const entities = [at(11, "assembling-machine-3", 0.5, "modded-wire"),
            { ...at(12, "stack-inserter", 2.5), direction: 12 },
            at(13, "assembling-machine-3", 4.5, "electronic-circuit"),
            at(31, "assembling-machine-3", 20.5, "iron-gear-wheel")];
        const build = paste(entities, [31]);
        expect(build.machines.map(m => m.recipe.name)).toEqual(["iron-gear-wheel"]);
        expect(build.whole?.paste_causes).toEqual([{ code: "unknown-recipe", entity_number: 11,
            recipe: "modded-wire", dependencies: [12, 13], unresolved: [] }]);
    });
});
