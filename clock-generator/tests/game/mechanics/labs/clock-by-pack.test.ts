import {describe, expect, test} from "vitest";
import {ALL_KINDS, FULL_RUN, HUNDRED_TWENTY, NOTHING_FROM, PHASES} from "./cases";
import {type Column, loadRecording} from "./recording";

/**
 * The recording of clock-by-pack.game.test.ts, read offline: a clock with a position for each kind of pack at one biolab. The expected numbers
 * are written here, not read from the recording. See "A clock for all 12 kinds" in README.md.
 */
const recording = loadRecording(FULL_RUN.name);
const log = (lab: string): Record<string, Column> => recording.full![lab], info = (lab: string) => recording.info.full![lab];
const AGRICULTURAL = "agricultural-science-pack", LAST = "promethium-science-pack";
const CLOCKED = FULL_RUN.full!.filter(lab => lab.clock);
const FROM_EMPTY = ["s60-4", "s60-5", "s60-6", "s60-7", "s60-8", "s120", "s120-bonus", "queued60", "queued120", "loop60", "loop120"];
const status = (name: string): number => Number(Object.entries(recording.info.status).find(([, text]) => text === name)![0]);

/** The kinds in each row of the lab's signal. Every pack must have count 1 and normal quality; the level that a loop reads is left out */
function sensed(lab: string): string[][] {
    const seen = new Map<string | number, string[]>();
    return log(lab).sensor.map(text => {
        if (!seen.has(text)) seen.set(text, text === "-" ? [] : String(text).split("+").filter(part => !part.startsWith("virtual/signal-L/")).map(part => {
            const [, name] = /^item\/(.+)\/normal:1$/.exec(part)!;
            return name;
        }));
        return seen.get(text)!;
    });
}

/** Rows without packs after `from` up to `to`: how many, and the longest run of them */
function without(lab: string, from: number, to: number): [number, number] {
    const missing = status("missing_science_packs");
    let all = 0, run = 0, longest = 0;
    for (const value of log(lab).status.slice(from + 1, to + 1)) {
        run = value === missing ? run + 1 : 0;
        all += value === missing ? 1 : 0;
        longest = Math.max(longest, run);
    }
    return [all, longest];
}

const handsBetween = (lab: string, kind: string, from: number, to: number): number => {
    const hands = info(lab).hands[kind];
    return Array.isArray(hands) ? hands.filter(({t}) => t > from && t <= to).length : 0;
};

test("the probe ran to its end, and a player could build the clock", () => {
    expect(recording.problem).toBeUndefined();
    expect(recording.ticks).toBe(FULL_RUN.ticks);
    expect(Object.keys(recording.full!).sort()).toEqual(FULL_RUN.full!.map(lab => lab.name).sort());
    for (const {name, until = FULL_RUN.ticks} of FULL_RUN.full!) {
        expect(log(name).t.length, name).toBe(until + 1);
        for (const state of [info(name).at_start, info(name).at_end]) {
            expect(state.base_speed * (1 + state.speed_bonus), name).toBeCloseTo(444.5, 6);
            expect(state.beacons, name).toBe(16);
            expect(state.arms.map(({hand, fed, drop}) => [hand, fed, drop]), name).toEqual(ALL_KINDS.map(() => [16, true, true]));
        }
    }
    for (const {name} of CLOCKED) expect(info(name).too_long, name).toBe(0);
});

test("the positions stay in their cycle, and no number on a wire passes 466,133", () => {
    for (const {name} of CLOCKED) {
        // Lua writes an empty list as {}
        expect(info(name).wrong, name).toEqual({});
        expect(info(name).largest, name).toBeLessThanOrEqual(460_799 + 6 * 889);
    }
});

describe("the lab as a sensor", () => {
    const row = (lab: string, t: number): string[] => sensed(lab)[t];

    test("it gives the packs of the research in the first row that shows the research, and nothing without one", () => {
        const research = recording.forces.shift.research, kinds = sensed("shift-kinds");
        for (const [t] of PHASES) {
            expect(research[t + 1], `${t}`).not.toBe(research[t]);
            expect(kinds[t + 1], `${t}`).not.toEqual(kinds[t]);
            expect(kinds[t + 2], `${t}`).toEqual(kinds[t + 1]);
        }
        expect(row("shift-kinds", 50)).toEqual([]);
        expect(row("shift-kinds", 3218).length).toBe(12);
        expect(row("shift-kinds", NOTHING_FROM).length).toBe(4);
        expect(row("shift-kinds", NOTHING_FROM + 1)).toEqual([]);
    });

    test("it is empty for 3 rows after an end that a decider passes, one more than the force is without a research, and never after a queued one", () => {
        for (const [lab, rows] of [["loop60", 3], ["loop120", 3], ["queued60", 0], ["queued120", 0]] as const) {
            const kinds = sensed(lab), {research, level} = recording.forces[lab];
            for (const end of FULL_RUN.ends!) {
                expect(level[end], `${lab}, ${end}`).not.toBe(level[end + 3]);
                const after = kinds.slice(end + 1, end + 6).map(names => names.length === 0);
                expect(after, `${lab}, ${end}`).toEqual([0, 1, 2, 3, 4].map(k => k < rows));
                expect(research.slice(end + 1, end + 6).filter(name => name === "none").length, `${lab}, ${end}`).toBe(rows && 2);
            }
        }
    });
});

/** The five combinators worked out from the lab's signal: what each kind gets in each row */
function calculated(lab: string): Record<string, number[]> {
    const {cycle, window} = FULL_RUN.positions!, kinds = sensed(lab);
    return Object.fromEntries(ALL_KINDS.map(kind => {
        const step = kind === AGRICULTURAL ? 3 * 889 : 889, signal: number[] = [];
        let steps = 0, position = 0, depth = 0, on = 0;
        for (const seen of kinds) {
            signal.push(on);
            on = position + depth < 0 ? 1 : 0;
            depth = -window * steps;
            position = (position + steps) % cycle;
            steps = seen.includes(kind) ? step * (seen.includes(LAST) ? 1 : 2) : 0;
        }
        return [kind, signal];
    }));
}

