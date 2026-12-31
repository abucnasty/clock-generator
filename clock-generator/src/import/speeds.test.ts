import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { byKind } from "../../tests/import/by-kind";
import Fraction from "../data-types/fraction";
import type { BlueprintEntityRead, RequestRead } from "./blueprint-entities";
import { decodeBlueprint } from "./decode";
import { COUNT_EMPTY_BEACONS, COUNT_NO_SPEED_BEACONS, speedsOf } from "./speeds";
import type { SpeedData, SpeedResult, SpeedRow } from "./speeds";
import { worldOf } from "./world";
import type { WorldData } from "./world";

const ENGINE = path.resolve(__dirname, "../..");

// ---------------------------------------------------------------- the data slices, built from the game data file

type DataFile = SpeedData & { entity_footprint: Record<string, { type: string; tile_width: number; tile_height: number }> };
const FILE = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources", "data-filtered.json"), "utf8")) as DataFile;

/** The sections of the game data that the step reads */
function speedSlice(file: DataFile): SpeedData {
    return {
        quality: file.quality,
        module: file.module,
        beacon: file.beacon,
        crafting_machine: file.crafting_machine,
        rocket_silo: file.rocket_silo,
        "mining-drill": file["mining-drill"],
    };
}

/** The type and the size of each entity the step reads, as the world takes them */
function worldSlice(file: DataFile): WorldData {
    const names = [...Object.keys(file.crafting_machine), ...Object.keys(file.rocket_silo), ...Object.keys(file["mining-drill"]), ...Object.keys(file.beacon)];
    const rows: Record<string, { type: string; tile_width: number; tile_height: number }> = {};
    for (const name of names) rows[name] = file.entity_footprint[name];
    return rows;
}

const DATA = speedSlice(FILE);
const WORLD_DATA = worldSlice(FILE);

// ---------------------------------------------------------------- entities written in the test

function entity(entity_number: number, name: string, x: number, y: number, extra: Partial<BlueprintEntityRead> = {}): BlueprintEntityRead {
    return { entity_number, name, position: { x, y }, direction: 0, mirror: false, quality: "normal", requests: [], filters: [], use_filters: false, ...extra };
}

/** One request row for each module, in one inventory */
function modulesIn(inventory: number, items: [string, string?][]): RequestRead[] {
    return items.map(([item, quality = "normal"], stack) => ({ item, quality, inventory, stack }));
}

const times = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);

const SPEED3: [string, string] = ["speed-module-3", "legendary"];
const LEGENDARY_BEACON = { quality: "legendary", requests: modulesIn(1, times(2, SPEED3)) };

function solve(entities: BlueprintEntityRead[], data: SpeedData = DATA, world_data: WorldData = WORLD_DATA): SpeedResult {
    return speedsOf(byKind(entities, world_data), worldOf(entities, world_data), data);
}

function rowOf(result: SpeedResult, entity_number: number): SpeedRow {
    const row = result.rows.find(candidate => candidate.entity_number === entity_number);
    if (!row) throw new Error(`no row for entity ${entity_number}`);
    return row;
}

const fraction = (numerator: number, denominator = 1): string => new Fraction(numerator, denominator).toString();
const text = (value: Fraction | undefined): string | undefined => value?.toString();
const marks = (row: SpeedRow, field?: string): string[] => row.unread.filter(entry => field === undefined || entry.field === field).map(entry => `${entry.field}:${entry.reason}`);

// ---------------------------------------------------------------- the scaffolds and their reads

type ReadRow = {
    scaffold: string;
    entity_number: number;
    prototype: string;
    field: "crafting_speed" | "speed_bonus";
    read: number;
    read_id: string;
    derived: string;
    beacons: number[];
    productivity: string;
    cut_misses: boolean;
};
const READS = (JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "speeds", "speeds-reads.json"), "utf8")) as { rows: ReadRow[] }).rows;

const fractionOf = (written: string): string => {
    const [n, d] = written.split("/");
    return fraction(Number(n), Number(d));
};

const SOLVED = new Map<string, SpeedResult>();
function solveScaffold(scaffold: string): SpeedResult {
    const cached = SOLVED.get(scaffold);
    if (cached) return cached;
    const decoded = decodeBlueprint(fs.readFileSync(path.join(ENGINE, scaffold), "utf8"));
    if (decoded.kind !== "blueprint") throw new Error(`${scaffold} is no blueprint`);
    const result = solve(decoded.entities);
    SOLVED.set(scaffold, result);
    return result;
}

function allScaffolds(): string[] {
    const root = path.join(ENGINE, "resources", "config-samples");
    const found: string[] = [];
    for (const group of fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory())) {
        for (const sample of fs.readdirSync(path.join(root, group.name), { withFileTypes: true }).filter(e => e.isDirectory())) {
            for (const file of fs.readdirSync(path.join(root, group.name, sample.name)).filter(f => f.endsWith(".scaffold"))) {
                found.push(path.posix.join("resources", "config-samples", group.name, sample.name, file));
            }
        }
    }
    return found.sort();
}

const label = (row: ReadRow) => `${path.basename(row.scaffold, ".scaffold")}, ${row.prototype} ${row.entity_number} (read ${row.read})`;

describe("the 40 rows of the repository's scaffolds that a game read holds", () => {
    it("are 40, in 8 scaffolds", () => {
        expect(READS.length).toBe(40);
        expect(new Set(READS.map(row => row.scaffold)).size).toBe(8);
    });

    it.each(READS.map(row => [label(row), row] as const))("%s", (_, row) => {
        const result = rowOf(solveScaffold(row.scaffold), row.entity_number);
        const value = result[row.field];
        expect(value).toBeDefined();
        expect(Math.abs((value as Fraction).toDecimal() - row.read)).toBeLessThanOrEqual(1e-9 * Math.abs(row.read));
        expect(text(value)).toBe(fractionOf(row.derived));
        expect(result.beacons).toEqual(row.beacons);
        expect(result.productivity.toString()).toBe(fractionOf(row.productivity));
        expect(result.unread).toEqual([]);
    });
});

describe("the rows that rounding the whole multiplier down misses", () => {
    const missed = READS.filter(row => row.cut_misses);

    it("are five", () => {
        expect(missed.map(label).sort()).toEqual([
            "electromagnetic-240-recycler-belt-fed, recycler 68 (read 14.7805)",
            "lithium-plate-80-silo-chest, cryogenic-plant 12 (read 53.122)",
            "lithium-plate-80-silo-chest, cryogenic-plant 13 (read 53.122)",
            "productivity-module-80-chest-chain, foundry 54 (read 92.38799999999999)",
            "steel-plate-26-wagon-chest, big-mining-drill 1 (read 15.8244)",
        ]);
    });
});

describe("the repository's scaffolds as a whole", () => {
    const scaffolds = allScaffolds();

    it("are 40", () => {
        expect(scaffolds.length).toBe(40);
    });

    it.each(scaffolds)("%s: rows sorted by entity number, no request refused, the same twice", scaffold => {
        const first = solveScaffold(scaffold);
        const numbers = first.rows.map(row => row.entity_number);
        expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
        for (const row of first.rows) expect(marks(row).filter(entry => entry.includes("module-request"))).toEqual([]);
        const decoded = decodeBlueprint(fs.readFileSync(path.join(ENGINE, scaffold), "utf8"));
        if (decoded.kind !== "blueprint") throw new Error("no blueprint");
        expect(solve(decoded.entities)).toEqual(first);
    });
});

