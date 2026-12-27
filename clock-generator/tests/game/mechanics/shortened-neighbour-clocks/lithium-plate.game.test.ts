import {test} from "vitest";
import {lithiumSiloCases, lithiumSiloScenario} from "../../builds/lithium-plate-80-silo-chest-clock-fixtures";
import {playScenario} from "./runs";

test("the selected clock of the lithium plates through a rocket silo, with its losses", () =>
    playScenario("config-LITHIUM_PLATE_80_SILO_CHEST", lithiumSiloScenario(lithiumSiloCases().find(it => it.name === "lithium-silo-selected-staged")!)), 3_600_000);
