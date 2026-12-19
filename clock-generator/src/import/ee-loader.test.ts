import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportInputs } from "./index";

const data: FactorioData = JSON.parse(fs.readFileSync(path.join(__dirname, "../../resources/data-filtered.json"), "utf8"));
const research: ImportInputs["research"] = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8"));
const filter = (index: number, name = "advanced-circuit") => ({ index, name, quality: "normal", comparator: "=" });
const loader = {
    entity_number: 278, name: "ee-infinity-loader", position: { x: 0.5, y: 8.5 }, type: "output",
    filter_mode: "whitelist", filters: [filter(1), filter(2)],
};

function paste(change: object = {}, extra: object[] = [], answers: ImportInputs["answers"] = {}) {
    const entities = [
        { ...loader, ...change },
        { entity_number: 279, name: "turbo-underground-belt", position: { x: 0.5, y: 7.5 }, type: "input" },
        { entity_number: 210, name: "turbo-underground-belt", position: { x: 0.5, y: 3.5 }, type: "output" },
        ...[0, 1, 2].map(y => ({ entity_number: 86 + y, name: "turbo-transport-belt", position: { x: 0.5, y: y + 0.5 } })),
        { entity_number: 90, name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 12 },
        { entity_number: 91, name: "assembling-machine-3", position: { x: 3.5, y: 1.5 }, recipe: "electric-furnace" },
        ...extra,
    ];
    const text = encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954250027018, entities } as unknown as FactorioBlueprint });
    const build = importBlueprint(text, { research, answers }, data);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
}

describe("Editor Extensions infinity loader at a belt entrance", () => {
    it.each(["advanced-circuit", "steel-plate"])("reads only the common item %s on both lanes", name => {
        const b = paste({ filters: [filter(2, name), filter(1, name)] });
        expect(b.questions.filter(q => q.kind === "lane-item")).toEqual([]);
        const baseline = paste({ filters: [] }, [], { "lane-item:86:1": itemRef(name), "lane-item:86:2": itemRef(name) });
        expect(b.belts[0].lanes.map(lane => lane.ingredient)).toEqual([itemRef(name), itemRef(name)]);
        expect(b.belts).toEqual(baseline.belts);
    });

    it.each([
        ["unknown mod", { name: "other-infinity-loader" }],
        ["input", { type: "input" }],
        ["turned", { direction: 4 }],
        ["gap", { position: { x: 0.5, y: 9.5 } }],
        ["blacklist", { filter_mode: "blacklist" }],
        ["implicit mode", { filter_mode: undefined }],
        ["asymmetric", { filters: [filter(1), filter(2, "steel-plate")] }],
        ["missing slot", { filters: [filter(1)] }],
        ["duplicate slot", { filters: [filter(1), filter(1)] }],
        ["implicit quality", { filters: [filter(1), { ...filter(2), quality: undefined }] }],
        ["non-normal", { filters: [filter(1), { ...filter(2), quality: "rare" }] }],
        ["no comparator", { filters: [filter(1), { ...filter(2), comparator: undefined }] }],
        ["comparison", { filters: [filter(1), { ...filter(2), comparator: ">" }] }],
        ["incompatible", { filters: [filter(1, "coal"), filter(2, "coal")] }],
        ["circuit", { control_behavior: { circuit_set_filters: true } }],
    ] as const)("keeps both questions for %s", (_, change) => {
        expect(paste(change).questions.map(q => q.key)).toEqual(["lane-item:86:1", "lane-item:86:2"]);
    });

    it.each(["ee-infinity-loader", "other-infinity-loader"])("keeps questions for a second %s feeding the side", name => {
        const side = { ...loader, name, entity_number: 280, position: { x: -0.5, y: 2.5 }, direction: 4 };
        expect(paste({}, [side]).questions.map(q => q.key)).toEqual(["lane-item:86:1", "lane-item:86:2"]);
    });

    it("keeps both questions for overlapping sources", () => {
        expect(paste({}, [{ ...loader, entity_number: 280 }]).questions.map(q => q.key))
            .toEqual(["lane-item:86:1", "lane-item:86:2"]);
    });
});
