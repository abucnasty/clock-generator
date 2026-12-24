import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioBlueprintFile } from "../blueprints/blueprint";
import { sample } from "../../tests/configs/kepler-chest";
import { proposeChest } from "../crafting/kepler/propose";
import { findRepeatedUnits } from "./copies-validator";
import { parseConfig } from "./loader";
import { planRepeatedUnitConversion } from "./repeated-unit-conversion";
import type { Config } from "./schema";

const samples = path.resolve(__dirname, "../../resources/config-samples");
const blueprint = fs.readFileSync(path.join(samples, "smelting/iron-plate/iron-plate-80-car-chest.scaffold"), "utf8").trim();
const file = decodeBlueprintFileBrowser(blueprint);
/** The sample with a description of `length` characters, which deflate makes small */
const described = (length: number) => encodeBlueprintFileBrowser({ blueprint: { ...file.blueprint!, description: "x".repeat(length) } });

/** The build with a number on every row */
function numbered(build: Config): Config {
    let number = 10;
    const rows = <T extends object>(list: T[]): T[] => list.map(row => ({ ...row, entity_number: ++number }));
    return { ...build, machines: rows(build.machines), inserters: rows(build.inserters), belts: rows(build.belts),
        ...(build.chests && { chests: rows(build.chests) }), ...(build.drills && { drills: { configs: rows(build.drills.configs) } }) };
}
const ofFile = (name: string) => JSON.parse(fs.readFileSync(path.join(samples, name), "utf8")) as Config;
const read = (config: object) => parseConfig(JSON.stringify(config));

describe("a configuration file with a pasted blueprint", () => {
    it("keeps the blueprint and the number of every row", async () => {
        for (const name of ["smelting/iron-plate/iron-plate-80-car-chest.json", "intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json"]) {
            const plain = ofFile(name);
            for (const pasted_build of [{ blueprint }, { blueprint, changed: true as const }]) {
                const parsed = await read({ ...numbered(plain), pasted_build });
                expect(parsed).toEqual({ ...numbered(await read(plain) as Config), pasted_build });
            }
        }
    });

    it("opens without a blueprint that cannot be read or unpacks to more than the limit", async () => {
        const build = numbered(sample());
        const parsed = await read(build);
        const book = encodeBlueprintFileBrowser({ blueprint_book: { item: "blueprint-book", blueprints: [{ index: 0, blueprint: file.blueprint }] } } as unknown as FactorioBlueprintFile);
        const unreadable: unknown[] = [null, blueprint, {}, { blueprint: 3 }, { blueprint: "" }, { blueprint: "hello" }, { blueprint: blueprint.slice(0, 200) },
            { blueprint: book }, { blueprint: described(5_000_000) }];
        for (const pasted_build of unreadable) expect(await read({ ...build, pasted_build })).toEqual(parsed);
        const large = { blueprint: described(1_000_000) };
        expect(await read({ ...build, pasted_build: { ...large, changed: "yes" } })).toEqual({ ...parsed, pasted_build: large });
    });

    it("stops unpacking at the limit: what comes after it is not read", () => {
        const text = described(5_000_000);
        const damaged = text.slice(0, -400) + "A".repeat(400);
        expect(() => decodeBlueprintFileBrowser(damaged, 1_000_000)).toThrow("more than 1000000 bytes");
        expect(() => decodeBlueprintFileBrowser(damaged)).not.toThrow("more than");
    });

    it.each([0, -3, 1.5, "7", null, 1e300])("leaves out the entity number %j", async entity_number => {
        const build = sample();
        const plain = await read(build);
        build.machines[0].entity_number = entity_number;
        build.chests[0].entity_number = entity_number;
        expect(await read(build)).toEqual(plain);
    });
});

it("the Kepler clock of a build is the same with a pasted blueprint", () => {
    const build = sample();
    expect(proposeChest({ ...numbered(build), pasted_build: { blueprint } })).toEqual(proposeChest(build));
    expect(proposeChest(build).kind).toBe("proposal");
});

describe("repeated copies with entity numbers", () => {
    const units = [1, 2, 3, 4];
    const build = (chest: "car" | "tank" | "cargo-wagon" | "buffer-chest"): Config => numbered({
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: units.map(id => ({ id, recipe: { name: "iron-gear-wheel", quality: "normal" }, crafting_speed: 1, productivity: 0 })),
        inserters: units.flatMap(id => [
            { id: 2 * id - 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id } },
            { id: 2 * id, source: { type: "machine", id }, sink: { type: "chest", id } },
        ]),
        belts: [{ id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }, { ingredient: null, stack_size: 1 }] }],
        chests: units.map(id => ({ id, type: chest, ...(chest === "buffer-chest" && { storage_size: 48, item_filter: { name: "iron-gear-wheel", quality: "normal" } }) })),
    } as Config);

    it.each(["car", "tank", "cargo-wagon", "buffer-chest"] as const)("are found with a %s each", chest => {
        expect(findRepeatedUnits(build(chest)).copies).toEqual(units.map(id => ({ machine_ids: [id] })));
    });

    it("are converted, and each kept row keeps its number", () => {
        const source = { ...build("buffer-chest"), pasted_build: { blueprint } };
        for (const split of [4, 2]) {
            const plan = planRepeatedUnitConversion(source, { split });
            if (plan.kind !== "available") throw new Error(plan.reason.message);
            const kept = 4 / split;
            expect(plan.candidate.machines).toEqual(source.machines.slice(0, kept));
            expect(plan.candidate.inserters).toEqual(source.inserters.slice(0, 2 * kept));
            expect(plan.candidate.belts).toEqual(source.belts);
            expect(plan.candidate.chests).toEqual(source.chests!.slice(0, kept));
            expect(plan.candidate.pasted_build).toEqual({ blueprint });
        }
    });
});
