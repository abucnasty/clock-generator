import path from "path";
import {Config} from "../../../src/config";
import {withUnstatedLaneEnds} from "../../../src/entities/traits/lane-ends";
import {config_paths} from "../../../src/config/config-paths";
import {carScenario} from "./iron-plate-80-car-chest-clock-fixtures";
import {lithiumSiloScenario} from "./lithium-plate-80-silo-chest-clock-fixtures";
import {MISSING_RECORDING_CASES, SEARCH_CONTROLS_FILE} from "./missing-recordings-clock-fixtures";
import {PickupClockScenario} from "./pickup-clock-capture";
import {processingUnitCircuitExportClockScenario} from "./processing-unit-80-circuit-export-clock-fixtures";

/**
 * The picks of the search from every stable clock (CLOCK_SEARCH_FROM_EVERY_START=1, off by default, so the record does not select them) that
 * a build's own probe and protocol record, each from ruling 60's start (the harness's backpressure start, `staged_start.backpressure`), with
 * the build's own losses. The picks that the generic protocol records are cases of missing-recordings-clock-fixtures.ts (`from_every_start`);
 * the entries of both are in SEARCH_CONTROLS_FILE, and the generation test of the picks ties each to the clock the switch makes.
 */
export interface SearchFamilyCase {
    /** The entry's name in the controls file */
    name: string;
    /** The record job whose selection the switch moves */
    job: string;
    /** The job's config, and where the job is a variant of it, what the variant sets */
    config: keyof typeof config_paths;
    variant?: (config: Config) => Config;
    /** The pick fell short in the game: what the run showed. The case has no entry (a pick that falls short is not written to the record), and the test runs it only with MISSING_RECORDINGS_TRY_ALL=1 */
    fell_short?: string;
    /** The id of the alternative the case records: the pick the switch on makes (clock-controls.test.ts checks it is the pin's) */
    alternative: string;
    /** The default record defers the region search that produces this pick. */
    region_deferred?: true;
    /** The scenario of the family's own fixtures, which this case runs on ruling 60's start with the switch on */
    scenario: () => Promise<PickupClockScenario> | PickupClockScenario;
}

/** The pick of processing unit 80 with the switch on: the region layer's lift of Coordinated Sources (its groups drop onto one shared output lane) */
const PROCESSING_UNIT_ALTERNATIVE = "coordinated_sources_region";
const ALTERNATIVE = "coordinated_sources";

export const SEARCH_FAMILY_CASES: SearchFamilyCase[] = [
    {
        name: "processing-unit-80-from-every-start", job: "config-PROCESSING_UNIT_80_CIRCUIT_EXPORT", config: "PROCESSING_UNIT_80_CIRCUIT_EXPORT", alternative: PROCESSING_UNIT_ALTERNATIVE,
        region_deferred: true,
        scenario: () => processingUnitCircuitExportClockScenario({name: "processing-unit-80-from-every-start", backed: false, alternative: PROCESSING_UNIT_ALTERNATIVE}),
    },
    {
        name: "processing-unit-80-backed-up-from-every-start", job: "variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP", config: "PROCESSING_UNIT_80_CIRCUIT_EXPORT",
        variant: config => withUnstatedLaneEnds(config, "dead_end"), alternative: PROCESSING_UNIT_ALTERNATIVE,
        region_deferred: true,
        scenario: () => processingUnitCircuitExportClockScenario({name: "processing-unit-80-backed-up-from-every-start", backed: true, alternative: PROCESSING_UNIT_ALTERNATIVE}),
    },
    {
        name: "car-from-every-start", job: "config-IRON_PLATE_80_CAR_CHEST", config: "IRON_PLATE_80_CAR_CHEST", alternative: ALTERNATIVE,
        scenario: () => carScenario({name: "car-from-every-start", alternative: ALTERNATIVE, period: 144, order: "as-built", staged: true}),
    },
    {
        // the pick's window cycle is 4,320 ticks, longer than the minute of the protocol's baseline: the baseline is two whole clock cycles
        name: "lithium-silo-from-every-start", job: "config-LITHIUM_PLATE_80_SILO_CHEST", config: "LITHIUM_PLATE_80_SILO_CHEST", alternative: ALTERNATIVE,
        fell_short: "from ruling 60's start (2026-11-18, Factorio 2.1.24, master 755eb93e): steady state at 9,262 ticks, the three losses recovered, the stock guard holds, "
            + "but the baseline's two whole clock cycles (8,640 ticks) make 11,456 net of the 11,520 the target asks (99.4%): the fifth furnace ends each cycle 24 to 48 "
            + "plates short of its 960 (the record's 2,160-tick pick made its 2,880 of 2,880 in the same protocol)",
        scenario: () => ({
            ...lithiumSiloScenario({name: "lithium-silo-from-every-start", alternative: ALTERNATIVE, order: "as-built", staged: true}),
            baseline: {ticks: 8640, reason: "the clock's window cycle is 4,320 ticks, longer than a minute: the baseline is two whole clock cycles"},
        }),
    },
];

/**
 * Every pick of the search from every stable clock that is recorded in the game, whichever protocol records it: the entry's name, the record
 * job, and the config the pick is made for. A case with a named limit (`no_staged_start`) is not recorded and has no entry
 */
export function searchPicks(): Pick<SearchFamilyCase, "name" | "job" | "config" | "variant" | "region_deferred">[] {
    return [...MISSING_RECORDING_CASES.filter(it => it.from_every_start && it.no_staged_start === undefined), ...SEARCH_FAMILY_CASES.filter(it => it.fell_short === undefined)];
}

/** The family's scenario for a case: on ruling 60's start, with the switch on, compared with the case's entry in SEARCH_CONTROLS_FILE */
export async function searchScenarioOf(item: SearchFamilyCase): Promise<PickupClockScenario> {
    return {
        ...await item.scenario(), name: item.name, alternative: item.alternative, controls: path.join(__dirname, SEARCH_CONTROLS_FILE),
        staged: true, backpressure: true, from_every_start: true,
    };
}