// ---------------------------------------------------------------- the cells of a recording of beacon mixes

type Cell = {
    id: string;
    group: string;
    note: string;
    machine: { name: string; quality: string; recipe: string | null; modules: [string, string][]; center: [number, number] };
    beacons: { quality: string; modules: [string, string][]; center: [number, number] }[];
    read: number;
    beacons_count: number;
    expected_unread: string[];
};
const CELLS = (JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "speeds", "beacon-mix-cells.json"), "utf8")) as { cells: Cell[] }).cells;

function cellEntities(cell: Cell): BlueprintEntityRead[] {
    return [
        entity(1, cell.machine.name, cell.machine.center[0], cell.machine.center[1], {
            quality: cell.machine.quality,
            requests: modulesIn(4, cell.machine.modules),
            ...(cell.machine.recipe ? { recipe: cell.machine.recipe } : {}),
        }),
        ...cell.beacons.map((beacon, i) => entity(2 + i, "beacon", beacon.center[0], beacon.center[1], { quality: beacon.quality, requests: modulesIn(1, beacon.modules) })),
    ];
}

/** The factor of a machine's quality on its own speed */
const MACHINE_FACTOR: Record<string, number> = { normal: 1, uncommon: 1.3, rare: 1.6, epic: 1.9, legendary: 2.5 };

/** The speed effect of a row in whole 1/10000, from its exact crafting speed */
function speedEffect(row: SpeedRow, machine: string, quality = "normal"): number {
    const speed = row.crafting_speed as Fraction;
    const own = FILE.crafting_machine[machine].crafting_speed as number;
    // own speeds have at most 2 decimals and factors 1, so the divisor is a whole number of 1/1000
    const divisor = Math.round(own * MACHINE_FACTOR[quality] * 1000);
    const scaled = speed.multiply(new Fraction(10_000_000, divisor));
    expect(Number.isInteger(scaled.toDecimal()), "the effect is a whole 1/10000").toBe(true);
    return scaled.toDecimal() - 10_000;
}

describe("the 73 cells of a recording of beacon mixes and qualities", () => {
    it("are 73", () => {
        expect(CELLS.length).toBe(73);
    });

    it.each(CELLS.map(cell => [`${cell.id}: ${cell.note}`, cell] as const))("%s", (_, cell) => {
        const row = rowOf(solve(cellEntities(cell)), 1);
        expect(row.beacons.length).toBe(cell.beacons_count);
        // the effect as the game multiplies it onto the machine's own speed gives the recorded double, bit for bit
        const { name, quality } = cell.machine;
        const own = (FILE.crafting_machine[name].crafting_speed as number) * MACHINE_FACTOR[quality];
        expect((speedEffect(row, name, quality) / 10_000 + 1) * own).toBe(cell.read);
        expect(row.unread.filter(entry => entry.field === "crafting_speed").map(entry => entry.reason)).toEqual(cell.expected_unread);
    });
});

describe("the rules written once", () => {
    it("count every beacon in reach, an empty one and one with efficiency modules included", () => {
        expect(COUNT_EMPTY_BEACONS).toBe(true);
        expect(COUNT_NO_SPEED_BEACONS).toBe(true);
    });
});

// ---------------------------------------------------------------- one case for each row of the unread table

/** A machine at tiles 0 to 2 with a beacon at tiles 5 to 7 beside it */
const AT_MACHINE = { x: 1.5, y: 1.5 };
const beaconAt = (n: number, x: number, y: number, extra: Partial<BlueprintEntityRead> = {}) => entity(n, "beacon", x, y, extra);

/** Beacons above and below a row of tiles, at most 36, all in reach of a rocket silo at (0.5, 0.5) when their reach is 15 tiles */
const WIDE: SpeedData = structuredClone(DATA);
WIDE.beacon.beacon.supply_area_distance = 15;
WIDE.beacon.beacon.quality_affects_supply_area_distance = false;
function beaconRow(count: number, quality: string, modules: [string, string?][]): BlueprintEntityRead[] {
    return Array.from({ length: count }, (_, i) => beaconAt(2 + i, ((i % 9) - 4) * 3 + 0.5, [-8.5, 9.5, -11.5, 12.5][Math.floor(i / 9)], { quality, requests: modulesIn(1, modules) }));
}

