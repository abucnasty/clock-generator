import { describe } from "vitest";
import type { Dropped, LeftOut } from "../../../tests/import/paste-clock/paste-clock-helpers";
import { tierSuite } from "../../../tests/paste-suites";

const BUILD = "lithium";
const RECORD = "config-LITHIUM_PLATE_80_SILO_CHEST";
const UNITS = 1;
const LEFT_OUT: LeftOut = {};
/** The infinity chest that a loader fills at the end of the output belt: no inserter touches it, so the import leaves it out */
const DROPPED: Dropped = { chest: [4] };

describe("a pasted blueprint of the lithium plate 80 sample", () => {
    tierSuite({ build: BUILD, record: RECORD, units: UNITS, left_out: LEFT_OUT, dropped: DROPPED, paired: { moved: false } });
});
