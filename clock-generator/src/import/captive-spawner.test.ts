import { describe, expect, it } from "vitest";
import data from "../../resources/data-filtered.json";
import { encodeBlueprintFile } from "../blueprints/serde";
import { itemRef } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";
import fixture from "./fixtures/captive-spawner.json";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const { spawner, around } = fixture;
const EGG = itemRef("biter-egg"), BIOFLUX = itemRef("bioflux");
const EGGS = { recipe: "biter-egg" };
const at = (entity_number: number, name: string, x: number, y: number, more: object = {}) => ({ entity_number, name, position: { x, y }, ...more });
/** The build without its bioflux chest (1), with something else at the inserter that brings the fuel */
const fedFrom = (...source: object[]) => [...source, spawner, ...around.filter(it => it.entity_number !== 1)];

function paste(entities: object[], inputs: Partial<ImportInputs> = {}, wires: number[][] = []): ImportBuild {
    const text = encodeBlueprintFile({ blueprint: { item: "blueprint", version: 562949954076673, entities, wires } } as never);
    const research = { profile: "", template: "no-research" as const, bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} } };
    const build = importBlueprint(text, { research, answers: {}, ...inputs }, data as unknown as FactorioData);
    if (build.kind !== "build") throw new Error(JSON.stringify(build));
    return build;
}
const codes = (build: ImportBuild, entity: number) => build.notes.filter(note => note.entity_number === entity).map(note => note.code);
/** The one row of a spawner: its fuel and energy stay unwritten, as the data gives one fuel and no effect on its energy */
const ROW = { id: 1, recipe: EGG, productivity: 0, crafting_speed: 1, prototype: "captive-biter-spawner", quality: "normal", position: spawner.position };
const ARMS = [
    { source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
    { source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 } },
];

describe("a captive biter spawner in a paste", () => {
    it.each([["with its recipe", EGGS], ["without a recipe", {}]])("is a machine that makes eggs from a chest of bioflux, %s in the blueprint", (_, recipe) => {
        const build = paste([{ ...spawner, ...recipe }, ...around]);
        expect(build.machines).toEqual([ROW]);
        expect(build.inserters).toMatchObject(ARMS);
        expect(build.suggested_target?.target).toMatchObject({ item: EGG, items_per_second: 0.5 });
        expect(build.questions).toEqual([]);
        expect(codes(build, 3)).toEqual([]);
        expect(build.layout.not_clocked).toEqual([]);
    });

    it("takes bioflux from a requester chest that asks for it, and the chest holds bioflux", () => {
        const requester = at(1, "requester-chest", 2.5, -1.5, { request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: "bioflux", count: 10 }] }] } });
        const build = paste(fedFrom(requester));
        expect(build.inserters).toMatchObject(ARMS);
        expect(build.chests[0]).toMatchObject({ type: "infinity-chest", item_filter: [{ item_name: BIOFLUX }] });
        expect(build.questions).toEqual([]);
    });

    it("asks for the item of a belt lane from outside, with bioflux as the one candidate, and takes the answer", () => {
        const belt = [1, 6, 7].map((n, i) => at(n, "transport-belt", 1.5 + i, -1.5, { direction: 4 }));
        const open = paste(fedFrom(...belt));
        expect(open.machines).toEqual([ROW]);
        const lanes = open.questions.filter(it => it.kind === "lane-item");
        expect(lanes.length).toBeGreaterThan(0);
        for (const question of lanes) {
            expect(question).toMatchObject({ reason: "fuel", candidates: [BIOFLUX] });
            expect(question.suggested_fuel).toBeUndefined();
        }
        const answered = paste(fedFrom(...belt), { answers: Object.fromEntries(lanes.map(it => [it.key, BIOFLUX])) });
        expect(answered.questions).toEqual([]);
        expect(answered.inserters[0]).toMatchObject({ source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } });
    });

    it("has the speed of its quality, with the calculation beside the number", () => {
        const build = paste([{ ...spawner, quality: "legendary" }, ...around]);
        expect(build.machines).toEqual([{ ...ROW, quality: "legendary", crafting_speed: 2.5 }]);
        expect(build.suggested_target?.target.items_per_second).toBe(1.25);
        expect(build.speeds).toMatchObject([{ list: "machines", id: 1 }]);
    });

    it("stands beside a biochamber, both with the ids of the entity order", () => {
        const chamber = at(9, "biochamber", 11.5, 1.5, { recipe: "bioflux" });
        const before = at(2, "assembling-machine-2", 18.5, 1.5, { recipe: "iron-gear-wheel" });
        const build = paste([chamber, spawner, before]);
        expect(build.machines.map(it => [it.id, it.prototype])).toEqual([[1, "assembling-machine-2"], [2, "captive-biter-spawner"], [3, "biochamber"]]);
    });

    it("has a row where nothing serves it, as another machine that nothing serves", () => {
        const build = paste([spawner]);
        expect(build.machines).toEqual([ROW]);
        const other = paste([at(3, "assembling-machine-2", 2.5, 2.5, { recipe: "iron-gear-wheel" })]);
        expect(build.notes).toEqual(other.notes);
        expect(build.questions).toEqual(other.questions);
        expect(build.read).toEqual(other.read);
    });

    it.each([["with its recipe", EGGS], ["without a recipe", {}]])("is asked nothing where a circuit wire sets its recipe, %s in the blueprint", (_, recipe) => {
        const wired = { ...spawner, ...recipe, control_behavior: { set_recipe: true } };
        const build = paste([wired, ...around, at(8, "constant-combinator", 7.5, 2.5)], {}, [[3, 1, 8, 1]]);
        expect(build).not.toHaveProperty("circuit_recipe_choices");
        expect(build.missing_circuit_recipes ?? []).toEqual([]);
        expect(build.machines).toEqual([]);
        expect(codes(build, 3)).toEqual(["circuit:wired-recipe"]);
    });

    it("keeps another recipe that the blueprint names", () => {
        expect(paste([{ ...spawner, recipe: "iron-gear-wheel" }, ...around]).machines).toMatchObject([{ recipe: itemRef("iron-gear-wheel") }]);
    });
});