describe("the three roundings of module and beacon effects", () => {
    // Every expected value is worked out by hand in whole 1/10000. A silo's own speed is 1, so its speed is 1 + effect / 10000.
    // 1. a module: value x quality factor, to the nearest whole number
    // 2. a beacon: the sum of its modules x the beacon's efficiency, both and the product as 32-bit floats, cut toward zero
    // 3. all beacons of a kind: their sum x the profile entry of 4 decimals, to the nearest whole number.
    // The data file writes some entries with float noise: 0.44719999999999993 for 5 beacons, 0.23569999999999997 for 18, 0.22359999999999997 for 20
    const SPEED_CASES = [
        // An epic beacon's efficiency 2.1 is 2.0999999046 in 32 bits, so a product falls a little short of the whole number.
        // The 32-bit product is that whole number again where it is the nearest float, else the cut takes 1 off.
        // 2 x 9500 = 19000 gives 39899.99819; floats are 1/256 apart there, and 39900 is the nearest: nothing is lost
        { what: "1 epic beacon, 2 epic speed modules 3", count: 1, quality: "epic", module: "speed-module-3", module_quality: "epic", effect: 39900 },
        // 2 x 5700 = 11400 gives 23939.99891; floats are 1/512 apart, the nearest is 23939.99805, cut to 23939.
        // 4 beacons: 4 x 23939 = 95756, x 0.5 = 47878 (one rounding of the exact sum: 47880)
        { what: "4 epic beacons, 2 epic speed modules 2", count: 4, quality: "epic", module: "speed-module-2", module_quality: "epic", effect: 47878 },
        // 2 x 12500 = 25000 gives 52499.99762, the nearest float is 52499.99609, cut to 52499. 9 beacons: 9 x 52499 = 472491, x 0.3333 = 157481.25 (exact: 157484.25)
        { what: "9 epic beacons, 2 legendary speed modules 3", count: 9, quality: "epic", module: "speed-module-3", module_quality: "legendary", effect: 157481 },
        // 2 x 12500 = 25000, x 2.5 = 62500, nothing to cut. 18 x 62500 = 1125000, x 0.2357 = 265162.5, a half, to 265163
        // (with the noise of the data file: 265162)
        { what: "18 legendary beacons, 2 legendary speed modules 3", count: 18, quality: "legendary", module: "speed-module-3", module_quality: "legendary", effect: 265163 },
        // beside it: 17 x 62500 = 1062500, x 0.2425 = 257656.25; 19 x 62500 = 1187500, x 0.2294 = 272412.5, to 272413
        { what: "17 legendary beacons, 2 legendary speed modules 3", count: 17, quality: "legendary", module: "speed-module-3", module_quality: "legendary", effect: 257656 },
        { what: "19 legendary beacons, 2 legendary speed modules 3", count: 19, quality: "legendary", module: "speed-module-3", module_quality: "legendary", effect: 272413 },
    ];

    it.each(SPEED_CASES)("$what: a speed effect of $effect / 10000", ({ count, quality, module, module_quality, effect }) => {
        const row = rowOf(solve([entity(1, "rocket-silo", 0.5, 0.5), ...beaconRow(count, quality, times(2, [module, module_quality]))], WIDE), 1);
        expect(row.beacons.length).toBe(count);
        expect(text(row.crafting_speed)).toBe(fraction(10000 + effect, 10000));
    });

    it("cuts a speed penalty toward zero: an epic beacon with a normal productivity module 3 takes 3149 / 10000, not 3150", () => {
        // -1500 x 2.0999999046 = -3149.99986; floats are 1/4096 apart, the nearest is -3149.99976, cut toward zero to -3149
        const row = rowOf(solve([entity(1, "rocket-silo", 0.5, 0.5), ...beaconRow(1, "epic", [["productivity-module-3"]])], WIDE), 1);
        expect(text(row.crafting_speed)).toBe(fraction(10000 - 3149, 10000));
    });

    it("rounds a half away from zero below zero too: 2 normal beacons with a normal quality module take 1061 / 10000", () => {
        // -500 x 1.5 = -750; 2 x -750 = -1500, x 0.7071 = -1060.65, to -1061
        const nearest = rowOf(solve([entity(1, "rocket-silo", 0.5, 0.5), ...beaconRow(2, "normal", [["quality-module"]])], WIDE), 1);
        expect(text(nearest.crafting_speed)).toBe(fraction(10000 - 1061, 10000));
        // a profile entry of 0.5 and an efficiency of 1.5: a module of -0.0002 gives -3 in a beacon, and -1.5 to -2 (one rounding, half up: -1)
        const half: SpeedData = {
            ...WIDE,
            beacon: { beacon: { ...WIDE.beacon.beacon, profile: [0.5] } },
            module: { ...WIDE.module, slow: { category: "speed", effect: { speed: -0.0002 } } },
        };
        const row = rowOf(solve([entity(1, "rocket-silo", 0.5, 0.5), ...beaconRow(1, "normal", [["slow"]])], half), 1);
        expect(text(row.crafting_speed)).toBe(fraction(9998, 10000));
    });

    it("rounds each module, not the sum: 2 legendary modules of 0.0005 give 26 / 10000, not 25", () => {
        // 5 x 2.5 = 12.5, a half: 13 for each module
        const tiny: SpeedData = { ...WIDE, module: { ...WIDE.module, tiny: { category: "speed", effect: { speed: 0.0005 } } } };
        const row = rowOf(solve([entity(1, "rocket-silo", 0.5, 0.5, { requests: modulesIn(4, times(2, ["tiny", "legendary"] as [string, string])) })], tiny), 1);
        expect(text(row.crafting_speed)).toBe(fraction(10026, 10000));
    });

    it("rounds the consumption the same way: a biochamber beside epic beacons", () => {
        const consumption = (modules: [string, string?][]) =>
            text(rowOf(solve([entity(1, "biochamber", 1.5, 1.5), beaconAt(2, 6.5, 1.5, { quality: "epic", requests: modulesIn(1, modules) })]), 1).energy_consumption_bonus);
        // one speed module 3: 7000 x 2.0999999046 = 14699.99933; floats are 1/1024 apart, the nearest is 14699.99902, cut to 14699: +146.99%
        expect(consumption([["speed-module-3"]])).toBe(fraction(14699, 100));
        // one efficiency module: -3000 x 2.0999999046 = -6299.99971; floats are 1/2048 apart, the nearest is -6299.99951, cut toward zero to -6299: -62.99%
        expect(consumption([["efficiency-module"]])).toBe(fraction(-6299, 100));
    });

    it("rounds the productivity the same way: uncommon productivity modules, and a beacon that lets productivity through", () => {
        // 4 modules of 0.04 at uncommon: 400 x 1.3 = 520 each, 2080 together: 20.8%
        const own = rowOf(solve([entity(1, "rocket-silo", 0.5, 0.5, { requests: modulesIn(4, times(4, ["productivity-module", "uncommon"] as [string, string])) })]), 1);
        expect(own.productivity.toString()).toBe(fraction(208, 10));
        // the vanilla beacon passes none. One that does, epic, with a normal productivity module: 400 x 2.0999999046 = 839.99996;
        // floats are 1/16384 apart, the nearest is 839.99994, cut to 839: 8.39%
        const passing: SpeedData = { ...WIDE, beacon: { beacon: { ...WIDE.beacon.beacon, allowed_effects: ["consumption", "speed", "productivity"] } } };
        const row = rowOf(solve([entity(1, "rocket-silo", 0.5, 0.5), ...beaconRow(1, "epic", [["productivity-module"]])], passing), 1);
        expect(row.productivity.toString()).toBe(fraction(839, 100));
    });

    it("rounds the speed bonus of a drill the same way", () => {
        // an epic beacon with 2 legendary speed modules 3: 52499, as above
        const row = rowOf(solve([entity(1, "electric-mining-drill", 1.5, 1.5), beaconAt(2, 6.5, 1.5, { quality: "epic", requests: modulesIn(1, times(2, SPEED3)) })]), 1);
        expect(text(row.speed_bonus)).toBe(fraction(52499, 10000));
    });

    it("rounds the sum of each kind of beacon by itself", () => {
        // two kinds that count apart, each one beacon with a profile entry of 0.5 and a sum of 3: 1.5 to 2 each, 4 together (rounding once: 3)
        const row = WIDE.beacon.beacon;
        const kinds: SpeedData = {
            ...WIDE,
            beacon: { beacon: { ...row, profile: [0.5] }, "other-beacon": { ...row, profile: [0.5] } },
            module: { ...WIDE.module, tiny: { category: "speed", effect: { speed: 0.0002 } } },
        };
        const world: WorldData = { ...WORLD_DATA, "other-beacon": { type: "beacon", tile_width: 3, tile_height: 3 } };
        const requests = modulesIn(1, [["tiny"]]);
        const result = solve([entity(1, "rocket-silo", 0.5, 0.5), beaconAt(2, 0.5, 9.5, { requests }), entity(3, "other-beacon", 0.5, -8.5, { requests })], kinds, world);
        expect(text(rowOf(result, 1).crafting_speed)).toBe(fraction(10004, 10000));
    });
});

