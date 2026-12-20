// The belt-pickup recordings of every inserter kind, replayed on the core's tick (the fixture and how it is cut:
// tests/game/mechanics/belt-pickup/fixtures/kinds/README.md). A replay seeds each lane with the stacks of sample 0 and
// then, for each update u from 0: sets the control (a window trace), feeds each stack first seen in sample u + 1, empties
// the sink chest, ticks the core once and reads it. The read after update u is held against sample u + 1. The replay
// is given no grab tick, swing length, drop tick or delivered size: only the arrivals and the control.
import fs from "fs";
import path from "path";
import { itemRef } from "../../../src/data/item-ref";
import { ConfigSchema } from "../../../src/config/schema";
import type { Config } from "../../../src/config";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { readCommittedJson } from "../../committed-data.cjs";
import { askPartsOfConfig, type PartHand, type PartStep } from "../core-part";

export const KIND_SETS = ["matrix", "underground", "one-lane", "window", "start-phase", "sparse"] as const;
export type KindSet = typeof KIND_SETS[number];

export interface KindKey {
    kind: string; quality: string; hand: number; belt: string; stack: number;
    supply: "moving" | "backed"; layout: "side-straight" | "side-entrance" | "side-exit"; lanes: "both" | "near" | "far";
}

export interface KindTrace {
    id: string;
    key: KindKey;
    settings: { warmup: number; feed_every: number; window: [number, number] | null };
    near: 0 | 1;
    speed: number;
    own: [number, number];
    watched: [number, number];
    last: number;
    held: number[];
    /** per sample, per lane: position, count, position, count, ... from the lane's end upstream */
    lines: number[][][];
    feeds: [update: number, lane: number, position: number, count: number][];
    hands: [first_grab: number, final_grab: number, departure: number, delivery: number, size: number][];
    clipped: [first_grab: number, last_grab: number, held: number] | null;
    open?: number[];
}

/**
 * The samples between a recording's departure marker and the core's swing entry: the game's departure sample d is the
 * core's swing entered in tick d + DEPARTURE_OFFSET. One constant for every trace, taken from the legendary stack
 * inserter's matrix traces (the fixture's README).
 */
export const DEPARTURE_OFFSET = 0;

const IRON = itemRef("iron-plate");
const OTHER = itemRef("copper-plate");

export function kindFiles(set: KindSet): string[] {
    const folder = path.join(game_fixture_paths.KINDS, set);
    return fs.readdirSync(folder).filter(name => name.endsWith(".json.zst")).sort().map(name => path.join(folder, name));
}

export function readKindTraces(file: string): KindTrace[] {
    return (readCommittedJson(file) as { traces: KindTrace[] }).traces;
}

const loaded = new Map<KindSet, KindTrace[]>();
export function kindTraces(set: KindSet): KindTrace[] {
    if (!loaded.has(set)) loaded.set(set, kindFiles(set).flatMap(readKindTraces));
    return loaded.get(set)!;
}

export function keyText(key: KindKey): string {
    return `${key.quality} ${key.kind} hand ${key.hand}, ${key.belt} stack ${key.stack}, ${key.supply}, ${key.layout}, ${key.lanes}`;
}

/** The config of a trace's key: one belt, the inserter beside it, a chest as the sink */
export function configOfKey(key: KindKey, near: 0 | 1): Config {
    const fed = (lane: number) => key.lanes === "both" || (key.lanes === "near") === (lane === near);
    const lanes = [0, 1].map(lane => ({ ingredient: fed(lane) ? IRON : OTHER, stack_size: key.stack, lane_end: { kind: key.supply === "backed" ? "dead_end" : "infinite" } }));
    return ConfigSchema.parse({
        setpoint: { item: IRON, items_per_second: 1, copies: 1 },
        machines: [],
        belts: [{ id: 1, type: key.belt, lanes }],
        inserters: [{ id: 1, source: { type: "belt", id: 1, near_lane: near + 1, pickup_length: key.layout === "side-straight" ? 1 : 0.5, pickup_layout: key.layout },
            sink: { type: "chest", id: 1 }, prototype: key.kind, quality: key.quality, stack_size: key.hand, filters: [IRON] }],
        chests: [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: IRON, prototype: "steel-chest" }],
    }) as Config;
}

