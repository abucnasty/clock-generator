// What the test files of the belt-pickup recordings share. One file replaying every trace would be the longest of the unit
// tests by far, so the traces that decide a key's admission are dealt out by their belt tier, and those of turbo
// belts, half of all, also by whether both lanes carry an item of their own: a key names both, so each file holds every recording
// of its keys. belt-pickup-kinds.test.ts holds the rest and checks that no trace is left out.
import path from "path";
import { describe, expect, test } from "vitest";
import { BELT_PICKUP_KNOWN_MISMATCHES, BELT_PICKUP_NOT_ADMITTED, beltPickupKeyAdmitted } from "../../../src/entities/inserter/metadata/inserter-spec";
import { committedTraces, kindFiles, keyText, kindTraces, productLaneDifference, RECORDED_SETS, replayKindTrace, type KindKey, type KindTrace, type Replayed } from "./belt-pickup-kinds";

const replays = new Map<string, Pick<Replayed, "first">>();
export function replayed(trace: KindTrace): Pick<Replayed, "first"> {
    if (!replays.has(trace.id)) replays.set(trace.id, { first: replayKindTrace(trace).first });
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

export const all = (set: string, where: (trace: KindTrace) => boolean = () => true) => kindTraces(set).filter(where);
export const is = (want: Partial<KindKey>) => (trace: KindTrace) => Object.entries(want).every(([name, value]) => trace.key[name as keyof KindKey] === value);

/** The sets whose traces decide a key's admission: a sparse lane is one that no config states, so its traces are witnesses of the part-hand rule only */
export const ADMISSION_SETS = RECORDED_SETS.filter(set => set.decides_admission).map(set => set.name);
export const isLegacy = (key: KindKey) => key.kind === "stack-inserter" && key.quality === "legendary";
/** Whether the simulator runs a key */
export const keyAdmitted = (key: KindKey) => beltPickupKeyAdmitted(key);
const runs = ({ key }: KindTrace) => isLegacy(key) || keyAdmitted(key);
/** The known mismatch of the legendary stack inserter that a trace shows. It keeps generating there and is never refused. */
export const knownMismatchOf = (trace: KindTrace) => BELT_PICKUP_KNOWN_MISMATCHES.find(mismatch => mismatch.trace === trace.id);

/**
 * The pickups with one item on the far lane of a straight belt that differ from their game recording. These recordings are
 * not in this folder: the table has that place on turbo belts only.
 */
const STRAIGHT_FAR_LANE_DIFFERS = new Set([
    ...[1, 2, 3, 4].map(stack => `hand 1, transport-belt stack ${stack}, moving`), "hand 4, transport-belt stack 4, moving", "hand 4, fast-transport-belt stack 1, moving",
    ...[1, 2, 3].map(stack => `hand 4, express-transport-belt stack ${stack}, moving`), "hand 4, express-transport-belt stack 1, backed",
].map(text => `normal inserter ${text}, side-straight, far`));

/**
 * Whether the same pickup as one of two items, but with one item on the far lane, differs from the game. Its own recordings
 * change to the far lane a few times only, so a pickup of two items is admitted only where the far lane alone matches too.
 */
export function farLaneAloneDiffers(key: KindKey): boolean {
    if (key.lanes !== "two-items") return false;
    const text = keyText({ ...key, lanes: "far" });
    return STRAIGHT_FAR_LANE_DIFFERS.has(text) || BELT_PICKUP_NOT_ADMITTED.includes(text);
}

export const REPORT_HEADER = "trace\tkey\tresult\tsample\twhat\tcore\tgame\tthe key";
/** A trace's line of the report: where it first differs, and what the simulator does with its key */
export function reportRow(trace: KindTrace): string {
    const { first } = replayed(trace);
    const outcome = isLegacy(trace.key) ? "legacy" : keyAdmitted(trace.key) ? "admitted" : "refused";
    return [trace.id, keyText(trace.key), first === null ? "match" : "differs", first?.sample ?? "", first?.what ?? "", first?.core ?? "", first?.game ?? "", outcome].join("\t");
}

/** The belt tiers, each with the name its recordings' files start with */
export const BELT_TIERS = { "transport-belt": "transport", "fast-transport-belt": "fast", "express-transport-belt": "express", "turbo-transport-belt": "turbo" } as const;
export type KindBelt = keyof typeof BELT_TIERS;

/** The test files of the belts, `belt-pickup-kinds-<name>.test.ts`: the belt each replays, and which keys where it does not replay them all */
export const BELT_FILES = {
    transport: { belt: "transport-belt" },
    fast: { belt: "fast-transport-belt" },
    express: { belt: "express-transport-belt" },
    turbo: { belt: "turbo-transport-belt", two_items: false },
    "turbo-two-items": { belt: "turbo-transport-belt", two_items: true },
} as const satisfies Record<string, { belt: KindBelt; two_items?: boolean }>;
export type BeltFile = keyof typeof BELT_FILES;

/** Whether a file of recordings has two items, one on each lane, as its name says */
const hasTwoItems = (file: string) => /-ltwo[-.]/.test(path.basename(file));

const loaded = new Map<string, KindTrace[]>();
/** The traces of a set that a belt's test file replays, read from the recordings of those keys alone */
export function tracesOfFile(set: string, name: BeltFile): KindTrace[] {
    const id = `${set}/${name}`;
    if (!loaded.has(id)) {
        const { belt, two_items }: { belt: KindBelt; two_items?: boolean } = BELT_FILES[name];
        loaded.set(id, kindFiles(set).filter(file => path.basename(file).startsWith(`${BELT_TIERS[belt]}-`) && (two_items === undefined || hasTwoItems(file) === two_items)).flatMap(committedTraces));
    }
    return loaded.get(id)!;
}

/**
 * A test for each trace whose key the simulator runs: it matches the game, or differs as the list of the known mismatches
 * says. A key that is not admitted has no such test: the table's test asks that one of its recordings differs, or for two
 * items the far lane alone.
 */
export function testTraces(traces_of: readonly (readonly [string, KindTrace[]])[]): void {
    describe("every trace against the game, by what the simulator does with its key", () => {
        for (const [set, traces] of traces_of) describe(set, () => {
            for (const trace of traces.filter(runs)) test(`${trace.id}: ${keyText(trace.key)}`, () => {
                const mismatch = knownMismatchOf(trace);
                if (mismatch !== undefined) {
                    expect(isLegacy(trace.key)).toBe(true);
                    expect(keyText(trace.key)).toBe(mismatch.key);
                    expect(replayed(trace).first).toMatchObject({ sample: mismatch.sample, what: mismatch.what });
                } else {
                    expect(verdict(trace)).toBe("match");
                }
            });
        });
    });
}

/** The tests of one file of a belt: its traces, the admission of its keys, and the product's own lanes */
export function testBelt(name: BeltFile): void {
    const { belt } = BELT_FILES[name];
    const traces_of = ADMISSION_SETS.map(set => [set, tracesOfFile(set, name)] as const).filter(([, traces]) => traces.length > 0);
    const traces = traces_of.flatMap(([, of_set]) => of_set);
    testTraces(traces_of);

    describe("the table of the belt pickups that the simulator runs", () => {
        test("a key is admitted when, and only when, every recording that decides its admission matches, of two items also the far lane alone", () => {
            const keys = new Set(traces.map(trace => keyText(trace.key)));
            const ids = new Set(traces.map(trace => trace.id));
            const differing = traces.filter(trace => replayed(trace).first !== null);
            const not_matched = [...new Set([...differing, ...traces.filter(({ key }) => farLaneAloneDiffers(key))].map(trace => keyText(trace.key)))].sort();
            expect(not_matched.filter(text => !text.startsWith("legendary stack-inserter "))).toEqual(BELT_PICKUP_NOT_ADMITTED.filter(text => keys.has(text)).sort());
            expect(differing.filter(trace => isLegacy(trace.key)).map(trace => trace.id).sort()).toEqual(BELT_PICKUP_KNOWN_MISMATCHES.map(mismatch => mismatch.trace).filter(id => ids.has(id)).sort());
        });
    });

    describe("the product's own lanes give the recorded hands", () => {
        // the replay above feeds the recorded arrivals; a run builds a dead end's standing stacks or a full stream. Every
        // recording that decides an admission, the shifted starts too, comes out on those lanes: on a moving lane, seeded
        // with the recorded phase of the stream, the held count of every sample; on a backed-up lane the delivered hands
        // (their sizes, the ticks of their grabs and the ticks between them). A key that is not admitted runs on no lanes
        // of the product. Of two items, the item in the hand and every sample are compared on both kinds of lane.
        // A window's recordings are left out: their inserter waits for a signal, which these runs do not give.
        const cases = traces_of
            .flatMap(([set, of_set]) => (["backed", "moving"] as const).map(supply => [set, supply, of_set.filter(trace => is({ supply })(trace) && runs(trace) && trace.settings.window === null)] as const))
            .filter(([, , of_supply]) => of_supply.length > 0);
        test.each(cases)(`%s on a ${belt}, %s`, (_set, _supply, of_supply) => {
            expect(of_supply.map(productLaneDifference).filter(Boolean)).toEqual([]);
        }, 600_000);
    });
}
