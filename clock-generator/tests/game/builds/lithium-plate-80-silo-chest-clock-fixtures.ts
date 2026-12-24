import fs from "fs";
import path from "path";
import {expect} from "vitest";
import {Config} from "../../../src/config";
import {config_paths} from "../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../src/config/loader";
import {Recording} from "../../../src/verification/recording";
import {recordedMachines} from "../helpers/recorded-machines";
import {CLOCK_TEST_SPEEDS} from "../helpers/belt-speed-fixtures";
import {PickupClockScenario} from "./pickup-clock-capture";

/**
 * The lithium plate build, 80 a second from one copy (`LITHIUM_PLATE_80_SILO_CHEST`): two cryogenic plants, fed
 * holmium plates by infinity chests, put lithium into a rocket silo taken as a chest, and six furnaces take it out and
 * put plates onto a belt that a loader empties into a disposal chest. The silo holds at most 250 lithium (by weight), so
 * the standard cuts of 2 window cycles (of 7,560 or 1,080 ticks) empty it many times over.
 *
 * The clock with 1 output swing is one check. The clock with 7 output swings is the known limit of a drop onto a
 * belt that side-loads downstream (the sample's README): the game does not hold it, and since the output belt runs in the run of
 * one copy the simulator does not either. The config marks
 * the two drops (`drop_capture`), and the result names them as that limit. `lithium-silo-selected-staged` is the clock the record
 * selects (Coordinated Sources, 2,160 ticks), recorded from the backpressure start under the same probe and protocol.
 */
export interface LithiumSiloCase {
    name: string;
    /** The alternative recorded */
    alternative: "takt_batches_observed_swings_7" | "takt_batches_observed_swings_1" | "coordinated_sources";
    /** Set where the game does not hold this clock though the simulator does: the limit of the drops the config marks */
    known_limit?: "side-loaded-drop";
    /** Recorded from the harness's staged start, not from a warm-up and a settle */
    staged?: true;
    /** The staged start is the backpressure start (`staged_start.backpressure`), not a plain staged start */
    backpressure?: true;
}

export function lithiumSiloCases(): LithiumSiloCase[] {
    return [
        {name: "lithium-silo-swings-1", alternative: "takt_batches_observed_swings_1"},
        {name: "lithium-silo-swings-7", alternative: "takt_batches_observed_swings_7",
            known_limit: "side-loaded-drop"},
        {name: "lithium-silo-selected-staged", alternative: "coordinated_sources", staged: true, backpressure: true},
    ];
}

const SCAFFOLD = path.join(path.dirname(config_paths.LITHIUM_PLATE_80_SILO_CHEST), "lithium-plate-80-silo-chest.scaffold");

/** The native build is the config's: 8 machines at their speeds, the silo a chest between 2 inserters and 6 */
export function assertLithiumSiloHardware(recording: Recording, config: Config): void {
    expect(recordedMachines(recording)).toMatchObject(config.machines.map(({recipe, crafting_speed, productivity}) => ({recipe, crafting_speed, productivity})));
    const silos = ((recording.config.chests ?? []) as {type: string}[]).filter(chest => chest.type === "rocket-silo");
    expect(silos).toHaveLength(1);
    expect(recording.inserters.filter(inserter => inserter.sink.type === "chest" && inserter.source.type === "machine")).toHaveLength(2);
    expect(recording.inserters.filter(inserter => inserter.source.type === "chest" && inserter.sink.type === "machine")).toHaveLength(8);
    expect(recording.inserters.filter(inserter => inserter.sink.type === "belt")).toHaveLength(6);
}

export function lithiumSiloScenario(variant: LithiumSiloCase): PickupClockScenario {
    return {
        name: variant.name, speed: CLOCK_TEST_SPEEDS[0], backed: false,
        config: () => loadConfigFromFile(config_paths.LITHIUM_PLATE_80_SILO_CHEST),
        scaffold: () => fs.readFileSync(SCAFFOLD, "utf8").trim(),
        alternative: variant.alternative,
        // the clock with 7 output swings repeats over 7,560 ticks, longer than a minute
        ...(variant.alternative === "takt_batches_observed_swings_7" && {baseline: {ticks: 7560, reason: "the clock's output repeats over its 7,560-tick period, longer than a minute"}}),
        staged: variant.staged,
        backpressure: variant.backpressure,
        probe_file: path.join(__dirname, "lithium-plate-80-silo-chest-clock-probe.lua"),
        probe: {family: "lithium-silo"},
        controls: path.join(__dirname, "lithium-plate-80-silo-chest-clock-controls.json"),
        assertHardware: assertLithiumSiloHardware,
    };
}
