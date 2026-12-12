import * as fs from "fs";
import * as path from "path";
import pako from "pako";
import { beforeAll, describe, expect, it } from "vitest";
import type { FactorioData } from "../../data/factorio-data-types";
import { askCorePart, type PartStep } from "../../../tests/core/core-part";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { ConfigSchema, type Config } from "../../config/schema";
import { generateClockForConfig } from "../../crafting/generate-blueprint";
import { unclockedRun } from "../../crafting/plan/unclocked-run";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { importBlueprint, type ImportInputs } from "../index";
import { pasteClock, pasteConfigOf, type Dropped, type LeftOut, type PasteClockRun, type Point, type ReadFile, type RecordedClock, type SampleFile } from "./paste-clock-helpers";

const ENGINE = path.resolve(__dirname, "../../..");
const FIXTURES = path.join(ENGINE, "src", "import", "fixtures", "assemble");
const read = (file: string) => fs.readFileSync(file, "utf8");

const BUILD = "iron";
const RECORD = "config-IRON_PLATE_80_CAR_CHEST";
const UNITS = 1;
const LEFT_OUT: LeftOut = {};
/** The infinity chest that a loader fills at the end of the output belt: no inserter touches it, so the import leaves it out */
const DROPPED: Dropped = { chest: [2] };

type Tier1Build = { name: string; blueprint: string; read: string; read_kind: string; frame: { translation: Point }; research: ImportInputs["research"] };
const build = (JSON.parse(read(path.join(FIXTURES, "tier1.json"))) as { builds: Tier1Build[] }).builds.find((b) => b.name === BUILD)!;
const MOVES = JSON.parse(read(path.join(__dirname, "moves.json"))) as Record<string, { direction: string; cause: string }>;

describe("a pasted blueprint of the iron plate 80 sample", () => {
    let run: PasteClockRun;

    beforeAll(async () => {
        const sampleFile = path.join(ENGINE, build.blueprint.replace(/\.scaffold$/, ".json"));
        const positioned = JSON.parse(read(path.join(FIXTURES, build.read))) as ReadFile;
        run = await pasteClock({
            name: BUILD,
            text: read(path.join(ENGINE, build.blueprint)).trim(),
            data: JSON.parse(read(path.join(ENGINE, "resources", "data-filtered.json"))) as FactorioData,
            source: build.read_kind === "config" ? (JSON.parse(read(sampleFile)) as ReadFile) : positioned,
            positioned,
            translation: build.frame.translation,
            research: build.research,
            sample: JSON.parse(read(sampleFile)) as SampleFile,
            units: UNITS,
            leftOut: LEFT_OUT,
            dropped: DROPPED,
            record: JSON.parse(read(path.join(ENGINE, "record", `${RECORD}.json`))) as RecordedClock,
        });
    });

    it("holds the units of the sample and has every question answered by the file", () => {
        expect(run.unitsFound).toBe(UNITS);
        expect(run.settled.unanswered).toEqual([]);
    });

    it("pairs every entity with the sample's, one to one, but those it leaves out", () => {
        expect(run.pairing.failures).toEqual([]);
        expect(run.pairing.leftOut).toEqual({ machine: [], drill: [], inserter: [], chest: [], ...LEFT_OUT });
    });

    it("generates a clock", () => {
        expect(run.error).toBeNull();
        expect(run.summary).not.toBeNull();
    });

    it(MOVES[BUILD] === undefined ? "selects the clock of the record, or the same clock under the sample's ids" : "still selects a clock that is not the record's", () => {
        const why = run.comparison?.differences.join("; ");
        if (MOVES[BUILD] === undefined) expect(run.comparison?.state, why).toMatch(/^equal/);
        else expect(run.comparison?.state, why).toBe("moved");
    });
});

const plate = "iron-plate";
const gear = "iron-gear-wheel";
const key = (item: string, quality: string) => quality === "normal" ? item : `${item}/${quality}`;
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

