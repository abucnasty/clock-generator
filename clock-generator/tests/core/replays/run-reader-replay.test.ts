import { expect, it } from "vitest";
import { loadConfigFromFile } from "../../../src/config/loader";
import { config_paths } from "../../../src/config/config-paths";
import { withoutOutsideSupply } from "../../../src/config/outside-supply";
import { OpenRange } from "../../../src/data-types";
import { copiesRequestOf } from "../../../src/crafting/plan/run-backend";
import { copiesSpanSeamInput } from "../../../src/crafting/shared-lanes/shared-lane-model";
import { sharedLaneRunsOf } from "../../../src/crafting/shared-lanes/shared-lane-verdict";
import { recordedCoreRun } from "../core-backend";

const quiet = { log() {}, warn() {}, error() {}, debug() {}, info() {} };

it("holds the automation science 240 output belt exactly once in the state used to compare repeats", async () => {
    const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
    const windows = new Map([["inserter:2", [OpenRange.from(1, 37), OpenRange.from(109, 145)]],
        ["inserter:1", [OpenRange.from(0, 50), OpenRange.from(122, 149), OpenRange.from(159, 186), OpenRange.from(215, 215)]]]);
    const { readings } = sharedLaneRunsOf(config);
    const input = copiesSpanSeamInput(withoutOutsideSupply(readings[0].under), windows, 216, readings[0].layouts[0], 4, quiet);
    const answer = recordedCoreRun(copiesRequestOf({ ...input, layout: { ...input.layout, read_output_key: true } }, { copies: true }).text);
    expect(answer.copies.output_key.stacks).toBeGreaterThan(0);
    expect(answer.copies.output_key.occurrences).toBe(1);
});