describe("beacon-mix", () => {
    const standing = (extra: BlueprintEntityRead[]) => solve([entity(1, "assembling-machine-3", AT_MACHINE.x, AT_MACHINE.y), ...extra]);
    const pair = (speed = "speed-module-3", efficiency_quality = "normal") =>
        modulesIn(1, [[speed], ["efficiency-module-3", efficiency_quality]]);

    it.each([
        ["speed-module-3", 2.1875],
        ["speed-module-2", 1.8125],
    ] as const)("reads an assembling machine with %s and efficiency module 3 in one beacon", (speed, expected) => {
        const row = rowOf(standing([beaconAt(2, 6.5, 1.5, { requests: pair(speed) })]), 1);
        expect(row.beacons).toEqual([2]);
        expect(row.crafting_speed?.toDecimal()).toBe(expected);
        expect(marks(row, "crafting_speed")).not.toContain("crafting_speed:beacon-mix");
    });

    it("reads a biochamber's crafting speed and consumption with the pair", () => {
        const row = rowOf(solve([
            entity(1, "biochamber", 1.5, 1.5),
            beaconAt(2, 6.5, 1.5, { requests: pair() }),
        ]), 1);
        expect(row.beacons).toEqual([2]);
        expect(row.crafting_speed?.toDecimal()).toBe(3.5);
        expect(row.energy_consumption_bonus?.toDecimal()).toBe(30);
        expect(marks(row).filter(mark => mark.endsWith(":beacon-mix"))).toEqual([]);
    });

    it.each([
        ["electric-furnace", 1.5, 6.5, 3.5],
        ["rocket-silo", 4.5, 12.5, 1.75],
    ] as const)("reads a %s with the pair", (name, center, beacon_x, expected) => {
        const row = rowOf(solve([
            entity(1, name, center, center),
            beaconAt(2, beacon_x, center, { requests: pair() }),
        ]), 1);
        expect(row.beacons).toEqual([2]);
        expect(row.crafting_speed?.toDecimal()).toBe(expected);
        expect(marks(row, "crafting_speed")).not.toContain("crafting_speed:beacon-mix");
    });

    it("reads a mixed beacon beside a pure speed beacon with the same speed module", () => {
        const row = rowOf(standing([
            beaconAt(2, 6.5, 0.5, { requests: pair() }),
            beaconAt(3, 6.5, 3.5, { requests: modulesIn(1, [["speed-module-3"], ["speed-module-3"]]) }),
        ]), 1);
        expect(row.beacons).toEqual([2, 3]);
        expect(marks(row, "crafting_speed")).not.toContain("crafting_speed:beacon-mix");
    });

    it("keeps the quality mark for a normal speed module paired with a legendary efficiency module", () => {
        const row = rowOf(standing([beaconAt(2, 6.5, 1.5, { requests: pair("speed-module-3", "legendary") })]), 1);
        expect(row.beacons).toEqual([2]);
        expect(marks(row, "crafting_speed")).toContain("crafting_speed:quality");
        expect(marks(row, "crafting_speed")).not.toContain("crafting_speed:beacon-mix");
    });

    it("keeps the mix mark on a drill reached by a normal speed module paired with a legendary efficiency module", () => {
        const row = rowOf(solve([
            entity(1, "electric-mining-drill", 1.5, 1.5),
            beaconAt(2, 6.5, 1.5, { requests: pair("speed-module-3", "legendary") }),
        ]), 1);
        expect(row.beacons).toEqual([2]);
        expect(marks(row, "speed_bonus")).toContain("speed_bonus:beacon-mix");
    });

    it("marks a beacon with an efficiency module and a module other than speed: only speed and efficiency make a pair", () => {
        const row = rowOf(standing([beaconAt(2, 6.5, 1.5, { requests: modulesIn(1, [["efficiency-module-3"], ["quality-module-3"]]) })]), 1);
        expect(row.beacons).toEqual([2]);
        expect(marks(row, "crafting_speed")).toContain("crafting_speed:beacon-mix");
    });

    it("marks a beacon with modules of two names, and of two qualities", () => {
        const names = standing([beaconAt(2, 6.5, 1.5, { requests: modulesIn(1, [["speed-module-3"], ["speed-module-2"]]) })]);
        expect(marks(rowOf(names, 1), "crafting_speed")).toEqual(["crafting_speed:beacon-mix"]);
        const qualities = standing([beaconAt(2, 6.5, 1.5, { requests: modulesIn(1, [["speed-module-3"], ["speed-module-3", "legendary"]]) })]);
        expect(marks(rowOf(qualities, 1), "crafting_speed")).toContain("crafting_speed:beacon-mix");
    });

    it("marks beacons of two qualities and beacons whose modules differ", () => {
        const two = (a: Partial<BlueprintEntityRead>, b: Partial<BlueprintEntityRead>) => standing([beaconAt(2, 6.5, 0.5, a), beaconAt(3, 6.5, 3.5, b)]);
        const speed3 = { requests: modulesIn(1, times(2, ["speed-module-3"] as [string])) };
        expect(marks(rowOf(two({ ...speed3 }, { ...speed3, quality: "rare" }), 1), "crafting_speed")).toContain("crafting_speed:beacon-mix");
        expect(marks(rowOf(two(speed3, { requests: modulesIn(1, times(2, ["speed-module-2"] as [string])) }), 1), "crafting_speed")).toContain("crafting_speed:beacon-mix");
        expect(marks(rowOf(two(speed3, { requests: pair("speed-module-2") }), 1), "crafting_speed")).toContain("crafting_speed:beacon-mix");
        const legendary_speed = { requests: modulesIn(1, [SPEED3, ["efficiency-module-3"]]) };
        expect(marks(rowOf(two(speed3, legendary_speed), 1), "crafting_speed")).toContain("crafting_speed:beacon-mix");
    });

    it("does not mark an empty slot, an empty beacon or an efficiency-only beacon, which all count in the one number of beacons", () => {
        const speed3 = { requests: modulesIn(1, times(2, ["speed-module-3"] as [string])) };
        const with_empty_slot = standing([beaconAt(2, 6.5, 0.5, speed3), beaconAt(3, 6.5, 3.5, { requests: modulesIn(1, [["speed-module-3"]]) })]);
        const with_empty = standing([beaconAt(2, 6.5, 0.5, speed3), beaconAt(3, 6.5, 3.5)]);
        const with_efficiency = standing([beaconAt(2, 6.5, 0.5, speed3), beaconAt(3, 6.5, 3.5, { requests: modulesIn(1, times(2, ["efficiency-module-3"] as [string])) })]);
        for (const result of [with_empty_slot, with_empty, with_efficiency]) {
            expect(rowOf(result, 1).beacons).toEqual([2, 3]);
            expect(marks(rowOf(result, 1), "crafting_speed")).not.toContain("crafting_speed:beacon-mix");
        }
        // one speed beacon and one empty beacon: n is 2, the entry 0.7071, so the multiplier is 1 + 1.5 x 0.7071 = 2.06065, an even tie read as 2.0607
        const one = standing([beaconAt(2, 6.5, 0.5, { requests: modulesIn(1, times(2, ["speed-module-3"] as [string])) }), beaconAt(3, 6.5, 3.5)]);
        expect(text(rowOf(one, 1).crafting_speed)).toBe(fraction(2575875, 1000000));
    });

    it("on a drill marks an empty slot, no speed effect, a mix, and beacons that differ; a full legendary beacon is not marked", () => {
        const drill = (extra: BlueprintEntityRead[]) => solve([entity(1, "electric-mining-drill", AT_MACHINE.x, AT_MACHINE.y, { quality: "legendary" }), ...extra]);
        const full = drill([beaconAt(2, 6.5, 1.5, LEGENDARY_BEACON)]);
        expect(rowOf(full, 1).unread).toEqual([]);
        // 1 + 2 modules x 1.25 x 2.5 = 7.25, so the bonus is 6.25
        expect(text(rowOf(full, 1).speed_bonus)).toBe(fraction(25, 4));
        const one_module = drill([beaconAt(2, 6.5, 1.5, { quality: "legendary", requests: modulesIn(1, [SPEED3]) })]);
        expect(marks(rowOf(one_module, 1))).toEqual(["speed_bonus:beacon-mix"]);
        const efficiency = drill([beaconAt(2, 6.5, 1.5, { quality: "legendary", requests: modulesIn(1, times(2, ["efficiency-module-3", "legendary"] as [string, string])) })]);
        expect(marks(rowOf(efficiency, 1))).toContain("speed_bonus:beacon-mix");
        const empty = drill([beaconAt(2, 6.5, 1.5, { quality: "legendary" })]);
        expect(marks(rowOf(empty, 1))).toContain("speed_bonus:beacon-mix");
        const differ = drill([beaconAt(2, 6.5, 0.5, LEGENDARY_BEACON), beaconAt(3, 6.5, 3.5, { quality: "legendary", requests: modulesIn(1, times(2, ["speed-module-2", "legendary"] as [string, string])) })]);
        expect(marks(rowOf(differ, 1))).toContain("speed_bonus:beacon-mix");
    });
});