function imported(entities: ReturnType<typeof gearBranch>, item: string, product?: string) {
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
    const item = key(gear, "uncommon");
    const entities = [...gearBranch(1, 0, "normal"), ...gearBranch(21, 15, "uncommon")];
    const build = imported(entities, item);
    expect(build.kind).toBe("build");
    if (build.kind !== "build") return;
    expect(build.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient)).filter(Boolean)).toEqual([plate, key(plate, "uncommon")]);
    expect(build.products?.map(product => product.item).sort()).toEqual([gear, item]);
    const target = { item, copies: 1, items_per_second: 4 };
    const whole = ConfigSchema.parse(pasteConfigOf(build, target));
    const normalChest = build.entities.find(entity => entity.entity_number === 11)?.row?.id;
    const uncommonChest = build.entities.find(entity => entity.entity_number === 31)?.row?.id;
    const steps: PartStep[] = Array.from({ length: 480 }, () => ({ tick: {} }));
    steps.push({ container: { container: `chest:${normalChest}`, item: gear } },
        { container: { container: `chest:${uncommonChest}`, item } });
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
    const build = imported(gearBranch(1, 0, "normal", true), gear);
    expect(build.kind).toBe("build");
    if (build.kind !== "build") return;
    const arm = build.entities.find(entity => entity.entity_number === 8)?.row?.id;
    const config = ConfigSchema.parse(pasteConfigOf(build, { item: gear, copies: 1, items_per_second: 4 }));
    expect(config.inserters.find(inserter => inserter.id === arm)).toMatchObject({
        filters: [key(plate, "uncommon")], filter_mode: "blacklist",
    });
    const free = { ...config, inserters: config.inserters.map(inserter => ({
        ...inserter, overrides: { enable_control: { mode: "ALWAYS" as const } },
    })) };
    const steps: PartStep[] = Array.from({ length: 60 }, () => ({ tick: {} }));
    steps.push({ hand: { inserter: `inserter:${arm}` } });
    const { build: native } = askCorePart(forPart(free), steps, { configured_controls: true });
    expect(native.inserters.find(inserter => inserter.id === `inserter:${arm}`)?.hands).toEqual([{ item: plate, hand: 16 }]);
});

it.each(["normal", "rare"])("loads %s cargo without counting it as the pasted gear setpoint", quality => {
    const item = key(gear, quality);
    const build = imported(cargoBranch(quality, false), item);
    expect(build.kind).toBe("build");
    if (build.kind !== "build") return;
    const cargo = build.entities.find(entity => entity.entity_number === 12)?.row?.id;
    const silo = build.entities.find(entity => entity.entity_number === 13)?.row?.id;
    const config = ConfigSchema.parse(pasteConfigOf(build, { item, copies: 1, items_per_second: 4 }));
    expect(config.inserters.find(inserter => inserter.id === cargo)).toMatchObject({
        filters: [key(plate, quality)], source: { type: "belt" }, sink: { type: "chest", id: silo },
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
    steps.push({ container: { container: `chest:${silo}`, item: key(plate, quality) } });
    const stocked = askCorePart(forPart(controlled), steps, { configured_controls: true }).answers.at(-1);
    expect(stocked).toBeGreaterThan(0);
});

it("loads qualified cargo from imported direct chest rows", () => {
    const item = key(plate, "rare");
    const build = imported(cargoBranch("rare", true), gear);
    expect(build.kind).toBe("build");
    if (build.kind !== "build") return;
    const silo = build.entities.find(entity => entity.entity_number === 13)?.row?.id;
    const config = ConfigSchema.parse(pasteConfigOf(build, { item: gear, copies: 1, items_per_second: 1 }));
    expect(config.inserters).toEqual([expect.objectContaining({
        filters: [item], source: { type: "chest", id: expect.any(Number) }, sink: { type: "chest", id: silo },
    })]);
    const free = { ...config, inserters: config.inserters.map(inserter => ({
        ...inserter, overrides: { enable_control: { mode: "ALWAYS" as const } },
    })) };
    const steps: PartStep[] = Array.from({ length: 40 }, () => ({ tick: {} }));
    steps.push({ container: { container: `chest:${silo}`, item } });
    expect(askCorePart(forPart(free), steps, { configured_controls: true }).answers.at(-1)).toBeGreaterThan(0);
});
