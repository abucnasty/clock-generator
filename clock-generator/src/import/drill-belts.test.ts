/**
 * A mining drill of a paste that drops onto a belt: read where Check accepts it, and left out with its reason where not.
 * The blueprint is the one of the sample with such a drill, and each changed one is that blueprint with one edit.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import type { FactorioBlueprint } from "../blueprints/blueprint";
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { findRepeatedUnits } from "../config/copies-validator";
import { ConfigSchema } from "../config/schema";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const textOf = (file: string) => fs.readFileSync(path.join(ENGINE, file), "utf8").trim();
const DATA = JSON.parse(textOf("resources/data-filtered.json")) as FactorioData;
const SAMPLE = "resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt";
const TEXT = textOf(`${SAMPLE}.scaffold`);
const sample = JSON.parse(textOf(`${SAMPLE}.json`));

const STONE = itemRef("stone"), IRON_ORE = itemRef("iron-ore"), BRICK = itemRef("stone-brick");
const BONUSES = { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 3, bulk_inserter_capacity_bonus: 11, belt_stack_size_bonus: 3, recipes: {} };
const researchWith = (bonuses: Partial<typeof BONUSES> = {}): ImportInputs["research"] => ({ profile: "Test", template: "no-research", bonuses: { ...BONUSES, ...bonuses } });

type Entity = { entity_number: number; name: string; position: { x: number; y: number }; direction?: number } & Record<string, unknown>;
const { entities: ENTITIES } = (decodeBlueprintFileBrowser(TEXT) as unknown as { blueprint: { entities: Entity[] } }).blueprint;
const encode = (entities: object[]) => encodeBlueprintFileBrowser({ blueprint: { item: "blueprint", version: 562954249961473, entities } } as unknown as { blueprint: FactorioBlueprint });
const entity = (entity_number: number, name: string, x: number, y: number, more: object = {}) => ({ entity_number, name, position: { x, y }, ...more });
/** The sample's entities with these fields of some of them changed */
const changed = (changes: Record<number, object>) => ENTITIES.map(it => ({ ...it, ...changes[it.entity_number] }));

