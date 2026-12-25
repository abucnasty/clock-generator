import { readFileSync } from "node:fs";
import path from "node:path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import { itemRef } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";
import { generateClockAlternatives } from "../crafting/alternatives/alternatives";
import { targetRateMaxOf } from "../crafting/plan/max-rate";
import { validateConfig } from "../crafting/plan/validate-config";
import { importBlueprint, type ImportInputs } from "../import";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import { insertersScopeProblem } from "./inserter-scope";
import { pasteRefusals } from "./paste-refusals";
import { ConfigSchema, type Config } from "./schema";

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
const DRILL_TEXT = "Drill 1 drops straight into rocket silo 1. The clock generator cannot clock that yet.";
const machine = (id: number) => ({ entity: { kind: "machine", id }, inserter_ids: [], text: machineText(id), kind: "scope" });
const DRILL = { entity: { kind: "drill", id: 1 }, inserter_ids: [], text: DRILL_TEXT, kind: "scope" };

describe("an imported build whose machine or drill drops straight into a rocket silo", () => {
    it.each([
        { name: "a machine", entities: [silo, ...recycler(10, 1, "iron-gear-wheel")], refusals: [machine(1)] },
        { name: "a machine whose results the silo's recipe takes", entities: [silo, ...recycler(10, 1, "scrap")], refusals: [machine(1)] },
        { name: "a drill", entities: [silo, drill], refusals: [DRILL] },
        { name: "two machines and a drill", entities: [silo, drill, ...recycler(10, 1, "scrap"), ...recycler(20, -2, "iron-gear-wheel")], refusals: [machine(1), machine(2), DRILL] },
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
        const second = { ...config.drills!.configs[0], id: 2 };
        const turned = { ...config, machines: [...config.machines].reverse(), drills: { configs: [second, ...config.drills!.configs] } };
        expect(pasteRefusals(turned).map(refusal => refusal.entity)).toEqual([
            { kind: "machine", id: 1 }, { kind: "machine", id: 2 }, { kind: "drill", id: 1 }, { kind: "drill", id: 2 }]);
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
