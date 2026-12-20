import { expect, it } from "vitest";
import { reasonOf, reasonOfError } from "../maker-log";
import type { LocalChoiceJudge, LocalChoiceStart } from "../search/ordinary/coordinated-sources";
import * as construction from "./coordinated-sources-groups";
import { partGroups, quiet, sourceControlsOf } from "./coordinated-sources-groups";
import * as parts_api from "./coordinated-sources-parts";
import type { CoordinatedSourcesPart } from "./coordinated-sources-parts";
import * as coordinatedSources from "../search/ordinary/coordinated-sources";

const at = (start: number) => [{ start, end: start + 1 }];

it("assembles just the fixed choices, without inheriting either parent's judgement", () => {
    const arms = [
        { id: "in", source: "belt", sink: "press" },
        { id: "idle", source: "belt", sink: "press" },
        { id: "out", source: "press", sink: "chest" },
    ];
    const base: CoordinatedSourcesPart = {
        name: "base", window_cycle_ticks: 20, windows: { in: at(0), idle: at(1), out: at(7), drill: at(6) },
        strategy: { id: "takt_batches", tuning_method: "calculated" }, verdict: "stable", counted: true,
    };
    const other: CoordinatedSourcesPart = {
        name: "other", window_cycle_ticks: 10, windows: { in: at(2), out: at(4), drill: at(1) },
        strategy: { id: "takt_batches", tuning_method: "observed" }, always_on: { idle: { kind: "override" } },
        verdict: "stable", counted: true, wake_ups_per_minute: 100,
    };
    const groups = partGroups(arms, [base, other], 20);
    expect(construction).toHaveProperty("sourceAssembly", expect.any(Function));
    const assemble = construction.sourceAssembly(arms, base, 20);
    const choice = new Map([["belt", 1], ["press", 0]]);
    const proposal = assemble(groups, choice);
    expect(proposal).toStrictEqual({
        window_cycle_ticks: 20,
        windows: { drill: at(6), out: at(7), in: [...at(2), ...at(12)] },
        left_open: new Map([["idle", { kind: "override" }]]),
    });
    expect(Object.keys(proposal.windows)).toEqual(["drill", "out", "in"]);
    expect(sourceControlsOf(groups, choice, { idle: { kind: "loop" } }, quiet, "test")).toEqual([
        { source: "press", entities: { out: { kind: "strategy", ...base.strategy } } },
        { source: "belt", entities: {
            in: { kind: "strategy", ...other.strategy }, idle: { kind: "always_on", reason: { kind: "override" } },
        } },
    ]);
    const again = assemble(groups, choice);
    expect(again).toStrictEqual(proposal);
    expect(again.windows).not.toBe(proposal.windows);
    expect(again.left_open).not.toBe(proposal.left_open);
    choice.set("belt", 0);
    expect(assemble(groups, choice).left_open.size).toBe(0);
    expect(proposal.left_open.size).toBe(1);
});

it("charges each long run once, defers untried losses, skips failed and lower choices and retries from the original start", () => {
    const arms = [{ id: "arm", source: "belt", sink: "press" }];
    const parts = [0, 1, 2, 3, 4].map(index => ({
        name: String(index), window_cycle_ticks: 20, windows: { arm: at(index) },
    }));
    const groups = partGroups(arms, parts, 20);
    expect(construction).toHaveProperty("sourceAssembly", expect.any(Function));
    const assemble = construction.sourceAssembly(arms, parts[0], 20);
    const start = { part: parts[0], choice: new Map([["belt", 0]]) };
    const trace: string[] = [];
    const observations = parts_api.sourceObservations(20, windows => {
        const index = windows.arm[0].start;
        trace.push("charge " + index);
        return { wake: [30, 10, null, 20, 20.0001][index] };
    });
    const judge = (mode: string): LocalChoiceJudge => ({
        wakeUpsOf(choice) {
            const { windows, left_open } = assemble(groups, choice);
            trace.push(mode + " read " + choice.get("belt"));
            return observations.trialOf(windows, left_open).wake;
        },
        takes(choice, current) {
            const index = choice.get("belt");
            const verdict = index === 1 ? "untried" : mode === "copies" && index === 3 ? "passed" : "taken";
            trace.push(mode + " " + index + (current ? " current " : " ") + verdict);
            return verdict;
        },
        refusal(choice) {
            trace.push(mode + " finish " + choice.get("belt"));
            return null;
        },
    });
    const result = coordinatedSources.localChoiceWithCopies(groups, [start], { one_copy: judge("one"), with_copies: judge("copies") },
        choice => { trace.push("reject end " + choice.get("belt")); return false; }, quiet);
    expect(trace).toEqual([
        "one read 0", "charge 0", "one read 1", "charge 1", "one read 2", "charge 2",
        "one read 3", "charge 3", "one read 4", "charge 4",
        "one 1 untried", "one 3 taken",
        "one read 0", "one read 1", "one read 2", "one read 3", "one read 4",
        "one 1 untried", "one 3 current taken", "one finish 3", "one read 3", "reject end 3",
        "copies read 0", "copies read 1", "copies read 2", "copies read 3", "copies read 4",
        "copies 1 untried", "copies 3 passed", "copies 4 taken",
        "copies read 0", "copies read 1", "copies read 2", "copies read 3", "copies read 4",
        "copies 1 untried", "copies 4 current taken", "copies finish 4", "copies read 4",
    ]);
    expect(result.choice.get("belt")).toBe(4);
    expect(start.choice.get("belt")).toBe(0);
    expect(observations.size).toBe(5);
});