function paste(text: string, inputs: Partial<ImportInputs> = {}): ImportBuild {
    const build = importBlueprint(text, { research: researchWith(), answers: {}, ...inputs }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
}
const FOR_BRICKS: Partial<ImportInputs> = { setpoint: { item: BRICK } };
const configOf = (build: ImportBuild) => pasteConfigOf(build, { item: BRICK, items_per_second: 0.5, copies: 1 });
const keysOf = (build: ImportBuild) => build.questions.map(question => question.key);
const notesOf = (build: ImportBuild) => build.notes.map(({ entity_number, code }) => ({ entity_number, code }));
const leftOut = (build: ImportBuild) => build.layout.left_out_drills.map(({ entity_number, code }) => ({ entity_number, code }));

/** The rows of the sample, with the two fields that it does not state: how the import read the pickup, and that it is at the middle of the sixth tile */
function expectSampleRows(build: ImportBuild) {
    expect(build.drills).toEqual(sample.drills.configs);
    expect(build.belts).toEqual(sample.belts);
    const [{ source: { pickup_capture, path_position, ...source }, ...taker }, ...others] = build.inserters as [ImportBuild["inserters"][number] & { source: { pickup_capture?: { status: string }; path_position?: object } }, ...ImportBuild["inserters"]];
    expect(pickup_capture?.status).toBe("supported");
    expect(path_position).toEqual({ 1: 5.5, 2: 5.5 });
    expect([{ ...taker, source }, ...others]).toEqual(sample.inserters);
    expect(leftOut(build)).toEqual([]);
}

describe("a drill of a paste that drops onto a belt", () => {
    it("is imported as the sample states it, and Check accepts the build", () => {
        const build = paste(TEXT, FOR_BRICKS);
        expect(build.questions).toEqual([]);
        expectSampleRows(build);
        expect(ConfigSchema.safeParse(configOf(build)).error?.issues).toBeUndefined();
    });

    it("is read beside the power pole and the combinator that a build has, and not beside an entity of a mod", () => {
        const beside = (name: string) => paste(encode([...ENTITIES, entity(20, name, 2.5, -1.5)]), FOR_BRICKS);
        for (const name of ["medium-electric-pole", "decider-combinator"]) {
            const build = beside(name);
            expect(build.questions, name).toEqual([]);
            expectSampleRows(build);
        }
        expect(leftOut(beside("mod-item-source"))).toEqual([{ entity_number: 7, code: "drill:belt-other-supply" }]);
    });

    it("asks only for the ore where nothing tells it, and shows the drill and its belt meanwhile", () => {
        const open = paste(TEXT);
        expect(keysOf(open)).toEqual(["drill-ore:7"]);
        expect(open.questions[0].candidates).toEqual(expect.arrayContaining([STONE, IRON_ORE]));
        expect(open.layout.held_back.belts).toMatchObject([{ id: 1, type: "turbo-transport-belt" }]);
        expect(open.layout.held_back.drills).toMatchObject([{ id: 1, mined_item_name: null, target: sample.drills.configs[0].target }]);
        expect(leftOut(open)).toEqual([]);

        const stone = paste(TEXT, { answers: { "drill-ore:7": STONE } });
        expect(stone.questions).toEqual([]);
        expectSampleRows(stone);

        const iron = paste(TEXT, { answers: { "drill-ore:7": IRON_ORE } });
        expect(iron.drills).toEqual([]);
        expect(leftOut(iron)).toEqual([{ entity_number: 7, code: "drill:belt-ore" }]);
        expect(iron.belts).toMatchObject([{ lanes: [{ ingredient: null }, { ingredient: IRON_ORE }] }]);
        expect(iron.machines).toMatchObject([{ recipe: itemRef("iron-plate") }]);
        expect(keysOf(iron)).toEqual([]);
    });

    const LANES = ["lane-item:1:1", "lane-item:1:2"];
    const module = { items: [{ id: { name: "speed-module" }, items: { in_inventory: [{ inventory: 2, stack: 0 }] } }] };
    const second_drill = entity(20, "big-mining-drill", 0.5, -5.5, { direction: 8 });
    const side_load = entity(20, "turbo-transport-belt", 2.5, -3.5, { direction: 8 });
    it.each<[code: string, entities: object[], inputs: Partial<ImportInputs>, drills: number[], more_questions?: string[]]>([
        ["drill:belt-several-drills", [...ENTITIES, second_drill], {}, [7, 20]],
        ["drill:belt-other-supply", [...ENTITIES, side_load], {}, [7]],
        ["drill:onto-belt", changed(Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [n, { name: "fast-transport-belt" }]))), {}, [7]],
        ["drill:belt-bonus", changed({ 7: module }), {}, [7]],
        ["drill:belt-stack", ENTITIES, { research: researchWith({ belt_stack_size_bonus: 2 }) }, [7]],
        ["drill:belt-copies", ENTITIES, { setpoint: { item: BRICK, copies: 2 } }, [7], ["lane-sharing:1"]],
    ])("is left out with %s, and the lanes are asked as without the drill", (code, entities, inputs, drills, more_questions = []) => {
        const build = paste(encode(entities), { ...FOR_BRICKS, ...inputs });
        expect(leftOut(build)).toEqual(drills.map(entity_number => ({ entity_number, code })));
        expect(notesOf(build)).toEqual(expect.arrayContaining(drills.map(entity_number => ({ entity_number, code }))));
        expect(keysOf(build)).toEqual([...LANES, ...more_questions]);
        for (const list of ["machines", "drills", "inserters", "belts"] as const) expect(build[list]).toEqual([]);
        expect(build.chests).toMatchObject([{ id: 1, type: "infinity-chest" }]);
    });

    it("is left out where the belt's inserter is, as Check would refuse the build", () => {
        // with no furnace, the inserter has nowhere to put the stone
        const build = paste(encode(ENTITIES.filter(it => it.entity_number !== 8)), { answers: { "drill-ore:7": STONE } });
        expect(build.drills).toEqual([]);
        expect(leftOut(build)).toEqual([{ entity_number: 7, code: "drill:onto-belt" }]);
    });

    it("runs under the enable modes that Check offers for a drill onto a belt", () => {
        const build = paste(TEXT, FOR_BRICKS);
        const accepts = (mode?: string) => {
            const config = structuredClone(configOf(build)) as { drills: { configs: { overrides?: object }[] } };
            expect(config.drills.configs).toHaveLength(1);
            if (mode !== undefined) config.drills.configs[0].overrides = { enable_control: { mode, ...(mode === "CLOCKED" && { ranges: [{ start: 1, end: 10 }] }) } };
            return ConfigSchema.safeParse(config).success;
        };
        expect([undefined, "ALWAYS", "AUTO", "CLOCKED"].map(accepts)).toEqual([true, true, false, false]);
    });

    describe("in two such units side by side", () => {
        const second = ENTITIES.map(it => ({ ...it, entity_number: it.entity_number + 20, position: { x: it.position.x + 10, y: it.position.y } }));
        const both = encode([...ENTITIES, ...second]);

        it("is read in each, and Check takes the build as two copies of one unit", () => {
            const build = paste(both, FOR_BRICKS);
            expect(build.questions).toEqual([]);
            expect(build.drills.map(({ target }) => [target.type, target.id])).toEqual([["belt", 1], ["belt", 2]]);
            const parsed = ConfigSchema.safeParse(configOf(build));
            expect(parsed.error?.issues).toBeUndefined();
            expect(findRepeatedUnits(parsed.data!).gcd).toBe(2);
        });

        it("is read in a section of the first unit", () => {
            const [gears, plates] = [entity(60, "assembling-machine-3", 30.5, 0.5, { recipe: "iron-gear-wheel" }), entity(61, "infinity-chest", 30.5, -2.5, { infinity_settings: { filters: [{ index: 1, name: "iron-plate", count: 50, mode: "at-least" }] } })];
            const cut = paste(encode([...ENTITIES, gears, plates, entity(62, "fast-inserter", 30.5, -1.5)]), { ...FOR_BRICKS, selection: [8] });
            expect(cut.selection?.units).toEqual([8]);
            expectSampleRows(cut);
        });

        it("keeps the whole paste's reason in a section that no longer shows it", () => {
            // the inserter of the first machine drops onto the drill's belt, and a section of the second machine is without both
            const rails = changed({ 8: { name: "assembling-machine-3", recipe: "rail" } });
            const sticks = [entity(60, "assembling-machine-3", 2.5, -5.5, { recipe: "iron-stick" }), entity(61, "fast-inserter", 2.5, -3.5)];
            const cut = paste(encode([...rails, ...sticks]), { selection: [8] });
            expect(cut.selection?.units).toEqual([8]);
            expect(cut.removed_entities).toEqual([60, 61]);
            expect(cut.drills).toEqual([]);
            expect(leftOut(cut)).toEqual([{ entity_number: 7, code: "drill:belt-other-supply" }]);
        });
    });
});
