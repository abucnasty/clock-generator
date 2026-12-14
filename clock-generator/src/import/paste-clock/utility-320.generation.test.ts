import { describe, expect, it } from "vitest";
import type { LeftOut } from "../../../tests/import/paste-clock/paste-clock-helpers";
import { tierSuite } from "../../../tests/paste-suites";

const BUILD = "utility-320";
const RECORD = "config-UTILITY_SCIENCE_320_METERED_TAKERS";
const UNITS = 1;
const LEFT_OUT: LeftOut = {};

describe("a pasted blueprint of the utility science 320 sample", () => {
    const run = tierSuite({ build: BUILD, record: RECORD, units: UNITS, leftOut: LEFT_OUT });

    // The paste's two groups of machines drop onto the same two output lanes. Planned as one group, its clock had 1,173.143
    // wakeups a minute (coordinated_sources). The groups now share the lanes: one group's clock is lifted onto both (an id that
    // ends in _region, made only by the region step) and holds every check. Tightening the selected clock drops the paste
    // from 527.083 to 460.417 wakeups a minute.
    it("selects a clock of the repeated groups, stable at 320 a second, with fewer wakeups than the build planned as one group", () => {
        expect(run().summary?.id).toMatch(/_region$/);
        expect(run().summary?.verdict).toBe("stable");
        expect(run().summary?.rate).toBe(320);
        expect(run().summary?.wake_ups).not.toBeNull();
        expect(run().summary!.wake_ups!).toBeLessThan(1173.143);
        expect(run().summary?.wake_ups).toBe(460.417);
    });
});
