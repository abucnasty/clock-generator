import { describe } from "vitest";
import type { LeftOut } from "../../../tests/import/paste-clock/paste-clock-helpers";
import { tierSuite } from "../../../tests/paste-suites";

const BUILD = "logistic-240";
const RECORD = "config-LOGISTIC_SCIENCE_240";
const UNITS = 22;
const LEFT_OUT: LeftOut = {};

describe("a pasted blueprint of the logistic science 240 sample", () => {
    tierSuite({ build: BUILD, record: RECORD, units: UNITS, left_out: LEFT_OUT });
});
