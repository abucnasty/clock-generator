import * as fs from "fs";
import * as path from "path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import type { FactorioData } from "../../data/factorio-data-types";
import { compareItems, itemRef, type ItemRef } from "../../data/item-ref";
import { askCorePart, type PartStep } from "../../../tests/core/core-part";
import { tierSuite } from "../../../tests/paste-suites";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { ConfigSchema, type Config } from "../../config/schema";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { unclockedRun } from "../../crafting/plan/unclocked-run-build";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { importBlueprint, type ImportInputs } from "../index";
import { pasteConfigOf, type Dropped, type LeftOut } from "../../../tests/import/paste-clock/paste-clock-helpers";

const ENGINE = path.resolve(__dirname, "../../..");
const read = (file: string) => fs.readFileSync(file, "utf8");

const BUILD = "iron";
const RECORD = "config-IRON_PLATE_80_CAR_CHEST";
const UNITS = 1;
const LEFT_OUT: LeftOut = {};
/** The infinity chest that a loader fills at the end of the output belt: no inserter touches it, so the import leaves it out */
const DROPPED: Dropped = { chest: [2] };

describe("a pasted blueprint of the iron plate 80 sample", () => {
    tierSuite({ build: BUILD, record: RECORD, units: UNITS, left_out: LEFT_OUT, dropped: DROPPED });
});

const plate = "iron-plate";
const gear = "iron-gear-wheel";
const at = (entity_number: number, name: string, x: number, y: number, fields = {}) =>
    ({ entity_number, name, position: { x: x + 0.5, y: y + 0.5 }, ...fields });
const arm = (id: number, x: number, y: number, direction: number, fields = {}) =>
    at(id, "stack-inserter", x, y, { direction, quality: "legendary", ...fields });
const filter = (quality: string) => ({ use_filters: true, filters: [{ index: 1, name: plate, quality, comparator: "=" }] });
function gearBranch(id: number, x: number, quality: string, blacklist = false) {
    return [
        at(id, "infinity-chest", x, -2, { infinity_settings: { filters: [{ index: 1, name: plate, quality, count: 100, mode: "at-least" }] } }),
        arm(id + 1, x, -1, 0),
        ...[0, 1, 2].map(offset => at(id + 2 + offset, "turbo-transport-belt", x + offset, 0, { direction: 4 })),
        arm(id + 7, x + 1, 1, 0, blacklist
            ? { ...filter("uncommon"), filter_mode: "blacklist" } : filter(quality)),
        at(id + 8, "assembling-machine-3", x + 1, 3, { quality: "legendary", recipe: gear, recipe_quality: quality }),
        arm(id + 9, x + 1, 5, 0),
        at(id + 10, "steel-chest", x + 1, 6),
    ];
}
function cargoBranch(quality: string, direct: boolean) {
    const shared = [
        at(1, "infinity-chest", 0, -2, { infinity_settings: { filters: [{ index: 1, name: plate, quality, count: 100, mode: "at-least" }] } }),
        arm(7, -1, -2, 4),
        at(8, "assembling-machine-3", -3, -2, { quality: "legendary", recipe: gear, recipe_quality: quality }),
        arm(9, -5, -2, 4),
        at(10, "steel-chest", -6, -2),
    ];
    if (direct) return [shared[0], arm(12, 1, -2, 12, filter(quality)),
        at(13, "rocket-silo", 6, -2, { recipe: "rocket-part", recipe_quality: "rare" })];
    return [...shared,
        arm(2, 0, -1, 0),
        ...[0, 1, 2].map(x => at(3 + x, "turbo-transport-belt", x, 0, { direction: 4 })),
        arm(12, 1, 1, 0, filter(quality)),
        at(13, "rocket-silo", 1, 6, { recipe: "rocket-part", recipe_quality: "rare" }),
    ];
}

function imported(entities: ReturnType<typeof gearBranch>, item: ItemRef, product?: ItemRef) {
    const text = "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: {
        item: "blueprint", version: 562949954076673, entities,
    } }))).toString("base64");
    const research = JSON.parse(read(path.join(ENGINE, "src/import/fixtures/parts/all-research.json"))) as ImportInputs["research"];
    return importBlueprint(text, { research, answers: {}, setpoint: { item, copies: 1 }, product },
        JSON.parse(read(path.join(ENGINE, "resources/data-filtered.json"))) as FactorioData);
}

function forPart(config: Config): Config {
    // The paste has already applied research. The native part request reads only the simulation rows.
    const prepared = { ...withoutOutsideSupply(config) };
    delete prepared.research;
    return prepared;
}

it("clocks the uncommon gears from a paste with two independently fed gear qualities", () => {
    const item = itemRef(gear, "uncommon");
    const entities = [...gearBranch(1, 0, "normal"), ...gearBranch(21, 15, "uncommon")];
    const build = imported(entities, item);
    expect(build.kind).toBe("build");
    if (build.kind !== "build") return;
    expect(build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient)).filter(lane => lane !== null)).toEqual([itemRef(plate), itemRef(plate, "uncommon")]);
    expect(build.products?.map(product => product.item).sort(compareItems)).toEqual([itemRef(gear), item]);
    const target = { item, copies: 1, items_per_second: 4 };
    const whole = ConfigSchema.parse(pasteConfigOf(build, target));
    const normal_chest = build.entities.find(entity => entity.entity_number === 11)?.row?.id;
    const uncommon_chest = build.entities.find(entity => entity.entity_number === 31)?.row?.id;
    const steps: PartStep[] = Array.from({ length: 480 }, () => ({ tick: {} }));
    steps.push({ container: { container: `chest:${normal_chest}`, item: itemRef(gear) } },
        { container: { container: `chest:${uncommon_chest}`, item } });
    const free = { ...whole, inserters: whole.inserters.map(inserter => ({
        ...inserter, overrides: { enable_control: { mode: "ALWAYS" as const } },
    })) };
    const answers = askCorePart(forPart(free), steps, { configured_controls: true }).answers;
    expect(answers.at(-2)).toBeGreaterThan(0);
    expect(answers.at(-1)).toBeGreaterThan(0);

    const cut = imported(entities, item, item);
    expect(cut).toMatchObject({ kind: "build", selection: { product: item } });
    if (cut.kind !== "build") return;
    const config = ConfigSchema.parse(pasteConfigOf(cut, target));
    const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
    const check = clock.stability_check.as_built ?? clock.stability_check;
    // One gear every 15 updates at 4/s. A window may include one more or one fewer at its edge.
    expect(check.actual_output_items).toBeGreaterThanOrEqual(Math.floor(clock.simulation_duration.ticks / 15) - 1);
    expect(check.actual_output_items).toBeLessThanOrEqual(Math.ceil(clock.simulation_duration.ticks / 15) + 1);
    expect(check.holds).toBe(true);
});

