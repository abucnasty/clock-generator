import { describe } from "vitest";
import type { LeftOut } from "../../../tests/import/paste-clock/paste-clock-helpers";
import { tierSuite } from "../../../tests/paste-suites";

const BUILD = "stone-brick-120";
const RECORD = "config-STONE_BRICK_120_DRILL_DIRECT_INSERT";
const UNITS = 1;
const LEFT_OUT: LeftOut = {};

describe("a pasted blueprint of the stone brick 120 sample", () => {
    tierSuite({ build: BUILD, record: RECORD, units: UNITS, left_out: LEFT_OUT, paired: { moved: false } });
});
