import fs from "fs";
import { afterAll, describe, expect, test } from "vitest";
import { askPartsOfConfig, type PartHand, type PartStep } from "../core-part";
import { configOfKey, DEPARTURE_OFFSET, expectedSwings, KIND_SETS, keyText, kindTraces, replayKindTrace, type KindKey, type KindSet, type KindTrace, type Replayed } from "./belt-pickup-kinds";

/**
 * Belt pickup by every inserter kind, against the game: each trace of the fixture (2,292 recordings of Factorio 2.1.24:
 * five kinds, five qualities, the hands that all the research gives and the smaller ones recorded, four belt tiers,
 * belt stacks of 1 to 4, moving and backed-up lanes) is replayed on the core's tick and held against the recording in
 * every sample: the stacks of both lanes, the held count and the sample the hand leaves the belt. A trace passes when
 * no sample differs.
 *
 * BELT_PICKUP_KINDS_REPORT=<file> writes, per trace, the first sample that differs and what differs there.
 */

const replays = new Map<string, Replayed>();
function replayed(trace: KindTrace): Replayed {
    if (!replays.has(trace.id)) replays.set(trace.id, replayKindTrace(trace));
    return replays.get(trace.id)!;
}

/** What a trace's first difference is, in one line; "match" for none */
function verdict(trace: KindTrace): string {
    const { first } = replayed(trace);
    return first === null ? "match" : `sample ${first.sample}: ${first.what}: the core ${first.core}, the game ${first.game}`;
}

function expectMatches(traces: KindTrace[]): void {
    expect(traces.length, "the traces of this regression").toBeGreaterThan(0);
    const differing = traces.filter(trace => replayed(trace).first !== null).map(trace => `${trace.id} (${keyText(trace.key)}): ${verdict(trace)}`);
    expect(differing, `${differing.length} of ${traces.length} traces differ from the game`).toEqual([]);
}

const all = (set: KindSet, where: (trace: KindTrace) => boolean = () => true) => kindTraces(set).filter(where);
const is = (want: Partial<KindKey>) => (trace: KindTrace) => Object.entries(want).every(([name, value]) => trace.key[name as keyof KindKey] === value);
/** The hand that all the research gives a kind */
const RESEARCH_HAND: Record<string, number> = { "inserter": 4, "long-handed-inserter": 4, "fast-inserter": 4, "bulk-inserter": 12, "stack-inserter": 16 };
const TURBO_4 = { belt: "turbo-transport-belt", stack: 4 } as const;

