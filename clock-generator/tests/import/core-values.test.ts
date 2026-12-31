/**
 * What the import gives for the entities of small builds, in the file that the Rust core compares its own values with. The first
 * build gets every value from the import's rules, and the second states each one. docs/maintainer/entity-records.md says more.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import type { ImportInputs } from "../../src/import";
import type { PasteChoices } from "../../src/layout-build/of-paste";
import { textOfCases, valueCaseOf, type ValueCase } from "./core-values";
import { sampleBlueprints, SAMPLES } from "./entity-records";
import { arm, at, blueprintOf, encode, RESEARCH, settle, type RawEntity } from "./layout-builds";
import { GEAR, GEARS, ROCKET } from "./made-builds";
import { readJson, storedJson } from "./stored-builds";

const slot = (name: string, index = 1) => ({ index, name, quality: "normal", comparator: "=" });
const gives = (entity_number: number, x: number, y: number, ...names: string[]) => at(entity_number, "infinity-chest", x, y,
    { infinity_settings: { remove_unfiltered_items: false, filters: names.map((name, index) => ({ ...slot(name, index + 1), count: 200, mode: "at-least" })) } });
/** Steel (furnace 60) into a wagon (66), from a chest of iron plates (61) and a chest of fuel (63) */
const steelOn = (...fuels: string[]) => [at(60, "steel-furnace", 12, 2), gives(61, 11.5, -0.5, "iron-plate"), at(62, "fast-inserter", 11.5, 0.5), gives(63, 12.5, -0.5, ...fuels),
    at(64, "inserter", 12.5, 0.5), arm(65, 11.5, 3.5), at(66, "cargo-wagon", 11.5, 7, { orientation: 0, inventory: { filters: [slot("steel-plate")] } })];
const { recipes } = RESEARCH.bonuses;
const research = { ...RESEARCH, bonuses: { ...RESEARCH.bonuses, recipes: { "steel-plate": recipes["steel-plate"], "rocket-part": recipes["rocket-part"] } } };

/** Two copies of a build, saved as records, with these fields added to the records of its entities */
function caseOf(build: string, entities: readonly RawEntity[], stated: Record<number, object>): ValueCase {
    const text = encode(blueprintOf(entities)), settled = settle(text, { research, setpoint: { item: GEAR, copies: 2 } });
    const json = storedJson(text, settled.inputs, settled.build, { copies: 2, copy_offset: { x: 4, y: 0 } }) as { entities: { entity_number: number }[] };
    const { config } = readJson({ ...json, entities: json.entities.map(entity => ({ ...entity, ...stated[entity.entity_number] })) });
    if (config === null) throw new Error(`${build} gives no configuration`);
    return valueCaseOf(build, config);
}

const calculated = caseOf("calculated", [...GEARS, ...steelOn("coal"), ...ROCKET], {});
const stated = caseOf("stated", [...GEARS, ...steelOn("coal", "solid-fuel"), ...ROCKET].map(entity => ({ ...entity, ...(entity.entity_number === 12 && { override_stack_size: 3 }), ...(entity.entity_number === 13 && { override_stack_size: 5 }) })), {
    // 1.625 x 1.3001 is 2.1126625, which a user reads as 2.112663
    1: { quality: "uncommon", overrides: { crafting_speed: 2.112663, productivity: 12.5 } }, 60: { fuel: { name: "solid-fuel", quality: "normal" }, overrides: { crafting_speed: 1.5, productivity: 40 } },
    20: { overrides: { speed_bonus: 0.5, productivity: 35 } }, 26: { overrides: { crafting_speed: 2.5, productivity: 40 } },
    31: { lanes: { 1: { sharing: "shared", stack_size: 3, supply_rate: 7.5, lane_end: "infinite" }, 2: { sharing: "shared", lane_end: "unknown" } } }, 41: { lanes: { 1: { sharing: "shared" }, 2: { sharing: "shared", stack_size: 1 } } },
});
const valuesIn = ({ runs }: ValueCase, run: string) => Object.fromEntries(runs.find(it => it.run === run)!.values.map(({ entity, fact, value }) => [`${entity} ${fact}`, value]));

it("gives the core's test the values of its small builds", async () => {
    await expect(textOfCases([calculated, stated])).toMatchFileSnapshot("core-values.json");
});

