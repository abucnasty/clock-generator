/**
 * The supply length and the underground entrances that a paste gives a lane, in tiles from the middle of the pickup tile of
 * the lane's most upstream taker. The samples' numbers are counted on their scaffolds, and those of the small belts on the
 * coordinates of the case. A small belt runs east from x 0. An inserter south of it drops iron onto its lane 1 and one
 * north of it copper onto its lane 2.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { planRepeatedUnitConversion } from "../config/repeated-unit-conversion";
import { ConfigSchema, type Config } from "../config/schema";
import { lineEndsOf, sharedLaneRunsOf } from "../crafting/shared-lanes/shared-lane-layout";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const RESOURCES = path.resolve(__dirname, "../../resources");
const DATA = JSON.parse(fs.readFileSync(path.join(RESOURCES, "data-filtered.json"), "utf8")) as FactorioData;
const research = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

function importOf(text: string, inputs: Partial<ImportInputs> = {}): ImportBuild {
    const build = importBlueprint(text, { research, answers: {}, setpoint: { copies: 1 }, ...inputs }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
}
const sample = (name: string, inputs: Partial<ImportInputs> = {}) => importOf(fs.readFileSync(path.join(RESOURCES, "config-samples/science", `${name}.scaffold`), "utf8").trim(), inputs);

/** What each lane with one of the items states, on the belts that inserters take from */
function tilesOf(build: Pick<ImportBuild | Config, "inserters" | "belts">, ...items: string[]) {
    const taken = new Set(build.inserters.flatMap(({ source }) => source.type === "belt" ? [source.id] : []));
    return build.belts.filter(belt => taken.has(belt.id)).flatMap(belt => belt.lanes).flatMap(lane => lane.ingredient !== null && items.includes(lane.ingredient.name)
        ? [{ item: lane.ingredient.name, supply: lane.supply_tiles, entrances: lane.underground_entrances }] : []);
}

describe("the lanes that the samples' copies share", () => {
    it.each([
        ["automation/automation-240", ["iron-gear-wheel", "copper-plate"], 1, 11, [-7, 1, 10, 19, 28, 37, 46, 55, 64]],
        // a splitter feeds each line
        ["logistic/logistic-240", ["transport-belt", "inserter"], 2, undefined, [-5, 1, 7, 13, 19, 25, 31, 37, 43, 49, 55]],
        ["electromagnetic/electromagnetic-330", ["accumulator", "supercapacitor"], 1, 8, [-6, 1, 11, 21, 31, 41, 51, 61, 71, 81, 91]],
        ["military/military-240", ["stone-wall", "piercing-rounds-magazine"], 2, 11, [-8, 1, 10, 19, 28]],
    ])("%s", (name, items, belts, supply, entrances) => {
        const lanes = tilesOf(sample(name), ...items);
        expect(lanes.map(lane => lane.item).sort()).toEqual(Array.from({ length: belts }, () => items).flat().sort());
        for (const lane of lanes) expect(lane, lane.item).toMatchObject({ supply, entrances });
        const file = path.join(RESOURCES, "config-samples/science", `${name}.json`);
        const config = ConfigSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))) as Config;
        // the logistic scaffold holds two rows of the sample's build, so each item is compared and not the number of belts
        const stated = tilesOf(config, ...items);
        expect([...new Set(stated.map(lane => lane.item))].sort()).toEqual([...items].sort());
        for (const lane of stated) expect(lane.entrances, `${lane.item} of the sample's file`).toEqual(entrances);
    });
});

