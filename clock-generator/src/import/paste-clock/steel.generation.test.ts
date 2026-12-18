import { describe } from "vitest";
import type { Dropped, LeftOut } from "../../../tests/import/paste-clock/paste-clock-helpers";
import { tierSuite } from "../../../tests/paste-suites";

const BUILD = "steel";
const RECORD = "config-STEEL_PLATE_26_WAGON_CHEST";
const UNITS = 1;
const LEFT_OUT: LeftOut = {};
/** The infinity chest that a loader fills at the end of the output belt: no inserter touches it, so the import leaves it out */
const DROPPED: Dropped = { chest: [1] };

describe("a pasted blueprint of the steel plate 26 sample", () => {
    tierSuite({ build: BUILD, record: RECORD, units: UNITS, left_out: LEFT_OUT, dropped: DROPPED, paired: { moved: false } });
});
