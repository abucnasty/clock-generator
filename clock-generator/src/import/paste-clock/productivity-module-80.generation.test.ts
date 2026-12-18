import { describe } from "vitest";
import type { LeftOut } from "../../../tests/import/paste-clock/paste-clock-helpers";
import { tierSuite } from "../../../tests/paste-suites";

const BUILD = "productivity-module-80";
const RECORD = "config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN";
const UNITS = 1;
const LEFT_OUT: LeftOut = {"inserter": [1], "chest": [1]};

describe("a pasted blueprint of the productivity module 80 sample", () => {
    tierSuite({ build: BUILD, record: RECORD, units: UNITS, left_out: LEFT_OUT, paired: { moved: false } });
});
