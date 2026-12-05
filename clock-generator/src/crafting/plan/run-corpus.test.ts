import { describe, expect, it } from "vitest";
import { decodeCorpus, encodeCorpus, sameCodecValue } from "./run-corpus";

const same = (a: string, b: string) => sameCodecValue(decodeCorpus(a), decodeCorpus(b));

describe("sameCodecValue", () => {
    it("compares an object's members by key in any order, nested too", () => {
        expect(same('{"a":1,"b":{"c":[1,{"d":2,"e":3}]}}', '{"b":{"c":[1,{"e":3,"d":2}]},"a":1}')).toBe(true);
        expect(same('{"a":1,"b":2}', '{"a":1}')).toBe(false);
        expect(same('{"a":[1,2]}', '{"a":[2,1]}')).toBe(false);
    });

    it("compares numbers by Object.is and revives the markers", () => {
        expect(same("[5]", "[5.0]")).toBe(true);
        expect(same("[0]", '[{"~":"-0"}]')).toBe(false);
        expect(same('[{"~":"NaN"},{"~":"+Inf"}]', '[{"~":"NaN"},{"~":"+Inf"}]')).toBe(true);
        expect(same("[0.1]", "[0.10000000000000002]")).toBe(false);
        expect(same("[true]", "[1]")).toBe(false);
    });

    it("tells a member holding undefined from an absent one, and keeps a Map's order", () => {
        expect(same('{"a":{"~":"u"}}', "{}")).toBe(false);
        expect(same('{"a":{"~":"u"}}', '{"a":{"~":"u"}}')).toBe(true);
        expect(sameCodecValue(new Map([[1, 2], [3, 4]]), new Map([[3, 4], [1, 2]]))).toBe(false);
        expect(sameCodecValue(new Map([[1, 2]]), new Set([1]))).toBe(false);
    });

    it("finds a value equal to its codec text decoded again", () => {
        const value = { b: [1, -0, NaN, undefined, "x"], a: { d: new Set([2, 1]), c: Infinity } };
        expect(sameCodecValue(decodeCorpus(encodeCorpus(value).text), value)).toBe(true);
    });
});
