import fs from "fs";
import path from "path";
import zlib from "zlib";
import {expect} from "vitest";
import {Config} from "../../../src/config";
import {config_paths} from "../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../src/config/loader";
import {FactorioBlueprintFile} from "../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../src/blueprints/serde";
import {Recording} from "../../../src/verification/recording";
import {recordedMachines} from "../helpers/recorded-machines";
import {CLOCK_TEST_SPEEDS} from "../helpers/belt-speed-fixtures";
import {PickupClockScenario} from "./pickup-clock-capture";

/**
 * The iron plate build, 80 a second from one copy (`IRON_PLATE_80_CAR_CHEST`): a big mining drill drops iron ore into a
 * car, two stack inserters take it into two furnaces, and their output inserters put plates onto a belt that a loader
 * empties into a disposal chest. The harness puts the ore under the drill. At the harness's research the drill makes far
 * more than the furnaces take, so the car is full whenever the drill runs.
 *
 * The selected clock (the observed-windows clock, 288 ticks) is recorded in two build orders;
 * the clock with 2 output swings (144 ticks), which was selected before the observed windows were searched past a stable clock,
 * and the clock with 3 output swings (72 ticks), which was selected before the generator counted a wake-up only while the
 * inserter's arm is at home, are recorded in both as well, and the generation test finds them made. The game serves inserters that act on one entity
 * in the same tick in the order of their unit numbers, the last built first (docs/simulator.md): as the build's blueprint
 * has them, the two inserters that take from the car are built before the output inserters; `takers-last` builds them
 * after. The clock with 1 output swing is a further check. `car-selected-staged` is the clock the record selects (Coordinated
 * Sources, 144 ticks), recorded from ruling 60's start (the harness's backpressure start) under the same probe and protocol.
 */
export interface CarCase {
    name: string;
    /** The alternative recorded */
    alternative: "time_study_windows" | "takt_batches_observed_swings_2" | "takt_batches_observed_swings_3" | "takt_batches_observed_swings_1" | "coordinated_sources";
    /** The clock's window cycle in ticks */
    period: 72 | 144 | 288;
    order: "as-built" | "takers-last";
    /** Recorded from the harness's staged start, not from a warm-up and a settle */
    staged?: true;
    /** The staged start is ruling 60's start (the harness's backpressure start, `staged_start.backpressure`), not a plain staged start */
    backpressure?: true;
}

export function carCases(): CarCase[] {
    return [
        {name: "car-derived", alternative: "time_study_windows", period: 288, order: "as-built"},
        {name: "car-derived-takers-last", alternative: "time_study_windows", period: 288, order: "takers-last"},
        {name: "car-swings-2", alternative: "takt_batches_observed_swings_2", period: 144, order: "as-built"},
        {name: "car-swings-2-takers-last", alternative: "takt_batches_observed_swings_2", period: 144, order: "takers-last"},
        {name: "car-swings-3", alternative: "takt_batches_observed_swings_3", period: 72, order: "as-built"},
        {name: "car-swings-3-takers-last", alternative: "takt_batches_observed_swings_3", period: 72, order: "takers-last"},
        {name: "car-swings-1", alternative: "takt_batches_observed_swings_1", period: 72, order: "as-built"},
        {name: "car-selected-staged", alternative: "coordinated_sources", period: 144, order: "as-built", staged: true, backpressure: true},
    ];
}

const SCAFFOLD = path.join(path.dirname(config_paths.IRON_PLATE_80_CAR_CHEST), "iron-plate-80-car-chest.scaffold");

interface Placed {entity_number: number; name: string; position: {x: number; y: number}; direction?: number}

/** The tile an inserter picks up from: one tile on its pickup side (direction 0 picks up from the north) */
function pickupOf(inserter: Placed): {x: number; y: number} {
    const direction = inserter.direction ?? 0;
    const [dx, dy] = direction === 0 ? [0, -1] : direction === 4 ? [1, 0] : direction === 8 ? [0, 1] : [-1, 0];
    return {x: inserter.position.x + dx, y: inserter.position.y + dy};
}