describe("quality", () => {
    it("marks a row whose qualities fit no read: everything uncommon", () => {
        const result = solve([
            entity(1, "assembling-machine-3", AT_MACHINE.x, AT_MACHINE.y, { quality: "uncommon" }),
            beaconAt(2, 6.5, 1.5, { quality: "uncommon", requests: modulesIn(1, times(2, ["speed-module-3", "uncommon"] as [string, string])) }),
        ]);
        expect(marks(rowOf(result, 1))).toEqual(["crafting_speed:quality"]);
    });

    it("does not mark one group at another quality: a rare machine with normal beacons and modules, an epic beacon with normal modules", () => {
        const normalBeacon = (quality: string) => beaconAt(2, 6.5, 1.5, { quality, requests: modulesIn(1, times(2, ["speed-module-3"] as [string])) });
        expect(rowOf(solve([entity(1, "assembling-machine-3", 1.5, 1.5, { quality: "rare" }), normalBeacon("normal")]), 1).unread).toEqual([]);
        expect(rowOf(solve([entity(1, "assembling-machine-3", 1.5, 1.5), normalBeacon("epic")]), 1).unread).toEqual([]);
    });

    it("does not mark epic beacons with legendary modules around a legendary machine, which the game was read with", () => {
        const result = solve([entity(1, "assembling-machine-3", 1.5, 1.5, { quality: "legendary" }), beaconAt(2, 6.5, 1.5, { quality: "epic", requests: modulesIn(1, times(2, SPEED3)) })]);
        expect(marks(rowOf(result, 1))).toEqual([]);
    });

    it("marks the productivity too where an own productivity module is part of the unread combination", () => {
        const result = solve([
            entity(1, "assembling-machine-3", 1.5, 1.5, { quality: "uncommon", requests: modulesIn(4, [["productivity-module-3", "uncommon"]]) }),
            beaconAt(2, 6.5, 1.5, { quality: "uncommon", requests: modulesIn(1, times(2, ["speed-module-3", "uncommon"] as [string, string])) }),
        ]);
        expect(marks(rowOf(result, 1))).toEqual(["crafting_speed:quality", "productivity:quality"]);
    });

    it("on a drill marks a beacon or a module of any quality but legendary", () => {
        const normal_own = solve([entity(1, "electric-mining-drill", 1.5, 1.5, { requests: modulesIn(2, [["speed-module-3"]]) })]);
        expect(marks(rowOf(normal_own, 1))).toEqual(["speed_bonus:quality"]);
        const epic_beacon = solve([entity(1, "electric-mining-drill", 1.5, 1.5), beaconAt(2, 6.5, 1.5, { quality: "epic", requests: modulesIn(1, times(2, ["speed-module-3", "epic"] as [string, string])) })]);
        expect(marks(rowOf(epic_beacon, 1))).toEqual(["speed_bonus:quality"]);
    });

    it("lists a quality the game data does not hold, and marks the row", () => {
        const result = solve([entity(1, "assembling-machine-3", 1.5, 1.5, { quality: "mythic" })]);
        expect(result.problems).toEqual([{ entity_number: 1, problem: "unknown-quality" }]);
        expect(marks(rowOf(result, 1))).toEqual(["crafting_speed:quality"]);
    });
});

describe("effect-limit", () => {
    it("marks a total below -0.8: 8 productivity modules 3 in a cryogenic plant give the lowest speed, a fifth of its base", () => {
        const result = solve([entity(1, "cryogenic-plant", 2.5, 2.5, { requests: modulesIn(4, times(8, ["productivity-module-3"] as [string])) })]);
        const row = rowOf(result, 1);
        expect(text(row.crafting_speed)).toBe(fraction(2, 5));
        expect(row.productivity.toString()).toBe(fraction(80));
        expect(marks(row)).toEqual(["crafting_speed:effect-limit"]);
    });
});

describe("receiver-flags", () => {
    it("marks a machine that ignores the beacons around it: assembling machine 1", () => {
        const result = solve([entity(1, "assembling-machine-1", 1.5, 1.5), beaconAt(2, 6.5, 1.5, LEGENDARY_BEACON)]);
        const row = rowOf(result, 1);
        expect(text(row.crafting_speed)).toBe(fraction(1, 2));
        expect(row.beacons).toEqual([2]);
        expect(marks(row)).toEqual(["crafting_speed:receiver-flags", "productivity:receiver-flags"]);
    });

    it("does not mark a furnace that has no module and no beacon", () => {
        const result = solve([entity(1, "stone-furnace", 1, 1), entity(2, "steel-furnace", 11, 11)]);
        expect(rowOf(result, 1).unread).toEqual([]);
        expect(rowOf(result, 2).unread).toEqual([]);
    });
});

