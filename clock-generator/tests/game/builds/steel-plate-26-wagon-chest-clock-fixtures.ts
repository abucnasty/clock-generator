import fs from "fs";
import path from "path";
import zlib from "zlib";
import {expect} from "vitest";
import {Config} from "../../../src/config";
import {ConfigPaths} from "../../../src/config/config-paths";
import { itemRef, type ItemRef } from "../../../src/data/item-ref";
import {loadConfigFromFile} from "../../../src/config/loader";
import {FactorioBlueprintFile} from "../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../src/blueprints/serde";
import {Recording} from "../../../src/verification/recording";
import {recordedMachines} from "../helpers/recorded-machines";
import {CLOCK_TEST_SPEEDS} from "../helpers/belt-speed-fixtures";
import {steelHub} from "../../crafting/container-output.fixture";
import {PickupClockScenario} from "./pickup-clock-capture";

/**
 * The steel build, 26 a second from one copy (`STEEL_PLATE_26_WAGON_CHEST`): one cargo wagon is a hub. A big mining
 * drill fills it with iron ore, one furnace makes plates from the ore and puts them back, the other makes steel from the
 * plates and puts it back, and one inserter takes the steel out of the wagon onto a belt that a loader empties into a
 * disposal chest. The wagon's slots are filtered: 20 iron ore, 5 iron plate, 5 steel, 10 blocked. The harness puts the
 * ore under the drill.
 *
 * The selected clock is recorded in two build orders. The game serves inserters that act on one entity in the same tick
 * in the order of their unit numbers, the last built first (docs/simulator.md): as the build's blueprint has them, the
 * two inserters that put plates and steel into the wagon are built among the three that take from it; `fill-last`
 * builds them after all of them. The clock the config makes with iron ore out of its window cycle (`ignored_lcm_ingredients`;
 * its subtick clock: the clock rounded to 295 ticks makes 26.03 a second) is a second check. The `selected-staged` cases are the clock
 * the record selects (Batched Swings with 1 output swing, as its subtick clock), recorded from the harness's staged start under the same
 * probe and protocol: for the sample, for the sample with iron ore out of its window cycle, and for the steel hub of the record's
 * variants (the build in small, `steelHub`, which the same scaffold builds).
 */
export interface SteelWagonCase {
    name: string;
    /** The alternative recorded */
    alternative: "takt_batches_observed_subtick" | "takt_batches_observed_swings_1_subtick";
    /** The items the config leaves out of the window cycle (`overrides.ignored_lcm_ingredients`) */
    ignored_lcm_ingredients?: ItemRef[];
    /** The config is the steel hub of the record's variants (`steelHub`), not the sample's */
    hub?: true;
    /** Recorded from the harness's staged start, not from a warm-up and a settle */
    staged?: true;
    /** The staged start is ruling 60's start (the harness's backpressure start, `staged_start.backpressure`) */
    backpressure?: true;
    order: "as-built" | "fill-last";
    /** The capture's window cycle of the alternative recorded, in ticks: its subtick clock's (13 window cycles of 886.15 ticks; 13 of 295.38) */
    window_cycle_ticks: number;
}

export function steelWagonCases(): SteelWagonCase[] {
    return [
        {name: "steel-wagon-belt-slack", alternative: "takt_batches_observed_subtick", order: "as-built", window_cycle_ticks: 11520},
        {name: "steel-wagon-belt-slack-fill-last", alternative: "takt_batches_observed_subtick", order: "fill-last", window_cycle_ticks: 11520},
        {name: "steel-wagon-iron-ore-out-of-period", alternative: "takt_batches_observed_subtick", ignored_lcm_ingredients: [itemRef("iron-ore")], order: "as-built", window_cycle_ticks: 3840},
        {name: "steel-wagon-selected-staged", alternative: "takt_batches_observed_swings_1_subtick", order: "as-built", window_cycle_ticks: 11520, staged: true, backpressure: true},
        {name: "steel-wagon-iron-ore-out-of-period-selected-staged", alternative: "takt_batches_observed_swings_1_subtick", ignored_lcm_ingredients: [itemRef("iron-ore")], order: "as-built", window_cycle_ticks: 3840, staged: true, backpressure: true},
        {name: "steel-hub-selected-staged", alternative: "takt_batches_observed_swings_1_subtick", hub: true, order: "as-built", window_cycle_ticks: 11520, staged: true, backpressure: true},
    ];
}