/** The scaffold, with the inserters that take from the car moved behind the output inserters for `takers-last` */
export function carScaffold(order: CarCase["order"]): string {
    const text = fs.readFileSync(SCAFFOLD, "utf8").trim();
    if (order === "as-built") return text;
    const file = JSON.parse(zlib.inflateSync(Buffer.from(text.slice(1), "base64")).toString()) as FactorioBlueprintFile;
    const entities = file.blueprint!.entities as unknown as Placed[];
    const car = entities.find(entity => entity.name === "car")!;
    // the car is about 2 by 1.4 tiles at orientation 0.25: a pickup within a tile of its centre is on it
    const onCar = (at: {x: number; y: number}) => Math.abs(at.x - car.position.x) < 1.5 && Math.abs(at.y - car.position.y) < 1.5;
    const takers = entities.filter(entity => entity.name === "stack-inserter" && onCar(pickupOf(entity)));
    expect(takers, "the car is emptied by 2 inserters").toHaveLength(2);
    const reordered = [...entities.filter(entity => !takers.includes(entity)), ...takers]
        .map((entity, index) => ({...entity, entity_number: index + 1}));
    return encodeBlueprintFile({...file, blueprint: {...file.blueprint!, entities: reordered}} as unknown as FactorioBlueprintFile);
}

/** The native build is the config's: 2 furnaces at their speeds, the drill into the car, 2 inserters from it and 2 onto the belt */
export function assertCarHardware(recording: Recording, config: Config): void {
    expect(recordedMachines(recording)).toMatchObject(config.machines.map(({recipe, crafting_speed, productivity}) => ({recipe, crafting_speed, productivity})));
    const cars = ((recording.config.chests ?? []) as {type: string}[]).filter(chest => chest.type === "car");
    expect(cars).toHaveLength(1);
    expect(recording.inserters.filter(inserter => inserter.source.type === "chest" && inserter.sink.type === "machine")).toHaveLength(2);
    expect(recording.inserters.filter(inserter => inserter.sink.type === "belt")).toHaveLength(2);
    const drills = (recording.config.drills as {configs: {target: {type: string}; productivity: number}[]}).configs;
    expect(drills.map(drill => drill.target.type)).toEqual(["chest"]);
    // the sidecar's export of the drill's productivity (the harness save's research, no modules) is the config's
    expect(drills[0].productivity).toBeCloseTo(config.drills!.configs[0].productivity, 6);
}

/** Ticks the run goes on after its last recovery (steady.lua `tail`), so the stock the last disturbance leaves is recorded settled */
const CAR_TAIL_TICKS = 14_400;

/**
 * A test-only option, off by default (`CAR_SERIES=1`): the probe also keeps a row a tick around each drill stop and a row at each whole
 * window cycle, and a row a tick around the output block with both output inserters' hands and the output belt's lanes
 * (iron-plate-80-car-chest-series-prelude.lua), written to the capture directory as series.json. It only reads the game; the
 * summary of a run, and every recording made without the option, are as they were (#587).
 */
const CAR_SERIES_PRELUDE = path.join(__dirname, "iron-plate-80-car-chest-series-prelude.lua");

export async function carScenario(variant: CarCase): Promise<PickupClockScenario> {
    const series = process.env.CAR_SERIES === "1";
    const config = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
    return {
        name: variant.name, speed: CLOCK_TEST_SPEEDS[0], backed: false,
        config: () => config,
        scaffold: () => carScaffold(variant.order),
        alternative: variant.alternative,
        staged: variant.staged,
        backpressure: variant.backpressure,
        probe_file: path.join(__dirname, "iron-plate-80-car-chest-clock-probe.lua"),
        probe: {family: "car", tail: CAR_TAIL_TICKS, ...(series && {series: {period: variant.period}})},
        probe_prelude: series ? CAR_SERIES_PRELUDE : undefined,
        controls: path.join(__dirname, "iron-plate-80-car-chest-clock-controls.json"),
        assertHardware: assertCarHardware,
    };
}