describe("allowed-effects", () => {
    it("a burner mining drill takes no effect from a beacon: bonus 0", () => {
        const result = solve([entity(1, "burner-mining-drill", 1, 1), beaconAt(2, 5.5, 1.5, LEGENDARY_BEACON)]);
        const row = rowOf(result, 1);
        expect(text(row.speed_bonus)).toBe("0");
        expect(marks(row)).toEqual(["speed_bonus:allowed-effects"]);
    });

    it("a rocket silo with a normal quality module 3: the quality effect is dropped and the speed effect -0.05 is kept", () => {
        const result = solve([entity(1, "rocket-silo", 4.5, 4.5, { requests: modulesIn(4, [["quality-module-3"]]) })]);
        const row = rowOf(result, 1);
        expect(text(row.crafting_speed)).toBe(fraction(19, 20));
        expect(marks(row)).toEqual(["crafting_speed:allowed-effects"]);
    });

    it("an oil refinery with speed modules 3 drops their quality effect and keeps their speed", () => {
        const result = solve([entity(1, "oil-refinery", 2.5, 2.5, { requests: modulesIn(4, times(2, ["speed-module-3"] as [string])) })]);
        const row = rowOf(result, 1);
        expect(text(row.crafting_speed)).toBe(fraction(2));
        expect(marks(row)).toEqual(["crafting_speed:allowed-effects"]);
    });

    it("a beacon with productivity modules passes no productivity, and marks every row it reaches", () => {
        const productivityBeacon = (n: number, x: number) => beaconAt(n, x, 1.5, { quality: "legendary", requests: modulesIn(1, times(2, ["productivity-module-3", "legendary"] as [string, string])) });
        const result = solve([
            entity(1, "assembling-machine-3", 1.5, 1.5),
            productivityBeacon(2, 6.5),
            entity(3, "biochamber", 101.5, 1.5),
            productivityBeacon(4, 106.5),
        ]);
        const am = rowOf(result, 1);
        // the speed effect -0.15 passes: 2 modules x -0.15 x 2.5 = -0.75, so the multiplier is 0.25 and the speed 1.25 x 0.25
        expect(text(am.crafting_speed)).toBe(fraction(5, 16));
        expect(am.productivity.toString()).toBe("0");
        expect(marks(am)).toEqual(["crafting_speed:allowed-effects", "productivity:allowed-effects"]);
        const bio = rowOf(result, 3);
        expect(text(bio.crafting_speed)).toBe(fraction(1, 2));
        expect(bio.productivity.toString()).toBe(fraction(50));
        // the consumption effect passes: 2 modules x 0.8 x 2.5 = 4, so +400%
        expect(text(bio.energy_consumption_bonus)).toBe(fraction(400));
        expect(marks(bio)).toEqual([
            "crafting_speed:allowed-effects",
            "productivity:allowed-effects",
            "energy_consumption_bonus:allowed-effects",
        ]);
    });

    it("a legendary beacon with 2 legendary speed modules 3 reaching an assembling machine 3 marks nothing", () => {
        const row = rowOf(solve([entity(1, "assembling-machine-3", 1.5, 1.5), beaconAt(2, 6.5, 1.5, LEGENDARY_BEACON)]), 1);
        // 1 + 2 x 1.25 x 2.5 = 7.25
        expect(text(row.crafting_speed)).toBe(fraction(145, 16));
        expect(row.unread).toEqual([]);
    });

    it("a machine whose list holds no effect takes none from a beacon", () => {
        const result = solve([entity(1, "captive-biter-spawner", 1.5, 1.5), beaconAt(2, 6.5, 1.5, LEGENDARY_BEACON)]);
        const row = rowOf(result, 1);
        expect(text(row.crafting_speed)).toBe("1");
        expect(marks(row)).toEqual(["crafting_speed:allowed-effects"]);
    });
});

describe("module-request", () => {
    it("marks an item that is no module in the module inventory", () => {
        const row = rowOf(solve([entity(1, "assembling-machine-3", 1.5, 1.5, { requests: [{ item: "iron-plate", quality: "normal", inventory: 4, stack: 0 }] })]), 1);
        expect(marks(row)).toEqual(["crafting_speed:module-request", "productivity:module-request"]);
        expect(text(row.crafting_speed)).toBe(fraction(5, 4));
    });

    it("marks a module in another inventory and does not count it", () => {
        const row = rowOf(solve([entity(1, "assembling-machine-3", 1.5, 1.5, { requests: modulesIn(3, [["speed-module-3"]]) })]), 1);
        expect(marks(row)).toEqual(["crafting_speed:module-request", "productivity:module-request"]);
        expect(text(row.crafting_speed)).toBe(fraction(5, 4));
    });

    it("marks more modules than slots, and counts the first ones", () => {
        const row = rowOf(solve([entity(1, "assembling-machine-3", 1.5, 1.5, { requests: modulesIn(4, times(5, ["speed-module-3"] as [string])) })]), 1);
        expect(marks(row)).toEqual(["crafting_speed:module-request", "productivity:module-request"]);
        expect(text(row.crafting_speed)).toBe(fraction(15, 4));
    });

    it("marks a beacon that holds a request the game cannot fill, on every row it reaches", () => {
        const row = rowOf(solve([entity(1, "assembling-machine-3", 1.5, 1.5), beaconAt(2, 6.5, 1.5, { requests: [{ item: "iron-plate", quality: "normal", inventory: 1, stack: 0 }] })]), 1);
        expect(marks(row)).toEqual(["crafting_speed:module-request", "productivity:module-request"]);
    });

    it("leaves out an item that is no module outside the module inventory (a burner's fuel)", () => {
        const row = rowOf(solve([entity(1, "biochamber", 1.5, 1.5, { requests: [{ item: "nutrients", quality: "normal", inventory: 1, stack: 0 }] })]), 1);
        expect(marks(row).filter(entry => entry.includes("module-request"))).toEqual([]);
    });

    it("counts the modules of a rocket silo in whatever inventory they stand, and ignores a silo's other items", () => {
        const row = rowOf(
            solve([
                entity(1, "rocket-silo", 4.5, 4.5, {
                    requests: [
                        { item: "speed-module-3", quality: "normal", inventory: 1, stack: 0 },
                        { item: "iron-plate", quality: "normal", inventory: 2, stack: 0 },
                    ],
                }),
            ]),
            1,
        );
        expect(text(row.crafting_speed)).toBe(fraction(3, 2));
        expect(marks(row).filter(entry => entry.includes("module-request"))).toEqual([]);
    });
});

describe("energy consumption", () => {
    it.each([
        [4, "speed-module-3", 280],
        [1, "efficiency-module-3", -50],
        [2, "efficiency-module-3", -80],
    ] as const)("reads biochamber energy consumption with %i × %s without a caution", (count, module, bonus) => {
        const requests = modulesIn(4, times<[string]>(count, [module]));
        const row = rowOf(solve([entity(1, "biochamber", 2.5, 2.5, { requests })]), 1);
        expect(text(row.energy_consumption_bonus)).toBe(fraction(bonus));
        expect(marks(row, "energy_consumption_bonus")).toEqual([]);
    });

    it("gives no consumption field to a machine that burns nothing else", () => {
        expect(rowOf(solve([entity(1, "assembling-machine-3", 1.5, 1.5)]), 1).energy_consumption_bonus).toBeUndefined();
    });
});

describe("reach", () => {
    // a recycler is 2 tiles wide and 4 tall facing north; facing east it is 4 wide and 2 tall
    const recycler = (direction: number) => entity(1, "recycler", 10, 10, { direction });
    const beacon = (x: number) => beaconAt(2, x, 9.5, LEGENDARY_BEACON);

    it("reaches a recycler facing east that a beacon reaches only when the recycler is turned", () => {
        expect(rowOf(solve([recycler(4), beacon(15.5)]), 1).beacons).toEqual([2]);
    });

    it("does not reach a recycler facing north across a shared edge of the reach", () => {
        expect(rowOf(solve([recycler(0), beacon(15.5)]), 1).beacons).toEqual([]);
    });

    it("does not reach a recycler facing east across a shared edge, one tile further out", () => {
        expect(rowOf(solve([recycler(4), beacon(16.5)]), 1).beacons).toEqual([]);
    });
});

