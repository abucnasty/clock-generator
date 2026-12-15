import { describe, expect, it } from "vitest";
import { CONFIG_FORMAT, ConfigFormatError, configFormatMessage, configFormatProblem, withConfigFormat } from "./format";
import { ConfigSchema } from "./schema";

describe("configFormatProblem", () => {
    it("reads a configuration of this format", () => {
        expect(CONFIG_FORMAT).toBe(2);
        expect(configFormatProblem({ format: 2, machines: [] })).toBeNull();
    });

    it("calls a configuration without the key, or with one that is no whole number of at least 1, old", () => {
        for (const value of [{}, { format: 0 }, { format: -3 }, { format: 1.5 }, { format: "1" }, { format: null }, [], null, "text", 1]) {
            expect(configFormatProblem(value), JSON.stringify(value)).toBe("old");
        }
    });

    it("calls a higher number newer", () => {
        expect(configFormatProblem({ format: 3 })).toBe("newer");
        expect(configFormatProblem({ format: 40 })).toBe("newer");
    });

    it("refuses format 1 and names the cutoff", () => {
        expect(configFormatProblem({ format: 1 })).toBe("old");
        expect(configFormatMessage("old")).toContain("before 0.34.0");
    });
});

describe("withConfigFormat", () => {
    it("puts the key first, in place of one the configuration had", () => {
        const written = withConfigFormat({ setpoint: { item: { name: "iron-plate", quality: "normal" } }, format: 7, machines: [] });
        expect(Object.keys(written)).toEqual(["format", "setpoint", "machines"]);
        expect(written.format).toBe(2);
    });
});

describe("the key and the schema", () => {
    it("is not declared, so a parsed configuration carries none", () => {
        const parsed = ConfigSchema.parse({ format: 2, setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [] });
        expect("format" in parsed).toBe(false);
    });
});

describe("ConfigFormatError", () => {
    it("is one line, with the file when it is given", () => {
        const error = new ConfigFormatError("old", "build.json");
        expect(error.problem).toBe("old");
        expect(error.message).toBe(`build.json: ${configFormatMessage("old")}`);
        expect(error.message).not.toContain("\n");
        expect(new ConfigFormatError("newer").message).toBe(configFormatMessage("newer"));
    });
});
