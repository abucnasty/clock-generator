// The side-drop cells of tests/game/mechanics/belt-drop-timing (side-drops.ts) replayed through the core's tick: the
// build of a cell's config, the recorder's writes to the source chest at their ticks, and every tick of the world. What
// the core's inserter held after each tick and every stack it put down are set against the recording; the replay is
// given no tick, count or lane of the recording but the writes.
import { ConfigSchema, type Config } from "../../../src/config";
import { itemRef } from "../../../src/data/item-ref";
import { askPartsOfConfig, type PartDrop, type PartHand, type PartStep } from "../core-part";
import type { SideDropCell, SideDropManifest } from "../../game/mechanics/belt-drop-timing/side-drops";
import type { DropCase } from "../../game/mechanics/belt-drop-timing/cases";
import type { TrimmedHand } from "../../game/mechanics/belt-drop-timing/recording";

const IRON = itemRef("iron-plate"), OTHER = itemRef("copper-plate");
export const INSERTER = "inserter:1", CHEST = "chest:1";
const TICK_STEP: PartStep = { tick: {} };
const HAND_STEP: PartStep = { hand: { inserter: INSERTER } };
/** 1/256 tile */
const UNITS = 256;

/**
 * The config of a cell: a steel chest, the inserter and a belt whose second lane carries the item, as the recorded drops
 * are all on the game's lane 2. The sink names no drop spot: the core drops half a tile along its lane.
 */
export function configOfCell(cell: Pick<SideDropCell, "kind" | "quality" | "hand" | "belt" | "stack">): Config {
    return ConfigSchema.parse({
        setpoint: { item: IRON, items_per_second: 1, copies: 1 },
        machines: [],
        belts: [{ id: 1, type: cell.belt, lanes: [{ ingredient: OTHER, stack_size: cell.stack }, { ingredient: IRON, stack_size: cell.stack }] }],
        inserters: [{ id: 1, source: { type: "chest", id: 1 }, sink: { type: "belt", id: 1 }, prototype: cell.kind, quality: cell.quality, stack_size: cell.hand, filters: [IRON] }],
        chests: [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: IRON, prototype: "steel-chest" }],
    }) as Config;
}

/** A hand as the replay compares it: the sample that first shows it held, its count, and its stacks [sample, lane, tiles past the drop spot in 1/256, count] */
export interface ReplayHand { pickup: number; held: number; drops: [sample: number, lane: number, landing: number, count: number][] }

/** The hands of a cell's recording, each stack's landing as its distance past the middle of the drop tile along the lane */
export function recordedHands(cell: SideDropCell): ReplayHand[] {
    return cell.hands.map(hand => ({
        pickup: hand.pickup, held: hand.held,
        drops: hand.drops.map(([sample, , lane, position, count]) => [sample, lane, UNITS / 2 - position, count]),
    }));
}

/** What the core did in a replay: every hand it took, the last one still held where `pending` is not 0, and the stacks it put down while it held nothing */
export interface Replayed { hands: ReplayHand[]; pending: number; unowned: number }

/**
 * The core's hands on the world of `config`: before the tick of sample u the writes of `writes(u)`, then one tick of the
 * world, whose result is sample u + 1. `first` come before the first tick. `landing`: what a stack's place along its
 * lane's traffic is set against.
 */
function replayed(config: Config, last: number, first: PartStep[], writes: (u: number) => PartStep[], landing: (along: number) => number): Replayed {
    const steps: PartStep[] = [{ watch_drops: {} }, { container_set: { container: CHEST, item: IRON, quantity: 0 } }, ...first];
    const hand_at: number[] = [], tick_at: number[] = [];
    for (let u = 0; u < last; u++) {
        steps.push(...writes(u));
        tick_at.push(steps.length);
        steps.push(TICK_STEP);
        hand_at.push(steps.length);
        steps.push(HAND_STEP);
    }
    steps.push({ drops: { inserter: INSERTER } });
    const { answers } = askPartsOfConfig(config, steps);
    // the sample that shows a tick of the world: the one after the step that made it
    const sample_of = new Map(tick_at.map((at, u) => [answers[at] as number, u + 1]));
    const hands: ReplayHand[] = [];
    let current: ReplayHand | null = null, previous = 0, unowned = 0;
    const drops = (answers.at(-1) as PartDrop[]).map(([tick, lane, along, count]) => ({ sample: sample_of.get(tick)!, lane, landing: along === null ? NaN : landing(along), count }));
    for (let u = 0; u < last; u++) {
        const held = (answers[hand_at[u]!] as PartHand).quantity, sample = u + 1;
        if (held > previous && current === null) current = { pickup: sample, held, drops: [] };
        else if (held > previous) current!.held += held - previous;
        for (const drop of drops.filter(it => it.sample === sample)) {
            if (current === null) unowned++;
            else current.drops.push([drop.sample, drop.lane, drop.landing, drop.count]);
        }
        if (held === 0 && current !== null) { hands.push(current); current = null; }
        previous = held;
    }
    if (current !== null) hands.push(current);
    return { hands, pending: previous, unowned };
}