it("shares observations across reordered aliases and empty windows only within one plan", () => {
    expect(parts_api).toHaveProperty("sourceObservations", expect.any(Function));
    const charges: string[][] = [];
    const open = new Map();
    const plan = () => parts_api.sourceObservations(20, windows => {
        charges.push(Object.keys(windows));
        return { order: Object.keys(windows) };
    });
    const cache = plan();
    const first = cache.trialOf({ out: at(2), input: at(1), idle: [] }, open);
    expect(cache.trialOf({ input: at(1), out: at(2) }, open)).toBe(first);
    expect(cache.trialOf({ idle: [], input: at(1), out: at(2) }, open)).toBe(first);
    expect(first.order).toEqual(["out", "input", "idle"]);
    expect(cache.trialOf({ out: at(2), input: at(3) }, open)).not.toBe(first);
    expect(cache.size).toBe(2);
    expect(plan().trialOf({ out: at(2), input: at(1) }, open)).not.toBe(first);
    expect(charges).toEqual([["out", "input", "idle"], ["out", "input"], ["out", "input"]]);
});

const chain = [
    { id: "input", source: "belt", sink: "press" },
    { id: "out", source: "press", sink: "chest" },
];
const clocks = [0, 1, 2].map(index => ({
    name: String(index), alternative_id: String(index), window_cycle_ticks: 20,
    windows: { out: at(index), input: at(index) }, verdict: "stable" as const, wake_ups_per_minute: 40,
}));

it("uses the ordinary exports directly and feeds each accepted move into the next source before asking again", async () => {
    // Resolve only inside this test so the existing entry can still be characterized before extraction.
    const path = "../search/ordinary/coordinated-sources.ts";
    const ordinary: typeof import("../search/ordinary/coordinated-sources") = await import(/* @vite-ignore */ path);
    expect(ordinary.localChoiceStarts).toBe(coordinatedSources.localChoiceStarts);
    expect(ordinary.localChoiceFromStarts).toBe(coordinatedSources.localChoiceFromStarts);
    expect(ordinary.localChoiceWithCopies).toBe(coordinatedSources.localChoiceWithCopies);
    expect(ordinary.onWindowCycles).toBe(coordinatedSources.onWindowCycles);
    expect(ordinary.SEARCH_FROM_EVERY_START_VARIABLE).toBe(coordinatedSources.SEARCH_FROM_EVERY_START_VARIABLE);
    const alias = { ...clocks[1], alternative_id: "alias" };
    const groups = partGroups(chain, [...clocks, alias], 20);
    expect(groups.map(group => group.source)).toEqual(["press", "belt"]);
    expect(groups[0].choices[1].parts).toEqual([clocks[1], alias]);
    const starts = ordinary.localChoiceStarts(chain, groups, clocks[0], [clocks[1], alias, clocks[2]], 20);
    expect(starts.map(start => start.part.alternative_id)).toEqual(["0", "1", "2"]);
    const assemble = construction.sourceAssembly(chain, clocks[0], 20);
    const trace: string[] = [];
    const costs: Record<string, number> = { "00": 40, "10": 30, "20": 50, "11": 20, "12": 35, "01": 45, "21": 10, "22": 25 };
    const observations = parts_api.sourceObservations(20, windows => {
        const key = String(windows.out[0].start) + windows.input[0].start;
        trace.push("charge " + key);
        if (!(key in costs)) throw new Error("unexpected observation " + key);
        return costs[key];
    });
    const judge: LocalChoiceJudge = {
        wakeUpsOf(choice) {
            const { windows, left_open } = assemble(groups, choice);
            trace.push("read " + [...choice.values()].join(""));
            return observations.trialOf(windows, left_open);
        },
        takes(choice, current) {
            trace.push((current ? "keep " : "move ") + [...choice.values()].join(""));
            return "taken";
        },
        refusal(choice) {
            trace.push("finish " + [...choice.values()].join(""));
            return null;
        },
    };
    const result = ordinary.localChoiceFromStarts(groups, [starts[0]], judge, quiet);
    expect(trace).toEqual([
        "read 00", "charge 00", "read 10", "charge 10", "read 20", "charge 20", "move 10",
        "read 10", "read 11", "charge 11", "read 12", "charge 12", "move 11",
        "read 01", "charge 01", "read 11", "read 21", "charge 21", "move 21",
        "read 20", "read 21", "read 22", "charge 22", "keep 21",
        "read 01", "read 11", "read 21", "keep 21",
        "read 20", "read 21", "read 22", "keep 21", "finish 21", "read 21",
    ]);
    expect(observations.size).toBe(8);
    expect([...result.choice]).toEqual([["press", 2], ["belt", 1]]);
    expect([...starts[0].choice.values()]).toEqual([0, 0]);
});

