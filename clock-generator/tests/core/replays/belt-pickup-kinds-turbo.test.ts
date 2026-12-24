import { describe, test } from "vitest";
import { expectMatches, is, testBelt, tracesOnBelt } from "./belt-pickup-kinds-of-belt";

testBelt("turbo-transport-belt");

/** The hand that all the research gives a kind */
const RESEARCH_HAND: Record<string, number> = { "inserter": 4, "long-handed-inserter": 4, "fast-inserter": 4, "bulk-inserter": 12, "stack-inserter": 16 };
const TURBO_4 = { belt: "turbo-transport-belt", stack: 4 } as const;

describe("regressions, each tied to the held counts and departure samples of its traces", () => {
    test("bulk hand 12, belt stack 4: 4, 4, 4", () => {
        expectMatches(tracesOnBelt("matrix", "turbo-transport-belt").filter(t => is({ kind: "bulk-inserter", hand: 12, ...TURBO_4 })(t) && ["legendary", "normal"].includes(t.key.quality)));
    });
    test("normal-quality gaps inside a hand", () => {
        // moving turbo belt, stacks of 4: the normal bulk inserter grabs at 0, 1, 7 of a hand, the normal stack inserter at 0, 1, 7, 8
        expectMatches(tracesOnBelt("matrix", "turbo-transport-belt").filter(t => is({ quality: "normal", supply: "moving", ...TURBO_4 })(t) && ((t.key.kind === "bulk-inserter" && t.key.hand === 12) || (t.key.kind === "stack-inserter" && t.key.hand === 16))));
    });
    test("last grab to next first grab below legendary", () => {
        expectMatches(tracesOnBelt("matrix", "turbo-transport-belt").filter(t => is(TURBO_4)(t) && t.key.quality !== "legendary" && t.key.hand === RESEARCH_HAND[t.key.kind]));
    });
});