describe("the beacon profile", () => {
    /** A silo in the middle of 128 normal beacons of one speed module each, with a reach of 15 tiles */
    const reaching = structuredClone(DATA);
    reaching.beacon.beacon.supply_area_distance = 15;
    const SILO = entity(1, "rocket-silo", 0.5, 0.5);
    const grid = (count: number, module = "speed-module"): BlueprintEntityRead[] => {
        const found: BlueprintEntityRead[] = [];
        for (let i = -6; i < 6 && found.length < count; i += 1) {
            for (let j = -6; j < 6 && found.length < count; j += 1) {
                const x = i * 3 + 1.5;
                const y = j * 3 + 1.5;
                if (Math.abs(x - 0.5) < 6 && Math.abs(y - 0.5) < 6) continue;
                found.push(beaconAt(2 + found.length, x, y, { requests: modulesIn(1, [[module]]) }));
            }
        }
        return found;
    };

    /** The profile entry of n beacons as a whole number of ten-thousandths: the integer square root of 10^8 / n */
    const entryOf = (n: number): bigint => {
        let low = 0n;
        let high = 10000n;
        const target = 10n ** 8n / BigInt(n);
        while (low < high) {
            const mid = (low + high + 1n) / 2n;
            if (mid * mid <= target) low = mid;
            else high = mid - 1n;
        }
        return low;
    };

    it("gives the entry of each of the 100 beacon counts as its 4-decimal fraction", () => {
        for (let n = 1; n <= 100; n += 1) {
            const e = entryOf(n);
            // each beacon: 1.5 x 0.2 = 0.3; the multiplier in ten-thousandths is 10000 + 3 n e / 10, rounded half up
            const scaled = 10000n + (3n * BigInt(n) * e + 5n) / 10n;
            const row = rowOf(solve([SILO, ...grid(n)], reaching), 1);
            expect(row.beacons.length).toBe(n);
            expect(text(row.crafting_speed)).toBe(new Fraction(Number(scaled), 10000).toString());
        }
    });

    it("takes the entry of 5 beacons as 0.4472, without the noise of the data file", () => {
        // 5 beacons of one module of speed 0.0625 and an efficiency of 1: the sum is 3125, and 0.4472 of it 1397.5, a half, to 1398.
        // With the 0.44719999999999993 of the data file it is 1397.4999999999998, to 1397.
        const tie: SpeedData = {
            ...reaching,
            beacon: { ...reaching.beacon, beacon: { ...reaching.beacon.beacon, distribution_effectivity: 1 } },
            module: { ...reaching.module, "tie-speed-module": { category: "speed", effect: { speed: 0.0625 } } },
        };
        const row = rowOf(solve([SILO, ...grid(5, "tie-speed-module")], tie), 1);
        expect(row.beacons.length).toBe(5);
        expect(text(row.crafting_speed)).toBe(fraction(11398, 10000));
        expect(row.unread).toEqual([]);
        // 5 modules of 0.0125: 625, and 0.4472 of it 279.5, to 280
        const small: SpeedData = { ...tie, module: { ...tie.module, "tie-speed-module": { category: "speed", effect: { speed: 0.0125 } } } };
        expect(text(rowOf(solve([SILO, ...grid(5, "tie-speed-module")], small), 1).crafting_speed)).toBe(fraction(10280, 10000));
    });

    it("takes the entry of 20 beacons as 0.2236, without the noise of the data file", () => {
        // 20 legendary beacons, one of them with a legendary speed module 2, the others empty: 3000 x 2.5 = 7500, x 2.5 = 18750,
        // and 0.2236 of it 4192.5, a half, to 4193. With the 0.22359999999999997 of the data file it is under the half, to 4192.
        const beacons = grid(20).map((beacon, i) => ({ ...beacon, quality: "legendary", requests: i === 0 ? modulesIn(1, [["speed-module-2", "legendary"]]) : [] }));
        const row = rowOf(solve([SILO, ...beacons], reaching), 1);
        expect(row.beacons.length).toBe(20);
        expect(text(row.crafting_speed)).toBe(fraction(14193, 10000));
    });

    it("keeps a longer entry of a mod's beacon as it is", () => {
        // one beacon with one module: 2000 x 1.5 = 3000, x 0.12349 = 370.47, to 370; rounded to 4 decimals first, 0.1235 would give 370.5, to 371
        const longer: SpeedData = { ...reaching, beacon: { beacon: { ...reaching.beacon.beacon, profile: [0.12349] } } };
        expect(text(rowOf(solve([SILO, ...grid(1)], longer), 1).crafting_speed)).toBe(fraction(10370, 10000));
    });

    it("reads the entry of 100 for a count past 100", () => {
        const e = entryOf(100);
        const scaled = 10000n + (3n * 105n * e + 5n) / 10n;
        const row = rowOf(solve([SILO, ...grid(105)], reaching), 1);
        expect(row.beacons.length).toBe(105);
        expect(text(row.crafting_speed)).toBe(new Fraction(Number(scaled), 10000).toString());
    });

    it("reads a profile that the data leaves out as one entry of 1", () => {
        const no_profile = structuredClone(DATA);
        delete no_profile.beacon.beacon.profile;
        const row = rowOf(solve([entity(1, "assembling-machine-3", 1.5, 1.5), beaconAt(2, 6.5, 0.5, { requests: modulesIn(1, [["speed-module"], ["speed-module"]]) }), beaconAt(3, 6.5, 3.5, { requests: modulesIn(1, [["speed-module"], ["speed-module"]]) })], no_profile), 1);
        // 2 beacons x 2 modules x 0.2 x 1.5 = 1.2, so the multiplier is 2.2 and the speed 1.25 x 2.2
        expect(text(row.crafting_speed)).toBe(fraction(11, 4));
    });

    it("passes no effect through a beacon whose data leaves out allowed_effects, and marks the speed", () => {
        // BeaconPrototype's allowed_effects defaults to "No effects are allowed" (api-015-005)
        const no_allowed = structuredClone(DATA);
        delete no_allowed.beacon.beacon.allowed_effects;
        const row = rowOf(solve([entity(1, "assembling-machine-3", 1.5, 1.5), beaconAt(2, 6.5, 0.5, { requests: modulesIn(1, [["speed-module"], ["speed-module"]]) }), beaconAt(3, 6.5, 3.5, { requests: modulesIn(1, [["speed-module"], ["speed-module"]]) })], no_allowed), 1);
        expect(text(row.crafting_speed)).toBe(fraction(5, 4));
        expect(row.unread).toContainEqual({ field: "crafting_speed", reason: "allowed-effects" });
    });
});

