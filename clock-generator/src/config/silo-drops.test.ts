import { readFileSync } from "node:fs";
import path from "node:path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import { itemRef, type ItemRef } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";
import { generateClockAlternatives } from "../crafting/alternatives/alternatives";
import { targetRateMaxOf } from "../crafting/plan/max-rate";
import { validateConfig } from "../crafting/plan/validate-config";
import { importBlueprint, type ImportInputs } from "../import";
import { askCorePart } from "../../tests/core/core-part";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import { insertersScopeProblem, siloDropRefusals } from "./inserter-scope";
import { pasteRefusals } from "./paste-refusals";
import { ConfigSchema, type Config } from "./schema";
import { containerDeadlockRiskText } from "../crafting/explain/container-deadlock-risk";
import { textWords } from "../crafting/names/entity-name";
import { aContainerMayFill, containersThatMayFill } from "./used-up";

const data = JSON.parse(readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const research = JSON.parse(readFileSync(path.join(__dirname, "../import/fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const quiet = { log() {}, warn() {}, error() {}, debug() {} };

const at = (entity_number: number, name: string, x: number, y: number, fields = {}) => ({ entity_number, name, position: { x, y }, ...fields });
const supply = (entity_number: number, item: string, x: number, y: number) =>
    at(entity_number, "infinity-chest", x, y, { infinity_settings: { filters: [{ index: 1, name: item, count: 100, mode: "at-least" }] } });
const silo = at(1, "rocket-silo", 0.5, 0.5, { recipe: "rocket-part" });
/** A recycler below the silo that recycles `item` from a chest and drops into the silo */
const recycler = (first: number, x: number, item: string) => [
    at(first, "recycler", x, 7, { direction: 0 }), at(first + 1, "stack-inserter", x - 0.5, 9.5, { direction: 8, quality: "legendary" }), supply(first + 2, item, x - 0.5, 10.5),
];
const drill = at(30, "electric-mining-drill", 6.5, 0.5, { direction: 12 });

function imported(entities: object[]): { config: Config; suggestion: unknown } {
    const text = "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: { item: "blueprint", version: 562949954076673, entities } }))).toString("base64");
    const build = importBlueprint(text, { research, answers: { "drill-ore:30": itemRef("iron-ore") } }, data);
    if (build.kind !== "build") throw new Error(JSON.stringify(build));
    return { config: ConfigSchema.parse(pasteConfigOf(build, { item: itemRef("iron-plate"), copies: 1, items_per_second: 1000 })), suggestion: build.suggested_target };
}

const machineText = (id: number) => `Machine ${id} drops straight into rocket silo 1. The clock generator cannot clock that yet.`;
const machine = (id: number) => ({ entity: { kind: "machine", id }, inserter_ids: [], text: machineText(id), kind: "scope" });

const end = (type: "chest" | "machine" | "belt", id: number) => ({ type, id });
const lanes = (item: string | null) => [1, 2].map(() => ({ ingredient: item === null ? null : itemRef(item), stack_size: 4 }));
interface Build { drills?: number; fillers?: (string | [id: number | undefined, item: string])[]; machine?: boolean; silo?: object; takers?: number; more?: object }
/** Silo 1 and what fills it: big mining drills on iron ore, inserters 11, 12, ... from a chest of one item each, and machine 2 */
function built({ drills = 1, fillers = [], machine = false, silo = {}, takers = 1, more = {} }: Build): Config {
    const rows = fillers.map((filler, k) => typeof filler === "string" ? { id: 11 + k, item: filler } : { id: filler[0], item: filler[1] });
    return ConfigSchema.parse({
        setpoint: { item: itemRef("iron-plate"), items_per_second: 0.25, copies: 1 },
        machines: [{ id: 1, recipe: itemRef("iron-plate"), crafting_speed: 5, productivity: 0, prototype: "electric-furnace" },
            ...(machine ? [{ id: 2, recipe: itemRef("iron-gear-wheel-recycling"), crafting_speed: 1, productivity: 0, prototype: "recycler", result_target: end("chest", 1) }] : [])],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: lanes("iron-plate") }],
        chests: [{ id: 1, type: "rocket-silo", ...silo }, ...rows.map(({ item }, k) => ({ id: 21 + k, type: "infinity-chest", item_filter: [{ item_name: itemRef(item), request_count: 100 }] }))],
        inserters: [...rows.map(({ id }, k) => ({ id, source: end("chest", 21 + k), sink: end("chest", 1), stack_size: 1 })),
            ...Array.from({ length: takers }, (_, k) => ({ id: 1 + k, source: end("chest", 1), sink: end("machine", 1), stack_size: 1 })),
            { id: 9, source: end("machine", 1), sink: end("belt", 1), stack_size: 1 }],
        drills: { configs: Array.from({ length: drills }, (_, k) => ({ id: 1 + k, type: "big-mining-drill", mined_item_name: itemRef("iron-ore"), speed_bonus: 17.5, productivity: 80000, target: end("chest", 1) })) },
        ...more,
    });
}
const drillText = (id: number, which: string) => `Drill ${id} drops straight into rocket silo 1, which ${which}. The clock generator cannot clock that yet.`;
const INGREDIENTS = "Inserter 11 fills with rocket part ingredients", MANY_DRILLS = "more than two drills fill";
const DRILL_AND_ARM = "another drill and an inserter also fill", MANY_ARMS = "more than one inserter also fills";
/** The same answer at the import, the live editor, Build check, Generate and the highest setpoint */
function refusedEverywhere(config: Config, sentences: string[]) {
    const text = sentences.join(" ");
    expect(pasteRefusals(config).map(refusal => refusal.text)).toEqual(sentences);
    expect(insertersScopeProblem(config)).toBe(text);
    expect(() => validateConfig(config)).toThrow(new Error(text));
    expect(() => generateClockAlternatives(config, { logger: quiet })).toThrow(new Error(text));
    expect(targetRateMaxOf(config)).toBeNull();
}
/** What the engine says of the build when it is asked past the refusals above */
const engineOf = (config: Config) => () => askCorePart({ ...config, drills: { configs: config.drills!.configs.map(drill => ({ ...drill, overrides: { enable_control: { mode: "ALWAYS" } } })) } }, [{ tick: {} }]);

describe("an imported build whose machine drops straight into a rocket silo", () => {
    it.each([
        { name: "a machine", entities: [silo, ...recycler(10, 1, "iron-gear-wheel")], refusals: [machine(1)] },
        { name: "a machine whose results the silo's recipe takes", entities: [silo, ...recycler(10, 1, "scrap")], refusals: [machine(1)] },
        { name: "two machines, and not the drill beside them", entities: [silo, drill, ...recycler(10, 1, "scrap"), ...recycler(20, -2, "iron-gear-wheel")], refusals: [machine(1), machine(2)] },
    ])("is refused in the same words at the import, Build check and Generate, and gets no highest setpoint: $name", ({ entities, refusals }) => {
        const { config, suggestion } = imported(entities);
        const text = refusals.map(refusal => refusal.text).join(" ");
        expect(pasteRefusals(config)).toEqual(refusals);
        expect(insertersScopeProblem(config)).toBe(text);
        expect(() => validateConfig(config)).toThrow(new Error(text));
        expect(() => generateClockAlternatives(config, { logger: quiet })).toThrow(new Error(text));
        expect(targetRateMaxOf(config)).toBeNull();
        expect(JSON.stringify(suggestion)).not.toMatch(/silo/i);
    });

    it("lists the machines before the drills, each by its id, whatever the order of the rows", () => {
        const { config } = imported([silo, drill, ...recycler(10, 1, "scrap"), ...recycler(20, -2, "iron-gear-wheel")]);
        const [first] = config.drills!.configs;
        const turned = { ...config, machines: [...config.machines].reverse(), drills: { configs: [3, 2, 1].map(id => ({ ...first, id })) } };
        expect(pasteRefusals(turned).map(refusal => refusal.entity)).toEqual([
            { kind: "machine", id: 1 }, { kind: "machine", id: 2 }, { kind: "drill", id: 1 }, { kind: "drill", id: 2 }, { kind: "drill", id: 3 }]);
    });

    it("keeps the build's other refusals: after the sentence, and in the list of the import", () => {
        const { config } = imported([silo, ...recycler(10, 1, "scrap")]);
        const lanes = [{ ingredient: itemRef("scrap"), stack_size: 4 }, { ingredient: null, stack_size: 4 }];
        const both = ConfigSchema.parse({ ...config, belts: [1, 2].map(id => ({ id, type: "turbo-transport-belt", lanes })),
            inserters: [...config.inserters, { id: 7, source: { type: "belt", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 16 }] });
        const [first, other] = pasteRefusals(both);
        expect(first).toEqual(machine(1));
        expect(other).toMatchObject({ inserter_ids: [7], text: expect.stringMatching(/^Inserter 7 takes from Belt 1 and drops onto Belt 2/) });
        expect(insertersScopeProblem(both)).toBe(`${machineText(1)} ${other.text}`);
        expect(() => validateConfig(both)).toThrow(new Error(`${machineText(1)} ${other.text}`));
    });

    it("has no such sentence where inserters fill and empty the silo", () => {
        const { config } = imported([silo, supply(40, "iron-plate", 0.5, -5.5), at(41, "fast-inserter", 0.5, -4.5, { direction: 0 }),
            at(42, "fast-inserter", 2.5, -4.5, { direction: 8 }), at(43, "steel-chest", 2.5, -5.5)]);
        expect(config.inserters.map(arm => [arm.source.type, arm.sink.type])).toEqual([["chest", "chest"], ["chest", "chest"]]);
        expect(pasteRefusals(config)).toEqual([]);
        expect(insertersScopeProblem(config)).toBeNull();
    });
});

describe("a mining drill that drops straight into a rocket silo", () => {
    it.each<{ name: string; build: Build }>([
        { name: "one drill", build: {} },
        { name: "one drill, with two inserters that take items out", build: { takers: 2 } },
        { name: "two drills", build: { drills: 2 } },
        { name: "one drill and one inserter that brings cargo", build: { fillers: ["iron-plate"] } },
        { name: "one drill and rocket fuel, which is cargo for a rare recipe", build: { fillers: ["rocket-fuel"], silo: { recipe_quality: "rare" } } },
    ])("is accepted at the import, the live editor and Build check, and by the engine: $name", ({ build }) => {
        const config = built(build);
        expect(pasteRefusals(config)).toEqual([]);
        expect(insertersScopeProblem(config)).toBeNull();
        expect(() => validateConfig(config)).not.toThrow();
        expect(engineOf(config)).not.toThrow();
        // the ordinary calculation, as for the same build around a car
        expect(targetRateMaxOf(config)).toEqual(targetRateMaxOf({ ...config, chests: config.chests!.map(chest => chest.id === 1 ? { id: 1, type: "car" } : chest) }));
    });

    const silo_input = /chest:1: .*into a rocket silo's input slots \(not ported\)/, other_fillers = "chest:1: a drill placing into a rocket silo with other fillers than one drill or one inserter (not ported)";
    it.each<{ name: string; build: Build; which: string; drills?: number; engine: string | RegExp }>([
        { name: "an inserter that brings rocket part ingredients", build: { fillers: ["rocket-fuel"] }, which: INGREDIENTS, engine: silo_input },
        { name: "ingredients, which come before the count of the drills", build: { drills: 3, fillers: ["iron-plate", [7, "rocket-fuel"], [5, "low-density-structure"]] }, which: INGREDIENTS.replace("11", "5"), drills: 3, engine: /not ported/ },
        { name: "three drills", build: { drills: 3 }, which: MANY_DRILLS, drills: 3, engine: other_fillers },
        { name: "three drills and an inserter", build: { drills: 3, fillers: ["iron-plate"] }, which: MANY_DRILLS, drills: 3, engine: other_fillers },
        { name: "two drills and an inserter", build: { drills: 2, fillers: ["iron-plate"] }, which: DRILL_AND_ARM, drills: 2, engine: other_fillers },
        { name: "two drills and two inserters", build: { drills: 2, fillers: ["iron-plate", "copper-plate"] }, which: DRILL_AND_ARM, drills: 2, engine: other_fillers },
        { name: "two inserters", build: { fillers: ["iron-plate", "copper-plate"] }, which: MANY_ARMS, engine: other_fillers },
    ])("is refused in the same words everywhere, and by the engine, beside $name", ({ build, which, drills = 1, engine }) => {
        const config = built(build);
        refusedEverywhere(config, Array.from({ length: drills }, (_, k) => drillText(1 + k, which)));
        expect(engineOf(config)).toThrow(engine);
    });

    it("is not named beside a machine, unless its own fillers refuse it", () => {
        refusedEverywhere(built({ machine: true }), [machineText(2)]);
        refusedEverywhere(built({ machine: true, fillers: ["iron-plate", "copper-plate"] }), [machineText(2), drillText(1, MANY_ARMS)]);
        expect(engineOf(built({ machine: true }))).toThrow("chest:1: a machine placing into a rocket silo (not ported)");
    });

    it("counts an inserter without a number as its place in the list, and one that carries nothing", () => {
        const { inserters, ...config } = built({ fillers: ["iron-plate", "rocket-fuel"] });
        const unnumbered = inserters.map(({ id: _, ...inserter }) => inserter);
        expect(insertersScopeProblem({ ...config, inserters: unnumbered })).toBe(drillText(1, INGREDIENTS.replace("11", "2")));
        const idle = { id: 30, source: end("belt", 2), sink: end("chest", 1), stack_size: 1 };
        const empty_belt = built({ fillers: ["iron-plate"], more: { belts: [...config.belts, { id: 2, type: "turbo-transport-belt", lanes: lanes(null) }] } });
        expect(pasteRefusals({ ...empty_belt, inserters: [...empty_belt.inserters, idle] })[0].text).toBe(drillText(1, MANY_ARMS));
    });

    it.each([
        { name: "a chest that another inserter fills", chests: [{ id: 21, type: "car" }, { id: 22, type: "infinity-chest", item_filter: [{ item_name: itemRef("rocket-fuel"), request_count: 9 }] }], feeds: [[end("chest", 22), end("chest", 21)]] },
        { name: "a car that gets it from another car", chests: [{ id: 21, type: "car" }, { id: 22, type: "car" }, { id: 23, type: "infinity-chest", item_filter: [{ item_name: itemRef("rocket-fuel"), request_count: 9 }] }],
            feeds: [[end("chest", 22), end("chest", 21)], [end("chest", 23), end("chest", 22)]] },
        { name: "a chest that holds it at the start", chests: [{ id: 21, type: "car", contents: [{ slot: 1, item: itemRef("rocket-fuel"), count: 1 }] }], feeds: [] },
        { name: "a machine", source: end("machine", 3), chests: [], feeds: [] },
        { name: "a lane of a belt", source: end("belt", 2), chests: [], feeds: [] },
    ])("knows an ingredient that comes from $name, and leaves it out where the filter does", ({ source = end("chest", 21), chests, feeds }) => {
        const base = built({});
        const config = (filter: object) => ({ ...base, chests: [...base.chests!, ...chests] as Config["chests"],
            machines: [...base.machines, { id: 3, recipe: itemRef("rocket-fuel"), crafting_speed: 1, productivity: 0 }] as Config["machines"],
            belts: [...base.belts, { id: 2, type: "turbo-transport-belt", lanes: [lanes("rocket-fuel")[0], lanes("iron-plate")[1]] }] as Config["belts"],
            inserters: [...base.inserters, { id: 11, source, sink: end("chest", 1), stack_size: 1, ...filter },
                ...feeds.map(([from, to], k) => ({ id: 12 + k, source: from, sink: to, stack_size: 1 }))] as Config["inserters"] });
        const fuel = [itemRef("rocket-fuel")];
        expect(siloDropRefusals(config({})).map(refusal => refusal.text)).toEqual([drillText(1, INGREDIENTS)]);
        expect(siloDropRefusals(config({ filters: fuel, filter_mode: "blacklist" }))).toEqual([]);
        expect(siloDropRefusals(config({ filters: [itemRef("iron-plate")] }))).toEqual([]);
    });

    it.each([
        { name: "the target machine takes from the silo", fills: true, more: [] },
        { name: "the target machine takes from another chest and puts products into the silo", fills: true, silo_feeds_target: false, more: [{ id: 30, source: end("machine", 1), sink: end("chest", 1), stack_size: 1 }] },
        { name: "the silo has nothing to do with the target", fills: false, silo_feeds_target: false, more: [] },
        { name: "an inserter takes the copper plates out", fills: false, more: [{ id: 30, source: end("chest", 1), sink: end("belt", 1), filters: [itemRef("copper-plate")], stack_size: 1 }] },
        { name: "the filters of the taker leave the copper plates out", fills: true, more: [{ id: 30, source: end("chest", 1), sink: end("belt", 1), filters: [itemRef("iron-ore")], stack_size: 1 }] },
    ])("says that copper plates fill the silo in the end: $fills, where $name", ({ fills, silo_feeds_target = true, more }) => {
        const config = built({ fillers: ["copper-plate"] });
        const inserters = config.inserters.map(row => row.id === 1 && !silo_feeds_target ? { ...row, source: end("chest", 40) } : row);
        const ore = { id: 40, type: "infinity-chest", item_filter: [{ item_name: itemRef("iron-ore"), request_count: 100 }] };
        expect(aContainerMayFill(ConfigSchema.parse({ ...config, chests: [...config.chests!, ore], inserters: [...inserters, ...more] }))).toBe(fills);
    });

    // the plates go from silo 1 into machine 2 (copper cable), chest 50 or belt 50, and from there with `on` further
    it.each([
        { name: "an infinity chest", fills: false, into: { type: "infinity-chest", remove_unfiltered_items: true, item_filter: [] } },
        { name: "a belt that goes on", fills: false, into: {} },
        { name: "a belt whose lanes go on, also where an inserter takes some of them back into the silo", fills: false, into: { lane_end: { kind: "infinite" } }, on: end("chest", 1) },
        { name: "a belt that is a dead end", fills: true, into: { lane_end: { kind: "dead_end" } } },
        { name: "a car that nothing empties", fills: true, into: { type: "car" } },
        { name: "a car that an inserter empties back into the silo", fills: true, into: { type: "car" }, on: end("chest", 1) },
        // a longer way counts as filling the silo, though these builds can hold
        { name: "a car on the way to a machine that uses them", fills: true, into: { type: "car" }, on: end("machine", 2) },
        { name: "a car on the way to an infinity chest", fills: true, into: { type: "car" }, on: end("chest", 60) },
        { name: "a belt on the way to a machine that uses them", fills: true, into: {}, on: end("machine", 2) },
        { name: "a belt with a splitter to a machine that uses them", fills: true, into: {}, on: end("machine", 2), splitter: true },
        { name: "a machine that uses them, whose products an infinity chest removes", fills: false, products: end("chest", 60) },
        { name: "a machine that uses them, whose products go into a car", fills: true, products: end("chest", 61) },
        { name: "a machine that uses them, whose products nothing takes", fills: true },
        { name: "a machine that uses them, whose products another machine gets", fills: true, products: end("machine", 1) },
    ])("says that copper plates fill the silo in the end: $fills, where an inserter puts them into $name", ({ fills, into, on, products, splitter = false }) => {
        const config = built({ fillers: ["copper-plate"] }), only = { filters: [itemRef("copper-plate")], stack_size: 1 };
        const type = into === undefined ? "machine" : "type" in into ? "chest" : "belt", from = end(type, splitter ? 51 : 50);
        const belts = [50, 51].map(id => ({ id, type: "turbo-transport-belt", lanes: lanes("copper-plate").map(lane => ({ ...lane, ...into })) }));
        expect(aContainerMayFill(ConfigSchema.parse({ ...config,
            chests: [...config.chests!, { id: 60, type: "infinity-chest", remove_unfiltered_items: true, item_filter: [] }, { id: 61, type: "car" }, ...(type === "chest" ? [{ id: 50, ...into }] : [])],
            belts: [...config.belts, ...(type === "belt" ? belts : [])],
            machines: [...config.machines, { ...config.machines[0], id: 2, recipe: itemRef("copper-cable"), prototype: "assembling-machine-3" }],
            inserters: [...config.inserters, { id: 30, source: end("chest", 1), sink: into === undefined ? end("machine", 2) : end(type, 50), ...only },
                ...(on ? [{ id: 31, source: { ...from, ...(splitter && { splitter_feeds: [{ inserter: 30, belt: 50, lane: 1, item: itemRef("copper-plate") }] }) }, sink: on, ...only }] : []),
                ...(products ? [{ id: 32, source: end("machine", 2), sink: products, stack_size: 1 }] : [])] }))).toBe(fills);
    });

    // the inserter puts the plates on lane 2; the ends are those that the lane facts give (unstated-lane-end.test.ts)
    it.each<{ name: string; fills: boolean; own: [item: string | null, end?: string]; other: [item: string | null, end?: string] }>([
        { name: "a lane that states no end", fills: false, own: ["copper-plate"], other: ["iron-plate", "dead_end"] },
        { name: "an empty lane beside a dead end, whose end it has", fills: true, own: [null], other: ["iron-plate", "dead_end"] },
        { name: "an empty lane beside a lane that goes on", fills: false, own: [null], other: ["iron-plate", "infinite"] },
        { name: "a lane whose end the build does not show", fills: true, own: ["copper-plate", "unknown"], other: ["iron-plate", "infinite"] },
    ])("says that copper plates fill the silo in the end: $fills, where an inserter puts them onto $name", ({ fills, own, other }) => {
        const config = built({ fillers: ["copper-plate"] });
        const belt = { id: 50, type: "turbo-transport-belt", lanes: [other, own].map(([item, kind]) => ({ ingredient: item && itemRef(item), stack_size: 4, ...(kind && { lane_end: { kind } }) })) };
        expect(aContainerMayFill(ConfigSchema.parse({ ...config, belts: [...config.belts, belt],
            inserters: [...config.inserters, { id: 30, source: end("chest", 1), sink: { ...end("belt", 50), drop: { lane: 2, position: 0.5 } }, filters: [itemRef("copper-plate")], stack_size: 1 }] }))).toBe(fills);
    });

    /*
     * Every way in which a second item can get into a silo that a drill fills with iron ore. Machine 1 uses the ore, and nothing takes
     * the second item out. The filler is inserter 11, since a drill has at most one inserter beside it, or a second drill.
     * The configuration cannot say these, so they have no row:
     * - an item in a hand or in a machine at the start: a run starts with empty hands, and a kick start gives a machine its own product
     * - what the silo holds at the start: the simulator refuses it (`contents` of a rocket silo)
     * - another item in a buffer chest than its own, and items on a belt that no lane names: a lane without an item is empty
     * - the chance of a product in a better quality: a recipe's results have its own quality
     * - a machine that drops into the silo: refused above
     */
    const copper = itemRef("copper-plate"), from = (type: "chest" | "machine" | "belt", id = 50) => ({ source: end(type, id) });
    const endless = (id: number, item: string, request_count = 100, more = {}) => ({ id, type: "infinity-chest", item_filter: [{ item_name: itemRef(item), request_count }], ...more });
    const starts = (type: string, item = "copper-plate", id = 50) => ({ id, type, contents: [{ slot: 1, item: itemRef(item), count: 1 }] });
    const makes = (recipe: string, more = {}) => ({ id: 50, recipe: itemRef(recipe), crafting_speed: 1, productivity: 0, ...more });
    const ore_drill = { id: 2, type: "big-mining-drill", mined_item_name: itemRef("copper-ore"), speed_bonus: 17.5, productivity: 80000 };
    const carries = (source: object, sink: object, more = {}) => ({ id: 12, source, sink, stack_size: 1, ...more });
    const line = (id: number, item: string | null) => ({ id, type: "turbo-transport-belt", lanes: lanes(item) });
    interface Way { name: string; gets: ReturnType<typeof itemRef>[]; filler?: object; chests?: object[]; machines?: object[]; belts?: object[]; drills?: object[]; more?: object[] }
    const secondItemsOf = ({ filler, chests = [], machines = [], belts = [], drills = [], more = [] }: Way) => {
        const base = built({});
        const config = ConfigSchema.parse({ ...base, chests: [...base.chests!, ...chests], machines: [...base.machines, ...machines], belts: [...base.belts, ...belts],
            drills: { configs: [...base.drills!.configs, ...drills] }, inserters: [...base.inserters, ...(filler ? [{ id: 11, sink: end("chest", 1), stack_size: 1, ...filler }] : []), ...more] });
        const [silo] = containersThatMayFill(config).filter(({ id }) => id === 1);
        expect(silo?.cargo[0] ?? itemRef("iron-ore")).toEqual(itemRef("iron-ore"));
        return silo?.cargo.slice(1) ?? [];
    };
    it.each<Way>([
        { name: "a second drill on another ore", gets: [itemRef("copper-ore")], drills: [{ ...ore_drill, target: end("chest", 1) }] },
        { name: "an infinity chest", gets: [copper], filler: from("chest"), chests: [endless(50, "copper-plate")] },
        { name: "an infinity chest that keeps what an inserter puts into it", gets: [copper], filler: from("chest"), chests: [endless(50, "iron-ore"), starts("car", "copper-plate", 51)], more: [carries(end("chest", 51), end("chest", 50))] },
        { name: "what a car holds at the start", gets: [copper], filler: from("chest"), chests: [starts("car")] },
        { name: "what a tank holds at the start", gets: [copper], filler: from("chest"), chests: [starts("tank")] },
        { name: "what a cargo wagon holds at the start", gets: [copper], filler: from("chest"), chests: [starts("cargo-wagon")] },
        { name: "what a car holds at the start that empties into another car", gets: [copper], filler: from("chest"), chests: [{ id: 50, type: "car" }, starts("car", "copper-plate", 51)], more: [carries(end("chest", 51), end("chest", 50))] },
        { name: "the item of a buffer chest", gets: [copper], filler: from("chest"), chests: [{ id: 50, type: "buffer-chest", storage_size: 48, item_filter: copper }] },
        { name: "a car that a drill on another ore fills", gets: [itemRef("copper-ore")], filler: from("chest"), chests: [{ id: 50, type: "car" }], drills: [{ ...ore_drill, target: end("chest", 50) }] },
        { name: "a car that a machine drops into", gets: [itemRef("iron-plate")], filler: from("chest"), chests: [{ id: 50, type: "car" }], machines: [makes("iron-gear-wheel-recycling", { prototype: "recycler", result_target: end("chest", 50) })] },
        { name: "another silo", gets: [copper], filler: from("chest"), chests: [{ id: 50, type: "rocket-silo" }, endless(51, "copper-plate")], more: [carries(end("chest", 51), end("chest", 50))] },
        { name: "a lane of a belt", gets: [copper], filler: from("belt"), belts: [{ ...line(50, "iron-ore"), lanes: [lanes("iron-ore")[0], lanes("copper-plate")[1]] }] },
        { name: "a belt onto which an inserter puts an item that no lane names", gets: [copper], filler: from("belt"), belts: [line(50, null)], chests: [endless(51, "copper-plate")], more: [carries(end("chest", 51), end("belt", 50))] },
        { name: "a splitter before the belt", gets: [copper], filler: { source: { ...end("belt", 50), splitter_feeds: [{ inserter: 12, belt: 51, lane: 1, item: copper }] } }, belts: [line(50, "iron-ore"), line(51, null)],
            chests: [endless(51, "copper-plate")], more: [carries(end("chest", 51), end("belt", 51))] },
        { name: "a machine", gets: [itemRef("copper-cable")], filler: from("machine"), machines: [makes("copper-cable")] },
        { name: "a by-product and a result by chance", gets: [itemRef("uranium-235"), itemRef("uranium-238")], filler: from("machine"), machines: [makes("uranium-processing", { prototype: "centrifuge" })] },
        { name: "the same ore in another quality", gets: [itemRef("iron-ore", "rare")], filler: from("chest"), chests: [{ ...endless(50, "iron-ore"), item_filter: [{ item_name: itemRef("iron-ore", "rare"), request_count: 100 }] }] },
        { name: "what spoils in a chest", gets: [itemRef("spoilage")], filler: { ...from("chest"), filters: [itemRef("spoilage")] }, chests: [endless(50, "nutrients")] },
        { name: "what spoils in the silo", gets: [itemRef("nutrients"), itemRef("spoilage")], filler: { ...from("chest"), filters: [itemRef("nutrients")] }, chests: [endless(50, "nutrients")] },
        { name: "what spoils in a machine that waits for it", gets: [itemRef("spoilage")], filler: { ...from("machine"), filters: [itemRef("spoilage")] }, machines: [makes("iron-gear-wheel")], chests: [endless(51, "nutrients")], more: [carries(end("chest", 51), end("machine", 50))] },
        { name: "an inserter with a blacklist that names another item", gets: [copper], filler: { ...from("chest"), filters: [itemRef("iron-plate")], filter_mode: "blacklist" }, chests: [endless(50, "copper-plate")] },
        // and what the build shows to stay out
        { name: "nothing: the same ore from a second drill", gets: [], drills: [{ ...ore_drill, mined_item_name: itemRef("iron-ore"), target: end("chest", 1) }] },
        { name: "nothing: the same ore from a car", gets: [], filler: from("chest"), chests: [starts("car", "iron-ore")] },
        { name: "nothing: what spoils into the same ore, where the filter names the ore", gets: [], filler: { ...from("chest"), filters: [itemRef("iron-ore")] }, chests: [endless(50, "iron-bacteria")] },
        { name: "nothing: a filter that names the ore", gets: [], filler: { ...from("chest"), filters: [itemRef("iron-ore")] }, chests: [starts("car")] },
        { name: "nothing: a blacklist that names the item", gets: [], filler: { ...from("chest"), filters: [copper], filter_mode: "blacklist" }, chests: [starts("car")] },
        { name: "nothing: a car that is empty and that nothing fills", gets: [], filler: from("chest"), chests: [{ id: 50, type: "car" }] },
        { name: "nothing: an infinity chest that removes what an inserter puts into it", gets: [], filler: from("chest"), chests: [endless(50, "iron-ore", 100, { remove_unfiltered_items: true }), starts("car", "copper-plate", 51)], more: [carries(end("chest", 51), end("chest", 50))] },
        { name: "nothing: an item too heavy for the rocket", gets: [], filler: from("chest"), chests: [endless(50, "rocket-silo")] },
    ])("knows the second item that gets into the silo from $name", way => {
        expect(secondItemsOf(way)).toEqual(way.gets);
    });

    it.each([{ request_count: 100, fills: true }, { request_count: 0, fills: false }])("counts a chest as a source of copper plates only where it supplies them: $request_count", ({ request_count, fills }) => {
        const config = built({});
        // the ore keeps the chest a source; the drill brings the same ore
        const supply = { id: 40, type: "infinity-chest", item_filter: [{ item_name: itemRef("iron-ore"), request_count: 100 }, { item_name: itemRef("copper-plate"), request_count }] };
        expect(aContainerMayFill(ConfigSchema.parse({ ...config, chests: [...config.chests!, supply],
            inserters: [...config.inserters, { id: 30, source: end("chest", 40), sink: end("chest", 1), stack_size: 1 }] }))).toBe(fills);
    });

    it.each([
        { fills: false, cargo: "copper-ore", recipe: "copper-plate", prototype: "electric-furnace", why: "needs nothing else" },
        { fills: true, cargo: "copper-ore", recipe: "copper-plate", prototype: "stone-furnace", why: "burns a fuel too" },
        { fills: true, cargo: "copper-cable", recipe: "electronic-circuit", prototype: "assembling-machine-3", why: "needs iron plates too" },
    ])("says that $cargo fills the silo in the end: $fills, where the $prototype that uses it $why and an infinity chest removes its products", ({ fills, cargo, recipe, prototype }) => {
        const config = built({ fillers: [cargo] });
        expect(aContainerMayFill(ConfigSchema.parse({ ...config, machines: [...config.machines, { ...config.machines[0], id: 2, recipe: itemRef(recipe), prototype }],
            chests: [...config.chests!, { id: 60, type: "infinity-chest", remove_unfiltered_items: true, item_filter: [] }],
            inserters: [...config.inserters, { id: 30, source: end("chest", 1), sink: end("machine", 2), filters: [itemRef(cargo)], stack_size: 1 },
                { id: 31, source: end("machine", 2), sink: end("chest", 60), stack_size: 1 }] }))).toBe(fills);
    });

    // a clock keeps the inserters off that serve only a machine which the setpoint does not need (the core's planning/unused_machines.rs)
    const gear = itemRef("iron-gear-wheel"), set = { overrides: { enable_control: { mode: "ALWAYS" } } };
    const removing = { id: 60, type: "infinity-chest", remove_unfiltered_items: true, item_filter: [] };
    const plates_on = { id: 51, type: "turbo-transport-belt", lanes: lanes("iron-plate").map(lane => ({ ...lane, lane_end: { kind: "infinite" } })) };
    it.each([
        // either machine may be the one that the clock keeps off
        { name: "makes the target plates too", unproven: [itemRef("iron-ore"), gear], own: {}, to: end("chest", 60) },
        { name: "makes the target plates too, and the user has set its inserters", unproven: [itemRef("iron-ore")], own: set, to: end("chest", 60) },
        { name: "makes the target plates too, and the user has set the inserters of both", unproven: [], own: set, ore: set, to: end("chest", 60) },
        { name: "makes plates that an inserter takes from a belt to the target machine", unproven: [itemRef("iron-ore"), gear], own: {}, to: end("belt", 51), target: "iron-stick" },
    ])("names what may fill the silo where a recycler of gears $name", ({ unproven, own, ore = {}, to, target }) => {
        const base = built({ fillers: ["iron-gear-wheel"] }), sticks = target !== undefined;
        const config = ConfigSchema.parse({ ...base, ...(sticks && { setpoint: { ...base.setpoint, item: itemRef(target) } }), belts: [...base.belts, plates_on], chests: [...base.chests!, removing],
            machines: [...base.machines, { ...makes("iron-gear-wheel-recycling"), prototype: "recycler" }, ...(sticks ? [{ ...makes(target), id: 52 }] : [])],
            inserters: [...base.inserters.map(row => sticks && row.id === 9 ? { ...row, sink: end("belt", 51) } : row.id === 11 ? row : { ...row, ...ore }), { id: 30, source: end("chest", 1), sink: end("machine", 50), filters: [gear], stack_size: 1, ...own },
                { id: 31, source: end("machine", 50), sink: to, stack_size: 1, ...own }, ...(sticks ? [carries(end("belt", 51), end("machine", 52))] : [])] });
        expect(containersThatMayFill(config)[0]?.unproven ?? []).toEqual(unproven);
    });

    it.each([{ type: "car" }, { type: "belt" }])("does not ask where a single cargo goes: one ore over a $type to the target machine", ({ type }) => {
        const config = built({}), way = end(type === "car" ? "chest" : "belt", 50);
        expect(aContainerMayFill(ConfigSchema.parse({ ...config,
            chests: [...config.chests!, ...(type === "car" ? [{ id: 50, type }] : [])], belts: [...config.belts, ...(type === "belt" ? [{ ...config.belts[0], id: 50, lanes: lanes("iron-ore") }] : [])],
            inserters: [...config.inserters.filter(({ id }) => id !== 1), { id: 1, source: end("chest", 1), sink: way, stack_size: 1 }, { id: 2, source: way, sink: end("machine", 1), stack_size: 1 }] }))).toBe(false);
    });

    it.each([
        { name: "the target is the molten iron that the machine makes from the ore", fills: true, target: "molten-iron" },
        { name: "the target machine casts from that molten iron", fills: true, pipes: ["system-1", "system-1"] },
        { name: "the target machine casts from other pipes", fills: false, pipes: ["system-1", "system-2"] },
        { name: "the target machine casts and the build does not say how the pipes run", fills: true },
        { name: "the pipes were read before the target machine got its recipe", fills: true, pipes: ["system-1", "system-2"], read_as: "casting-iron-gear-wheel" },
        { name: "the target machine casts copper", fills: false, target: "copper-plate", casts: "casting-copper" },
    ])("follows a fluid: copper plates fill the silo in the end: $fills, where $name", ({ fills, target = "iron-plate", casts = "casting-iron", pipes, read_as = casts }) => {
        const config = built({ fillers: ["copper-plate"] });
        const foundry = (id: number, recipe: string) => ({ ...config.machines[0], id, recipe: itemRef(recipe), prototype: "foundry" });
        const fluid_topology = pipes && { machines: [{ machine_id: 1, recipe: "iron-ore-melting", boxes: [{ role: "output", system: pipes[0] }] },
            { machine_id: 3, recipe: read_as, boxes: [{ role: "input", system: pipes[1] }] }] } as unknown as Config["fluid_topology"];
        expect(aContainerMayFill({ ...config, setpoint: { ...config.setpoint, item: itemRef(target) },
            machines: [foundry(1, "iron-ore-melting"), ...(target === "molten-iron" ? [] : [foundry(3, casts)])], fluid_topology })).toBe(fills);
    });

    it.each([{ joined: true }, { joined: false }])("follows a splitter between two belts to the target machine: $joined", ({ joined }) => {
        const config = built({ fillers: ["copper-plate"] });
        const belt = (id: number) => ({ ...config.belts[0], id, lanes: lanes("iron-ore") });
        const arm = (id: number, source: object, sink: object) => ({ ...config.inserters[0], id, source, sink });
        expect(aContainerMayFill({ ...config, belts: [...config.belts, belt(2), belt(3)] as Config["belts"],
            inserters: [...config.inserters.filter(({ id }) => id !== 1), { ...arm(1, end("chest", 1), end("belt", 2)), filters: [itemRef("iron-ore")] },
                arm(2, { ...end("belt", 3), ...(joined && { splitter_feeds: [{ inserter: 1, belt: 2, lane: 1, item: itemRef("iron-ore") }] }) }, end("machine", 1))] as Config["inserters"] })).toBe(joined);
    });

    it("asks each chest once for an ingredient, where two inserters lead from each car to the next", () => {
        const cars = 14, base = built({});
        let reads = 0;
        const arms = Array.from({ length: cars }, (_, k) => [0, 1].map(twin => ({ id: 100 + 2 * k + twin, sink: end("chest", k === cars - 1 ? 1 : 51 + k), stack_size: 1,
            get source() { if (k === 0) reads++; return end("chest", 50 + k); } }))).flat().slice(0, 2 * cars - 1);
        const config = { ...base, chests: [...base.chests!, ...Array.from({ length: cars }, (_, k) => ({ id: 50 + k, type: "car" }))] as Config["chests"],
            inserters: [...base.inserters, ...arms] as Config["inserters"] };
        expect(siloDropRefusals(config)).toEqual([]);
        // 122,880 when each way to a chest was followed again
        expect(reads).toBeLessThan(200);
    });

    it("does not throw on a build that the editor has half made", () => {
        const none = { name: "", quality: "normal" }, unknown = { name: "no-such-thing", quality: "normal" };
        const { drills, chests, machines, ...rest } = built({ fillers: ["iron-plate"] });
        for (const item of [none, unknown] as ReturnType<typeof itemRef>[]) {
            const half = { ...rest, drills: { configs: drills!.configs.map(drill => ({ ...drill, mined_item_name: item })) },
                machines: machines.map(row => ({ ...row, recipe: item })),
                chests: chests!.map(chest => chest.type === "infinity-chest" ? { ...chest, item_filter: [{ item_name: item, request_count: 1 }] } : { ...chest, contents: [{ item, count: 1 }] }) } as Config;
            expect(siloDropRefusals(half)).toEqual([]);
            expect(siloDropRefusals({ ...half, chests: [half.chests![0]] })).toEqual([]);
            expect(siloDropRefusals({ ...half, inserters: [...half.inserters, ...half.inserters] }).map(refusal => refusal.text)).toEqual([drillText(1, MANY_ARMS)]);
        }
    });
});

describe("an item that nothing takes out of a container", () => {
    const only = (...items: ItemRef[]) => ({ filters: items }), copper = itemRef("copper-plate"), ore = itemRef("iron-ore");
    const endless = (id: number, item: string, request_count = 100) => ({ id, type: "infinity-chest", item_filter: [{ item_name: itemRef(item), request_count }] });
    const out = (sink: object, more = {}) => ({ id: 30, source: end("chest", 1), sink, stack_size: 1, ...more });
    const container = (more: object) => ({ id: 60, ...more }), into = end("chest", 60);
    const maker = (recipe: string, more = {}) => ({ id: 3, recipe: itemRef(recipe), crafting_speed: 1, productivity: 0, ...more });
    interface Untaken { name: string; fillers?: string[]; rows?: object[]; chests?: object[]; machines?: object[]; change?: (config: Config) => object }
    /** The silo with no drill, whose ore goes to the furnace that makes the target, with inserters, containers and machines added */
    const configOf = ({ fillers = ["iron-ore", "copper-plate"], rows = [], chests = [], machines = [], change = () => ({}) }: Omit<Untaken, "name">) => {
        const base = built({ drills: 0, fillers });
        const config = { ...base, inserters: [...base.inserters, ...rows], chests: [...base.chests!, ...chests], machines: [...base.machines, ...machines] } as Config;
        return ConfigSchema.parse({ ...config, ...change(config) });
    };
    const says = (item: string, silo = 1) => `othing takes ${item} out of rocket silo ${silo}, so it may fill the silo and stop the build.`;
    const PLATES = `Deadlock risk: n${says("copper plate")}`;
    const rowsOf = (config: Config, id: number, more: object) => config.inserters.map(row => row.id === id ? { ...row, ...more } : row);
    /** The furnace takes its ore from a chest, and puts the plates into the silo */
    const collects = (config: Config) => ({ inserters: [...rowsOf(config, 9, { sink: end("chest", 1) }).filter(row => row.id !== 1), { id: 1, source: end("chest", 21), sink: end("machine", 1), stack_size: 1 }] });

    /** The build with a container with slots in the place of the silo */
    const inPlace = (type: string, slot_filters: object[] = []) => (config: Config) => ({ chests: config.chests!.map(row => row.id === 1 ? { id: 1, type, slot_filters } : row) });

    it.each([["car", "car"], ["tank", "tank"], ["cargo-wagon", "cargo wagon"]])("is told of copper plates in a %s, also where slots are filtered to them alone", (type, name) => {
        const text = `Deadlock risk: nothing takes copper plate out of ${name} 1, so it may fill the ${name} and stop the build.`;
        expect(containerDeadlockRiskText(configOf({ change: inPlace(type) }))).toBe(text);
        expect(containerDeadlockRiskText(configOf({ change: inPlace(type, [{ slot: 1, item: copper }]) }))).toBe(text);
    });

    it.each<Untaken>([
        { name: "only the furnace takes from the silo" },
        { name: "the filter of another inserter leaves it out", rows: [out(end("belt", 1), only(ore))] },
        { name: "the blacklist of another inserter names it", rows: [out(end("belt", 1), { ...only(copper), filter_mode: "blacklist" })] },
        { name: "the chest behind another inserter is for one other item", rows: [out(into)], chests: [container({ type: "buffer-chest", storage_size: 48, item_filter: ore })] },
        { name: "the machine behind another inserter does not use it", rows: [out(end("machine", 3))], machines: [maker("iron-gear-wheel")] },
    ])("is told of copper plates where $name", way => expect(containerDeadlockRiskText(configOf(way))).toBe(PLATES));

    /** Nutrients that a machine other than the furnace takes out of the silo */
    const FED = { rows: [out(end("machine", 3), only(itemRef("nutrients")))], machines: [maker("fish-breeding", { prototype: "biochamber" })] };
    /** The silo gets nutrients alone and passes them on to the machine that makes the target */
    const nutrientsOnly = (config: Config) => ({ setpoint: { ...config.setpoint, item: itemRef("raw-fish") }, machines: config.machines.map(row => ({ ...row, recipe: itemRef("fish-breeding"), prototype: "biochamber" })) });
    it.each<Untaken & { stays: string }>([
        { name: "copper plates alone, not of what the nutrients beside them spoil into", stays: "copper plate", fillers: ["nutrients", "copper-plate"], change: nutrientsOnly },
        { name: "spoilage that an infinity chest supplies", stays: "spoilage", fillers: ["iron-ore", "spoilage"] },
        { name: "spoilage that an infinity chest supplies beside nutrients", stays: "spoilage", fillers: ["iron-ore", "nutrients", "spoilage"], ...FED },
    ])("is told of $name", ({ stays, ...way }) => expect(containerDeadlockRiskText(configOf(way))).toBe(`Deadlock risk: n${says(stays)}`));

    it("leaves the text about a silo that a drill fills as it is for nutrients that a machine takes, and for what they spoil into", () => {
        expect(containerDeadlockRiskText(configOf({ ...FED, fillers: ["nutrients"], change: () => ({ drills: built({}).drills }) }))).toBe("Deadlock risk: rocket silo 1 gets iron ore, nutrients and spoilage from different sources. If the build does not use up all the nutrients and spoilage, they may fill the silo and stop the build.");
    });

    it("is told of the rare iron ore that a filter leaves beside the iron ore", () => {
        const rare = itemRef("iron-ore", "rare");
        const config = configOf({ change: ({ chests, ...config }) => ({ inserters: rowsOf(config as Config, 1, only(ore)), chests: chests!.map(row => row.id === 22 ? { ...row, item_filter: [{ item_name: rare, request_count: 100 }] } : row) }) });
        expect(containerDeadlockRiskText(config)).toBe(`Deadlock risk: n${says(textWords().item(rare))}`);
        expect(textWords().item(rare)).not.toBe(textWords().item(ore));
    });

    /** Normal and legendary nutrients go into the silo, and an inserter takes them to the biochamber that makes the target */
    const bothNutrients = (more = {}) => configOf({ fillers: ["nutrients", "nutrients"], change: config => ({ ...nutrientsOnly(config), inserters: rowsOf(config, 1, more),
        chests: config.chests!.map(row => row.id === 22 ? { ...row, item_filter: [{ item_name: itemRef("nutrients", "legendary"), request_count: 100 }] } : row) }) });

    it("is not told of legendary nutrients that a biochamber gets beside normal ones: it burns fuel of every quality", () => {
        expect(containerDeadlockRiskText(bothNutrients())).toBe("");
        expect(aContainerMayFill(bothNutrients())).toBe(false);
    });

    it("is told the same of legendary bioflux that a captive biter spawner burns as of normal bioflux", () => {
        const textOf = (quality: "normal" | "legendary") => containerDeadlockRiskText(configOf({ fillers: ["bioflux"], rows: [out(end("machine", 3)), { id: 31, source: end("machine", 3), sink: into, stack_size: 1 }],
            machines: [maker("biter-egg", { prototype: "captive-biter-spawner" })], chests: [container({ type: "infinity-chest", item_filter: [], remove_unfiltered_items: true })],
            change: config => ({ drills: built({}).drills, chests: config.chests!.map(row => row.id === 21 ? { ...row, item_filter: [{ item_name: itemRef("bioflux", quality), request_count: 100 }] } : row) }) }));
        expect(textOf("legendary").replaceAll("legendary ", "")).toBe(textOf("normal"));
    });

    it("is told of the legendary nutrients that a filter for normal ones leaves", () => {
        const text = containerDeadlockRiskText(bothNutrients(only(itemRef("nutrients"))));
        expect(text).toBe(`Deadlock risk: n${says(textWords().item(itemRef("nutrients", "legendary")))}`);
    });

    it("names several items of a silo, and several silos, with today's doubt about another silo after them", () => {
        const items = ["iron-ore", "copper-plate", "coal", "stone"], they = (list: string) => PLATES.replace("copper plate", list).replace("it may", "they may");
        expect(containerDeadlockRiskText(configOf({ fillers: items.slice(0, 3) }))).toBe(they("copper plate or coal"));
        expect(containerDeadlockRiskText(configOf({ fillers: items }))).toBe(they("copper plate, coal or stone"));
        // the furnace takes ore from silo 2 as well
        const second = (item: string, drills: object[] = [], more: object[] = []) => configOf({ chests: [{ id: 2, type: "rocket-silo" }, endless(23, item), container({ type: "car" })],
            rows: [{ id: 13, source: end("chest", 21), sink: end("chest", 2), stack_size: 1 }, { id: 14, source: end("chest", 23), sink: end("chest", 2), stack_size: 1 },
                { id: 2, source: end("chest", 2), sink: end("machine", 1), stack_size: 1 }, ...more], change: () => ({ drills: { configs: drills } }) });
        expect(containerDeadlockRiskText(second("coal"))).toBe(`${PLATES} N${says("coal", 2)}`);
        const drilled = second("coal", [{ ...built({}).drills!.configs[0], target: end("chest", 2) }], [{ ...out(into, only(itemRef("coal"))), source: end("chest", 2) }]);
        const doubt = "ocket silo 2 gets iron ore and coal from different sources. If the build does not use up all the coal, it may fill the silo and stop the build.";
        expect(containerDeadlockRiskText(drilled)).toBe(`${PLATES} R${doubt}`);
        // the silo with the untaken item comes first, whatever the order of the rows
        expect(containerDeadlockRiskText({ ...drilled, chests: [...drilled.chests!].reverse() })).toBe(`${PLATES} R${doubt}`);
        expect(containerDeadlockRiskText({ ...drilled, inserters: drilled.inserters.filter(({ id }) => id !== 12) })).toBe(`Deadlock risk: r${doubt}`);
    });

    it.each<Untaken>([
        // the end of the line: the silo collects what the build makes
        { name: "the silo collects the product alone", fillers: ["iron-ore"], change: config => ({ inserters: (collects(config).inserters as Config["inserters"]).filter(({ id }) => id !== 11) }) },
        { name: "the silo collects the product and copper plates", change: config => ({ inserters: (collects(config).inserters as Config["inserters"]).filter(({ id }) => id !== 11) }) },
        { name: "the silo passes the ore on and collects the product", fillers: ["iron-ore"], change: config => ({ inserters: rowsOf(config, 9, { sink: end("chest", 1) }) }) },
        // an inserter takes it, however slowly
        { name: "an inserter without filters takes to an infinity chest", rows: [out(into)], chests: [container({ type: "infinity-chest", remove_unfiltered_items: true, item_filter: [] })] },
        { name: "an inserter takes to an infinity chest that keeps it", rows: [out(into)], chests: [{ ...endless(60, "iron-ore") }] },
        { name: "the filter of an inserter names it", rows: [out(into, only(copper))], chests: [container({ type: "car" })] },
        { name: "an inserter takes to a belt of another item", rows: [out(end("belt", 1))] },
        { name: "a machine uses it", rows: [out(end("machine", 3))], machines: [maker("copper-cable")] },
        { name: "a furnace burns it", fillers: ["iron-ore", "coal"], rows: [out(end("machine", 3))], machines: [maker("stone-brick", { prototype: "stone-furnace" })] },
        { name: "a furnace burns it or the other fuel of the silo", fillers: ["iron-ore", "wood", "coal"], rows: [out(end("machine", 3))], machines: [maker("stone-brick", { prototype: "stone-furnace" })] },
        // it does not get into the silo as cargo
        { name: "no source supplies it", fillers: ["iron-ore"], rows: [{ id: 12, source: into, sink: end("chest", 1), stack_size: 1 }], chests: [endless(60, "copper-plate", 0)] },
        { name: "a filter keeps it out of the silo", change: config => ({ inserters: rowsOf(config, 12, only(ore)) }) },
        // it is there only because another item spoils
        { name: "the silo passes nutrients on, which spoil", fillers: ["nutrients"], change: nutrientsOnly },
        { name: "the silo passes nutrients on, which spoil in a car before it too", fillers: [], chests: [container({ type: "car" }), endless(61, "nutrients")], change: nutrientsOnly,
            rows: [{ id: 12, source: end("chest", 61), sink: into, stack_size: 1 }, { id: 13, source: into, sink: end("chest", 1), stack_size: 1 }] },
        { name: "it is too heavy for the rocket", fillers: ["iron-ore", "rocket-silo"] },
        { name: "it goes into the recipe of the silo", fillers: ["iron-ore", "rocket-fuel"] },
        { name: "the target does not depend on the silo", change: config => ({ setpoint: { ...config.setpoint, item: itemRef("iron-gear-wheel") }, machines: [...config.machines, maker("iron-gear-wheel")] }) },
        // a car, a tank or a wagon in the place of the silo
        { name: "a car has a slot filtered to the ore", change: inPlace("car", [{ slot: 1, item: ore }]) },
        { name: "a car has no free slot for the plates", change: inPlace("car", [{ slot: 1, item: copper }, ...Array.from({ length: 79 }, (_, index) => ({ slot: index + 2, item: ore }))]) },
        { name: "an inserter takes the plates out of a car", rows: [out(into, only(copper))], chests: [container({ type: "tank" })], change: inPlace("car") },
        { name: "drills fill a car and a furnace takes both ores, one of them over a belt", fillers: ["iron-ore", "copper-ore"], rows: [out(end("belt", 2), only(itemRef("copper-ore")))],
            change: config => ({ ...inPlace("car")(config), drills: built({}).drills, belts: [...config.belts, { ...config.belts[0], id: 2, lanes: lanes("copper-ore") }] }) },
        { name: "an infinity chest gets both", change: config => ({ chests: config.chests!.map(row => row.id === 1 ? endless(1, "iron-ore") : row) }) },
    ])("is not told where $name", way => {
        const config = configOf(way);
        expect(containerDeadlockRiskText(config)).toBe("");
        expect(aContainerMayFill(config)).toBe(false);
    });
});