/** The core's hands of a cell: the writes of the recording at their ticks, one tick of the world a sample */
export function replayedHands(cell: SideDropCell, manifest: SideDropManifest, config: Config = configOfCell(cell)): Replayed {
    return replayed(config, manifest.samples[1], [], u => [
        ...(cell.clears.includes(u) ? [{ container_set: { container: CHEST, item: IRON, quantity: 0 } }] : []),
        ...(manifest.feeds.includes(u) ? [{ container_add: { container: CHEST, item: IRON, quantity: cell.target } }] : []),
    ], along => along - UNITS / 2);
}

/**
 * The first thing in which the core's hands differ from the game's; null where none. A hand the recording ends in is
 * compared as far as it went, with what it still holds; a hand that ended has put down all it held.
 */
export function firstDifference(game: ReplayHand[], core: Replayed): string | null {
    const text = (it: ReplayHand["drops"][number]) => `${it[3]} at ${it[0]} on lane ${it[1]}, at ${it[2]}`;
    for (const [index, hand] of game.entries()) {
        const made = core.hands[index];
        const at = `hand ${index + 1}`;
        if (made === undefined) return `${at}: the game picks up ${hand.held} at ${hand.pickup}, the core has no such hand`;
        if (made.pickup !== hand.pickup || made.held !== hand.held) return `${at}: the game holds ${hand.held} at ${hand.pickup}, the core ${made.held} at ${made.pickup}`;
        for (const [k, drop] of hand.drops.entries()) {
            const put = made.drops[k];
            if (put === undefined) return `${at}, drop ${k + 1}: the game puts down ${text(drop)}, the core nothing`;
            if (put.some((value, field) => value !== drop[field])) return `${at}, drop ${k + 1}: the game puts down ${text(drop)}, the core ${text(put)}`;
        }
        if (made.drops.length > hand.drops.length) return `${at}: the game puts down ${hand.drops.length} stacks, the core ${made.drops.length} (the next: ${text(made.drops[hand.drops.length]!)})`;
    }
    const left = (hand: ReplayHand) => hand.held - hand.drops.reduce((sum, drop) => sum + drop[3], 0);
    // every hand but the last ended: all it held was put down
    for (const [index, made] of core.hands.slice(0, game.length - 1).entries()) {
        if (left(made) !== 0) return `hand ${index + 1}: ${left(made)} of the core's ${made.held} items left the hand without a drop`;
    }
    // the last hand: what the recording still shows in the hand is what the core holds at the end
    if (game.length > 0 && core.hands.length === game.length && left(game.at(-1)!) !== core.pending) {
        return `hand ${game.length}: the game holds ${left(game.at(-1)!)} at the end, the core ${core.pending}`;
    }
    if (core.hands.length > game.length) return `the game has ${game.length} hands, the core ${core.hands.length} (the next: ${core.hands[game.length]!.held} at ${core.hands[game.length]!.pickup})`;
    if (core.unowned > 0) return `the core puts down ${core.unowned} stacks outside a hand`;
    return null;
}

// ---- the geometry cases: one inserter on a turbo line from each side and end, with a stream or a queue on the line ----

/** A turbo belt's speed in 1/256 tile a tick */
const TURBO = 32;
/**
 * How the geometry cases were captured (probe.lua, cases.ts GO and TICKS): one feed into the empty chest, the samples
 * logged, no clear of the chest, and how a sample stands to the tick the core makes. The replay reads its schedule here.
 */
export const GEOMETRY_CAPTURE = {
    feed: { sample: 40, amount: 64 }, samples: [38, 190] as [number, number], clears: [] as number[],
    order: "a sample shows the world after the tick of its number; a write at sample u is made before the tick that sample u + 1 shows",
};