export interface Difference { sample: number; what: "lane stock" | "held count" | "departure" | "feed"; core: string; game: string }
export interface Replayed { first: Difference | null; held: number[]; swings: (number | null)[]; reach: number[] }

const INSERTER = "inserter:1", CHEST = "chest:1";

/** The departure the samples of a trace expect: of sample s, the swing entry of the hand that is in its swing to the sink */
export function expectedSwings(trace: KindTrace): (number | null | undefined)[] {
    const out: (number | null | undefined)[] = new Array(trace.last + 1).fill(null);
    for (const [, , departure, delivery] of trace.hands) for (let s = departure; s < delivery; s++) out[s] = departure + DEPARTURE_OFFSET;
    // a hand the trace ends in has no delivery: no departure is asserted from its first grab on
    if (trace.clipped) for (let s = trace.clipped[0]; s <= trace.last; s++) out[s] = undefined;
    return out;
}

/** Replays a trace on the core and finds the first sample that differs from the recording */
export function replayKindTrace(
    trace: KindTrace,
    options: Record<string, unknown> = {},
    observe?: (sample: { feed: unknown[]; held: number; lanes: unknown[]; swing?: number | null }) => void,
): Replayed {
    const steps: PartStep[] = [];
    const dead_end = trace.key.supply === "backed";
    const pairs = (flat: number[]) => Array.from({ length: flat.length / 2 }, (_, k) => [flat[2 * k], flat[2 * k + 1]]);
    trace.lines[0].forEach((flat, lane) => steps.push({ seed_fed: { inserter: INSERTER, lane, dead_end, stacks: pairs(flat) } }));
    const feeds_of = new Map<number, KindTrace["feeds"]>();
    for (const feed of trace.feeds) feeds_of.set(feed[0], [...(feeds_of.get(feed[0]) ?? []), feed]);
    const at: number[] = [], fed_at: number[][] = [];
    for (let u = 0; u < trace.last; u++) {
        if (trace.open && (u === 0 || trace.open[u] !== trace.open[u - 1])) {
            steps.push({ control: { inserter: INSERTER, enabled: trace.open[u] === 1, looks_ahead: false, game_clock: true } });
        }
        fed_at.push([]);
        for (const [, lane, position, count] of feeds_of.get(u) ?? []) {
            fed_at[u].push(steps.length);
            steps.push({ feed: { inserter: INSERTER, lane, position, count } });
        }
        steps.push({ container_set: { container: CHEST, item: IRON, quantity: 0 } }, { tick: {} });
        at.push(steps.length);
        steps.push({ hand: { inserter: INSERTER, swing: true } }, { line: { inserter: INSERTER, lane: 0 } }, { line: { inserter: INSERTER, lane: 1 } });
    }
    const { build, answers } = askPartsOfConfig(configOfKey(trace.key, trace.near), steps, { any_belt_pickup: true, ...options });
    const expected = expectedSwings(trace);
    let first: Difference | null = null;
    const held: number[] = [0], swings: (number | null)[] = [null];
    for (let u = 0; u < trace.last; u++) {
        const hand = answers[at[u]] as PartHand & { swing_entered: number | null };
        held.push(hand.quantity); swings.push(hand.swing_entered);
        const sample = u + 1;
        observe?.({
            feed: fed_at[u].map(k => answers[k]),
            held: hand.quantity,
            lanes: [answers[at[u] + 1], answers[at[u] + 2]],
            swing: expected[sample] === undefined ? undefined : hand.swing_entered,
        });
        if (first !== null) continue;
        if (fed_at[u].some(k => answers[k] !== true)) first = { sample, what: "feed", core: "no room for a stack that came onto the line", game: "fed" };
        else if (hand.quantity !== trace.held[sample]) first = { sample, what: "held count", core: String(hand.quantity), game: String(trace.held[sample]) };
        else {
            for (const lane of [0, 1]) {
                const core = (answers[at[u] + 1 + lane] as [number, number][]).flat().join(" "), game = trace.lines[sample][lane].join(" ");
                if (core !== game) { first = { sample, what: "lane stock", core: `lane ${lane}: ${core}`, game: `lane ${lane}: ${game}` }; break; }
            }
            if (first === null && expected[sample] !== undefined && hand.swing_entered !== expected[sample]) {
                first = { sample, what: "departure", core: `swing entered ${hand.swing_entered}`, game: `swing entered ${expected[sample]}` };
            }
        }
    }
    return { first, held, swings, reach: build.inserters[0].belt_pickup!.lengths };
}