/** The steel build's config, with the items the case leaves out of the window cycle */
export async function steelWagonConfig(variant: SteelWagonCase): Promise<Config> {
    const config = variant.hub ? steelHub() : await loadConfigFromFile(ConfigPaths.STEEL_PLATE_26_WAGON_CHEST);
    return variant.ignored_lcm_ingredients === undefined ? config
        : {...config, overrides: {...config.overrides, ignored_lcm_ingredients: variant.ignored_lcm_ingredients}};
}

const SCAFFOLD = path.join(path.dirname(ConfigPaths.STEEL_PLATE_26_WAGON_CHEST), "steel-plate-26-wagon-chest.scaffold");

interface Placed {entity_number: number; name: string; position: {x: number; y: number}; direction?: number}

/** The tile an inserter drops onto: one tile on the other side from its pickup (direction 0 picks up from the north) */
function dropOf(inserter: Placed): {x: number; y: number} {
    const direction = inserter.direction ?? 0;
    const [dx, dy] = direction === 0 ? [0, 1] : direction === 4 ? [-1, 0] : direction === 8 ? [0, -1] : [1, 0];
    return {x: inserter.position.x + dx, y: inserter.position.y + dy};
}

/** The scaffold, with the inserters that put into the wagon moved behind every other entity for `fill-last` */
export function steelWagonScaffold(order: SteelWagonCase["order"]): string {
    const text = fs.readFileSync(SCAFFOLD, "utf8").trim();
    if (order === "as-built") return text;
    const file = JSON.parse(zlib.inflateSync(Buffer.from(text.slice(1), "base64")).toString()) as FactorioBlueprintFile;
    const entities = file.blueprint!.entities as unknown as Placed[];
    const wagon = entities.find(entity => entity.name === "cargo-wagon")!;
    // the wagon is 2 tiles wide and 6 long at orientation 0.5 (it runs north and south)
    const inWagon = (at: {x: number; y: number}) => Math.abs(at.x - wagon.position.x) < 1 && Math.abs(at.y - wagon.position.y) < 3;
    const fills = entities.filter(entity => entity.name === "stack-inserter" && inWagon(dropOf(entity)));
    expect(fills, "the wagon is filled by 2 inserters").toHaveLength(2);
    const reordered = [...entities.filter(entity => !fills.includes(entity)), ...fills]
        .map((entity, index) => ({...entity, entity_number: index + 1}));
    return encodeBlueprintFile({...file, blueprint: {...file.blueprint!, entities: reordered}} as unknown as FactorioBlueprintFile);
}

/** The native build is the config's: 2 furnaces at their speeds, the drill into the wagon, 2 inserters into it and 3 from it */
export function assertSteelWagonHardware(recording: Recording, config: Config): void {
    expect(recordedMachines(recording)).toMatchObject(config.machines.map(({recipe, crafting_speed, productivity}) => ({recipe, crafting_speed, productivity})));
    const wagons = ((recording.config.chests ?? []) as {type: string}[]).filter(chest => chest.type === "cargo-wagon");
    expect(wagons).toHaveLength(1);
    expect(recording.inserters.filter(inserter => inserter.source.type === "machine" && inserter.sink.type === "chest")).toHaveLength(2);
    expect(recording.inserters.filter(inserter => inserter.source.type === "chest" && inserter.sink.type === "machine")).toHaveLength(2);
    expect(recording.inserters.filter(inserter => inserter.source.type === "chest" && inserter.sink.type === "belt")).toHaveLength(1);
    const drills = (recording.config.drills as {configs: {target: {type: string}; productivity: number}[]}).configs;
    expect(drills.map(drill => drill.target.type)).toEqual(["chest"]);
    // the sidecar's export of the drill's productivity (the harness save's research, no modules) is the config's
    expect(drills[0].productivity).toBeCloseTo(config.drills!.configs[0].productivity, 6);
}

export async function steelWagonScenario(variant: SteelWagonCase): Promise<PickupClockScenario> {
    const config = await steelWagonConfig(variant);
    return {
        name: variant.name, speed: CLOCK_TEST_SPEEDS[0], backed: false,
        config: () => config,
        scaffold: () => steelWagonScaffold(variant.order),
        alternative: variant.alternative,
        // the subtick clock's output repeats only over its whole window cycle (13 window cycles of the rounded clock), longer than a minute
        baseline: {ticks: variant.window_cycle_ticks, reason: "the subtick clock's output repeats only over its whole period, longer than a minute"},
        staged: variant.staged,
        backpressure: variant.backpressure,
        probeFile: path.join(__dirname, "steel-plate-26-wagon-chest-clock-probe.lua"),
        probe: {family: "steel-wagon"},
        controls: path.join(__dirname, "steel-plate-26-wagon-chest-clock-controls.json"),
        assertHardware: assertSteelWagonHardware,
    };
}
