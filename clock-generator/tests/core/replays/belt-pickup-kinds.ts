// The belt-pickup recordings of every inserter kind, replayed on the core's tick (the fixture and how it is cut:
// tests/game/mechanics/belt-pickup/fixtures/kinds/README.md). A replay seeds each lane with the stacks of sample 0 and
// then, for each update u from 0: sets the control (a window trace), feeds each stack first seen in sample u + 1, empties
// the sink chest, ticks the core once and reads it. The read after update u is held against sample u + 1. The replay
// is given no grab tick, swing length, drop tick or delivered size: only the arrivals and the control.
// Two items, one on each lane, go into a machine that takes both and never crafts, as in the game. In place of the chest
// the machine is emptied, but for an item that the recording left in it, and the item in the hand and what the machine
// holds are held against the recording too.
import fs from "fs";
import path from "path";
import { itemRef } from "../../../src/data/item-ref";
import { pickupLaneLength, pickupLengthForLayout, type BeltPickupLayout } from "../../../src/common/belt-pickup-layout";
import { ConfigSchema } from "../../../src/config/schema";
import type { Config } from "../../../src/config";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { readCommittedJson } from "../../committed-data.cjs";
import { encodeCorpus } from "../../../src/crafting/plan/run-corpus";
import { askPartsOfEncodedSteps, type PartHand } from "../core-part";

/** One set of recordings, as recorded-sets.json describes it to this replay and to the script that cuts the recordings */
export interface RecordedSet {
    /** The folder of its traces */
    name: string;
    /** The folder of its raw recordings, which the cutter reads */
    recordings: string;
    traces: number;
    /** The last sample kept: a fixed one, or some samples after the first delivery */
    last: number | { after_first_delivery: number; at_most: number };
    /** The places whose keys this set records in full; none for a set that records keys of another set in another way */
    places: { layout: string; lanes: string }[];
    /** Whether its traces decide a key's admission */
    decides_admission: boolean;
    /** What the everyday tests replay: null for every trace, else the files whose name starts so, and their number of traces */
    everyday: { files: string; traces: number } | null;
}

const described = JSON.parse(fs.readFileSync(path.join(game_fixture_paths.KINDS, "recorded-sets.json"), "utf8")) as { layouts: Record<string, string>; sets: RecordedSet[] };
export const RECORDED_SETS: readonly RecordedSet[] = described.sets;
/** The layout of each place that the recorder names */
export const RECORDER_LAYOUTS = described.layouts;
export const KIND_SETS = RECORDED_SETS.map(set => set.name);

/** Set by `npm run replay:belt-pickups`: every recording is replayed, not the everyday part alone */
export const REPLAY_ALL = process.env.BELT_PICKUP_REPLAY === "all";

export interface KindKey {
    kind: string; quality: string; hand: number; belt: string; stack: number;
    supply: "moving" | "backed"; layout: BeltPickupLayout; lanes: "both" | "near" | "far" | "two-items";
}

/** What only a trace of two items has: the item of each lane, their sink, and per sample what the script and the hand did with them */
export interface TwoItems {
    items: [string, string];
    sink: { machine: string; recipe: string };
    /** The lane whose item the script leaves in the machine for `ticks` of every `period`, or null: it empties both every tick */
    keep: [lane: number, ticks: number, period: number] | null;
    /** per sample: the lane whose item the hand holds */
    in_hand: (0 | 1 | null)[];
    /** per sample: what the machine holds of each lane's item, before the script empties it */
    in_sink: [number, number][];
    /** per sample: 1 where the script left the item of the keep's lane in the machine */
    kept: (0 | 1)[];
}

