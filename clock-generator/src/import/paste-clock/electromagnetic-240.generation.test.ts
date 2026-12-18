import { describe } from "vitest";
import type { LeftOut } from "../../../tests/import/paste-clock/paste-clock-helpers";
import { tierSuite } from "../../../tests/paste-suites";

const BUILD = "electromagnetic-240";
const RECORD = "config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED";
const UNITS = 2;
const LEFT_OUT: LeftOut = {};

describe("a pasted blueprint of the electromagnetic science 240 sample", () => {
    tierSuite({ build: BUILD, record: RECORD, units: UNITS, left_out: LEFT_OUT });
});