describe("the fixture", () => {
    const RANGE: Record<KindSet, { traces: number; last: (trace: KindTrace) => boolean }> = {
        "matrix": { traces: 1760, last: trace => trace.last === 600 },
        "underground": { traces: 40, last: trace => trace.last === 600 },
        "one-lane": { traces: 40, last: trace => trace.last === 600 },
        "window": { traces: 12, last: trace => trace.last === 600 },
        "start-phase": { traces: 320, last: trace => trace.last === Math.min(trace.hands[0][3] + 10, 400) },
        "sparse": { traces: 120, last: trace => trace.last === 3000 },
    };
    const deliveries = (trace: KindTrace) => trace.hands.length;

    for (const set of KIND_SETS) test(`${set}: every trace, with its sample range, complete`, () => {
        const traces = kindTraces(set);
        expect(traces.length).toBe(RANGE[set].traces);
        expect(new Set(traces.map(trace => trace.id)).size, "one id a trace").toBe(traces.length);
        for (const trace of traces) {
            expect(RANGE[set].last(trace), `${trace.id}: the last sample ${trace.last}`).toBe(true);
            expect([trace.held.length, trace.lines.length], `${trace.id}: a held count and both lanes in every sample`).toEqual([trace.last + 1, trace.last + 1]);
            expect(trace.held[0], `${trace.id}: an empty hand at the release`).toBe(0);
            const slow_basic = set === "sparse" && trace.key.kind === "inserter" && trace.key.quality === "normal" && trace.key.hand > 1;
            if (set === "start-phase") expect(trace.hands[0][4], `${trace.id}: the first hand is complete`).toBe(trace.key.hand);
            else if (slow_basic) expect(deliveries(trace), `${trace.id}: the deliveries of the normal basic inserter on a sparse lane`).toBe(trace.key.stack === 4 && [21, 22, 25].includes(trace.settings.feed_every) ? 1 : 0);
            else expect(deliveries(trace), `${trace.id}: at least five deliveries`).toBeGreaterThanOrEqual(5);
            if (set === "window") expect(trace.open!.length).toBe(trace.last + 1);
        }
    });

    test("the keys: 1,760 of the matrix, each once; the other sets add layouts, one-lane use, windows, release phases and sparse feeds", () => {
        expect(new Set(kindTraces("matrix").map(trace => keyText(trace.key))).size).toBe(1760);
        expect(new Set(kindTraces("underground").map(trace => trace.key.layout))).toEqual(new Set(["side-entrance", "side-exit"]));
        expect(new Set(kindTraces("one-lane").map(trace => trace.key.lanes))).toEqual(new Set(["near", "far"]));
        expect(new Set(kindTraces("start-phase").map(trace => trace.settings.warmup))).toEqual(new Set([400, 401, 402, 403, 404, 405, 406, 407]));
        expect(kindTraces("sparse").every(trace => trace.settings.feed_every > 1)).toBe(true);
    });

    test("a departure is the turn into the swing after a hand's final grab, not a move back toward the pickup", () => {
        // the legendary stack inserter on a moving transport belt: 8 held at sample 35, the hand moves at 36 (back to its
        // rest), grabs again at 40 and 41, swings at 42 and delivers 16 at 45
        const trace = kindTraces("matrix").find(t => t.id === "matrix/transport-s4-moving-lboth/52")!;
        expect(trace.held.slice(33, 46)).toEqual([0, 4, 8, 8, 8, 8, 8, 12, 16, 16, 16, 16, 0]);
        expect(trace.hands.find(hand => hand[3] === 45)).toEqual([34, 41, 42, 45, 16]);
        const expected = expectedSwings(trace);
        expect(expected.slice(35, 46)).toEqual([null, null, null, null, null, null, null, 42 + DEPARTURE_OFFSET, 42 + DEPARTURE_OFFSET, 42 + DEPARTURE_OFFSET, null]);
    });

    test("a hand the trace ends in is clipped: its held counts and lane stocks are asserted, its departure is not", () => {
        const clipped = KIND_SETS.flatMap(set => kindTraces(set)).filter(trace => trace.clipped !== null);
        expect(clipped.length).toBeGreaterThan(100);
        for (const trace of clipped) {
            const [first_grab, last_grab, held] = trace.clipped!;
            expect(held, trace.id).toBe(trace.held[trace.last]);
            expect(first_grab <= last_grab && last_grab <= trace.last, trace.id).toBe(true);
            expect(expectedSwings(trace).slice(first_grab).every(swing => swing === undefined), trace.id).toBe(true);
            expect(trace.hands.every(hand => hand[3] < first_grab), `${trace.id}: every delivered hand ends before it`).toBe(true);
        }
    });

    test("a window trace's open state of sample u is the control of update u: every gain of update u has it open", () => {
        for (const trace of kindTraces("window")) {
            for (let u = 0; u < trace.last; u++) if (trace.held[u + 1] > trace.held[u]) expect(trace.open![u], `${trace.id}, update ${u}`).toBe(1);
            expect(trace.open!.includes(0) && trace.open!.includes(1), trace.id).toBe(true);
        }
    });
});

describe("the replay steps on a hand-made lane", () => {
    const INSERTER = "inserter:1";
    const key: KindKey = { kind: "stack-inserter", quality: "legendary", hand: 16, belt: "turbo-transport-belt", stack: 4, supply: "backed", layout: "side-straight", lanes: "both" };
    const ask = (steps: PartStep[]) => askPartsOfConfig(configOfKey(key, 1), steps).answers;

    test("a seeded lane holds only its stacks, a feed adds one, the line reads every stack at the world's tick", () => {
        const answers = ask([
            { seed_fed: { inserter: INSERTER, lane: 0, dead_end: true, stacks: [[300, 4], [0, 4], [100, 2]] } },
            { seed_fed: { inserter: INSERTER, lane: 1, dead_end: true, stacks: [] } },
            { line: { inserter: INSERTER, lane: 0 } },
            { feed: { inserter: INSERTER, lane: 0, position: 500, count: 3 } },
            { feed: { inserter: INSERTER, lane: 0, position: 520, count: 3 } },
            { line: { inserter: INSERTER, lane: 0 } },
            { line: { inserter: INSERTER, lane: 1 } },
        ]);
        expect(answers[2]).toEqual([[0, 4], [100, 2], [300, 4]]);
        expect([answers[3], answers[4]], "a second stack closer than a spacing has no room").toEqual([true, false]);
        expect(answers[5]).toEqual([[0, 4], [100, 2], [300, 4], [500, 3]]);
        expect(answers[6]).toEqual([]);
    });

    test("in a tick the stacks that stay move first, then the hand grabs: a stack one step outside the reach is taken", () => {
        // the reach is the pickup tile (256): the stack at 272 moves to 240 in the tick and is the furthest upstream in reach
        const answers = ask([
            { seed_fed: { inserter: INSERTER, lane: 0, dead_end: true, stacks: [] } },
            { seed_fed: { inserter: INSERTER, lane: 1, dead_end: true, stacks: [[0, 4], [272, 3]] } },
            { tick: {} },
            { hand: { inserter: INSERTER, swing: true } },
            { line: { inserter: INSERTER, lane: 1 } },
        ]);
        expect((answers[3] as PartHand).quantity).toBe(3);
        expect((answers[3] as PartHand).swing_entered).toBeNull();
        expect(answers[4]).toEqual([[0, 4]]);
    });

    test("the swing entry is the tick the full hand turns to the sink, and is gone once the hand is delivered", () => {
        const steps: PartStep[] = [
            { seed_fed: { inserter: INSERTER, lane: 0, dead_end: true, stacks: [[0, 4], [64, 4], [128, 4], [192, 4]] } },
            { seed_fed: { inserter: INSERTER, lane: 1, dead_end: true, stacks: [[0, 4], [64, 4], [128, 4], [192, 4]] } },
        ];
        for (let tick = 1; tick <= 9; tick++) steps.push({ tick: {} }, { hand: { inserter: INSERTER, swing: true } });
        const hands = ask(steps).filter((_, k) => k >= 2 && k % 2 === 1) as PartHand[];
        expect(hands.map(hand => hand.quantity)).toEqual([4, 8, 12, 16, 16, 16, 16, 0, 0]);
        expect(hands.map(hand => hand.swing_entered)).toEqual([null, null, null, null, 5, 5, 5, null, null]);
    });

    test("a control that closes on a part hand and opens again: the hand takes again in the update the control is open", () => {
        // the game (window, 2 ticks open in 6, stacks of 4): open in updates 2 and 3, 8 held; open again in 8 and 9: 12, 16
        const trace = kindTraces("window").find(t => t.id === "window/turbo-s4-backed-lboth-w400-f1-win2of6/2")!;
        expect(trace.open!.slice(0, 11)).toEqual([0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0]);
        expect(trace.held.slice(0, 12)).toEqual([0, 0, 0, 4, 8, 8, 8, 8, 8, 12, 16, 16]);
        const { held } = replayKindTrace({ ...trace, last: 11, hands: [], clipped: [3, 10, 16] });
        expect(held).toEqual(trace.held.slice(0, 12));
    });
});