export interface KindTrace extends Partial<TwoItems> {
    id: string;
    key: KindKey;
    settings: { warmup: number; feed_every: number; window: [number, number] | null; /** The game mirrored its inserters */ mirrored?: true };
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

export function recordedSet(name: string): RecordedSet {
    const set = RECORDED_SETS.find(it => it.name === name);
    if (set === undefined) throw new Error(`recorded-sets.json has no set "${name}"`);
    return set;
}

/** The files of a set that a run replays, by their names */
export function filesToReplay(set: RecordedSet, names: readonly string[], replay_all: boolean = REPLAY_ALL): string[] {
    const { everyday } = set;
    return names.filter(name => name.endsWith(".json.zst") && (replay_all || everyday === null || name.startsWith(everyday.files))).sort();
}

export function kindFiles(set: string): string[] {
    const folder = path.join(game_fixture_paths.KINDS, set);
    return filesToReplay(recordedSet(set), fs.readdirSync(folder)).map(name => path.join(folder, name));
}

export function readKindTraces(file: string): KindTrace[] {
    return (readCommittedJson(file) as { traces: KindTrace[] }).traces;
}

let last_lines: { file: string; lines: KindTrace["lines"][] } | null = null;
/** The lane stocks of a file's traces, read again when another file's were asked for in between */
function linesOfFile(file: string): KindTrace["lines"][] {
    if (last_lines?.file !== file) last_lines = { file, lines: readKindTraces(file).map(trace => trace.lines) };
    return last_lines.lines;
}

const files = new Map<string, KindTrace[]>();
/**
 * The traces of one committed file. They are held once, however a test asks for them, and without their lane stocks, which
 * are three quarters of a recording: those of every file at once do not fit in a worker's memory.
 */
export function committedTraces(file: string): KindTrace[] {
    if (!files.has(file)) {
        const traces = readKindTraces(file);
        traces.forEach((trace, index) => Object.defineProperty(trace, "lines", { get: () => linesOfFile(file)[index], enumerable: true }));
        files.set(file, traces);
    }
    return files.get(file)!;
}

const loaded = new Map<string, KindTrace[]>();
export function kindTraces(set: string): KindTrace[] {
    if (!loaded.has(set)) loaded.set(set, kindFiles(set).flatMap(committedTraces));
    return loaded.get(set)!;
}

export function keyText(key: KindKey): string {
    return `${key.quality} ${key.kind} hand ${key.hand}, ${key.belt} stack ${key.stack}, ${key.supply}, ${key.layout}, ${key.lanes}`;
}

/** The recorder's two items and their sink */
export const RECORDED_TWO_ITEMS = { items: ["steel-plate", "iron-gear-wheel"], sink: { machine: "assembling-machine-1", recipe: "engine-unit" } } as const;
/** The crafting speed of the machine that takes two items: the simulator's insertion limits rest on it */
const TWO_ITEM_SINKS: Record<string, number> = { "assembling-machine-1": 0.5 };

/** The belt source of a key's inserter. A bend names its physical lines, and the end of a straight belt that it is kept fed */
function sourceOfKey({ layout }: KindKey, near: 0 | 1) {
    return { type: "belt", id: 1, near_lane: near + 1, pickup_length: pickupLengthForLayout(layout), pickup_layout: layout,
        ...(layout.startsWith("bend-") && { pickup_lane_lines: [1, 2] }), ...(layout === "front-straight-end" && { front_end_supply: "kept_fed" }) };
}

function configOfTwoItems(key: KindKey, near: 0 | 1, { items, sink }: { items: readonly [string, string]; sink: TwoItems["sink"] }): Config {
    const crafting_speed = TWO_ITEM_SINKS[sink.machine];
    if (crafting_speed === undefined) throw new Error(`no crafting speed for the sink ${sink.machine}`);
    return ConfigSchema.parse({
        setpoint: { item: itemRef(sink.recipe), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: itemRef(sink.recipe), crafting_speed, productivity: 0 }],
        belts: [{ id: 1, type: key.belt, lanes: items.map(name => ({ ingredient: itemRef(name), stack_size: key.stack, lane_end: { kind: key.supply === "backed" ? "dead_end" : "infinite" } })) }],
        inserters: [{ id: 1, source: sourceOfKey(key, near),
            sink: { type: "machine", id: 1 }, prototype: key.kind, quality: key.quality, stack_size: key.hand }],
    }) as Config;
}

