import { readFileSync } from "node:fs";
import path from "node:path";
import * as pako from "pako";
import { expect, it } from "vitest";
import { ConfigSchema } from "../config/schema";
import { beltPickupSinkRefusal, insertersScopeProblem } from "../config/inserter-scope";
import { itemRef } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportInputs, type ImportOutcome } from "./index";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";

const data = JSON.parse(readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const research = JSON.parse(readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const at = (entity_number: number, name: string, x: number, y: number, fields = {}) => ({
    entity_number, name, position: { x, y }, ...fields,
});
const feeder = (first: number, x: number, y: number, name: string, quality: string) => [
    at(first, "infinity-chest", x, y - 2, { infinity_settings: { filters: [{ index: 1, name, quality, count: 100, mode: "at-least" }] } }),
    at(first + 1, "stack-inserter", x, y - 1, { quality: "legendary", direction: 0 }),
];

function paste({ feed, filter, item = "iron-plate", recipe_quality = "rare", other_normal = false, answers = {}, taker_quality = "legendary" }:
    { feed?: string; filter?: string; item?: string; recipe_quality?: string; other_normal?: boolean; answers?: ImportInputs["answers"]; taker_quality?: string }): ImportOutcome {
    const belt = (id: number, x: number, y: number) => at(id, "turbo-transport-belt", x, y, { direction: 4 });
    const entities = [
        // The chest behind the belt closes its mouth so the feeder supplies the only loaded lane.
        ...(feed ? [...feeder(1, 0.5, 0.5, item, feed), at(8, "steel-chest", -0.5, 0.5)] : []),
        belt(3, 0.5, 0.5), belt(4, 1.5, 0.5), belt(5, 2.5, 0.5),
        at(6, "stack-inserter", 1.5, 1.5, { quality: taker_quality, direction: 0,
            ...(filter && { use_filters: true, filter_mode: "whitelist", filters: [{ index: 1, name: item, quality: filter, comparator: "=" }] }),
        }),
        at(7, "rocket-silo", 1.5, 6.5, { recipe: "rocket-part", recipe_quality }),
        ...(other_normal ? [...feeder(20, 20.5, 0.5, item, "normal"), belt(22, 20.5, 0.5)] : []),
    ];
    const text = "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: { item: "blueprint", version: 562949954076673, entities } }))).toString("base64");
    return importBlueprint(text, { research, answers }, data);
}

it.each([
    { feed: "rare", filter: "rare" },
    { feed: "rare", filter: undefined },
    { feed: "rare", filter: undefined, otherNormal: true },
])("admits the rare cargo feed ($filter filter, other normal $otherNormal)", options => {
    const build = paste(options);
    expect(build.kind).toBe("build");
    if (build.kind !== "build") return;
    const idOf = (number: number) => build.entities.find(e => e.entity_number === number)?.row?.id;
    expect(build.belts.find(belt => belt.id === idOf(4))?.lanes.map(lane => lane.ingredient)).toContainEqual({ name: "iron-plate", quality: "rare" });
    expect(build.inserters.find(arm => arm.id === idOf(6))).toMatchObject({
        source: { type: "belt", id: idOf(4) }, sink: { type: "chest", id: idOf(7) },
        ...(options.filter && { filters: [itemRef("iron-plate", "rare")] }),
    });
});

it("settles filter-only cargo with the full lane answer", () => {
    const first = paste({ filter: "rare" });
    expect(first.kind).toBe("build");
    if (first.kind !== "build") return;
    const questions = first.questions.filter(question => question.kind === "lane-item");
    expect(questions.length).toBeGreaterThan(0);
    const answers = { [questions[0].key]: itemRef("iron-plate", "rare") };
    const settled = paste({ filter: "rare", answers });
    expect(settled.kind).toBe("build");
    if (settled.kind !== "build") return;
    expect(settled.questions).toEqual([]);
    expect(settled.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient))).toContainEqual({ name: "iron-plate", quality: "rare" });
});

it.each([
    { feed: "normal", filter: "rare" },
    { feed: "rare", filter: "normal" },
])("retains the exact mismatch ($feed feed, $filter filter)", options => {
    expect(paste(options)).toMatchObject({ kind: "problem", problem: "silo-belt-filter-quality-mismatch", entity_number: 6 });
});

it("keeps matched rare rocket fuel classified as recipe input", () => {
    const normal = paste({ item: "rocket-fuel", feed: "normal", filter: "normal" });
    const rare = paste({ item: "rocket-fuel", feed: "rare", filter: "rare" });
    expect(normal.kind).toBe("build");
    expect(rare.kind).toBe("build");
    if (rare.kind !== "build") return;
    expect(beltPickupSinkRefusal(ConfigSchema.parse(pasteConfigOf(rare, {
        item: { name: "iron-gear-wheel", quality: "normal" }, copies: 1, items_per_second: 1,
    })))).toMatchObject({ inserters: [expect.objectContaining({ reason: "silo-recipe" })] });
});

it("preserves the recorded pickup limits for qualified cargo", () => {
    const build = paste({ feed: "rare", filter: "rare", taker_quality: "epic" });
    expect(build.kind).toBe("build");
    if (build.kind !== "build") return;
    expect(beltPickupSinkRefusal(ConfigSchema.parse(pasteConfigOf(build, {
        item: { name: "iron-gear-wheel", quality: "normal" }, copies: 1, items_per_second: 1,
    })))).toMatchObject({ inserters: [expect.objectContaining({ reason: "silo-cargo-unproven" })] });
});

it.each([
    { feed: "normal", filter: undefined, item: "iron-plate", recipe_quality: "normal" },
    { feed: "normal", filter: undefined, item: "rocket-fuel", recipe_quality: "rare" },
    { feed: "normal", filter: "normal", item: "rocket-fuel", recipe_quality: "rare" },
])("keeps normal $item and the selected $recipe_quality recipe", options => {
    const build = paste(options);
    expect(build.kind).toBe("build");
    if (build.kind !== "build") throw new Error("expected applicable rows");
    const idOf = (number: number) => build.entities.find(e => e.entity_number === number)!.row!.id;
    const dropper = build.inserters.find(arm => arm.id === idOf(2));
    const taker = build.inserters.find(arm => arm.id === idOf(6));
    const belt = build.belts.find(row => row.id === idOf(4));
    expect(taker).toMatchObject({ source: { type: "belt", id: belt?.id }, sink: { type: "chest", id: idOf(7) } });
    expect(dropper?.sink).toMatchObject({ type: "belt", id: belt?.id });
    const drop = build.layout.drop_lanes.find(drop => drop.inserter === 2);
    expect(drop).toMatchObject({ piece: 3, line: expect.any(Number) });
    const line = build.layout.lines.find(layout => layout.belt === belt?.id);
    const lane_index = line?.lane_lines?.findIndex(lane => lane === drop?.line) ?? -1;
    expect(belt?.lanes[lane_index]?.ingredient).toEqual(itemRef(options.item));
    expect(belt?.lanes.map(lane => lane.ingredient).filter(Boolean)).toEqual([itemRef(options.item)]);
    const config = ConfigSchema.parse(pasteConfigOf(build, { item: { name: "iron-gear-wheel", quality: "normal" }, copies: 1, items_per_second: 1 }));
    expect(config.chests).toContainEqual(expect.objectContaining({ id: idOf(7), type: "rocket-silo", recipe_quality: options.recipe_quality }));
    expect(insertersScopeProblem(config)).toBeNull();
});
