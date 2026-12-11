import { readFileSync } from "node:fs";
import path from "node:path";
import pako from "pako";
import { expect, it } from "vitest";
import { ConfigSchema } from "../config/schema";
import { insertersScopeProblem } from "../config/inserter-scope";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportInputs, type ImportOutcome } from "./index";
import { pasteConfigOf } from "./paste-clock/paste-clock-helpers";

const data = JSON.parse(readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const research = JSON.parse(readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const at = (entity_number: number, name: string, x: number, y: number, fields = {}) => ({
    entity_number, name, position: { x, y }, ...fields,
});
const feeder = (first: number, x: number, y: number, name: string, quality: string) => [
    at(first, "infinity-chest", x, y - 2, { infinity_settings: { filters: [{ index: 1, name, quality, count: 100, mode: "at-least" }] } }),
    at(first + 1, "stack-inserter", x, y - 1, { quality: "legendary", direction: 0 }),
];

function paste({ feed, filter, item = "rocket-fuel", recipe_quality = "rare", otherNormal = false }:
    { feed?: string; filter?: string; item?: string; recipe_quality?: string; otherNormal?: boolean }): ImportOutcome {
    const belt = (id: number, x: number, y: number) => at(id, "turbo-transport-belt", x, y, { direction: 4 });
    const entities = [
        ...(feed ? feeder(1, 0.5, 0.5, item, feed) : []),
        belt(3, 0.5, 0.5), belt(4, 1.5, 0.5), belt(5, 2.5, 0.5),
        at(6, "stack-inserter", 1.5, 1.5, { quality: "legendary", direction: 0,
            ...(filter && { use_filters: true, filter_mode: "whitelist", filters: [{ index: 1, name: item, quality: filter, comparator: "=" }] }),
        }),
        at(7, "rocket-silo", 1.5, 6.5, { recipe: "rocket-part", recipe_quality }),
        ...(otherNormal ? [...feeder(20, 20.5, 0.5, item, "normal"), belt(22, 20.5, 0.5)] : []),
    ];
    const text = "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: { item: "blueprint", version: 562949954076673, entities } }))).toString("base64");
    const first = importBlueprint(text, { research, answers: {} }, data);
    if (first.kind === "problem") return first;
    const answers = Object.fromEntries(first.questions.filter(question => question.reason === "outside-feed")
        .map(question => [question.key, item]));
    return Object.keys(answers).length === 0 ? first : importBlueprint(text, { research, answers }, data);
}

const problem = { kind: "problem", problem: "silo-belt-item-quality", entity_number: 6 };

it.each([
    { feed: "rare", filter: "rare" },
    { feed: "rare", filter: undefined },
    { feed: "rare", filter: undefined, otherNormal: true },
    { feed: undefined, filter: "rare" },
])("blocks a qualified cargo feed before applying rows ($feed feed, $filter filter, other normal $otherNormal)", options => {
    expect(paste(options)).toMatchObject(problem);
});

it.each([
    { feed: "normal", filter: "rare", blocker: "silo-belt-filter-quality-mismatch" },
    { feed: "rare", filter: "normal", blocker: "silo-belt-item-quality" },
])("cannot flatten a quality mismatch into a transfer ($feed feed, $filter filter)", ({ feed, filter, blocker }) => {
    expect(paste({ feed, filter })).toMatchObject({ kind: "problem", problem: blocker, entity_number: 6 });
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
    const laneIndex = line?.lane_lines?.findIndex(lane => lane === drop?.line) ?? -1;
    expect(belt?.lanes[laneIndex]?.ingredient).toBe(options.item);
    const config = ConfigSchema.parse(pasteConfigOf(build, { item: "iron-gear-wheel", copies: 1, items_per_second: 1 }));
    expect(config.chests).toContainEqual(expect.objectContaining({ id: idOf(7), type: "rocket-silo", recipe_quality: options.recipe_quality }));
    expect(insertersScopeProblem(config)).toBeNull();
});