it("carries normal plates through a pasted blacklist excluding uncommon plates", () => {
    const build = imported(gearBranch(1, 0, "normal", true), itemRef(gear));
    expect(build.kind).toBe("build");
    if (build.kind !== "build") return;
    const arm = build.entities.find(entity => entity.entity_number === 8)?.row?.id;
    const config = ConfigSchema.parse(pasteConfigOf(build, { item: itemRef(gear), copies: 1, items_per_second: 4 }));
    expect(config.inserters.find(inserter => inserter.id === arm)).toMatchObject({
        filters: [itemRef(plate, "uncommon")], filter_mode: "blacklist",
    });
    const free = { ...config, inserters: config.inserters.map(inserter => ({
        ...inserter, overrides: { enable_control: { mode: "ALWAYS" as const } },
    })) };
    const steps: PartStep[] = Array.from({ length: 60 }, () => ({ tick: {} }));
    steps.push({ hand: { inserter: `inserter:${arm}` } });
    const { build: native } = askCorePart(forPart(free), steps, { configured_controls: true });
    expect(native.inserters.find(inserter => inserter.id === `inserter:${arm}`)?.hands).toEqual([{ item: itemRef(plate), hand: 16 }]);
});

it.each(["normal", "rare"] as const)("loads %s cargo without counting it as the pasted gear setpoint", quality => {
    const item = itemRef(gear, quality);
    const build = imported(cargoBranch(quality, false), item);
    expect(build.kind).toBe("build");
    if (build.kind !== "build") return;
    const cargo = build.entities.find(entity => entity.entity_number === 12)?.row?.id;
    const silo = build.entities.find(entity => entity.entity_number === 13)?.row?.id;
    const config = ConfigSchema.parse(pasteConfigOf(build, { item, copies: 1, items_per_second: 4 }));
    expect(config.inserters.find(inserter => inserter.id === cargo)).toMatchObject({
        filters: [itemRef(plate, quality)], source: { type: "belt" }, sink: { type: "chest", id: silo },
    });
    const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
    const cycle = clock.simulation_duration.ticks;
    const clocked = clock.stability_check.as_built ?? clock.stability_check;
    const unclocked = unclockedRun(withoutOutsideSupply(config), { logger: quiet }).run.stability_check;
    expect(clocked.holds, JSON.stringify({ clocked, unclocked, cycle })).toBe(true);
    expect(clocked.actual_output_items).toBeGreaterThanOrEqual(Math.floor(cycle / 15) - 1);
    expect(clocked.actual_output_items).toBeLessThanOrEqual(Math.ceil(cycle / 15) + 1);
    const controlled = ConfigSchema.parse({ ...config, inserters: config.inserters.map(inserter => {
        const ranges = clock.clock_windows[`inserter:${inserter.id}`];
        return { ...inserter, overrides: { enable_control: ranges
            ? { mode: "CLOCKED", ranges, window_cycle_ticks: cycle } : { mode: "ALWAYS" } } };
    }) });
    const steps: PartStep[] = Array.from({ length: Math.min(2 * cycle, 1200) }, () => ({ tick: {} }));
    steps.push({ container: { container: `chest:${silo}`, item: itemRef(plate, quality) } });
    const stocked = askCorePart(forPart(controlled), steps, { configured_controls: true }).answers.at(-1);
    expect(stocked).toBeGreaterThan(0);
});

it("loads qualified cargo from imported direct chest rows", () => {
    const item = itemRef(plate, "rare");
    const build = imported(cargoBranch("rare", true), itemRef(gear));
    expect(build.kind).toBe("build");
    if (build.kind !== "build") return;
    const silo = build.entities.find(entity => entity.entity_number === 13)?.row?.id;
    const config = ConfigSchema.parse(pasteConfigOf(build, { item: itemRef(gear), copies: 1, items_per_second: 1 }));
    expect(config.inserters).toEqual([expect.objectContaining({
        filters: [item], source: { type: "chest", id: expect.any(Number) }, sink: { type: "chest", id: silo },
    })]);
    // the test reads the stock of the silo, so the silo keeps its cargo
    const chests = config.chests?.map(({ ...chest }) => {
        if (chest.type === "rocket-silo") delete chest.remove_cargo;
        return chest;
    });
    const free = { ...config, chests, inserters: config.inserters.map(inserter => ({
        ...inserter, overrides: { enable_control: { mode: "ALWAYS" as const } },
    })) };
    const steps: PartStep[] = Array.from({ length: 40 }, () => ({ tick: {} }));
    steps.push({ container: { container: `chest:${silo}`, item } });
    expect(askCorePart(forPart(free), steps, { configured_controls: true }).answers.at(-1)).toBeGreaterThan(0);
});
