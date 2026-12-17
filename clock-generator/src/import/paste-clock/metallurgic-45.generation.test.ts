import { describe } from "vitest";
import { mappedSuite } from "../../../tests/paste-suites";

const BUILD = "metallurgic-45";

describe("a pasted blueprint of the metallurgic science 45 sample", () => {
    mappedSuite(BUILD, false);
});
