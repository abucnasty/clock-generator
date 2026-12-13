import { describe } from "vitest";
import { mappedSuite } from "../../../tests/paste-suites";

const BUILD = "production-science-120";

describe("a pasted blueprint of the production science 120 sample", () => {
    mappedSuite(BUILD, false);
});
