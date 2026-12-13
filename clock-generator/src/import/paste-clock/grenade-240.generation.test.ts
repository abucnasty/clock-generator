import { describe } from "vitest";
import { mappedSuite } from "../../../tests/paste-suites";

const BUILD = "grenade-240";

describe("a pasted blueprint of the grenade 240 sample", () => {
    mappedSuite(BUILD, true);
});
