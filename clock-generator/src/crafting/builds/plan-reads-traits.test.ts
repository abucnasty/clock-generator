import fs from "fs";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import { Config } from "../../config/schema";
import { SAMPLE_CONFIG_FILES } from "../../../tests/entities/traits/sample-configs.fixture";
import { traitsOf } from "../../entities/traits/traits-of";

describe("the planner's reads of the traits", () => {
    it("build a config's traits once and keep them with the config object", async () => {
        const config = await parseConfig(fs.readFileSync(SAMPLE_CONFIG_FILES[0], "utf8")) as Config;
        expect(traitsOf(config)).toBe(traitsOf(config));
        expect(traitsOf({ ...config })).not.toBe(traitsOf(config));
        expect(traitsOf({ ...config })).toStrictEqual(traitsOf(config));
    });
});