/** The config of a trace's key: one belt, its inserter, a chest as the sink, or a machine for two items */
export function configOfKey(key: KindKey, near: 0 | 1, two: { items: readonly [string, string]; sink: TwoItems["sink"] } = RECORDED_TWO_ITEMS): Config {
    if (key.lanes === "two-items") return configOfTwoItems(key, near, two);
    const fed = (lane: number) => key.lanes === "both" || (key.lanes === "near") === (lane === near);
    const lanes = [0, 1].map(lane => ({ ingredient: fed(lane) ? IRON : OTHER, stack_size: key.stack, lane_end: { kind: key.supply === "backed" ? "dead_end" : "infinite" } }));
    return ConfigSchema.parse({
        setpoint: { item: IRON, items_per_second: 1, copies: 1 },
        machines: [],
        belts: [{ id: 1, type: key.belt, lanes }],
        inserters: [{ id: 1, source: sourceOfKey(key, near),
            sink: { type: "chest", id: 1 }, prototype: key.kind, quality: key.quality, stack_size: key.hand, filters: [IRON] }],
        chests: [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: IRON, prototype: "steel-chest" }],
    }) as Config;
}

export interface Difference { sample: number; what: "lane stock" | "held count" | "item in the hand" | "sink stock" | "departure" | "feed"; core: string; game: string }
export interface Replayed { first: Difference | null; held: number[]; swings: (number | null)[]; reach: number[] }

const INSERTER = "inserter:1", CHEST = "chest:1", MACHINE = "machine:1";
const EMPTY_CHEST_JSON = JSON.stringify({ container_set: { container: CHEST, item: IRON, quantity: 0 } });
const READ_JSON = `{"tick":{}},{"hand":{"inserter":"${INSERTER}","swing":true}},{"line":{"inserter":"${INSERTER}","lane":0}},{"line":{"inserter":"${INSERTER}","lane":1}}`;
const TICK_AND_READ_JSON = `${EMPTY_CHEST_JSON},${READ_JSON}`;
const TICK_AND_HAND_JSON = `${EMPTY_CHEST_JSON},{"tick":{}},{"hand":{"inserter":"${INSERTER}"}}`;
const CONTROL_OPEN_JSON = JSON.stringify({ control: { inserter: INSERTER, enabled: true, looks_ahead: false, game_clock: true } });
const CONTROL_CLOSED_JSON = JSON.stringify({ control: { inserter: INSERTER, enabled: false, looks_ahead: false, game_clock: true } });

const encoded_configs = new Map<string, string>();
function encodedConfigOfTrace({ key, near, items, sink }: KindTrace): string {
    const id = `${near}:${keyText(key)}:${items?.join(",")}:${sink?.machine}:${sink?.recipe}`;
    let text = encoded_configs.get(id);
    if (text === undefined) {
        const made = encodeCorpus(configOfKey(key, near, items && sink && { items, sink }));
        if (made.live.length > 0) throw new Error(`a config with live members: ${made.live.join(", ")}`);
        text = made.text;
        encoded_configs.set(id, text);
    }
    return text;
}

function sameItemInHand(two: TwoItems, hand: PartHand, sample: number): boolean {
    const lane = two.in_hand[sample];
    return lane === null ? hand.item === null : hand.item?.name === two.items[lane];
}

function sameLine(core: [number, number][], game: number[]): boolean {
    if (core.length * 2 !== game.length) return false;
    for (let i = 0; i < core.length; i++) {
        if (core[i]![0] !== game[2 * i] || core[i]![1] !== game[2 * i + 1]) return false;
    }
    return true;
}