describe("problems and totality", () => {
    it("lists a beacon whose footprint is not square, and leaves it out", () => {
        const world: WorldData = { ...WORLD_DATA, beacon: { type: "beacon", tile_width: 3, tile_height: 2 } };
        const result = solve([entity(1, "assembling-machine-3", 1.5, 1.5), beaconAt(2, 6.5, 1, LEGENDARY_BEACON)], DATA, world);
        expect(result.problems).toEqual([{ entity_number: 2, problem: "beacon-not-square" }]);
        expect(rowOf(result, 1).beacons).toEqual([]);
    });

    it("lists an entity the world could not place, and an entity the data has no row for", () => {
        const world: WorldData = { ...WORLD_DATA, "assembling-machine-3": { type: "assembling-machine" } };
        expect(solve([entity(1, "assembling-machine-3", 1.5, 1.5)], DATA, world)).toEqual({ rows: [], problems: [{ entity_number: 1, problem: "not-placed" }] });
        const data = structuredClone(DATA);
        delete (data.crafting_machine as Record<string, unknown>)["assembling-machine-3"];
        expect(solve([entity(1, "assembling-machine-3", 1.5, 1.5)], data)).toEqual({ rows: [], problems: [{ entity_number: 1, problem: "no-data" }] });
    });

    it("makes no row for an entity that is no machine, drill or silo, nor for a pumpjack or a lab", () => {
        const result = solve([entity(1, "pumpjack", 1.5, 1.5), entity(2, "iron-chest", 10.5, 10.5), entity(3, "beacon", 20.5, 20.5)]);
        expect(result).toEqual({ rows: [], problems: [] });
    });

    it("gives the same result for the same input, in any order of the entities, with rows sorted by entity number", () => {
        const entities = [
            entity(7, "assembling-machine-3", 101.5, 1.5),
            beaconAt(5, 106.5, 1.5, LEGENDARY_BEACON),
            entity(3, "electric-mining-drill", 1.5, 1.5),
            beaconAt(9, 6.5, 1.5, LEGENDARY_BEACON),
            entity(1, "rocket-silo", 50.5, 50.5),
        ];
        const forward = solve(entities);
        expect(solve(entities)).toEqual(forward);
        expect(solve([...entities].reverse())).toEqual(forward);
        expect(forward.rows.map(row => row.entity_number)).toEqual([1, 3, 7]);
    });

    it("does not throw on an empty paste, on repeated numbers, or on data with no sections", () => {
        expect(solve([])).toEqual({ rows: [], problems: [] });
        expect(() => solve([entity(1, "assembling-machine-3", 1.5, 1.5), entity(1, "beacon", 6.5, 1.5)])).not.toThrow();
        const bare = { quality: {}, module: {}, beacon: {}, crafting_machine: {}, rocket_silo: {}, "mining-drill": {} } as SpeedData;
        expect(() => solve([entity(1, "assembling-machine-3", 1.5, 1.5), entity(2, "beacon", 6.5, 1.5)], bare)).not.toThrow();
    });
});

describe("speed and bonus breakdown parts", () => {
    it("separates own modules and beacons of mixed qualities so every displayed part adds up to the used speed and productivity", () => {
        const machine = entity(1, "assembling-machine-3", 1.5, 1.5, {
            quality: "rare",
            requests: modulesIn(4, [
                ["productivity-module-3", "legendary"], ["productivity-module-3", "legendary"],
                ["speed-module-3", "normal"], ["speed-module-3", "uncommon"],
            ]),
        });
        const normal_beacon = beaconAt(2, 6.5, 1.5, { quality: "normal", requests: modulesIn(1, [["speed-module-3", "normal"], ["speed-module-3", "normal"]]) });
        const legendary_beacon = beaconAt(3, -3.5, 1.5, { quality: "legendary", requests: modulesIn(1, [["speed-module-3", "legendary"], ["speed-module-3", "legendary"]]) });
        const row = rowOf(solve([machine, normal_beacon, legendary_beacon]), 1);
        const { parts } = row;

        expect(parts.base_speed?.toDecimal()).toBe(1.25);
        expect(parts.quality_multiplier?.toDecimal()).toBe(1.6);
        expect(parts.quality_speed?.toDecimal()).toBe(2);
        // Own modules: 2 x legendary prod3 (-15% speed, +25% prod) + 1 x normal speed3 (+50% speed) + 1 x uncommon speed3 (+65% speed)
        expect(parts.own_modules.map(m => [m.item, m.quality, m.count, m.speed.toDecimal(), m.productivity.toDecimal()])).toEqual([
            ["productivity-module-3", "legendary", 2, -15, 25],
            ["speed-module-3", "normal", 1, 50, 0],
            ["speed-module-3", "uncommon", 1, 65, 0],
        ]);
        expect(parts.speed.modules.toDecimal()).toBe(2 * -15 + 50 + 65);
        expect(parts.productivity.modules.toDecimal()).toBe(50);
        expect(parts.productivity.beacons.toDecimal()).toBe(0);

        // Two beacons of different qualities share prototype "beacon" with profile 0.7071
        expect(parts.beacon_prototypes).toHaveLength(1);
        const proto = parts.beacon_prototypes[0];
        expect(proto.count).toBe(2);
        expect(proto.profile).toBe(0.7071);
        expect(proto.groups.map(g => [g.quality, g.count, g.efficiency.toDecimal(), g.passed.speed.toDecimal()])).toEqual([
            ["normal", 1, 1.5, 150],
            ["legendary", 1, 2.5, 625],
        ]);
        // (150 + 625) * 0.7071 = 548.0025 -> rounded to 548%
        expect(proto.given.speed.toDecimal()).toBe(548);
        expect(parts.speed.beacons.toDecimal()).toBe(548);
        expect(parts.speed.total.toDecimal()).toBe(85 + 548);
        expect(row.crafting_speed?.toDecimal()).toBeCloseTo(2 * (1 + 633 / 100), 10);
    });

    it("records the -80% floor for crafting speed and biochamber energy consumption, and speed_bonus parts for drills", () => {
        const cryo = entity(1, "cryogenic-plant", 2.5, 2.5, {
            requests: modulesIn(4, times<[string]>(8, ["productivity-module-3"])),
        });
        const cryo_row = rowOf(solve([cryo]), 1);
        expect(cryo_row.parts.speed.modules.toDecimal()).toBe(-120);
        expect(cryo_row.parts.speed.min).toBe(-80);
        expect(cryo_row.parts.speed.total.toDecimal()).toBe(-80);
        expect(cryo_row.crafting_speed?.toDecimal()).toBeCloseTo(cryo_row.parts.quality_speed!.toDecimal() * 0.2, 10);

        const bio = entity(2, "biochamber", 20.5, 2.5, {
            requests: modulesIn(4, times<[string]>(3, ["efficiency-module-3"])),
        });
        const bio_row = rowOf(solve([bio]), 2);
        expect(bio_row.parts.energy?.modules.toDecimal()).toBe(-150);
        expect(bio_row.parts.energy?.min).toBe(-80);
        expect(bio_row.parts.energy?.total.toDecimal()).toBe(-80);
        expect(bio_row.energy_consumption_bonus?.toDecimal()).toBe(-80);

        const drill = entity(3, "big-mining-drill", 40.5, 2.5, {
            requests: modulesIn(2, [["speed-module-3", "legendary"]]),
        });
        const drill_row = rowOf(solve([drill]), 3);
        expect(drill_row.parts.base_speed).toBeUndefined();
        expect(drill_row.parts.speed.modules.toDecimal()).toBe(125);
        expect(drill_row.parts.speed.total.toDecimal()).toBe(125);
        expect(drill_row.speed_bonus?.toDecimal()).toBe(1.25);
    });
});
