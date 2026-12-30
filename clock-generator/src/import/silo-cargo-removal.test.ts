import { readFileSync } from "node:fs";
import path from "node:path";
import * as pako from "pako";
import { expect, it } from "vitest";
import { ConfigSchema } from "../config/schema";
import { itemRef } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import { importBlueprint, type ImportInputs } from "./index";

const data = JSON.parse(readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const research = JSON.parse(readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

const at = (entity_number: number, name: string, x: number, y: number, fields = {}) => ({ entity_number, name, position: { x, y }, ...fields });
const stock = (entity_number: number, x: number, y: number, item: string) => at(entity_number, "infinity-chest", x, y,
    { infinity_settings: { filters: [{ index: 1, name: item, quality: "normal", count: 100, mode: "at-least" }] } });
const arm = (entity_number: number, x: number, y: number, fields = {}) => at(entity_number, "stack-inserter", x, y, { quality: "legendary", direction: 0, ...fields });
const silo = at(1, "rocket-silo", 0.5, 0.5, { recipe: "rocket-part" });
const loader = (item: string) => [stock(2, 0.5, -5.5, item), arm(3, 0.5, -4.5)];

/** The silo of a paste, as the page would save it */
function pastedSilo(entities: object[]) {
    const text = "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: { item: "blueprint", version: 562949954076673, entities } }))).toString("base64");
    const build = importBlueprint(text, { research, answers: { "drill-ore:30": itemRef("iron-ore") } }, data);
    if (build.kind !== "build") throw new Error(JSON.stringify(build));
    const config = ConfigSchema.parse(pasteConfigOf(build, { item: itemRef("iron-plate"), copies: 1, items_per_second: 1 }));
    return config.chests?.find(chest => chest.type === "rocket-silo");
}

it("takes the cargo out of a pasted silo at the end of a line", () => {
    expect(pastedSilo([silo, ...loader("iron-plate")])).toMatchObject({ remove_cargo: true });
});

it.each([
    ["inserters bring it ingredients of rocket parts", loader("low-density-structure")],
    ["an inserter takes from it", [...loader("iron-plate"), arm(4, 0.5, 5.5), at(5, "steel-chest", 0.5, 6.5)]],
    ["a drill fills it too", [...loader("iron-plate"), at(30, "electric-mining-drill", 6.5, 0.5, { direction: 12 })]],
])("keeps the cargo of a pasted silo where %s", (_, others) => {
    expect(pastedSilo([silo, ...others])).not.toHaveProperty("remove_cargo");
});
