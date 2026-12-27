import { readFileSync } from "node:fs";
import path from "node:path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../config/schema";
import { pasteRefusals } from "../config/paste-refusals";
import { itemRef } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";
import { decodeBlueprint } from "./decode";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";

const data = JSON.parse(readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const research = JSON.parse(readFileSync(path.join(__dirname, "fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

/**
 * A rocket silo that an inserter loads with iron plates, copied to a blueprint by the game: with "Automatic requests
 * from space platforms" switched on, and with it off. A silo whose switch was never touched gives the same entry as off.
 */
const COPIED_ON = "0eNp9Uu1uwjAMfBf/ThEfLYi+yjRVoTUsInWK46Ah1Hef04oxaYifsX13vnPucPAJB3YkUN/BtYEi1B93iO5E1uca2R6hBg7tGaWIzgcYDTjq8Bvq1fhpAEmcOJyB0+PWUOoPyDpgHgSOjo60VbRfGAUMDCEqLFAWUapyu1tUBm5Qb8pFNUnMgCaiiKNTzIOMfbhik7TnBRm7xgn22jpaH9HAXJ5XeQhzoGLwVlBF25Cy1dVyaaAPXe5bKTzaaaWnq3E0/7ysf71Ese25cBSRVe2tl2rycknWK5VCPZ6QOss3eKGwMa/ifkNfLid6xtYNf2CD5WxnLjdPcQrc61UNpIiNsKWZ1vqG8ZL0LBqccMJ81ZyrQp7/w8BVk522qLbrfVWuy/1+uyp3m3H8AT+kxTU=";
const COPIED_OFF = "0eNp9UdFugzAM/Bc/h4oWaAW/Mk0oBbezGhyahGpVxb/PCeqYtKqPucvd+ewHHM2EoyMO0DyAOssemo8HeDqzNhFjPSA04Gx3wZB5MhZmBcQ9fkOznT8VIAcKhIswPe4tT8MRnXxQTwPiE7FQWfeFPoCC0XqRWY4hYlXlh02l4A5NUW6qFLEIWo8hEJ99/OhwsDdsJ+FMQId9SwEHoU7aeFSwwMsoz2BnORuNDiihnZ1i1W2eKxhsH3kdMoM6jbS2mmf1r8vut4sPurtkxB6dpL3tUqUu10kbsRKpwTNyr90dXiQU6tW639iXebJ32NH4RzZqF+sscLuGs3WDXDUeLa5NkPX8Cm6yuBRS7Xd1Ve7Kut5vy0Mxzz8LObgd";

const at = (entity_number: number, name: string, x: number, y: number, fields = {}) => ({ entity_number, name, position: { x, y }, ...fields });
const AUTOMATIC = { use_transitional_requests: true };
const silo = (entity_number: number, x: number, fields = {}) => at(entity_number, "rocket-silo", x, 0.5, { recipe: "rocket-part", ...fields });
const stock = (entity_number: number, x: number, y: number, ...items: (string | [string, string])[]) => at(entity_number, "infinity-chest", x, y, {
    infinity_settings: { filters: items.map((item, i) => ({ index: i + 1, name: [item].flat()[0], quality: [item].flat()[1] ?? "normal", count: 100, mode: "at-least" })) },
});
const arm = (entity_number: number, x: number, y: number, fields = {}) => at(entity_number, "stack-inserter", x, y, { quality: "legendary", direction: 0, ...fields });
const only = (...names: string[]) => ({ use_filters: true, filter_mode: "whitelist", filters: names.map((name, i) => ({ index: i + 1, name, quality: "normal", comparator: "=" })) });
/** A chest of the items and the inserter that brings them to the silo at `x` */
const loader = (first: number, x: number, ...items: Parameters<typeof stock>[3][]) => [stock(first, x, -5.5, ...items), arm(first + 1, x, -4.5)];
const drill = at(30, "electric-mining-drill", 6.5, 0.5, { direction: 12 });

const textOf = (entities: object[]) => "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: { item: "blueprint", version: 562949954076673, entities } }))).toString("base64");
function read(text: string, inputs: Partial<ImportInputs> = {}): ImportBuild {
    const build = importBlueprint(text, { research, answers: {}, ...inputs }, data);
    if (build.kind !== "build") throw new Error(JSON.stringify(build));
    return build;
}
const paste = (entities: object[], inputs?: Partial<ImportInputs>) => read(textOf(entities), inputs);
/** The silos named, each with the inserters and drills that load its cargo, all by their blueprint numbers */
const named = (build: ImportBuild) => (build.silo_blockers ?? []).map(({ entity_number, inserters, drills }) => {
    const numberOf = (list: string) => (id: number) => build.entities.find(e => e.row?.list === list && e.row.id === id)?.entity_number;
    return { silo: entity_number, by: [...inserters.map(numberOf("inserters")), ...drills.map(numberOf("drills"))] };
});

describe("a rocket silo set to automatic requests from space platforms", () => {
    it("is told by the key the game writes: true when switched on, none when off", () => {
        const switchOf = (text: string) => {
            const outcome = decodeBlueprint(text);
            return outcome.kind === "blueprint" ? outcome.entities.find(e => e.name === "rocket-silo") : undefined;
        };
        expect(switchOf(COPIED_ON)).toHaveProperty("use_transitional_requests", true);
        expect(switchOf(COPIED_OFF)).toBeDefined();
        expect(switchOf(COPIED_OFF)).not.toHaveProperty("use_transitional_requests");
        expect(switchOf(textOf([silo(1, 0.5, { use_transitional_requests: false })]))).not.toHaveProperty("use_transitional_requests");
    });

    it("blocks the game's own copy whose inserter brings cargo, and not the copy with the switch off", () => {
        const on = read(COPIED_ON), off = read(COPIED_OFF);
        const arms = on.entities.filter(e => e.name === "stack-inserter").map(e => e.entity_number);
        expect(arms).toHaveLength(1);
        expect(named(on)).toEqual([{ silo: on.entities.find(e => e.name === "rocket-silo")!.entity_number, by: arms }]);
        expect(off).not.toHaveProperty("silo_blockers");
        // nothing else of the build differs
        expect({ ...on, silo_blockers: undefined, chests: on.chests.map(c => ({ ...c, position: null })), inserters: on.inserters.length })
            .toMatchObject({ belts: off.belts, inserters: off.inserters.length, chests: off.chests.map(c => ({ ...c, position: null })) });
    });

    it.each([
        { name: "an inserter", more: loader(10, 0.5, "iron-plate"), by: [11] },
        { name: "a drill", more: [drill], by: [30] },
        { name: "an ingredient of another quality", more: loader(10, 0.5, ["rocket-fuel", "rare"]), by: [11] },
        { name: "cargo among ingredients", more: loader(10, 0.5, "rocket-fuel", "iron-plate"), by: [11] },
        { name: "the cargo inserter alone, beside one with ingredients", more: [...loader(10, 0.5, "rocket-fuel"), ...loader(12, 2.5, "iron-plate")], by: [13] },
        { name: "a machine's product, by an inserter", more: [at(10, "assembling-machine-3", 0.5, -6.5, { recipe: "iron-gear-wheel" }), arm(11, 0.5, -4.5)], by: [11] },
        { name: "what another inserter puts into a car", more: [stock(10, 0.5, -9.5, "iron-plate"), arm(12, 0.5, -8.5), at(13, "car", 0.5, -6.5, { orientation: 0 }), arm(11, 0.5, -4.5)], by: [11] },
    ])("is blocked for $name", ({ more, by }) => {
        const answers = { "drill-ore:30": itemRef("iron-ore") };
        expect(named(paste([silo(1, 0.5, AUTOMATIC), ...more], { answers }))).toEqual([{ silo: 1, by }]);
        expect(paste([silo(1, 0.5), ...more], { answers }), "with the switch off").not.toHaveProperty("silo_blockers");
    });

    it.each([
        { name: "ingredients", more: loader(10, 0.5, "rocket-fuel", "low-density-structure", "processing-unit") },
        { name: "ingredients of the recipe's quality", quality: "rare", more: loader(10, 0.5, ["rocket-fuel", "rare"]) },
        { name: "an ingredient that the filter picks out of a mixed chest", more: [stock(10, 0.5, -5.5, "rocket-fuel", "iron-plate"), arm(11, 0.5, -4.5, only("rocket-fuel"))] },
        { name: "an ingredient from a chest that lacks the filter's other item", more: [stock(10, 0.5, -5.5, "rocket-fuel"), arm(11, 0.5, -4.5, only("rocket-fuel", "iron-plate"))] },
        { name: "nothing, as an inserter takes its cargo out", more: [arm(11, 0.5, -4.5, { direction: 8 }), at(10, "steel-chest", 0.5, -5.5)] },
    ])("is accepted where it gets only $name", ({ more, quality }) => {
        const build = paste([silo(1, 0.5, { ...AUTOMATIC, ...(quality && { recipe_quality: quality }) }), ...more]);
        expect(build).not.toHaveProperty("silo_blockers");
        expect(build.chests.some(chest => chest.type === "rocket-silo")).toBe(true);
    });

    it("names only the silo that has the switch on, of two that are loaded", () => {
        const two = [silo(1, 0.5), ...loader(10, 0.5, "iron-plate"), silo(2, 30.5, AUTOMATIC), ...loader(12, 30.5, "iron-plate")];
        expect(named(paste(two))).toEqual([{ silo: 2, by: [13] }]);
    });

    it("waits for a lane's item, and decides anew on each answer", () => {
        const belts = [0.5, 1.5, 2.5].map((x, i) => at(20 + i, "turbo-transport-belt", x, -5.5, { direction: 4 }));
        const entities = [silo(1, 0.5, AUTOMATIC), ...belts, arm(11, 1.5, -4.5)];
        const first = paste(entities);
        const keys = first.questions.filter(q => q.kind === "lane-item").map(q => q.key);
        expect(keys.length).toBeGreaterThan(0);
        expect(first).not.toHaveProperty("silo_blockers");
        const answered = (item: string) => paste(entities, { answers: Object.fromEntries(keys.map(key => [key, itemRef(item)])) });
        expect(named(answered("iron-plate"))).toEqual([{ silo: 1, by: [11] }]);
        expect(answered("rocket-fuel")).not.toHaveProperty("silo_blockers");
        expect(named(answered("iron-plate"))).toEqual([{ silo: 1, by: [11] }]);
    });

    it("does not block a section without the silo", () => {
        const gear = [stock(40, 60.5, -5.5, "iron-plate"), arm(41, 60.5, -4.5), at(42, "assembling-machine-3", 60.5, -2.5, { recipe: "iron-gear-wheel" }), arm(43, 60.5, -0.5), at(44, "steel-chest", 60.5, 0.5)];
        // the silo's section makes pipes, so that the paste has two sections with a machine
        const loaded = [silo(1, 0.5, AUTOMATIC), at(10, "assembling-machine-3", 0.5, -6.5, { recipe: "pipe" }), arm(11, 0.5, -4.5), stock(12, 0.5, -9.5, "iron-plate"), arm(13, 0.5, -8.5)];
        const whole = paste([...loaded, ...gear]);
        expect(named(whole)).toEqual([{ silo: 1, by: [11] }]);
        const unitOf = (number: number) => whole.units.find(unit => unit.inserters.includes(number))!.key;
        expect(paste([...loaded, ...gear], { selection: [unitOf(41)] })).not.toHaveProperty("silo_blockers");
        expect(named(paste([...loaded, ...gear], { selection: [unitOf(11)] }))).toEqual([{ silo: 1, by: [11] }]);
    });
});

describe("the clock generator's refusals beside a blocked silo", () => {
    const configOf = (build: ImportBuild) => ConfigSchema.parse(pasteConfigOf(build, { item: itemRef("iron-gear-wheel"), copies: 1, items_per_second: 1 }));

    it("leaves out the drill that the import's own refusal is about, and keeps a machine", () => {
        const recycler = [at(10, "recycler", 1, 7, { direction: 0 }), at(11, "stack-inserter", 0.5, 9.5, { direction: 8, quality: "legendary" }), stock(12, 0.5, 10.5, "scrap")];
        const build = paste([silo(1, 0.5, AUTOMATIC), drill, ...recycler], { answers: { "drill-ore:30": itemRef("iron-ore") } });
        const [blocker] = build.silo_blockers!;
        const config = configOf(build);
        // beside the machine alone the drill has no refusal of its own, so the switch is what refuses it
        expect(blocker).toMatchObject({ drills: [1], inserters: [] });
        expect(pasteRefusals(config).map(refusal => refusal.entity)).toEqual([{ kind: "machine", id: 1 }]);
        const crowded = { ...config, drills: { configs: [1, 2, 3].map(id => ({ ...config.drills!.configs[0], id })) } };
        const drills = [1, 2, 3].map(id => ({ kind: "drill", id }));
        expect(pasteRefusals(crowded).map(refusal => refusal.entity)).toEqual([{ kind: "machine", id: 1 }, ...drills]);
        expect(pasteRefusals(crowded, { inserters: [], drills: [1, 2, 3] }).map(refusal => refusal.entity)).toEqual([{ kind: "machine", id: 1 }]);
    });

    it("leaves out a belt pickup into its cargo, but keeps that inserter's refused capture and the other inserters", () => {
        const plates = [{ ingredient: itemRef("iron-plate"), stack_size: 4 }, { ingredient: null, stack_size: 4 }];
        const pickup = (id: number, sink: object, source = {}) => ({ id, source: { type: "belt", id: 1, pickup_length: 1, near_lane: 1, ...source }, sink, stack_size: 12, prototype: "fast-inserter", quality: "normal" });
        const into_silo = { type: "chest", id: 1 };
        const build = (source = {}) => ConfigSchema.parse({
            setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 }, machines: [{ id: 1, recipe: itemRef("iron-gear-wheel"), crafting_speed: 1, productivity: 0 }],
            belts: [1, 2].map(id => ({ id, type: "turbo-transport-belt", lanes: plates })), chests: [{ id: 1, type: "rocket-silo" }],
            inserters: [pickup(1, into_silo, source), pickup(2, { type: "belt", id: 2 })],
        });
        const blocked = { inserters: [1], drills: [] };
        expect(pasteRefusals(build()).map(refusal => refusal.inserter_ids)).toEqual([[1, 2]]);
        expect(pasteRefusals(build(), blocked).map(refusal => refusal.inserter_ids)).toEqual([[2]]);
        const bend = { pickup_capture: { status: "unsupported", entity_type: "transport-belt", reason: "bend" } };
        expect(pasteRefusals(build(bend), blocked).map(refusal => [refusal.kind, refusal.inserter_ids])).toEqual([["capture", [1]], ["scope", [2]]]);
    });
});
