import { describe, expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import { resumeStaged } from "../../crafting/staged";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { pasteConfigOf, summaryOf, type LeftOut } from "../../../tests/import/paste-clock/paste-clock-helpers";
import { tierSuite } from "../../../tests/paste-suites";

const BUILD = "utility-320";
const RECORD = "config-UTILITY_SCIENCE_320_METERED_TAKERS";
const UNITS = 1;
const LEFT_OUT: LeftOut = {};

describe("a pasted blueprint of the utility science 320 sample", () => {
    const run = tierSuite({ build: BUILD, record: RECORD, units: UNITS, left_out: LEFT_OUT, search_deeper: true });

    // The paste's two groups of machines drop onto the same two output lanes. Planned as one group, its clock had 1,173.143
    // wakeups a minute (coordinated_sources). The groups now share the lanes: one group's clock is lifted onto both (an id that
    // ends in _region, made only by the region step) and holds every check. Tightening the selected clock drops the paste
    // from 527.083 to 460.417 wakeups a minute.
    it("selects a stable repeated-group clock at 320 a second with Search deeper", () => {
        expect(run().summary?.id).toMatch(/_region$/);
        expect(run().summary?.verdict).toBe("stable");
        expect(run().summary?.rate).toBe(320);
        expect(run().summary?.wake_ups).not.toBeNull();
        expect(run().summary!.wake_ups!).toBeLessThan(1173.143);
        expect(run().summary?.wake_ups).toBe(527.083);
    });

    it("tightens the repeated-group clock in the full run", async () => {
        const { settled, setpoint } = run();
        const config = await parseConfig(JSON.stringify(pasteConfigOf(settled.outcome, setpoint!)));
        const full = summaryOf(resumeStaged(config, "optimize", { logger: quiet }).legacy);
        expect(full?.id).toBe(run().summary?.id);
        expect(full?.wake_ups).toBe(460.417);
    });
});
