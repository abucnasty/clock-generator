import {test} from "vitest";
import {PROCESSING_UNIT_80_CIRCUIT_EXPORT_CASES, processingUnitCircuitExportClockScenario} from "../../builds/processing-unit-80-circuit-export-clock-fixtures";
import {playScenario} from "./runs";

// one run for the build as it is and with backed-up belts: the clock and the scaffold are the same
test("the selected clock of the processing units with a circuit export, with its losses", async () => {
    await playScenario("config-PROCESSING_UNIT_80_CIRCUIT_EXPORT",
        await processingUnitCircuitExportClockScenario(PROCESSING_UNIT_80_CIRCUIT_EXPORT_CASES.find(it => it.name === "generated-as-is")!));
}, 3_600_000);
