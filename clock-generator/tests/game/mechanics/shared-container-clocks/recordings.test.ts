import path from "node:path";
import {expect, test} from "vitest";
import {readCommittedJson} from "../../../committed-data.cjs";
import {type NativeRunSummary, readControls, runHolds} from "../../builds/clock-controls";
import {PLANNED_CLOCK} from "./runs";

test.each(["steel-wagon-belt-slack", "steel-wagon-belt-slack-fill-last"])("%s: the clock holds and recovers from each loss, and the controls hold this run", name => {
    const run = readCommittedJson(path.join(__dirname, "recordings", `${name}.json.zst`)) as {summary: NativeRunSummary; "generated-clock": Record<"clockSha256", string>};
    expect(run["generated-clock"].clockSha256).toBe(PLANNED_CLOCK);
    expect(runHolds(run.summary)).toBe(true);
    expect(readControls("steel-plate-26-wagon-chest-clock-controls.json").cases[name]).toMatchObject({native: run.summary, recorded: {clock_sha256: PLANNED_CLOCK}});
});