/** The slots of a line of the probe */
const SLOTS = 8;

/**
 * What the probe's geometry gives the core for an approach: the lane the hand drops on (the game's line of the piece) and
 * the drop spot in tiles from the start of the line (probe.lua APPROACHES: the middle of slot 3 from a side, 0.7 of a tile
 * into slot 0 from behind, 0.3 of a tile into slot 7 from the front, where the line ends).
 */
export const GEOMETRY: Record<string, { lane: 1 | 2; spot: number }> = {
    left: { lane: 2, spot: 3.5 }, right: { lane: 1, spot: 3.5 }, back: { lane: 2, spot: 0.7 }, front: { lane: 2, spot: 7.3 },
};

/** The config of a geometry case: a steel chest, the inserter with the hand the research gives it (or the case's), a turbo belt with the drop spot named */
export function configOfCase(spec: DropCase, belt_stack: number): Config {
    const { lane, spot } = GEOMETRY[spec.approach]!;
    const drop = { lane, position: spot, ...(spec.approach === "front" ? { front_end_position: SLOTS } : {}) };
    return ConfigSchema.parse({
        setpoint: { item: IRON, items_per_second: 1, copies: 1 },
        machines: [],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: IRON, stack_size: belt_stack }, { ingredient: IRON, stack_size: belt_stack }] }],
        inserters: [{ id: 1, source: { type: "chest", id: 1 }, sink: { type: "belt", id: 1, drop }, prototype: spec.inserter, quality: spec.quality, stack_size: spec.hand, filters: [IRON] }],
        chests: [{ id: 1, type: "buffer-chest", storage_size: 48, item_filter: IRON, prototype: "steel-chest" }],
    }) as Config;
}

/**
 * The stacks the probe put on the drop lane, as they stand at sample `sample` (1/256 tile from the start of the line): the
 * stream (a stack at the start of the line at each of its ticks; the log's first sample of one is 33/256 tile in) and the
 * queue (stacks a quarter tile apart from the end of the line). The stream's later stacks stand before the start.
 */
export function lineAt(spec: DropCase, sample: number, last: number): number[] {
    const positions: number[] = [];
    for (let k = 0; k < (spec.queue ?? 0); k++) positions.push(SLOTS * UNITS - k * 64);
    const traffic = spec.traffic;
    for (let t = 1; traffic && t <= Math.min(traffic.stop, last); t++) {
        if (traffic.ticks.includes(((t - traffic.phase) % traffic.period + traffic.period) % traffic.period)) positions.push(33 + (sample - t) * TURBO);
    }
    return positions;
}

/** The hands of a geometry case's recording, each stack's landing in 1/256 tile from the start of the line */
export function recordedCaseHands(hands: TrimmedHand[]): ReplayHand[] {
    return hands.map(hand => ({ pickup: hand.pickup, held: hand.held, drops: hand.drops.map(([sample, slot, line, position, count]) => [sample, line, slot * UNITS + UNITS - position, count]) }));
}

let first_tick: number | null = null;
/** The core's hands of a geometry case: the line seeded with the probe's stream and queue, 64 plates into the chest at `go`, one tick of the world a sample to `go + ticks` */
export function replayedCase(spec: DropCase, belt_stack: number, go: number, ticks: number): Replayed {
    const config = configOfCase(spec, belt_stack);
    // the world's tick that the first step makes, which sample 1 shows: the line is seeded as it stands one sample before
    first_tick ??= askPartsOfConfig(config, [{ tick: {} }]).answers[0] as number;
    const seeded = first_tick - 1;
    const seed: PartStep = { seed_drop: { inserter: INSERTER, tick: seeded, positions: lineAt(spec, 0, go + ticks), spot_ticks: GEOMETRY[spec.approach]!.spot * (UNITS / TURBO) } };
    if (go !== GEOMETRY_CAPTURE.feed.sample || go + ticks !== GEOMETRY_CAPTURE.samples[1]) throw new Error(`${spec.name}: a run outside the geometry capture schedule`);
    return replayed(config, GEOMETRY_CAPTURE.samples[1], [seed], u => u === GEOMETRY_CAPTURE.feed.sample ? [{ container_add: { container: CHEST, item: IRON, quantity: GEOMETRY_CAPTURE.feed.amount } }] : [], along => along);
}