/** The departure the samples of a trace expect: of sample s, the swing entry of the hand that is in its swing to the sink */
export function expectedSwings(trace: KindTrace): (number | null | undefined)[] {
    const out: (number | null | undefined)[] = new Array(trace.last + 1).fill(null);
    for (const [, , departure, delivery] of trace.hands) for (let s = departure; s < delivery; s++) out[s] = departure + DEPARTURE_OFFSET;
    // a hand the trace ends in has no delivery: no departure is asserted from its first grab on
    if (trace.clipped) for (let s = trace.clipped[0]; s <= trace.last; s++) out[s] = undefined;
    return out;
}

/** The two-item fields of a trace, null for a trace of one item */
export function twoItemsOf(trace: KindTrace): TwoItems | null {
    if (trace.key.lanes !== "two-items") return null;
    const { items, sink, keep, in_hand, in_sink, kept } = trace;
    if (!items || !sink || keep === undefined || !in_hand || !in_sink || !kept) throw new Error(`${trace.id}: a trace of two items without all its fields`);
    return { items, sink, keep, in_hand, in_sink, kept };
}

/** The script's writes after sample u of a trace of two items: the machine emptied, but for an item that it kept */
function emptiedMachine({ items, kept, keep }: TwoItems, u: number): string[] {
    return items.filter((_, lane) => !(kept[u] === 1 && keep?.[0] === lane))
        .map(name => JSON.stringify({ set: { machine: MACHINE, item: itemRef(name), quantity: 0 } }));
}

