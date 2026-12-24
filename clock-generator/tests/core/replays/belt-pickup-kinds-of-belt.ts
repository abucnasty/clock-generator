// What the test files of the belt-pickup recordings share. One file replaying every trace would be the longest of the unit
// tests by far, so the traces that decide a key's admission are dealt out by their belt tier: a key names its belt, so
// each file holds every recording of its keys. belt-pickup-kinds.test.ts holds the rest and checks that no trace is left out.
import path from "path";
import { describe, expect, test } from "vitest";
import { BELT_PICKUP_NOT_ADMITTED } from "../../../src/entities/inserter/metadata/inserter-spec";
import { kindFiles, keyText, kindTraces, productLaneDifference, readKindTraces, replayKindTrace, type KindKey, type KindSet, type KindTrace, type Replayed } from "./belt-pickup-kinds";

const replays = new Map<string, Replayed>();
export function replayed(trace: KindTrace): Replayed {
    if (!replays.has(trace.id)) replays.set(trace.id, replayKindTrace(trace));
    return replays.get(trace.id)!;
}

/** What a trace's first difference is, in one line; "match" for none */
export function verdict(trace: KindTrace): string {
    const { first } = replayed(trace);
    return first === null ? "match" : `sample ${first.sample}: ${first.what}: the core ${first.core}, the game ${first.game}`;
}

export function expectMatches(traces: KindTrace[]): void {
    expect(traces.length, "the traces of this regression").toBeGreaterThan(0);
    const differing = traces.filter(trace => replayed(trace).first !== null).map(trace => `${trace.id} (${keyText(trace.key)}): ${verdict(trace)}`);
    expect(differing, `${differing.length} of ${traces.length} traces differ from the game`).toEqual([]);
}

export const all = (set: KindSet, where: (trace: KindTrace) => boolean = () => true) => kindTraces(set).filter(where);
export const is = (want: Partial<KindKey>) => (trace: KindTrace) => Object.entries(want).every(([name, value]) => trace.key[name as keyof KindKey] === value);

/** The sets whose traces decide a key's admission: a sparse lane is one that no config states, so its traces are witnesses of the part-hand rule only */
export const ADMISSION_SETS: KindSet[] = ["matrix", "underground", "one-lane", "start-phase", "window"];
export const isLegacy = (key: KindKey) => key.kind === "stack-inserter" && key.quality === "legendary";
/**
 * Legacy, not matched: the recordings of the legendary stack inserter in which the simulator differs from the game. It
 * keeps generating there, as before the other inserters were recorded, and is never refused: a fast belt, belt stacks
 * of 2, backed up, hands of 16 and 15 (the lane stock of sample 34).
 */
export const LEGACY_NOT_MATCHED = ["matrix/fast-s2-backed-lboth/52", "matrix/fast-s2-backed-lboth/53"];

/** The belt tiers, each with the name its recordings' files start with; `belt-pickup-kinds-<tier>.test.ts` replays them */
export const BELT_TIERS = { "transport-belt": "transport", "fast-transport-belt": "fast", "express-transport-belt": "express", "turbo-transport-belt": "turbo" } as const;
export type KindBelt = keyof typeof BELT_TIERS;

const loaded = new Map<string, KindTrace[]>();
/** The traces of a set on one belt, read from the files of that belt alone */
export function tracesOnBelt(set: KindSet, belt: KindBelt): KindTrace[] {
    const id = `${set}/${BELT_TIERS[belt]}-`;
    if (!loaded.has(id)) loaded.set(id, kindFiles(set).filter(file => path.basename(file).startsWith(`${BELT_TIERS[belt]}-`)).flatMap(readKindTraces));
    return loaded.get(id)!;
}

/** A test for each trace: it matches the game, or differs as the legacy list says */
export function testTraces(traces_of: readonly (readonly [KindSet, KindTrace[]])[]): void {
    describe("every trace against the game, by what the simulator does with its key", () => {
        for (const [set, traces] of traces_of) describe(set, () => {
            for (const trace of traces) test(`${trace.id}: ${keyText(trace.key)}`, () => {
                if (LEGACY_NOT_MATCHED.includes(trace.id)) {
                    expect(isLegacy(trace.key)).toBe(true);
                    expect(replayed(trace).first).toMatchObject({ sample: 34, what: "lane stock" });
                } else {
                    expect(verdict(trace)).toBe("match");
                }
            });
        });
    });
}

/** The tests of one belt: its traces, the admission of its keys, and the product's own lanes */
export function testBelt(belt: KindBelt): void {
    const traces_of = ADMISSION_SETS.map(set => [set, tracesOnBelt(set, belt)] as const).filter(([, traces]) => traces.length > 0);
    const traces = traces_of.flatMap(([, of_set]) => of_set);
    testTraces(traces_of);

    describe("the table of the belt pickups that the simulator runs", () => {
        test("a key is admitted when, and only when, every recording that decides its admission matches", () => {
            const keys = new Set(traces.map(trace => keyText(trace.key)));
            const ids = new Set(traces.map(trace => trace.id));
            const differing = traces.filter(trace => replayed(trace).first !== null);
            const not_matched = [...new Set(differing.map(trace => keyText(trace.key)))].sort();
            expect(not_matched.filter(text => !text.startsWith("legendary stack-inserter "))).toEqual(BELT_PICKUP_NOT_ADMITTED.filter(text => keys.has(text)).sort());
            expect(differing.map(trace => trace.id).sort()).toEqual(LEGACY_NOT_MATCHED.filter(id => ids.has(id)).sort());
        });
    });

    describe("the product's own lanes give the recorded hands", () => {
        // the replay above feeds the recorded arrivals; a run builds a dead end's standing stacks or a full stream. Every
        // matrix key that runs gives its recording on those lanes: on a moving lane, seeded with the recorded phase of the
        // stream, the held count of every sample; on a backed-up lane the delivered hands (their sizes, the ticks of their
        // grabs and the ticks between them).
        for (const supply of ["backed", "moving"] as const) test(`${belt}, ${supply}`, () => {
            const differing = tracesOnBelt("matrix", belt).filter(is({ supply })).map(productLaneDifference).filter(Boolean);
            expect(differing).toEqual([]);
        }, 600_000);
    });
}