type Entity = { entity_number: number; name: string; position: { x: number; y: number } } & Record<string, unknown>;
const [NORTH, EAST, SOUTH] = [0, 4, 8];
const at = (entity_number: number, name: string, x: number, y: number, more: Record<string, unknown> = {}): Entity => ({ entity_number, name, position: { x, y }, ...more });
/** The belts on the tiles from x `from` to x `to` */
const row = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => at(100 + from + i, "turbo-transport-belt", from + i + 0.5, 0.5, { direction: EAST }));
const underground = (x: number, type: "input" | "output") => at(200 + Math.floor(x), "turbo-underground-belt", x, 0.5, { direction: EAST, type });
const filtered = (item: string) => ({ use_filters: true, filters: [{ index: 1, name: item, quality: "normal", comparator: "=" }] });
const stock = (n: number, x: number, y: number, item: string) => at(n, "infinity-chest", x, y, { infinity_settings: { filters: [{ index: 1, name: item, count: 100, mode: "at-least" }] } });
const iron = (x: number) => [stock(300 + Math.floor(x), x, 2.5, "iron-plate"), at(330 + Math.floor(x), "stack-inserter", x, 1.5, { direction: SOUTH })];
const copper = (x: number) => [stock(360 + Math.floor(x), x, -1.5, "copper-plate"), at(390 + Math.floor(x), "stack-inserter", x, -0.5, { direction: NORTH })];
/** An inserter that takes one item from the belt into a chest */
const taker = (x: number, item: string) => [at(420 + Math.floor(x), "stack-inserter", x, 1.5, { direction: NORTH, ...filtered(item) }), at(450 + Math.floor(x), "steel-chest", x, 2.5)];
const paste = (parts: Entity[][], inputs: Partial<ImportInputs> = {}) =>
    importOf(encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562949954076673, entities: parts.flat() } as unknown as FactorioBlueprint }), inputs);

/** Belts to x 8, a tunnel from 8.5 to 11.5, and belts after it */
const TUNNEL = [row(0, 7), [underground(8.5, "input"), underground(11.5, "output")], row(12, 15)];

describe("a small belt", () => {
    it("counts each lane from its own first taker, also where a taker of the other lane alone stands upstream of it", () => {
        const build = paste([...TUNNEL, iron(2.5), copper(1.5), taker(4.5, "copper-plate"), taker(6.5, "iron-plate"), taker(12.5, "iron-plate"), taker(14.5, "copper-plate")]);
        expect(tilesOf(build, "iron-plate", "copper-plate")).toEqual([
            { item: "iron-plate", supply: 4, entrances: [2] },
            { item: "copper-plate", supply: 3, entrances: [4] },
        ]);
    });

    it("gives no supply length for the lane that another belt loads from the side before the first taker, and keeps the other lane's", () => {
        const loaded = (side: 1 | -1) => paste([...TUNNEL, iron(2.5), taker(6.5, "iron-plate"), taker(12.5, "iron-plate"),
            [1, 2].map(step => at(500 + step, "turbo-transport-belt", 5.5, 0.5 + side * step, { direction: side === 1 ? NORTH : SOUTH }))]);
        const lanes = ([-1, 1] as const).map(side => tilesOf(loaded(side), "iron-plate"));
        expect(lanes).toEqual([[{ item: "iron-plate", supply: undefined, entrances: [2] }], [{ item: "iron-plate", supply: 4, entrances: [2] }]]);
    });

    it("leaves out an entrance with no exit, which the last taker takes from, and one past the last taker", () => {
        const unpaired = paste([...TUNNEL, [underground(16.5, "input")], iron(2.5), taker(6.5, "iron-plate"), taker(16.5, "iron-plate")]);
        expect(tilesOf(unpaired, "iron-plate")).toEqual([{ item: "iron-plate", supply: 4, entrances: [2] }]);
        const past = paste([...TUNNEL, iron(2.5), taker(4.5, "iron-plate"), taker(6.5, "iron-plate")]);
        expect(tilesOf(past, "iron-plate")).toEqual([{ item: "iron-plate", supply: 2, entrances: undefined }]);
    });

    it("gives no entrances where the lane turns between its takers, whose copies would stand along the belt and not the map", () => {
        const turn = (more: Entity[] = []) => paste([row(0, 7), [underground(8.5, "input"), underground(11.5, "output")], row(12, 13), more, iron(2.5), taker(6.5, "iron-plate"), taker(12.5, "iron-plate"),
            [at(700, "turbo-transport-belt", 14.5, 0.5, { direction: NORTH }), at(701, "turbo-transport-belt", 14.5, -0.5, { direction: NORTH }), at(702, "turbo-transport-belt", 14.5, -1.5, { direction: NORTH })]]);
        expect(tilesOf(turn(), "iron-plate")).toEqual([{ item: "iron-plate", supply: 4, entrances: [2] }]);
        const after_the_turn = [at(703, "stack-inserter", 15.5, -1.5, { direction: EAST + 8, ...filtered("iron-plate") }), at(704, "steel-chest", 16.5, -1.5)];
        expect(tilesOf(turn(after_the_turn), "iron-plate")).toEqual([{ item: "iron-plate", supply: 4, entrances: undefined }]);
    });

    it("gives every entrance it shows when asked for more copies, also past its own takers and of a lane with one taker, but none after a turn", () => {
        const copies = { setpoint: { copies: 3 }, answers: { "lane-sharing:100": "shared" } };
        const upstream = [...TUNNEL, iron(2.5), taker(12.5, "iron-plate")];
        expect(tilesOf(paste(upstream), "iron-plate")).toEqual([{ item: "iron-plate", supply: undefined, entrances: undefined }]);
        expect(tilesOf(paste(upstream, copies), "iron-plate")).toEqual([{ item: "iron-plate", supply: 10, entrances: [-4] }]);
        const downstream = [...TUNNEL, iron(2.5), taker(6.5, "iron-plate")];
        expect(tilesOf(paste(downstream, copies), "iron-plate")).toEqual([{ item: "iron-plate", supply: 4, entrances: [2] }]);
        const turn = [at(700, "turbo-transport-belt", 16.5, 0.5, { direction: NORTH }), at(701, "turbo-underground-belt", 16.5, -0.5, { direction: NORTH, type: "input" }),
            at(702, "turbo-underground-belt", 16.5, -3.5, { direction: NORTH, type: "output" })];
        expect(tilesOf(paste([...downstream, turn], copies), "iron-plate")).toEqual([{ item: "iron-plate", supply: 4, entrances: [2] }]);
    });
});