it("abandons a nonmoving secondary start before refusal or final cost even if it looks cheaper", () => {
    const groups = partGroups(chain, clocks.slice(0, 2), 20);
    const starts = coordinatedSources.localChoiceStarts(chain, groups, clocks[0], [clocks[1]], 20);
    const trace: string[] = [];
    const key = (choice: ReadonlyMap<string, number>) => [...choice.values()].join("");
    const result = coordinatedSources.localChoiceFromStarts(groups, starts, {
        wakeUpsOf(choice) {
            const id = key(choice);
            trace.push("read " + id);
            return id === "11" ? 10 : id === "00" ? 20 : 30;
        },
        takes(choice, current) {
            trace.push((current ? "keep " : "move ") + key(choice));
            return "taken";
        },
        refusal(choice) {
            trace.push("finish " + key(choice));
            return null;
        },
    }, quiet);
    expect(trace).toEqual([
        "read 00", "read 10", "keep 00", "read 00", "read 01", "keep 00", "finish 00", "read 00",
        "read 01", "read 11", "keep 11", "read 10", "read 11", "keep 11",
    ]);
    expect(result.start).toBe(starts[0]);
    expect(key(result.choice)).toBe("00");
});

const single = partGroups(chain.slice(0, 1), clocks, 20);
const start: LocalChoiceStart = { part: clocks[0], choice: new Map([["belt", 0]]) };

it("keeps the first ranked untried choice only after exhausting all candidates without a take", () => {
    const trace: string[] = [];
    const result = coordinatedSources.localChoiceFromStarts(single, [start], {
        wakeUpsOf: choice => [30, 20, 10][choice.get("belt")!],
        takes(choice, current) {
            const index = choice.get("belt")!;
            const verdict = !current ? "untried" : index === 0 ? "passed" : "taken";
            trace.push(index + " " + verdict);
            return verdict;
        },
        refusal: () => null,
    }, quiet);
    expect(trace).toEqual(["2 untried", "1 untried", "0 passed", "2 taken"]);
    expect(result.choice.get("belt")).toBe(2);
});

it("ends a changing search after eight passes without probing a ninth", () => {
    const trace: string[] = [];
    const result = coordinatedSources.localChoiceFromStarts(single, [start], {
        wakeUpsOf(choice) {
            trace.push("read " + choice.get("belt"));
            return 10;
        },
        takes(choice, current) {
            trace.push((current ? "pass " : "take ") + choice.get("belt"));
            return current ? "passed" : "taken";
        },
        refusal(choice) {
            trace.push("finish " + choice.get("belt"));
            return null;
        },
    }, quiet);
    const pair = [
        "read 0", "read 1", "read 2", "pass 0", "take 1",
        "read 0", "read 1", "read 2", "pass 1", "take 0",
    ];
    expect(trace).toEqual([...pair, ...pair, ...pair, ...pair, "finish 0", "read 0"]);
    expect(result.choice.get("belt")).toBe(0);
    expect(start.choice.get("belt")).toBe(0);
});

it("keeps the primary refusal when a moving second start also fails", () => {
    const groups = partGroups(chain, clocks.slice(0, 2), 20);
    const starts = coordinatedSources.localChoiceStarts(chain, groups, clocks[0], [clocks[1]], 20);
    const key = (choice: ReadonlyMap<string, number>) => [...choice.values()].join("");
    const refusals: string[] = [];
    const primary = reasonOf("keeps_recommended_clock");
    let failure: unknown;
    try {
        coordinatedSources.localChoiceFromStarts(groups, starts, {
            wakeUpsOf(choice) {
                const id = key(choice);
                return id === "10" || id === "01" ? 10 : 30;
            },
            takes() { return "taken"; },
            refusal(choice) {
                const id = key(choice);
                refusals.push(id);
                return "failed " + id;
            },
            refusalReason(choice) { return key(choice) === "10" ? primary : reasonOf("other"); },
        }, quiet);
    } catch (error) {
        failure = error;
    }
    expect(refusals).toEqual(["10", "01"]);
    expect(failure).toBeInstanceOf(construction.CoordinatedSourcesNotApplicable);
    expect(failure).toMatchObject({ message: "failed 10" });
    expect(reasonOfError(failure)).toEqual(primary);
});