it("gives what the game's rules make of the entities", () => {
    expect(valuesIn(calculated, "one copy")).toEqual({
        "machine:1 speed": 1.25, "machine:1 productivity": 0, "machine:1 fuel": null,
        // steel has 300% from research
        "machine:2 speed": 2, "machine:2 productivity": 3, "machine:2 fuel": "normal coal", "chest:2 speed": 1, "chest:2 productivity": 3,
        // a lane of a turbo belt brings 30 stacks of 4 a second
        ...Object.fromEntries([1, 2].flatMap(belt => [1, 2].flatMap(lane => [
            [`belt:${belt} lane ${lane} stack`, 4], [`belt:${belt} lane ${lane} lane end`, belt === 1 ? "dead_end" : "infinite"], [`belt:${belt} lane ${lane} supply`, [120, 1]],
        ]))),
        ...Object.fromEntries([16, 16, 16, 4, 4, 16].flatMap((hand, index) => [[`inserter:${index + 1} hand`, hand], [`inserter:${index + 1} hand of an item`, hand]])),
        "inserter:2 drop ticks": 5,
        // half an item a second, and 20% from research
        "drill:1 step": expect.closeTo(0.5 / 60, 15), "drill:1 bonus step": expect.closeTo(0.1 / 60, 15),
    });
});

it("gives what the user states", () => {
    expect(valuesIn(stated, "one copy")).toMatchObject({
        "machine:1 speed": 2.1126625, "machine:1 productivity": 0.125, "machine:2 speed": 1.5, "machine:2 productivity": 0.4, "machine:2 fuel": "normal solid-fuel",
        "chest:2 speed": 2.5, "chest:2 productivity": 0.4,
        "belt:1 lane 1 stack": 3, "belt:1 lane 1 lane end": "infinite", "belt:1 lane 1 supply": [15, 2], "belt:1 lane 2 lane end": "unknown", "belt:2 lane 2 stack": 1, "belt:2 lane 2 supply": [30, 1],
        "inserter:1 hand": 3, "inserter:1 hand of an item": 3, "inserter:2 hand": 5, "inserter:2 hand of an item": 5, "inserter:2 drop ticks": 7,
        // three quarters of an item a second, and 35%
        "drill:1 step": expect.closeTo(0.75 / 60, 15), "drill:1 bonus step": expect.closeTo(0.2625 / 60, 15),
    });
    // the copies share the belt, so its unknown end is read both ways
    expect(stated.runs.map(({ run }) => [run, valuesIn(stated, run)["belt:1 lane 2 lane end"]])).toEqual([["one copy", "unknown"], ["copies, reading 1, way 1", "dead_end"], ["copies, reading 2, way 1", "infinite"]]);
});

/** The samples that the import or the core refuses, each with words of the reason */
const REFUSED: Record<string, string> = {
    "gleba/rocket-fuel/rocket-fuel-60.scaffold": "no configuration, with the questions lane-item:13:2",
    "science/agricultural/agricultural-250.scaffold": "a loop of machines among 64 inserters or more",
};
const FOLDER = process.env.CLOCK_CORE_VALUES;
type Setpoint = NonNullable<ImportInputs["setpoint"]> & Pick<PasteChoices, "items_per_second" | "copy_offset">;
/** What a user chose for a sample blueprint: its own answers, else the setpoint of the configuration that its name begins with, or of the first one in its folder */
function choicesOf(file: string): { setpoint: Setpoint; answers?: ImportInputs["answers"] } {
    const { dir, name } = path.parse(path.join(SAMPLES, file)), answers = path.join(dir, `${name}.answers`);
    const stems = fs.readdirSync(dir).filter(it => /^[^.]+\.json$/.test(it)).map(it => path.parse(it).name).sort((a, b) => b.length - a.length);
    const chosen = fs.existsSync(answers) ? answers : path.join(dir, `${stems.find(it => name.startsWith(it)) ?? stems[0]}.json`);
    const { setpoint, ...more } = JSON.parse(fs.readFileSync(chosen, "utf8")) as { setpoint: Setpoint; answers?: ImportInputs["answers"] };
    return { setpoint: { ...setpoint, copies: Math.ceil(setpoint.copies) }, answers: more.answers };
}

it.runIf(FOLDER)("writes the values of every sample blueprint", () => {
    const refused: string[] = [];
    fs.mkdirSync(FOLDER!, { recursive: true });
    for (const { file, blueprint } of sampleBlueprints()) {
        const write = (text: string) => fs.writeFileSync(path.join(FOLDER!, `${file.replaceAll(/[/\\]/g, "__")}.json`), text);
        try {
            const { setpoint, answers } = choicesOf(file), text = encode(blueprint), { build, inputs } = settle(text, { setpoint }, answers);
            const { config, questions } = readJson(storedJson(text, inputs, build, setpoint));
            if (config === null) throw new Error(`no configuration, with the questions ${questions.map(({ key }) => key).join(", ")}`);
            write(textOfCases([valueCaseOf(file, config)]));
        } catch (error) {
            refused.push(file);
            write(JSON.stringify([{ build: file, refused: (error as Error).message }]));
        }
    }
    fs.writeFileSync(path.join(FOLDER!, "refused.json"), JSON.stringify(REFUSED));
    expect(refused.filter(file => !(file in REFUSED))).toEqual([]);
}, 600_000);