/** A delivered hand of a held-count series: the ticks from the hand before's last grab to its first grab (-1 for the first), its grabs counted from its first, and its size */
export type DeliveredHand = [gap: number, grabs: string, size: number];

/** The delivered hands of a held-count series, in order */
export function deliveredHands(held: number[]): DeliveredHand[] {
    const out: DeliveredHand[] = [];
    let grabs: number[] = [], last_grab = -1, last_of_hand_before = -1;
    for (let sample = 1; sample < held.length; sample++) {
        if (held[sample] > held[sample - 1]) { grabs.push(sample); last_grab = sample; }
        else if (held[sample] < held[sample - 1]) {
            out.push([last_of_hand_before < 0 ? -1 : grabs[0] - last_of_hand_before, grabs.map(grab => grab - grabs[0]).join(","), held[sample - 1]]);
            last_of_hand_before = last_grab; grabs = [];
        }
    }
    return out;
}

/**
 * The held counts of a key on the lanes the product builds for it (a dead end's standing stacks, or a full stream), not on
 * the fed lane of the replay: the lanes of the build as a run makes them, the sink chest emptied before each tick. `phases`: the stream phase of
 * each lane, 0 to 7 (a moving lane), as a run tries them.
 */
function heldOnProductLanes(trace: KindTrace, ticks: number, phases: [number, number] | null): number[] {
    const steps: PartStep[] = [];
    if (phases) for (const lane of [0, 1]) steps.push({ seed_phase: { inserter: INSERTER, lane, phase: phases[lane] } });
    const first = steps.length;
    for (let tick = 0; tick < ticks; tick++) steps.push({ container_set: { container: CHEST, item: IRON, quantity: 0 } }, { tick: {} }, { hand: { inserter: INSERTER } });
    // the build with no pickup refused, so that a key that is not admitted can be shown to differ here too
    const { answers } = askPartsOfConfig(configOfKey(trace.key, trace.near), steps, { any_belt_pickup: true });
    return [0, ...answers.slice(first).filter((_, k) => k % 3 === 2).map(answer => (answer as PartHand).quantity)];
}

/** The stream phase of each lane at a moving trace's first sample: where its first stack stands in its 64/256 tile of spacing, in steps of 8; an empty lane has the other's */
function recordedPhases(trace: KindTrace): [number, number] {
    const of = (line: number[]) => (line[0]! % 64) / 8;
    const nominal = of(trace.lines[0]!.find(line => line.length > 0)!);
    const phases = trace.lines[0]!.map(line => line.length === 0 ? nominal : of(line)) as [number, number];
    if (!phases.every(Number.isInteger)) throw new Error(`${trace.id}: a first stack that is not on a step of the stream`);
    return phases;
}

/**
 * Where the product's lanes differ from a recording. A moving lane: the full stream that a run builds, seeded with
 * the recording's own phase, gives the recorded held count at every sample. A backed-up lane, as built: the recording's
 * delivered hands after its second (the start is the fed lane's) are a run of the product's.
 */
export function productLaneDifference(trace: KindTrace): string | null {
    if (trace.key.supply === "moving") {
        const held = heldOnProductLanes(trace, trace.last, recordedPhases(trace));
        if (held.length !== trace.held.length) return `${trace.id}: held samples: the core ${held.length}, the game ${trace.held.length}`;
        const sample = trace.held.findIndex((count, s) => held[s] !== count);
        return sample === -1 ? null : `${trace.id}: held at sample ${sample}: the core ${held[sample]}, the game ${trace.held[sample]}`;
    }
    const game = deliveredHands(trace.held).slice(2).map(hand => hand.join("/"));
    if (game.length < 2) return trace.id;
    const core = deliveredHands(heldOnProductLanes(trace, 3000, null)).slice(2).map(hand => hand.join("/"));
    for (let from = 0; from + game.length <= core.length; from++) if (game.every((hand, k) => core[from + k] === hand)) return null;
    return trace.id;
}