describe("every trace matches the game", () => {
    for (const set of KIND_SETS) describe(set, () => {
        for (const trace of kindTraces(set)) test(`${trace.id}: ${keyText(trace.key)}`, () => {
            expect(verdict(trace)).toBe("match");
        });
    });
});

describe("regressions, each tied to the held counts and departure samples of its traces", () => {
    test("bulk hand 12, belt stack 4: 4, 4, 4", () => {
        expectMatches(all("matrix", t => is({ kind: "bulk-inserter", hand: 12, ...TURBO_4 })(t) && ["legendary", "normal"].includes(t.key.quality)));
    });
    test("bulk part hand leaves a dry lane", () => {
        // one stack of 4 every 30 ticks on each lane: 8 delivered; every 40 ticks, normal quality: 4 and 8
        expectMatches(all("sparse", t => is({ kind: "bulk-inserter", stack: 4 })(t) && (t.settings.feed_every === 30 || (t.settings.feed_every === 40 && t.key.quality === "normal"))));
    });
    test("stack inserter waits on a dry lane", () => {
        expectMatches(all("sparse", t => is({ kind: "stack-inserter" })(t) && t.settings.feed_every === 60));
    });
    test("normal basic inserter on a sparse lane", () => {
        // exactly one delivery at feed intervals 21, 22 and 25, none at the others and at belt stack 1
        expectMatches(all("sparse", is({ kind: "inserter", quality: "normal", hand: 4 })));
    });
    test("normal-quality gaps inside a hand", () => {
        // moving turbo belt, stacks of 4: the normal bulk inserter grabs at 0, 1, 7 of a hand, the normal stack inserter at 0, 1, 7, 8
        expectMatches(all("matrix", t => is({ quality: "normal", supply: "moving", ...TURBO_4 })(t) && ((t.key.kind === "bulk-inserter" && t.key.hand === 12) || (t.key.kind === "stack-inserter" && t.key.hand === 16))));
    });
    test("last grab to next first grab below legendary", () => {
        expectMatches(all("matrix", t => is(TURBO_4)(t) && t.key.quality !== "legendary" && t.key.hand === RESEARCH_HAND[t.key.kind]));
    });
    test("control closes inside a hand", () => {
        expectMatches(all("window"));
    });
    test("underground ends", () => {
        expectMatches(all("underground"));
    });
    test("first hand after release", () => {
        expectMatches(all("start-phase"));
    });
});

afterAll(() => {
    const file = process.env.BELT_PICKUP_KINDS_REPORT;
    if (!file) return;
    const rows = ["trace\tkey\tresult\tsample\twhat\tcore\tgame"];
    for (const set of KIND_SETS) for (const trace of kindTraces(set)) {
        const { first } = replayed(trace);
        rows.push([trace.id, keyText(trace.key), first === null ? "match" : "differs", first?.sample ?? "", first?.what ?? "", first?.core ?? "", first?.game ?? ""].join("\t"));
    }
    fs.writeFileSync(file, rows.join("\n") + "\n");
});
