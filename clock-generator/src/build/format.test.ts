import { describe, expect, it } from "vitest";
import { BUILD_FORMAT, buildFormatOf, type BuildFormat } from "./format";

const problemOf = (format: BuildFormat) => format.kind === "refused" ? format.problem : format.kind;
const read = (format: unknown, known?: string) => problemOf(buildFormatOf({ format, entities: [] }, known));

describe("buildFormatOf", () => {
    it("opens each format up to its own", () => {
        expect(BUILD_FORMAT).toBe("3.0");
        expect(read("3.0")).toBe("open");
        expect(["3.0", "3.9", "3.10"].map(format => read(format, "3.10"))).toEqual(["open", "open", "open"]);
    });

    it("compares two whole numbers, not text and not a fraction", () => {
        expect(read("3.10", "3.9")).toBe("newer");
        expect(read("3.9", "3.10")).toBe("open");
        expect(read("10.0", "3.9")).toBe("newer");
    });

    it("refuses a newer build and names both formats", () => {
        for (const format of ["3.1", "4.0", "3.99999999999999999999"]) {
            expect(buildFormatOf({ format })).toEqual({ kind: "refused", problem: "newer",
                reason: `This build has format ${format}, and this version of the clock generator opens formats up to 3.0: update the clock generator to open it.` });
        }
    });

    it.each(["3", "03.0", "3.00", "3.01", "3.0.1", "2.0", "", "3.", ".0", "-3.0", "3.0 ", "3.0\n", "3,0", "v3.0", "3.0-beta"])("refuses the text %j as a wrong value", format => {
        expect(buildFormatOf({ format })).toEqual({ kind: "refused", problem: "wrong", reason: "The field format of this build has a wrong value." });
    });

    it("tells a draft by the number 3", () => {
        expect(buildFormatOf({ format: 3, blueprint: {} })).toEqual({ kind: "refused", problem: "draft",
            reason: "This build is a draft from a preview of the Layout view, and this version does not open drafts. Paste its blueprint again, or place its entities again." });
    });

    it("refuses each number above 3 as newer, and leaves the number 2 to the configuration", () => {
        expect([3.1, 3.5, 4, 40].map(format => read(format))).toEqual(["newer", "newer", "newer", "newer"]);
        expect(read(2)).toBe("configuration");
    });

    it("refuses anything else as old", () => {
        for (const value of [{}, { format: 1 }, { format: 0 }, { format: -3 }, { format: 2.5 }, { format: null }, { format: true }, { format: ["3.0"] }, [], null, undefined, "3.0", 3]) {
            expect(problemOf(buildFormatOf(value)), JSON.stringify(value)).toBe("old");
        }
    });

    it("has a sentence of its own for each problem", () => {
        const reasons = ["3.1", "x", 3, 4, 1].map(format => buildFormatOf({ format })).map(format => format.kind === "refused" && format.reason);
        expect(new Set(reasons).size).toBe(5);
    });
});
