import { describe, expect, it } from "vitest";
import { itemRef } from "../../data/item-ref";
import { finalHistoryRead, transitionsRead, wire_final_history, wire_transitions } from "./core-run-wire";

const PLATE = itemRef("iron-plate");

const transitions = () => ({
    total_duration_ticks: 120,
    reasons: [{ template: "{} has {} of {}", args: ["inserter:1", 2, PLATE] }, { template: "no slot", args: [] }],
    entities: (["inserter", "machine", "drill"] as const).map((entity_type, index) => ({
        entity_id: `${entity_type}:${index + 1}`, entity_type, initial_status: "IDLE", initial_factorio_state: "working",
        tick: [0, 5], from: [0, 1], to: [1, 0], reason: [0, 1], state_tick: [3], state: [2],
    })),
});

const finalHistory = () => [
    ["inserter:1", [[PLATE, 1, 9, 12], [PLATE, 1, 9, 12, -4], [PLATE, 1, 9, 12, null]]],
    ["machine:1", []],
];

type Path = readonly (string | number)[];

const NOTHING = Symbol("the member is taken out");

/** The value with the member at a path replaced or, for `NOTHING`, taken out */
function broken(whole: unknown, path: Path, by: unknown): unknown {
    if (path.length === 0) return by;
    const [key, ...rest] = path;
    const value = whole as Record<string | number, unknown>;
    if (rest.length === 0 && by === NOTHING) {
        if (Array.isArray(value)) return value.filter((_, index) => index !== key);
        const { [key]: _, ...others } = value;
        return others;
    }
    const copy = (Array.isArray(value) ? [...value] : { ...value }) as Record<string | number, unknown>;
    copy[key] = broken(value[key], rest, by);
    return copy;
}

/** The path of every part of a value, its own included */
function pathsOf(value: unknown, at: Path = []): Path[] {
    if (value === null || typeof value !== "object") return [at];
    return [at, ...Object.entries(value).flatMap(([key, part]) => pathsOf(part, [...at, Array.isArray(value) ? Number(key) : key]))];
}

const outcomeOf = (read: () => unknown) => {
    try {
        return { value: read() };
    } catch (error) {
        return { refused: (error as Error).constructor, message: (error as Error).message };
    }
};

const REPLACEMENTS: [string, unknown][] = [
    ["a missing member", NOTHING], ["null", null], ["undefined", undefined], ["a text", "nothing of the kind"], ["an empty text", ""], ["a number", 7],
    ["a number that is not whole", 0.5], ["-0", -0], ["NaN", NaN], ["infinity", Infinity], ["minus infinity", -Infinity], ["a flag", true], ["a big integer", 1n],
    ["an empty list", []], ["a list of texts", ["x"]], ["a list of numbers", [1, 2, 3]], ["a list that ends in null", [1, null]], ["a list that ends in a text", [1, "2"]],
    ["a list with a hole", new Array(1)], ["an empty object", {}], ["a Map", new Map()], ["an item", PLATE],
    ["an item of an unknown quality", { name: "iron-plate", quality: "mythical" }], ["an item without a quality", { name: "iron-plate" }],
    ["an item without a name", { name: "", quality: "normal" }],
];

describe.each([
    ["the state changes", transitions, transitionsRead, wire_transitions],
    ["the final history", finalHistory, finalHistoryRead, wire_final_history],
] as [string, () => unknown, (value: unknown) => unknown, { parse(value: unknown): unknown }][])("%s of an answer, checked by hand", (_, whole, read, schema) => {
    it("are given back as they are, with the values the schema gives", () => {
        const value = whole();
        expect(read(value)).toBe(value);
        expect(read(value)).toEqual(schema.parse(value));
    });

    it.each(REPLACEMENTS)("are refused as the schema refuses them, with %s in the place of each part", (_, by) => {
        const paths = pathsOf(whole());
        let refused = 0;
        for (const path of paths) {
            const value = broken(whole(), path, by);
            const expected = outcomeOf(() => schema.parse(value));
            expect(outcomeOf(() => read(value)), path.join(".")).toEqual(expected);
            if ("refused" in expected) refused++;
        }
        expect(refused).toBeGreaterThan(0);
    });

    it("are refused as the schema refuses them, with one part more in each list and each object", () => {
        for (const path of pathsOf(whole())) {
            const part = path.reduce<unknown>((value, key) => (value as Record<string | number, unknown>)[key], whole());
            if (part === null || typeof part !== "object") continue;
            const mores = Array.isArray(part) ? [null, 1, "x", PLATE, part[0]].map(more => [...part, more]) : [{ ...part, more: 1 }];
            for (const more of mores) {
                const value = broken(whole(), path, more);
                // the schema leaves a member it does not know out of an object, and a hand check leaves it where it is, unread
                expect(outcomeOf(() => schema.parse(read(value))), path.join(".")).toEqual(outcomeOf(() => schema.parse(value)));
                expect(outcomeOf(() => read(value)).message, path.join(".")).toBe(outcomeOf(() => schema.parse(value)).message);
            }
        }
    });
});

describe("the refusals of the histories", () => {
    it.each([
        ["an unknown kind of entity", ["entities", 0, "entity_type"], "belt"],
        ["a column that ends in a text", ["entities", 1, "tick"], [0, "5"]],
        ["a column that is not there", ["entities", 2, "state"], NOTHING],
        ["no duration", ["total_duration_ticks"], NOTHING],
        ["an argument that is a flag", ["reasons", 0, "args", 1], true],
    ] as [string, Path, unknown][])("state changes with %s", (_, path, by) => {
        expect(() => transitionsRead(broken(transitions(), path, by))).toThrow(expect.objectContaining({ name: "ZodError" }));
    });

    it.each([
        ["a row of three", [0, 1, 0], [PLATE, 1, 9]],
        ["a row of six", [0, 1, 0], [PLATE, 1, 9, 12, null, null]],
        ["an amount that is not finite", [0, 1, 0, 3], NaN],
        ["an item that is a text", [0, 1, 0, 0], "iron-plate"],
        ["an entity without its rows", [1], ["machine:1"]],
    ] as [string, Path, unknown][])("a final history with %s", (_, path, by) => {
        expect(() => finalHistoryRead(broken(finalHistory(), path, by))).toThrow(expect.objectContaining({ name: "ZodError" }));
    });

    // the codec gives a duration or a column that is not finite back as such a number, and nothing refused one before
    it("state changes keep a number that is not finite", () => {
        const value = broken(transitions(), ["entities", 0, "tick", 0], NaN);
        expect(transitionsRead(value)).toBe(value);
    });
});