/** Replays a trace on the core and finds the first sample that differs from the recording */
export function replayKindTrace(
    trace: KindTrace,
    options: Record<string, unknown> = {},
    observe?: (sample: { feed: unknown[]; held: number; lanes: unknown[]; swing?: number | null }) => void,
): Replayed {
    const chunks: string[] = [];
    let step_count = 0;
    const dead_end = trace.key.supply === "backed";
    const pairs = (flat: number[]) => Array.from({ length: flat.length / 2 }, (_, k) => [flat[2 * k], flat[2 * k + 1]]);
    trace.lines[0].forEach((flat, lane) => {
        chunks.push(JSON.stringify({ seed_fed: { inserter: INSERTER, lane, dead_end, stacks: pairs(flat) } }));
        step_count++;
    });
    const feeds_of = new Map<number, KindTrace["feeds"]>();
    for (const feed of trace.feeds) {
        let list = feeds_of.get(feed[0]);
        if (!list) { list = []; feeds_of.set(feed[0], list); }
        list.push(feed);
    }
    const two = twoItemsOf(trace);
    const at: number[] = [], fed_at: number[][] = [];
    for (let u = 0; u < trace.last; u++) {
        if (trace.open && (u === 0 || trace.open[u] !== trace.open[u - 1])) {
            chunks.push(trace.open[u] === 1 ? CONTROL_OPEN_JSON : CONTROL_CLOSED_JSON);
            step_count++;
        }
        const f_at: number[] = [];
        fed_at.push(f_at);
        const feeds = feeds_of.get(u);
        if (feeds) {
            for (const [, lane, position, count] of feeds) {
                f_at.push(step_count++);
                chunks.push(`{"feed":{"inserter":"${INSERTER}","lane":${lane},"position":${position},"count":${count}}}`);
            }
        }
        if (two) {
            const emptied = emptiedMachine(two, u);
            chunks.push(...emptied);
            step_count += emptied.length;
            chunks.push(READ_JSON, JSON.stringify({ machine: { machine: MACHINE, stock: two.items.map(name => itemRef(name)) } }));
            at.push(step_count + 1);
        } else {
            chunks.push(TICK_AND_READ_JSON);
            at.push(step_count + 2);
        }
        step_count += 5;
    }
    const { build, answers } = askPartsOfEncodedSteps(encodedConfigOfTrace(trace), `[${chunks.join(",")}]`, { any_belt_pickup: true, ...options });
    const expected = expectedSwings(trace);
    let first: Difference | null = null;
    const held: number[] = [0], swings: (number | null)[] = [null];
    for (let u = 0; u < trace.last; u++) {
        const hand = answers[at[u]] as PartHand & { swing_entered: number | null };
        held.push(hand.quantity); swings.push(hand.swing_entered);
        const sample = u + 1;
        if (observe) observe({
            feed: fed_at[u].map(k => answers[k]),
            held: hand.quantity,
            lanes: [answers[at[u] + 1], answers[at[u] + 2]],
            swing: expected[sample] === undefined ? undefined : hand.swing_entered,
        });
        if (first !== null) continue;
        if (fed_at[u].some(k => answers[k] !== true)) first = { sample, what: "feed", core: "no room for a stack that came onto the line", game: "fed" };
        else if (hand.quantity !== trace.held[sample]) first = { sample, what: "held count", core: String(hand.quantity), game: String(trace.held[sample]) };
        else if (two && !sameItemInHand(two, hand, sample)) {
            first = { sample, what: "item in the hand", core: String(hand.item?.name), game: String(two.items[two.in_hand[sample]!]) };
        } else {
            for (const lane of [0, 1]) {
                const core_line = answers[at[u] + 1 + lane] as [number, number][];
                const game_line = trace.lines[sample][lane];
                if (!sameLine(core_line, game_line)) {
                    first = { sample, what: "lane stock", core: `lane ${lane}: ${core_line.flat().join(" ")}`, game: `lane ${lane}: ${game_line.join(" ")}` };
                    break;
                }
            }
            const in_sink = two && (answers[at[u] + 3] as { inventory: { quantity: number }[] }).inventory.map(({ quantity }) => quantity);
            if (first === null && two && in_sink!.some((quantity, lane) => quantity !== two.in_sink[sample][lane])) {
                first = { sample, what: "sink stock", core: in_sink!.join(" "), game: two.in_sink[sample].join(" ") };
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
const product_steps_cache = new Map<string, { json: string; hand_at: number[] }>();
function productStepsOf(ticks: number, phases: [number, number] | null): { json: string; hand_at: number[] } {
    const key = phases ? `${ticks}:${phases[0]},${phases[1]}` : `${ticks}:none`;
    let cached = product_steps_cache.get(key);
    if (!cached) {
        const chunks: string[] = [];
        const hand_at: number[] = [];
        let step_count = 0;
        if (phases) {
            for (const lane of [0, 1]) {
                chunks.push(`{"seed_phase":{"inserter":"${INSERTER}","lane":${lane},"phase":${phases[lane]}}}`);
                step_count++;
            }
        }
        for (let tick = 0; tick < ticks; tick++) {
            chunks.push(TICK_AND_HAND_JSON);
            hand_at.push(step_count + 2);
            step_count += 3;
        }
        cached = { json: `[${chunks.join(",")}]`, hand_at };
        product_steps_cache.set(key, cached);
    }
    return cached;
}

function heldOnProductLanes(trace: KindTrace, ticks: number, phases: [number, number] | null): number[] {
    const { json, hand_at } = productStepsOf(ticks, phases);
    // the build with no pickup refused, so that a key that is not admitted can be shown to differ here too
    const { answers } = askPartsOfEncodedSteps(encodedConfigOfTrace(trace), json, { any_belt_pickup: true });
    const out = new Array<number>(ticks + 1);
    out[0] = 0;
    for (let i = 0; i < ticks; i++) out[i + 1] = (answers[hand_at[i]!] as PartHand).quantity;
    return out;
}

/** heldOnProductLanes for a trace of two items: the held counts, and per sample the lane whose item the hand holds. The machine is emptied as in the recording */
function handsOnProductLanes(trace: KindTrace, two: TwoItems, phases: [number, number] | null): { held: number[]; in_hand: (number | null)[] } {
    const steps = (phases ?? []).map((phase, lane) => JSON.stringify({ seed_phase: { inserter: INSERTER, lane, phase } }));
    const hand_at: number[] = [];
    for (let u = 0; u < trace.last; u++) {
        steps.push(...emptiedMachine(two, u), '{"tick":{}}', `{"hand":{"inserter":"${INSERTER}"}}`);
        hand_at.push(steps.length - 1);
    }
    const { answers } = askPartsOfEncodedSteps(encodedConfigOfTrace(trace), `[${steps.join(",")}]`, { any_belt_pickup: true });
    const hands = hand_at.map(at => answers[at] as PartHand);
    return { held: [0, ...hands.map(hand => hand.quantity)], in_hand: [null, ...hands.map(({ item }) => item === null ? null : two.items.indexOf(item.name))] };
}

/**
 * The stream phase of each lane at a moving trace's first sample: where its first stack stands in its 64/256 tile of spacing, in steps of 8; an empty lane has the other's.
 * The stacks stand on whole steps upstream of a bend. Its arcs are 295 and 106 long, so on them each stack stands 7 or 2 past a step.
 */
function recordedPhases(trace: KindTrace): [number, number] {
    const pastAStep = (lane: number) => trace.key.layout.startsWith("bend-") ? pickupLaneLength(trace.key.layout, lane + 1) * 256 % 8 : 0;
    const of = (line: number[]) => (line[0]! % 64) / 8;
    const nominal = of(trace.lines[0]!.find(line => line.length > 0)!);
    const phases = trace.lines[0]!.map(line => line.length === 0 ? nominal : of(line)) as [number, number];
    if (!trace.lines[0]!.every((line, lane) => line.length === 0 || (line[0]! - pastAStep(lane)) % 8 === 0)) throw new Error(`${trace.id}: a first stack that is not on a step of the stream`);
    return phases;
}

/**
 * Where the product's lanes differ from a recording. A moving lane: the full stream that a run builds, seeded with
 * the recording's own phase, gives the recorded held count at every sample. A backed-up lane, as built: the recording's
 * delivered hands after its second (the start is the fed lane's) are a run of the product's. Two items: the held count
 * and the item in the hand at every sample, on a backed-up lane too.
 */
export function productLaneDifference(trace: KindTrace): string | null {
    const two = twoItemsOf(trace);
    if (two) {
        const { held, in_hand } = handsOnProductLanes(trace, two, trace.key.supply === "moving" ? recordedPhases(trace) : null);
        const sample = trace.held.findIndex((count, s) => held[s] !== count || in_hand[s] !== two.in_hand[s]);
        return sample === -1 ? null : `${trace.id}: at sample ${sample}: the core ${held[sample]} of lane ${in_hand[sample]}, the game ${trace.held[sample]} of lane ${two.in_hand[sample]}`;
    }
    if (trace.key.supply === "moving") {
        const held = heldOnProductLanes(trace, trace.last, recordedPhases(trace));
        if (held.length !== trace.held.length) return `${trace.id}: held samples: the core ${held.length}, the game ${trace.held.length}`;
        const sample = trace.held.findIndex((count, s) => held[s] !== count);
        return sample === -1 ? null : `${trace.id}: held at sample ${sample}: the core ${held[sample]}, the game ${trace.held[sample]}`;
    }
    const game = deliveredHands(trace.held).slice(2).map(hand => hand.join("/"));
    if (game.length < 2) return trace.id;
    const matchesWithin = (ticks: number): boolean => {
        const core = deliveredHands(heldOnProductLanes(trace, ticks, null)).slice(2).map(hand => hand.join("/"));
        for (let from = 0; from + game.length <= core.length; from++) if (game.every((hand, k) => core[from + k] === hand)) return true;
        return false;
    };
    if (matchesWithin(720) || matchesWithin(3000)) return null;
    return trace.id;
}
