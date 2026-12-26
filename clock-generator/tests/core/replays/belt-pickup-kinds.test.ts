import { execFileSync, spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { itemRef, type ItemRef } from "../../../src/data/item-ref";
import { BELT_PICKUP_LAYOUTS } from "../../../src/common/belt-pickup-layout";
import { python } from "../../scripts/python";
import { afterAll, describe, expect, test } from "vitest";
import { askPartsOfConfig, type PartHand, type PartStep } from "../core-part";
import {
    committedTraces, configOfKey, DEPARTURE_OFFSET, expectedSwings, filesToReplay, KIND_SETS, keyText, kindTraces, RECORDED_SETS, RECORDER_LAYOUTS, REPLAY_ALL, replayKindTrace, type KindKey, type KindTrace,
} from "./belt-pickup-kinds";
import { ADMISSION_SETS, all, BELT_FILES, BELT_TIERS, expectMatches, is, isLegacy, keyAdmitted, knownMismatchOf, REPORT_HEADER, reportRow, testTraces, tracesOfFile, type BeltFile, type KindBelt } from "./belt-pickup-kinds-of-belt";
import type { Config } from "../../../src/config";
import { ConfigSchema } from "../../../src/config/schema";
import { beltPickupSinkRefusal, cellOf } from "../../../src/config/inserter-scope";
import { validateInserterCoverage } from "../../../src/config/inserter-coverage-validator";
import { itemsPutInto } from "../../../src/entities/chest/items-put-into";
import { configForSimulator } from "../../../src/crafting/plan/core-config";
import { validateConfig } from "../../../src/crafting/plan/validate-config";
import { createEntityRegistryFromConfig } from "../../../src/crafting/sequence/config-registry";
import { assertIsInserter } from "../../../src/entities/entity";
import { EntityId } from "../../../src/entities/entity-id";
import { BELT_PICKUP_KNOWN_MISMATCHES, BELT_PICKUP_NOT_ADMITTED, BELT_PICKUP_PLACES, beltPickupKeyAdmitted, beltPickupKeyText, beltPickupRecordedKeys } from "../../../src/entities/inserter/metadata/inserter-spec";

/**
 * Belt pickup by every inserter kind, against the game: each trace of the fixture (54,067 recordings of Factorio:
 * five kinds, five qualities, the hands that all the research gives and the smaller ones recorded, four belt tiers,
 * belt stacks of 1 to 4, moving and backed-up lanes) is replayed on the core's tick and held against the recording in
 * every sample: the stacks of both lanes, the held count and the sample the hand leaves the belt. A trace matches when
 * no sample differs.
 *
 * The one pass condition: the table of the pickups that the simulator runs (inserter-spec.ts) lists a key when, and only
 * when, every recording that decides its admission matches, and for two items also the recording of the far lane alone; a key outside the table is refused by the generator and by
 * the core; the legendary stack inserter keeps generating whatever its recordings say (BELT_PICKUP_KNOWN_MISMATCHES lists
 * those that differ).
 *
 * The recordings that decide an admission are replayed by the file of their belt (belt-pickup-kinds-<tier>.test.ts, whose
 * tests are in belt-pickup-kinds-of-belt.ts). This file replays the sparse lanes; with a report asked for, every trace.
 *
 * recorded-sets.json (beside the recordings) says which part of each set the everyday tests replay.
 * `npm run replay:belt-pickups` replays all.
 *
 * BELT_PICKUP_KINDS_REPORT=<file> writes, per trace, the first sample that differs and what differs there.
 * BELT_PICKUP_LEGACY_SAMPLES=<file> writes the two differing legacy traces' full core samples for comparison across revisions.
 */

describe("the fixture", () => {
    /** The last sample a trace keeps, by its set */
    const lastOf = ({ last }: typeof RECORDED_SETS[number], trace: KindTrace) => typeof last === "number" ? last
        : Math.min(trace.hands[0][3] + last.after_first_delivery, last.at_most);
    const deliveries = (trace: KindTrace) => trace.hands.length;
    /** Five, or fewer where full lanes bring less than five hands (deliveries_needed in cut-fixture.py) */
    const deliveriesNeeded = ({ key, settings, speed, last }: KindTrace) => settings.feed_every > 1 ? 5
        : Math.min(5, Math.floor((Math.floor(last * speed / 64) * key.stack * (key.lanes === "both" ? 2 : 1) - 1) / key.hand));

    /** The normal basic inserter catches one stack from the longer lane of a moving bend at its open side, and no more (gets_one_hand in cut-fixture.py) */
    const getsOneHand = ({ kind, quality, supply, layout, lanes }: KindKey) => kind === "inserter" && quality === "normal" && supply === "moving"
        && ((layout === "bend-right-open-side" && lanes !== "far") || (layout === "bend-left-open-side" && lanes !== "near"));

    for (const set of RECORDED_SETS) test(`${set.name}: every trace, with its sample range, complete`, () => {
        const traces = kindTraces(set.name);
        expect(traces.length).toBe(REPLAY_ALL || set.everyday === null ? set.traces : set.everyday.traces);
        expect(new Set(traces.map(trace => trace.id)).size, "one id a trace").toBe(traces.length);
        for (const trace of traces) {
            expect(trace.last, `${trace.id}: the last sample`).toBe(lastOf(set, trace));
            expect([trace.held.length, trace.lines.length], `${trace.id}: a held count and both lanes in every sample`).toEqual([trace.last + 1, trace.last + 1]);
            expect(trace.held[0], `${trace.id}: an empty hand at the release`).toBe(0);
            const slow_basic = trace.settings.feed_every > 1 && trace.key.kind === "inserter" && trace.key.quality === "normal" && trace.key.hand > 1;
            if (typeof set.last !== "number") expect(trace.hands[0][4], `${trace.id}: the first hand is complete`).toBe(trace.key.hand);
            else if (slow_basic) expect(deliveries(trace), `${trace.id}: the deliveries of the normal basic inserter on a sparse lane`).toBe(trace.key.stack === 4 && [21, 22, 25].includes(trace.settings.feed_every) ? 1 : 0);
            else if (getsOneHand(trace.key)) expect(deliveries(trace), `${trace.id}: the deliveries of the normal basic inserter from the longer lane of a moving bend`).toBe(1);
            else expect(deliveries(trace), `${trace.id}: the deliveries that its lanes can fill, at most five`).toBeGreaterThanOrEqual(deliveriesNeeded(trace));
            if (trace.settings.window !== null) expect(trace.open!.length).toBe(trace.last + 1);
        }
    });

    test("the keys: 1,760 of the matrix, each once; the other sets add layouts, one-lane use, two items, windows, release phases and sparse feeds", () => {
        expect(new Set(kindTraces("matrix").map(trace => keyText(trace.key))).size).toBe(1760);
        for (const set of ["underground", "underground-both-lanes"]) expect(new Set(kindTraces(set).map(trace => trace.key.layout)), set).toEqual(new Set(["side-entrance", "side-exit"]));
        for (const set of ["one-lane", "straight-one-lane"]) expect(new Set(kindTraces(set).map(trace => trace.key.lanes)), set).toEqual(new Set(["near", "far"]));
        for (const set of ["two-items", "two-items-keep"]) {
            expect(new Set(kindTraces(set).map(trace => trace.key.layout)), set).toEqual(new Set(["side-straight", "side-entrance", "side-exit"]));
            expect(kindTraces(set).every(trace => trace.key.lanes === "two-items" && (trace.keep !== null) === (set === "two-items-keep")), set).toBe(true);
        }
        for (const set of ["in-line-one-item", "in-line-two-items", "in-line-two-items-keep"]) {
            expect(new Set(kindTraces(set).map(trace => trace.key.layout)), set).toEqual(new Set(["front-entrance", "front-exit", "over-hood-exit"]));
            expect(kindTraces(set).every(trace => (trace.keep ?? null) !== null === (set === "in-line-two-items-keep")), set).toBe(true);
            expect(kindTraces(set).every(trace => trace.key.layout !== "front-exit" || trace.key.supply === "backed"), `${set}: the belt ends in front of an exit`).toBe(true);
        }
        expect(kindTraces("in-line-two-items-keep").filter(trace => trace.settings.mirrored).length, "a mirrored game of each place").toBe(165);
        expect(kindTraces("bends").every(trace => trace.key.layout.startsWith("bend-") && !trace.key.layout.endsWith("-terminal") || trace.key.supply === "backed"), "the belt ends at a terminal bend").toBe(true);
        expect(kindTraces("bends").filter(trace => trace.settings.mirrored).length, "a mirrored game of each bend").toBe(150);
        expect(kindTraces("straight-end").every(({ key }) => key.belt === "turbo-transport-belt" && key.stack === 4 && key.supply === "backed"), "the belt ends in front of the inserter").toBe(true);
        expect(kindTraces("straight-end").filter(trace => trace.settings.mirrored).length, "a mirrored game").toBe(25);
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

describe("two items on the two lanes", () => {
    /** The lane that each delivered hand took from: N the near one, f the far one */
    const lanesOfHands = (trace: KindTrace) => trace.hands.map(([, , , delivery]) => trace.in_hand![delivery - 1] === trace.near ? "N" : "f").join("");

    /** The recordings of two items at the end of a straight belt, with one of them kept in the sink or with none */
    const atTheEnd = (kept: boolean) => kindTraces("straight-end").filter(({ key, keep }) => key.lanes === "two-items" && (keep !== null) === kept);

    test("the hand goes to the far lane, and back, when the sink stops taking the near lane's item", () => {
        for (const trace of [...["two-items-keep", "in-line-two-items-keep"].flatMap(kindTraces), ...atTheEnd(true)]) expect(lanesOfHands(trace), `${trace.id}: ${keyText(trace.key)}`).toMatch(/N+f+N/);
    });
    test("a sink that takes both gets the near lane's item only, so these recordings do not test the far lane", () => {
        for (const trace of [...["two-items", "in-line-two-items"].flatMap(kindTraces), ...atTheEnd(false)]) expect(lanesOfHands(trace), trace.id).toMatch(/^N+$/);
    });
});

describe("the part of the recordings that a run replays", () => {
    const names = ["fast-s4-moving-lboth.json.zst", "turbo-s1-backed-l1.json.zst", "turbo-s4-backed-l1.json.zst", "README.md"];
    const place = { ...RECORDED_SETS[0], everyday: { files: "turbo-s4-", traces: 55 } };
    test("a set with an everyday part gives only the files of that part, and all files when all are asked for", () => {
        expect(filesToReplay(place, names, false)).toEqual(["turbo-s4-backed-l1.json.zst"]);
        expect(filesToReplay(place, names, true)).toEqual(names.slice(0, 3));
    });
    test("a set with no everyday part gives every file", () => {
        expect(filesToReplay({ ...place, everyday: null }, names, false)).toEqual(names.slice(0, 3));
    });
});

describe("the recorder and the cutter", () => {
    const folder = `${__dirname}/../../game/mechanics/belt-pickup/fixtures/kinds`;
    test("every place the recorder writes for a pickup is a layout of the cutter, the straight belt too", () => {
        const recorder = fs.readFileSync(`${folder}/record-belt-pickups.js`, "utf8");
        const written = /const at = opt\.at \?\? "(\w+)";\s*if \(!\[([^\]]+)\]\.includes\(at\)/.exec(recorder);
        expect(written).not.toBeNull();
        const places: string[] = JSON.parse(`[${written![2]}]`);
        expect(places).toContain(written![1]);
        // the cutter as Python loads it. A recording made before the recorder wrote the place has none: a straight belt
        const load = "import json, runpy, sys; print(json.dumps([[place, layout] for place, layout in runpy.run_path(sys.argv[1])['LAYOUT'].items()]))";
        const layouts = JSON.parse(execFileSync(python, ["-I", "-B", "-c", load, `${folder}/cut-fixture.py`], { encoding: "utf8" })) as [string | null, string][];
        expect(layouts).toEqual([[null, "side-straight"], ...Object.entries(RECORDER_LAYOUTS)]);
        expect(RECORDER_LAYOUTS).toMatchObject({ belt: "side-straight", entrance: "side-entrance", exit: "side-exit" });
        expect(places.filter(place => RECORDER_LAYOUTS[place] === undefined)).toEqual([]);
        expect(Object.values(RECORDER_LAYOUTS).sort(), "a place for every layout of the generator").toEqual([...BELT_PICKUP_LAYOUTS].sort());
    });

    test("the recorder refuses a moving belt where the belt ends, and a mirror setting it does not know", () => {
        const refused = (...options: string[]) => {
            const { status, stderr } = spawnSync(process.execPath, [`${folder}/record-belt-pickups.js`, "/nowhere", "/nowhere/out", "--belt", "turbo", "--stack", "4", ...options], { encoding: "utf8" });
            return [status, stderr.trim()];
        };
        for (const at of ["front-exit", "front-straight-end", "bend-right-terminal", "bend-left-terminal"]) {
            expect(refused("--supply", "moving", "--at", at)).toEqual([2, `--at ${at} takes --supply backed only: the belt ends there`]);
        }
        expect(refused("--supply", "moving", "--at", "front-entrance", "--mirror", "2")).toEqual([2, "bad --mirror"]);
    });

    test("the replay builds every layout for every inserter, also where the ordinary build refuses it", () => {
        for (const layout of BELT_PICKUP_LAYOUTS) for (const [kind, hand] of [["inserter", 4], ["long-handed-inserter", 1], ["bulk-inserter", 12], ["stack-inserter", 16]] as const) {
            const config = configOfKey({ kind, quality: "normal", hand, belt: "fast-transport-belt", stack: 2, supply: "backed", layout, lanes: "both" }, 0);
            const { build } = askPartsOfConfig(config, [], { any_belt_pickup: true });
            expect(build.inserters[0].belt_pickup!.lengths, `${kind}, ${layout}`).toHaveLength(2);
            if (layout === "front-straight-end" || layout.startsWith("bend-")) expect(() => askPartsOfConfig(config, []), `${kind}, ${layout}`).toThrow(/requires a|is not supported yet|for turbo belts only/);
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

test("the recordings include the long-handed approaches at the moving stream phase", () => {
    const trace_ids = [
        "matrix/turbo-s1-moving-lboth/14",
        "matrix/turbo-s2-moving-lboth/14",
        "matrix/turbo-s3-moving-lboth/14",
        "one-lane/turbo-s4-moving-l1/3",
    ];
    for (const id of trace_ids) {
        const set = id.startsWith("matrix/") ? "matrix" : "one-lane";
        const trace = all(set).find(t => t.id === id);
        expect(trace?.key, id).toMatchObject({ kind: "long-handed-inserter", supply: "moving" });
    }
});

/** What the generator does with the config of a key: its lookup's outcome */
const generatorRuns = (config: Config) => cellOf(config, config.inserters[0])?.outcome !== "refused";
/** What the core's ordinary build does with the same config */
function coreRuns(config: Config): boolean {
    try {
        askPartsOfConfig(config, []);
        return true;
    } catch (error) {
        if (String(error).includes("picking up from a belt with") && String(error).includes("is not supported yet")) return false;
        throw error;
    }
}

testTraces(RECORDED_SETS.filter(set => !set.decides_admission).map(set => [set.name, kindTraces(set.name)] as const));

describe("the table of the belt pickups that the simulator runs", () => {
    const keysOf = (sets: readonly { name: string }[]) => new Map(sets.flatMap(set => kindTraces(set.name)).map(trace => [keyText(trace.key), trace.key] as const));

    test("its places are those of the sets, each once", () => {
        const text = ({ layout, lanes }: { layout: string; lanes: string }) => `${layout}, ${lanes}`;
        const places = BELT_PICKUP_PLACES.map(text);
        expect(new Set(places).size).toBe(places.length);
        expect(RECORDED_SETS.flatMap(set => set.places).map(text).sort()).toEqual([...places].sort());
        for (const set of RECORDED_SETS.filter(it => it.places.length > 0)) {
            expect(new Set(kindTraces(set.name).map(trace => text(trace.key))), set.name).toEqual(new Set(set.places.map(text)));
        }
    });

    test("its recorded keys are the keys of the recordings, each once", () => {
        const recorded = beltPickupRecordedKeys();
        const texts = recorded.map(beltPickupKeyText);
        expect(new Set(texts).size).toBe(texts.length);
        // of a set that is replayed in part, only the keys of that part are read here
        const read = recorded.filter(key => {
            const set = RECORDED_SETS.find(it => it.places.some(place => place.layout === key.layout && place.lanes === key.lanes))!;
            return REPLAY_ALL || set.everyday === null || `${BELT_TIERS[key.belt as KindBelt]}-s${key.stack}-`.startsWith(set.everyday.files);
        });
        expect(read.map(beltPickupKeyText).sort()).toEqual([...keysOf(RECORDED_SETS.filter(set => set.places.length > 0)).keys()].sort());
        // a set without a place of its own records keys of the other sets
        for (const key of keysOf(RECORDED_SETS.filter(set => set.places.length === 0)).keys()) expect(texts).toContain(key);
    });

    test("a key is admitted when, and only when, every recording that decides its admission matches", () => {
        // the files of the belts hold the recordings against the table: every recording is in one of them, and so is every
        // key and trace that the two lists of what does not match name
        const belt_files = Object.keys(BELT_FILES) as BeltFile[];
        for (const name of belt_files) expect(fs.readFileSync(`${__dirname}/belt-pickup-kinds-${name}.test.ts`, "utf8"), name).toContain(`testBelt("${name}");`);
        for (const set of ADMISSION_SETS) {
            const dealt_out = belt_files.flatMap(name => tracesOfFile(set, name).map(trace => trace.id));
            expect(dealt_out.sort(), set).toEqual(kindTraces(set).map(trace => trace.id).sort());
        }
        // and every recording of a key is in one file
        const file_of = new Map<string, BeltFile>();
        for (const name of belt_files) for (const { key } of ADMISSION_SETS.flatMap(set => tracesOfFile(set, name))) {
            expect(key.belt, name).toBe(BELT_FILES[name].belt);
            const text = keyText(key);
            expect(file_of.get(text) ?? name, text).toBe(name);
            file_of.set(text, name);
        }
        const recorded = new Set(beltPickupRecordedKeys().map(beltPickupKeyText));
        expect([...BELT_PICKUP_NOT_ADMITTED, ...BELT_PICKUP_KNOWN_MISMATCHES.map(mismatch => mismatch.key)].filter(text => !recorded.has(text))).toEqual([]);
        // a set that the everyday tests replay in part may leave out the recording of a mismatch
        const read_in_full = new Set(RECORDED_SETS.filter(set => set.decides_admission && (REPLAY_ALL || set.everyday === null)).map(set => set.name));
        const ids = new Set([...read_in_full].flatMap(set => kindTraces(set).map(trace => trace.id)));
        expect(BELT_PICKUP_KNOWN_MISMATCHES.filter(({ trace }) => !ids.has(trace) && (REPLAY_ALL || read_in_full.has(trace.split("/")[0])))).toEqual([]);
        // the run with every lane a dead end rebuilds an admitted build: a moving key that runs also runs backed up
        const only_moving = beltPickupRecordedKeys().filter(key => key.supply === "moving" && beltPickupKeyAdmitted(key))
            .map(key => ({ ...key, supply: "backed" as const })).filter(key => !beltPickupKeyAdmitted(key));
        expect(only_moving.map(beltPickupKeyText)).toEqual([]);
    });

    test("all recorded keys run in the generator and the core's ordinary build", () => {
        const near_of = new Map(ADMISSION_SETS.flatMap(set => kindTraces(set)).map(trace => [keyText(trace.key), trace.near] as const));
        const counts = { runs: 0, refused: 0 };
        for (const key of beltPickupRecordedKeys() as KindKey[]) {
            // a key whose recording is not read in the everyday tests: either lane may be the near one
            const config = configOfKey(key, near_of.get(keyText(key)) ?? 0);
            const expected = isLegacy(key) || keyAdmitted(key);
            expect([generatorRuns(config), coreRuns(config)], keyText(key)).toEqual([expected, expected]);
            counts[expected ? "runs" : "refused"]++;
        }
        expect(counts.refused).toBe(BELT_PICKUP_NOT_ADMITTED.length);
        expect(counts.runs + counts.refused).toBe(beltPickupRecordedKeys().length);
        expect(counts.runs).toBeGreaterThanOrEqual(1840);
    });

    describe("one config of each outcome through both", () => {
        const key = (fields: Partial<KindKey> = {}): KindKey => ({ kind: "bulk-inserter", quality: "normal", hand: 12, belt: "turbo-transport-belt", stack: 4, supply: "moving", layout: "side-straight", lanes: "both", ...fields });
        const config = (fields: Partial<KindKey>, change: (config: Config) => void = () => {}) => {
            const made = configOfKey(key(fields), 0);
            change(made);
            return made;
        };
        const inserter = (made: Config) => made.inserters[0] as Config["inserters"][number] & { source: { near_lane?: number; pickup_layout?: string; pickup_length?: number } };
        /** A gear assembler fed by the inserter, with no filter, from a moving turbo belt of the two items; it takes iron plates only */
        const machineFed = (prototype: string, quality: string, items: [string, string] = ["iron-plate", "copper-plate"], fields: object = {}): Config => ConfigSchema.parse({
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: items.map(name => ({ ingredient: itemRef(name), stack_size: 4, lane_end: { kind: "infinite" } })) }],
            inserters: [
                { id: 1, source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "side-straight" }, sink: { type: "machine", id: 1 }, prototype, quality, ...fields },
                { id: 9, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 9 } },
            ],
            chests: [{ id: 9, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
        }) as Config;
        const excludes_copper = { filters: [{ name: "copper-plate", quality: "normal" }], filter_mode: "blacklist" };
        test("a static blacklist carries only the accepted far-lane item and deposits it", () => {
            const made = machineFed("stack-inserter", "legendary", ["copper-plate", "iron-plate"], excludes_copper);
            expect(() => validateConfig(made)).not.toThrow();
            const inserter = "inserter:1";
            const steps: PartStep[] = [
                { seed_fed: { inserter, lane: 0, dead_end: true, stacks: [[32, 4], [96, 4], [160, 4], [224, 4]] } },
                { seed_fed: { inserter, lane: 1, dead_end: true, stacks: [[32, 4], [96, 4], [160, 4], [224, 4]] } },
                ...Array.from({ length: 90 }, (): PartStep => ({ tick: {} })),
                { input: { machine: "machine:1", item: { name: "iron-plate", quality: "normal" } } },
                { line: { inserter, lane: 0 } },
            ];
            let result: ReturnType<typeof askPartsOfConfig> | undefined;
            expect(() => { result = askPartsOfConfig(made, steps); }).not.toThrow();
            expect(result?.build.inserters.find(arm => arm.id === inserter)?.hands).toEqual([{ item: { name: "iron-plate", quality: "normal" }, hand: 16 }]);
            expect(result?.answers.at(-2)).toBeGreaterThan(0);
            expect(result?.answers.at(-1)).toHaveLength(4);
        });

        test("a static blacklist uses the non-legacy belt pickup cell", () => {
            const fast = machineFed("fast-inserter", "normal", undefined, excludes_copper);
            // in front of an underground exit with a belt that goes on
            const basic = machineFed("inserter", "rare", ["copper-plate", "iron-plate"], excludes_copper);
            basic.inserters[0].source = { type: "belt", id: 1, near_lane: 1, pickup_length: 0.5, pickup_layout: "front-exit" };
            expect(generatorRuns(fast)).toBe(true);
            expect(() => askPartsOfConfig(fast, [])).not.toThrow();
            expect(cellOf(basic, basic.inserters[0])).toMatchObject({ outcome: "refused", reason: "not recorded" });
            expect(generatorRuns(basic)).toBe(false);
            expect(() => askPartsOfConfig(basic, [])).toThrow(/picking up from a belt/);
        });

        test("a static blacklist preserves the near-lane order and leaves an all-excluded arm idle", () => {
            const made = machineFed("stack-inserter", "legendary", ["copper-cable", "iron-plate"]);
            made.machines[0].recipe = { name: "electronic-circuit", quality: 'normal' };
            made.setpoint.item = { name: "electronic-circuit", quality: "normal" };
            const arm = made.inserters[0];
            const items = () => {
                const registry = createEntityRegistryFromConfig(made);
                const built = registry.getEntityByIdOrThrow(EntityId.forInserter(1));
                assertIsInserter(built);
                const core = askPartsOfConfig(made, []).build.inserters.find(candidate => candidate.id === "inserter:1");
                return [[...built.filtered_items], core?.hands.map(hand => hand.item)];
            };
            expect(items()).toEqual([[{ name: "copper-cable", quality: "normal" }, { name: "iron-plate", quality: "normal" }], [{ name: "copper-cable", quality: "normal" }, { name: "iron-plate", quality: "normal" }]]);
            arm.filter_mode = "blacklist";
            for (const filters of [["stone"], []]) {
                arm.filters = filters.map(name => itemRef(name));
                expect(items()).toEqual([[{ name: "copper-cable", quality: "normal" }, { name: "iron-plate", quality: "normal" }], [{ name: "copper-cable", quality: "normal" }, { name: "iron-plate", quality: "normal" }]]);
            }
            made.belts.push({ ...made.belts[0], id: 2 });
            made.inserters.push({ ...arm, id: 2, source: { ...arm.source, id: 2 }, filters: undefined, filter_mode: undefined });
            arm.filters = [{ name: "copper-cable", quality: "normal" }, { name: "iron-plate", quality: "normal" }];
            expect(() => validateConfig(made)).not.toThrow();
            expect(items()).toEqual([[], []]);
            const steps: PartStep[] = Array.from({ length: 60 }, (_, tick) => ({ pickup: { inserter: "inserter:1", tick } }));
            const idle = askPartsOfConfig(made, steps);
            expect(idle.answers).toEqual(steps.map(() => expect.objectContaining({ item: null, quantity: 0 })));
            arm.filter_mode = undefined;
            arm.filters = [{ name: "stone", quality: "normal" }];
            expect(() => createEntityRegistryFromConfig(made)).toThrow(/not a valid item/);
            expect(() => askPartsOfConfig(made, [])).toThrow('filter Item "Stone" (normal quality) is not taken');
        });

        test("a static blacklist lets only reachable cargo into a rocket silo", () => {
            const made = machineFed("stack-inserter", "legendary", ["iron-plate", "rocket-fuel"], {
                id: 7, sink: { type: "chest", id: 3 }, filter_mode: "blacklist", filters: [{ name: "rocket-fuel", quality: "normal" }],
                overrides: { enable_control: { mode: "ALWAYS" } },
            });
            made.inserters.push({ id: 8, source: { type: "chest", id: 8 }, sink: { type: "machine", id: 1 } });
            made.belts[0].lanes.forEach(lane => { lane.lane_end = { kind: "dead_end" }; });
            made.chests!.push({ id: 3, type: "rocket-silo", recipe_quality: "normal" },
                { id: 8, type: "infinity-chest", item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] });
            expect(() => validateConfig(made)).not.toThrow();
            expect(itemsPutInto(made, 3, { machineOutputs: () => [], beltItems: () => [{ name: "iron-plate", quality: "normal" }, { name: "rocket-fuel", quality: "normal" }] })).toEqual([{ name: "iron-plate", quality: "normal" }]);
            const steps = Array.from({ length: 12 }, (): PartStep => ({ tick: {} }));
            steps.push({ container: { container: "chest:3", item: { name: "iron-plate", quality: "normal" } } });
            let result: ReturnType<typeof askPartsOfConfig> | undefined;
            const cargo = { ...made, machines: [], inserters: [made.inserters[0]] };
            expect(() => { result = askPartsOfConfig(cargo, steps, { configured_controls: true }); }).not.toThrow();
            expect(result?.build.inserters[0].hands).toEqual([{ item: { name: "iron-plate", quality: "normal" }, hand: 16 }]);
            expect(result?.answers.at(-1)).toBe(16);
            made.inserters[0].filters = [{ name: "stone", quality: "normal" }];
            expect(() => validateConfig(made)).toThrow(/feeds the rocket silo's recipe/);
            expect(() => askPartsOfConfig(made, [])).toThrow("Item \"Rocket fuel\" (normal quality) into a rocket silo's input slots");
        });

        test.each(["steel-chest", "wooden-chest", "passive-provider-chest", "infinity-chest"] as const)(
            "a blacklist supplies a %s with the one item it keeps", prototype => {
                const infinity = prototype === "infinity-chest";
                const made = machineFed("stack-inserter", "legendary", ["iron-plate", "copper-plate"], {
                    ...excludes_copper, sink: { type: "chest", id: 3 }, overrides: { enable_control: { mode: "ALWAYS" } },
                });
                made.belts[0].lanes.forEach(lane => { lane.lane_end = { kind: "dead_end" }; });
                made.chests!.push(infinity
                    ? { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: false }
                    : { id: 3, type: "buffer-chest", prototype, item_filter: { name: "iron-plate", quality: "normal" }, storage_size: prototype === "wooden-chest" ? 16 : 48 });
                made.inserters.push({ id: 2, source: { type: "chest", id: 3 }, sink: { type: "machine", id: 1 } });
                expect(() => validateConfig(ConfigSchema.parse(made))).not.toThrow();
                expect(itemsPutInto(made, 3, { machineOutputs: () => [], beltItems: () => [{ name: "iron-plate", quality: "normal" }, { name: "copper-plate", quality: "normal" }] })).toEqual([{ name: "iron-plate", quality: "normal" }]);
                const steps = Array.from({ length: 12 }, (): PartStep => ({ tick: {} }));
                steps.push({ container: { container: "chest:3", item: { name: "iron-plate", quality: "normal" } } });
                const handed_off = infinity ? configForSimulator(made) : made;
                const placement = { ...handed_off, machines: [], inserters: [handed_off.inserters[0]] };
                const built = askPartsOfConfig(placement, steps, { configured_controls: true });
                expect(built.build.inserters.find(arm => arm.id === "inserter:1")?.hands).toEqual([{ item: { name: "iron-plate", quality: "normal" }, hand: 16 }]);
                expect(built.answers.at(-1)).toBe(16);
                if (infinity) {
                    made.inserters[0].filters = [];
                    expect(beltPickupSinkRefusal(made)?.inserters[0]).toMatchObject({ reason: "items", chest_kind: "several" });
                    expect(() => validateConfig(made)).toThrow(/gets iron plate and copper plate/);
                    expect(() => askPartsOfConfig(configForSimulator(made), [])).toThrow(/infinity chest/);
                    made.inserters[0].filters = [{ name: "copper-plate", quality: "normal" }, { name: "iron-plate", quality: "normal" }];
                    expect(() => ConfigSchema.parse(made)).not.toThrow();
                    expect(beltPickupSinkRefusal(made)?.inserters[0]).toMatchObject({ reason: "items", chest_kind: "no-item" });
                    expect(() => validateConfig(made)).toThrow(/gets no item/);
                    expect(() => createEntityRegistryFromConfig(made)).toThrow(/gets no item/);
                    expect(() => askPartsOfConfig(configForSimulator(made), [])).toThrow(/buffer|infinity chest/);
                } else {
                    made.inserters[0].filters = [{ name: "iron-plate", quality: "normal" }];
                    expect(beltPickupSinkRefusal(made)?.inserters[0]).toMatchObject({ reason: "items", chest_item: { name: "iron-plate", quality: "normal" } });
                    expect(() => createEntityRegistryFromConfig(made)).toThrow(/holds iron plate/);
                    expect(() => askPartsOfConfig(made, [])).toThrow('inserter:1: Item "Copper plate" (normal quality) reaches chest:3, which holds Item "Iron plate" (normal quality)');
                }
            },
        );

        test.each([false, true])("a static blacklist controls the nutrients route through a buffer: %s", through_buffer => {
            const made = ConfigSchema.parse({
                setpoint: { item: { name: "jelly", quality: "normal" }, items_per_second: 1, copies: 1 },
                machines: [{ id: 1, recipe: { name: "jellynut-processing", quality: 'normal' as const }, prototype: "biochamber", crafting_speed: 2, productivity: 0 }],
                belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "nutrients", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 4 }] }],
                chests: [
                    { id: 2, type: "infinity-chest", item_filter: [{ item_name: { name: "jellynut", quality: "normal" }, request_count: 100 }] },
                    { id: 9, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
                    ...(through_buffer ? [{ id: 3, type: "buffer-chest", prototype: "steel-chest", item_filter: { name: "nutrients", quality: "normal" }, storage_size: 48 }] : []),
                ],
                inserters: [
                    { id: 1, source: { type: "belt", id: 1 }, sink: { type: through_buffer ? "chest" : "machine", id: through_buffer ? 3 : 1 },
                        filter_mode: "blacklist", filters: [{ name: "stone", quality: "normal" }] },
                    { id: 2, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 } },
                    { id: 9, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 9 } },
                    ...(through_buffer ? [{ id: 3, source: { type: "chest", id: 3 }, sink: { type: "machine", id: 1 } }] : []),
                ],
            });
            expect(() => validateConfig(made)).not.toThrow();
            const hands = askPartsOfConfig(made, []).build.inserters.find(arm => arm.id === "inserter:1")?.hands;
            expect(hands).toEqual([{ item: { name: "nutrients", quality: "normal" }, hand: 16 }]);
            made.inserters[0].filters = [{ name: "nutrients", quality: "normal" }];
            expect(validateInserterCoverage(made)).toContainEqual(expect.objectContaining({ kind: "missing_input_inserter", item_name: { name: "nutrients", quality: "normal" } }));
            if (through_buffer) {
                expect(() => askPartsOfConfig(made, [])).toThrow("Inserter 1's blacklist excludes every item on Belt 1. No item reaches Chest 3.");
                const { build } = askPartsOfConfig(made, [], { any_belt_pickup: true });
                expect(build.inserters.find(arm => arm.id === "inserter:1")?.hands).toEqual([]);
                return;
            }
            expect(askPartsOfConfig(made, []).build.inserters.find(arm => arm.id === "inserter:1")?.hands).toEqual([]);
        });
        const cases: [name: string, config: Config, runs: boolean, outcome: string][] = [
            ["recorded and admitted", config({}), true, "admitted"],
            ["rare long-handed, moving, belt stack 2", config({ kind: "long-handed-inserter", quality: "rare", hand: 4, stack: 2 }), true, "admitted"],
            ["a hand that was not recorded", config({ hand: 11 }), true, "hand not recorded"],
            ["an override above the research hand", config({ kind: "stack-inserter", hand: 20 }), true, "hand not recorded"],
            ["a hand that the item's stack size cuts to a recorded one", config({ hand: 20 }, made => {
                made.belts[0].lanes.forEach(lane => { lane.ingredient = { name: "water-barrel", quality: "normal" }; });
                made.inserters[0].filters = [{ name: "water-barrel", quality: "normal" }];
                (made.chests![0] as { item_filter: ItemRef }).item_filter = itemRef("water-barrel");
                made.setpoint.item = { name: "water-barrel", quality: "normal" };
            }), true, "admitted"],
            ["a hand not recorded in front of an entrance", config({ quality: "uncommon", hand: 11, belt: "transport-belt", stack: 1, supply: "backed", layout: "front-entrance" }), true, "hand not recorded"],
            ["the far lane alone over the hood of an underground exit", config({ kind: "inserter", quality: "rare", hand: 4, belt: "fast-transport-belt", stack: 1, layout: "over-hood-exit", lanes: "far" }), true, "admitted"],
            ["the far lane alone of a straight transport belt with a normal basic inserter", config({ kind: "inserter", hand: 4, belt: "transport-belt", lanes: "far" }), true, "admitted"],
            ["both lanes at an underground exit with a normal basic inserter", config({ kind: "inserter", hand: 4, belt: "transport-belt", stack: 1, layout: "side-exit" }), true, "admitted"],
            ["two belt stack sizes on the two lanes", config({}, made => { made.belts[0].lanes[1]!.stack_size = 2; }), false, "refused"],
            ["a moving belt in front of an underground exit", config({}, made => { inserter(made).source.pickup_layout = "front-exit"; inserter(made).source.pickup_length = 0.5; }), false, "refused"],
            ["in front of an underground exit, where the belt ends", config({ supply: "backed", layout: "front-exit" }), true, "admitted"],
            ["the same with a long-handed inserter and a belt that goes on", config({ kind: "long-handed-inserter", hand: 4, layout: "front-exit" }), false, "refused"],
            ["the same with two unknown lane ends", config({ supply: "backed", layout: "front-exit" }, made => { made.belts[0].lanes.forEach(lane => { lane.lane_end = { kind: "unknown" }; }); }), false, "refused"],
            ["in front of an underground entrance", config({ belt: "express-transport-belt", stack: 3, layout: "front-entrance" }), true, "admitted"],
            ["both lanes over the hood of an underground exit", config({ kind: "inserter", quality: "rare", hand: 4, belt: "fast-transport-belt", stack: 1, layout: "over-hood-exit" }), true, "admitted"],
            ["an underground side with a rare inserter", config({ quality: "rare", layout: "side-exit" }), true, "admitted"],
            ["rare long-handed with mixed lane ends", config({ kind: "long-handed-inserter", quality: "rare", hand: 4, stack: 2, supply: "backed" },
                made => { made.belts[0].lanes[1]!.lane_end = { kind: "infinite" }; }), false, "refused"],
            // no recording has one lane backed up and the other moving: the hand differs from both uniform supplies
            ["two lanes with stated ends that differ, of a pickup that runs with each supply", config({ kind: "fast-inserter", quality: "legendary", hand: 4, belt: "fast-transport-belt", stack: 1, supply: "backed" },
                made => { made.belts[0].lanes[1]!.lane_end = { kind: "infinite" }; }), false, "refused"],
            ["a hand of 1 on one lane", config({ kind: "inserter", quality: "normal", hand: 1, supply: "backed", lanes: "near" }), true, "admitted"],
            ["rare long-handed with two unknown lane ends", config({ kind: "long-handed-inserter", quality: "rare", hand: 4, stack: 2, supply: "backed" },
                made => { made.belts[0].lanes.forEach(lane => { lane.lane_end = { kind: "unknown" }; }); }), true, "admitted"],
            ["an item on one lane with no near lane named: lane 1 is the near one", config({ kind: "long-handed-inserter", quality: "legendary", hand: 4, lanes: "near" },
                made => { delete inserter(made).source.near_lane; }), true, "admitted"],
            ["the same with the item on lane 2, the far lane", config({ kind: "long-handed-inserter", quality: "legendary", hand: 4, lanes: "far" },
                made => { delete inserter(made).source.near_lane; }), true, "admitted"],
            // a machine that takes one of the belt's two items, and no filter: the item on one lane
            ["two items on the belt, of which its machine takes one", machineFed("fast-inserter", "normal"), true, "admitted"],
            ["the same with a legendary long-handed inserter and the far lane's item", machineFed("long-handed-inserter", "legendary", ["copper-plate", "iron-plate"]), true, "admitted"],
            ["the same with a legendary long-handed inserter and the near lane's item", machineFed("long-handed-inserter", "legendary"), true, "admitted"],
            // legacy support: the legendary stack inserter beyond what was recorded for the others
            ["the legendary stack inserter with two items and no filter", config({ kind: "stack-inserter", quality: "legendary", hand: 16 }, made => {
                made.belts[0].lanes[1]!.ingredient = { name: "copper-plate", quality: "normal" };
                delete made.inserters[0].filters;
            }), true, "legacy"],
            ["the legendary stack inserter at an underground exit, over the hood", config({ kind: "stack-inserter", quality: "legendary", hand: 20, stack: 2 },
                made => { inserter(made).source.pickup_layout = "over-hood-exit"; inserter(made).source.pickup_length = 0.5; }), true, "legacy"],
        ];
        test.each(cases)("%s", (_name, made, runs, outcome) => {
            expect(cellOf(made, made.inserters[0])?.outcome).toBe(outcome);
            expect([generatorRuns(made), coreRuns(made)]).toEqual([runs, runs]);
        });

        test("a lane that states no end: the generator judges both supplies, and the core gets the end that the lane's role gives", () => {
            const unstated = (fields: Partial<KindKey>) => config(fields, made => { made.belts[0].lanes.forEach(lane => { delete lane.lane_end; }); });
            for (const fields of [{}, { kind: "long-handed-inserter", quality: "rare", hand: 4, stack: 2 }, { layout: "front-exit" }] as Partial<KindKey>[]) {
                const runs = unstated(fields);
                expect(generatorRuns(runs)).toBe(true);
                // the raw build has no end for the lane; the config the core is sent states it (configForSimulator)
                expect(() => coreRuns(runs)).toThrow("whose end the config does not state");
                const resolved = configForSimulator(runs);
                expect(resolved.belts[0].lanes.every(lane => lane.lane_end !== undefined)).toBe(true);
                expect(coreRuns(resolved)).toBe(true);
            }
        });

        test.each([["the near lane", 0], ["the far lane", 1]] as const)("an infinite end beside a lane that states no end, %s unstated: the unstated end is a dead end, so the two differ", (_name, unstated) => {
            // a legendary fast inserter with hand 4 on a fast belt of belt stack 1 runs with each supply on both lanes
            const fed = (lanes: object[]) => ConfigSchema.parse({
                setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
                machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
                belts: [{ id: 1, type: "fast-transport-belt", lanes: lanes.map(lane => ({ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, ...lane })) }],
                inserters: [{ id: 1, source: { type: "belt", id: 1, near_lane: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", quality: "legendary", stack_size: 4 }],
            }) as Config;
            const registryRuns = (made: Config) => {
                try { createEntityRegistryFromConfig(made); return true; } catch (error) {
                    if (String(error).includes("is not supported yet")) return false;
                    throw error;
                }
            };
            const through = (made: Config) => [generatorRuns(made), registryRuns(made), coreRuns(configForSimulator(made))];
            const infinite = { lane_end: { kind: "infinite" } };
            expect(through(fed([infinite, infinite]))).toEqual([true, true, true]);
            const mixed = fed(unstated === 0 ? [{}, infinite] : [infinite, {}]);
            expect(configForSimulator(mixed).belts[0].lanes.map(lane => lane.lane_end?.kind)).toEqual(unstated === 0 ? ["dead_end", "infinite"] : ["infinite", "dead_end"]);
            expect(through(mixed)).toEqual([false, false, false]);
            expect(cellOf(mixed, mixed.inserters[0])).toMatchObject({ outcome: "refused", reason: "not recorded" });
        });

        test.each([["the near lane", 0], ["the far lane", 1]] as const)("an end stated as unknown beside a dead end, %s unknown: the two may differ, so it is refused", (_name, unknown) => {
            const lane = (kind: string) => ({ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, lane_end: { kind } });
            const fed = (kinds: string[]) => ConfigSchema.parse({
                setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
                machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
                belts: [{ id: 1, type: "fast-transport-belt", lanes: kinds.map(lane) }],
                inserters: [{ id: 1, source: { type: "belt", id: 1, near_lane: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", quality: "legendary", stack_size: 4 }],
            }) as Config;
            const through = (made: Config) => {
                const registry = () => {
                    try { createEntityRegistryFromConfig(made); return true; } catch (error) {
                        if (String(error).includes("is not supported yet")) return false;
                        throw error;
                    }
                };
                return { generator: generatorRuns(made), registry: registry(), core: coreRuns(configForSimulator(made)) };
            };
            // both lanes unknown: each supply is judged, and both run
            expect(through(fed(["unknown", "unknown"]))).toEqual({ generator: true, registry: true, core: true });
            const mixed = fed(unknown === 0 ? ["unknown", "dead_end"] : ["dead_end", "unknown"]);
            expect(through(mixed)).toEqual({ generator: false, registry: false, core: false });
            expect(cellOf(mixed, mixed.inserters[0])).toMatchObject({ outcome: "refused", reason: "not recorded" });
            const beside_infinite = fed(unknown === 0 ? ["unknown", "infinite"] : ["infinite", "unknown"]);
            expect(through(beside_infinite)).toEqual({ generator: false, registry: false, core: false });
        });

        test.each([["the export lane far", 0], ["the export lane near", 1]] as const)("Check leaves an infinite end beside an export lane as it is, %s: a legendary bulk inserter, hand 12, turbo belt stack 4", (_name, ordinary) => {
            const lanes = [0, 1].map(at => ({ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, ...(at === ordinary ? { lane_end: { kind: "infinite" } } : { consumption_per_second: 2 }) }));
            const made = ConfigSchema.parse({
                setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
                machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
                belts: [{ id: 1, type: "turbo-transport-belt", strategy: "export", lanes }],
                inserters: [
                    { id: 1, source: { type: "belt", id: 1, near_lane: 1 }, sink: { type: "machine", id: 1 }, prototype: "bulk-inserter", quality: "legendary", stack_size: 12 },
                    { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 } },
                ],
                chests: [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: { name: "iron-gear-wheel", quality: "normal" } }],
            }) as Config;
            expect(generatorRuns(made)).toBe(true);
            expect(() => validateConfig(made)).not.toThrow();
        });

        // a lane with a consumption has an infinite end where it states none (lane-facts.ts)
        const exported = { consumption_per_second: 2 };
        const ended = (kind: string) => ({ lane_end: { kind } });
        test.each([
            ["a dead end beside an export lane", [ended("dead_end"), exported], false],
            ["an export lane beside a dead end", [exported, ended("dead_end")], false],
            ["a lane that states no end beside an export lane", [{}, exported], false],
            ["an export lane beside a lane that states no end", [exported, {}], false],
            ["an infinite end beside an export lane", [ended("infinite"), exported], true],
            ["an export lane beside an infinite end", [exported, ended("infinite")], true],
            ["two export lanes", [exported, exported], true],
        ] as const)("an export lane's end is infinite: %s", (_name, lanes, runs) => {
            const made = ConfigSchema.parse({
                setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
                machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
                belts: [{ id: 1, type: "fast-transport-belt", strategy: "export", lanes: lanes.map(lane => ({ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, ...lane })) }],
                inserters: [{ id: 1, source: { type: "belt", id: 1, near_lane: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", quality: "legendary", stack_size: 4 }],
            }) as Config;
            // the schema keeps a lane's consumption only on an export belt
            expect(made.belts[0].lanes.map(lane => "consumption_per_second" in lane)).toEqual(lanes.map(lane => lane === exported));
            const registryRuns = () => {
                try { createEntityRegistryFromConfig(made); return true; } catch (error) {
                    if (String(error).includes("is not supported yet")) return false;
                    throw error;
                }
            };
            expect({ generator: generatorRuns(made), registry: registryRuns(), core: coreRuns(configForSimulator(made)) }).toEqual({ generator: runs, registry: runs, core: runs });
        });
    });
});

describe("a chest that fills stops the hand, and the fill finds the state that repeats", () => {
    interface Fill { report: { end: string; period: number | null; ticks: number } }
    const cases: [kind: string, quality: string, hand: number][] = [["bulk-inserter", "normal", 12], ["fast-inserter", "normal", 4], ["stack-inserter", "normal", 16], ["stack-inserter", "legendary", 16]];
    test.each(cases)("%s, %s", (kind, quality, hand) => {
        const config = configOfKey({ kind, quality, hand, belt: "turbo-transport-belt", stack: 4, supply: "backed", layout: "side-straight", lanes: "both" }, 0);
        const [fill] = askPartsOfConfig(config, [{ fill: { held: [] } }]).answers as [Fill];
        expect(fill.report).toMatchObject({ end: "repeat", period: 1 });
    });
});

describe("regressions, each tied to the held counts and departure samples of its traces", () => {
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
    /** The traces of these ids, read whether or not the everyday tests replay their files */
    const tracesOf = (ids: string[]) => ids.map(id => {
        const file = path.join(game_fixture_paths.KINDS, `${path.dirname(id)}.json.zst`);
        return committedTraces(file).find(trace => trace.id === id)!;
    });
    test("the arm turns a millionth of a turn an update further than its prototype says", () => {
        expectMatches(tracesOf([
            // the basic inserter comes to its drop an update earlier
            "underground-one-lane/transport-s4-moving-l1-entrance/0", "straight-one-lane/express-s3-moving-l1/0", "underground-one-lane/fast-s1-backed-l1-exit/0",
            // it comes back from its drop to the next stack an update earlier
            "two-items-keep/express-s3-moving-ltwo-k2of240in480/0",
            // the epic one is at the stack in time to take a third item
            "underground-one-lane/fast-s1-backed-l1-exit/6",
            // a bulk inserter that would come back too early if the arm turned 3.2 millionths further
            "straight-one-lane/express-s4-moving-l1/30",
        ]));
    });
    test("a hand whose stack is gone looks for the next one in the update after", () => {
        // the sink stops taking the item that the hand goes for, or takes it again
        expectMatches(tracesOf([
            "two-items-keep/fast-s3-moving-ltwo-exit-k2of240in480/2", "two-items-keep/turbo-s4-moving-ltwo-exit-k2of240in480/12",
            "in-line-two-items-keep/turbo-s4-moving-ltwo-over-hood-exit-k1of240in480/6", "in-line-two-items-keep/turbo-s4-moving-ltwo-over-hood-exit-k1of240in480/10",
        ]));
    });
    test("a hand beside the belt's tile whose stack is gone looks for the next one at once", () => {
        // an uncommon and a rare stack inserter at the open side of a bend
        expectMatches(tracesOf([
            "bends/turbo-s4-moving-lboth-bend-right-open-side-mirrored/21", "bends/turbo-s4-moving-lboth-bend-right-open-side-mirrored/22",
            "start-phase/turbo-s4-moving-lboth-bend-left-open-side-w405/21",
        ]));
    });
    test("a stack at a bend stands on whole units of its lane's arc", () => {
        expectMatches(tracesOf([
            "bends/turbo-s4-moving-lboth-bend-right-upstream/1", "bends/turbo-s4-moving-lboth-bend-right-upstream/16", "bends/turbo-s4-moving-lboth-bend-right-upstream/21",
            "bends/turbo-s4-backed-l2-bend-left-upstream/2", "bends/turbo-s4-moving-l2-bend-left-open-side/0",
            // on the inner lane
            "bends/turbo-s4-moving-l1-bend-left-open-side/6", "bends/turbo-s4-moving-l1-bend-left-open-side/8", "start-phase/turbo-s4-moving-l1-bend-left-open-side-w401/17",
        ]));
    });
    test("the arm is at a stack only when each of its two movements has less than one update to go", () => {
        // over the hood of an exit and in front of an entrance
        expectMatches(tracesOf([
            "in-line-one-item/fast-s1-moving-l1-over-hood-exit/6", "in-line-one-item/fast-s1-moving-l1-over-hood-exit/14", "in-line-one-item/fast-s2-moving-lboth-over-hood-exit/30",
            "in-line-one-item/fast-s2-moving-lboth-over-hood-exit/40", "in-line-one-item/transport-s1-moving-lboth-front-entrance/6", "in-line-one-item/transport-s1-backed-lboth-front-entrance/32",
        ]));
    });
    test("a hand that is not full does not leave while it goes for a stack", () => {
        expectMatches(tracesOf(["underground-both-lanes/transport-s1-moving-lboth-exit/0"]));
    });
    test("the energy that an inserter uses standing still adds to what its arm can use in an update", () => {
        // a rare long-handed inserter comes to a stack an update earlier
        expectMatches(tracesOf([1, 2, 3, 4].map(stack => `two-items-keep/transport-s${stack}-moving-ltwo-exit-k2of240in480/15`)));
        // one that would come too early with 0.0022 tiles of motion instead of 0.0013
        expectMatches(tracesOf(["straight-one-lane/turbo-s3-moving-l2/14"]));
    });
    test("the legendary stack inserter stays with the stack it goes for", () => {
        expectMatches(tracesOf(["matrix/fast-s2-backed-lboth/52", "matrix/fast-s2-backed-lboth/53"]));
    });
});

afterAll(() => {
    const legacy_file = process.env.BELT_PICKUP_LEGACY_SAMPLES;
    if (legacy_file) {
        const samples: string[] = [];
        for (const trace of ADMISSION_SETS.flatMap(set => all(set, t => knownMismatchOf(t) !== undefined))) {
            let sample = 0;
            replayKindTrace(trace, {}, observation => samples.push(JSON.stringify([trace.id, ++sample, observation])));
        }
        fs.writeFileSync(legacy_file, samples.join("\n") + "\n");
    }
    const file = process.env.BELT_PICKUP_KINDS_REPORT;
    if (!file) return;
    const rows = [REPORT_HEADER, ...KIND_SETS.flatMap(set => kindTraces(set).map(reportRow))];
    fs.writeFileSync(file, rows.join("\n") + "\n");
}, 600_000);