it("keeps the entrances that the paste shows of one unit planned as two copies", () => {
    const whole = sample("automation/automation-240");
    const item = { name: "automation-science-pack", quality: "normal" } as const;
    const units = [whole.parts[0].units[0]];
    const build = sample("automation/automation-240", { selection: units, setpoint: { item, copies: 2 }, answers: { "lane-sharing:3": "shared", "lane-sharing:22": "shared" } });
    const lanes = tilesOf(build, "iron-gear-wheel", "copper-plate");
    expect(lanes).toHaveLength(2);
    for (const lane of lanes) expect(lane, lane.item).toMatchObject({ supply: 11, entrances: [-7, 1, 10, 19, 28, 37, 46, 55, 64] });
});

it("cuts the lanes of a pasted row at the entrances of the copies that are left when the user lowers Copies", () => {
    // the ninth machine drops onto an output belt of its own, so it is no copy of the eight that the paste offers as one part
    const [row_of_eight] = sample("automation/automation-240").parts;
    expect(row_of_eight.copies).toBe(8);
    const item = { name: "automation-science-pack", quality: "normal" } as const;
    const build = sample("automation/automation-240", { selection: row_of_eight.units, setpoint: { item, copies: 1 } });
    // the conversion refuses copies that share an outlet of the output lines, as these eight do; the entrances are of the input lanes alone
    const pasted = pasteConfigOf({ ...build, output_lines: null }, { item, copies: 1, items_per_second: 200 });
    const plan = planRepeatedUnitConversion(ConfigSchema.parse(pasted) as Config);
    if (plan.kind !== "available") throw new Error(plan.reason.message);
    expect(plan.copies).toBe(8);
    const endsAt = (copies: number) => {
        const config: Config = { ...plan.candidate, setpoint: { ...plan.candidate.setpoint, copies } };
        return sharedLaneRunsOf(config).readings.flatMap(({ layouts }) => layouts.flatMap(({ rows }) => rows)).filter(it => it.copies > 1)
            .map(it => lineEndsOf(it, config.belts.find(belt => belt.id === it.belt_id)!.lanes[it.lane - 1].underground_entrances));
    };
    // the lane starts 11 tiles before copy 1's pickup tile, the copies stand 9 tiles apart, and copy 4's reach ends at 38.5
    expect(endsAt(4)).toEqual([[4, 12, 21, 30], [4, 12, 21, 30]]);
    const whole = [4, 12, 21, 30, 39, 48, 57, 66];
    expect(endsAt(8)).toEqual([whole, whole]);
});