describe("the windows", () => {
    test.each(["shift-kinds", "loop60", "s120"])("%s: each kind gets the signal that the circuit gives on paper, in every row", lab => {
        const expected = calculated(lab);
        for (const kind of ALL_KINDS) {
            const signal = log(lab)[`signal:${kind}`], first = signal.findIndex((value, t) => value !== expected[kind][t]);
            expect(first, kind).toBe(-1);
        }
    });

    test("an inserter is off one row after its signal", () => {
        for (const kind of ALL_KINDS) {
            const signal = log("shift-kinds")[`signal:${kind}`], disabled = log("shift-kinds")[`disabled:${kind}`];
            expect(disabled.findIndex((value, t) => t > 4 && (value === 0) !== (signal[t - 1] === 1)), kind).toBe(-1);
        }
    });

    test.each(["s60-8", "s120"])("%s: a window is 20 ticks long, the first one of a kind 19", lab => {
        for (const kind of ALL_KINDS) {
            const text = log(lab)[`signal:${kind}`].join("").replace(/^0+|0+$/g, "");
            const lengths = text.split(/0+/).filter(Boolean).map(ones => ones.length);
            if (lengths.length === 0) continue;
            expect(lengths[0], kind).toBe(19);
            expect(new Set(lengths.slice(1, -1)), kind).toEqual(new Set([20]));
        }
    });

    // the change, the kinds that the next research does not use, the first row of their window, and the packs then in the hand
    test.each([
        [6859, ["military", "metallurgic", "agricultural", "cryogenic", "promethium"], 6849, 0],
        [14668, ["cryogenic", "promethium"], 14670, 8],
        [25655, ["utility", "space"], 25651, 0],
    ])("a change in tick %i: the signal of a kind that is no longer used ends 4 rows later, and its inserter 5", (change, kinds, opens, held) => {
        for (const kind of kinds) {
            const name = `${kind}-science-pack`, signal = log("shift-kinds")[`signal:${name}`], disabled = log("shift-kinds")[`disabled:${name}`];
            expect([signal[opens - 1], signal[opens]], kind).toEqual([0, 1]);
            expect([signal[change + 3], signal[change + 4]], kind).toEqual([1, 0]);
            expect([disabled[change + 4], disabled[change + 5]], kind).toEqual([0, 1]);
            expect(log("shift-kinds")[`hand:${name}`][change + 5], kind).toBe(held);
        }
    });
});

describe("the packs", () => {
    test.each(FROM_EMPTY)("%s: from empty the lab waits 12 ticks for its first hands and never again", lab => {
        const last = FULL_RUN.full!.find(({name}) => name === lab)!.until!;
        expect(without(lab, 0, last)).toEqual([12, 12]);
    });

    test.each([
        ["shift-kinds", [12, 12, 5, 0, 4, 0, 0, 5, 0, 0], [52, 92, 98, 92, 114, 92, 76, 67, 90, 40]],
        ["shift-shared", [12, 0, 0, 0, 0, 1778, 144, 64, 1945, 60], [60, 84, 98, 96, 112, 48, 81, 64, 39, 45]],
        ["shift-always", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [44, 76, 102, 92, 119, 87, 80, 65, 92, 41]],
        ["shift-held", [798, 1821, 949, 1934, 199, 1768, 147, 0, 1989, 39], [36, 42, 74, 47, 110, 46, 76, 67, 43, 40]],
    ])("%s: ticks without packs, and hands, in each of the ten researches", (lab, ticks, hands) => {
        const spans = PHASES.map(([from], index) => [from, PHASES[index + 1]?.[0] ?? NOTHING_FROM] as const);
        expect(spans.map(([from, to]) => without(lab, from, to)[0])).toEqual(ticks);
        expect(spans.map(([from, to]) => ALL_KINDS.reduce((sum, kind) => sum + handsBetween(lab, kind, from, to), 0))).toEqual(hands);
    });

    test("a kind gets one hand of 16 in each of its windows, agricultural packs one in about three", () => {
        const windows = (lab: string, kind: string): number =>
            log(lab)[`signal:${kind}`].filter((value, t, all) => t > 0 && value === 1 && all[t - 1] === 0).length;
        for (const [lab, others, agricultural, hands] of [["s60-8", 23, 69, 24], ["s120", 16, 46, 16]] as const) {
            const used = sensed(lab).at(-1)!;
            for (const kind of used.filter(name => name !== AGRICULTURAL)) {
                expect([windows(lab, kind), handsBetween(lab, kind, 0, Infinity)], `${lab}, ${kind}`).toEqual([others, others]);
            }
            expect([windows(lab, AGRICULTURAL), handsBetween(lab, AGRICULTURAL, 0, Infinity)], lab).toEqual([agricultural, hands]);
        }
    });

    test("a bonus of 100% to research productivity changes no use of packs", () => {
        expect(info("s120").at_start.force_productivity).toBe(0);
        expect(info("s120-bonus").at_start.force_productivity).toBe(1);
        expect(info("s120-bonus").at_start.productivity_bonus - info("s120").at_start.productivity_bonus).toBeCloseTo(1, 6);
        expect(recording.forces.s120.research[100]).toBe(HUNDRED_TWENTY);
        for (const column of ["status", ...ALL_KINDS.map(kind => `count:${kind}`)]) expect(log("s120-bonus")[column], column).toEqual(log("s120")[column]);
    });
});
