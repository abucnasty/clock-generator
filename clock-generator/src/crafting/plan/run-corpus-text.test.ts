import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { encodeCorpus, writeCorpus } from "./run-corpus";

/** What the writer that names the path of every member gives */
function withPaths(value: unknown): { text: string; live: string[] } {
    const out: string[] = [];
    const live = writeCorpus(value, text => out.push(text));
    return { text: out.join(""), live };
}

const nested = (levels: number, inner: unknown): unknown => levels === 0 ? inner : [nested(levels - 1, inner)];

class Machine { constructor(readonly id: number) { } }

describe("the text of a request", () => {
    it("is what the writer with paths gives, for the config of every sample", async () => {
        for (const [name, path] of Object.entries(config_paths)) {
            const config = await loadConfigFromFile(path);
            expect(encodeCorpus(config), name).toEqual(withPaths(config));
            expect(encodeCorpus(config).live, name).toEqual([]);
        }
    });

    it.each([
        ["numbers", [0, -0, 0.1, 1e21, 1e-7, -5, Number.MAX_VALUE, Number.MIN_VALUE, NaN, Infinity, -Infinity]],
        ["texts", ["", "\"", "\\", "\n", "\u2028", "\ud800", "é"]],
        ["undefined, null and flags", { a: undefined, b: null, c: true, d: false }],
        ["a list with a hole", [1, new Array(2), 3]],
        ["a function", { run: () => 1 }],
        ["Maps and Sets", { map: new Map<unknown, unknown>([["a", { b: 1 }], [{ c: 2 }, [undefined]]]), set: new Set([1, "x", [2]]), empty: [new Map(), new Set()] }],
        ["members in their order, with names to quote", { b: 1, 2: 1, a: 1, "\"": 1, "": {} }],
        ["an object without a prototype", Object.assign(Object.create(null), { a: 1 })],
        ["an object with a marker beside another member", { "~": "u", a: 1 }],
        ["lists as deep as they may be", nested(64, 1)],
    ] as [string, unknown][])("is what the writer with paths gives, for %s", (_, value) => {
        expect(encodeCorpus(value)).toEqual(withPaths(value));
        expect(encodeCorpus(value).live).toEqual([]);
    });

    it.each([
        ["an instance of a class", { plain: [1], machines: [{ it: new Machine(1) }] }, ["$.machines[0].it"]],
        ["an object that looks like a marker", { a: { "~": "u" }, b: new Map([["k", { "~live": 1 }]]) }, ["$.a", "$.b<0>[1]"]],
        ["a big integer and a symbol", [1n, Symbol("x")], ["$[0]", "$[1]"]],
        ["a list too deep", nested(65, 1), [`$${"[0]".repeat(64)}`]],
    ] as [string, unknown, string[]][])("comes with the path of %s", (_, value, live) => {
        expect(encodeCorpus(value)).toEqual(withPaths(value));
        expect(encodeCorpus(value).live).toEqual(live);
    });
});
