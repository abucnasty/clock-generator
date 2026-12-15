import path from "path";
import {readCommittedJson} from "../../../committed-data.cjs";
import type {TrimmedHand} from "./recording";
import { sameItem, type ItemRef } from "../../../../src/data/item-ref";

/**
 * The side-drop cells: one inserter kind, quality and hand that drops from the side onto an empty moving lane of one belt
 * tier and belt stack size, seven hands a cell. The recorder builds, per cell, a steel chest (the source), the inserter and
 * a belt of seven pieces that runs through the inserter's drop position (three pieces before the drop tile, three after);
 * the last piece is emptied after every sample, so the lane moves and never fills.
 *
 * The order of a tick: the recorder's writes of tick t (a clear, then a feed), the sample of tick t, the game's update of
 * tick t. So the sample of tick t shows the state after the update of tick t - 1, with the writes of tick t in the chest.
 */
export interface SideDropManifest {
    factorio: string;
    /** The first and the last sample tick of every cell */
    samples: [number, number];
    /** A feed puts the hand the game reports for the cell (`target`) into the empty chest, at these ticks */
    feeds: number[];
    /** The item the chest is fed and the source */
    item: string;
    source: string;
    /** Where every drop lands: the lane (the game's line of the piece), and the slot of the drop tile from the start of the line */
    drop: {lane: number; slot: number; pieces: number};
    order: string;
    clears: string;
}

export interface SideDropCell {
    kind: string;
    quality: string;
    /** The hand the cell asks for (the inserter's stack size override) */
    hand: number;
    belt: string;
    stack: number;
    /** The hand the game reports for the cell */
    target: number;
    /** The ticks at which the recorder emptied the chest: the inserter held items and had left some in the chest */
    clears: number[];
    /** Each hand: the sample that first shows it held, what the game held, and its stacks [sample, slot, lane, position in 1/256 tile from the end of the piece, count, 1] */
    hands: TrimmedHand[];
}

export interface SideDrops {
    manifest: SideDropManifest;
    cells: Record<string, SideDropCell>;
}

export const sideDropKey = (cell: Pick<SideDropCell, "kind" | "quality" | "hand" | "belt" | "stack">): string =>
    `${cell.quality} ${cell.kind} hand ${cell.hand}, ${cell.belt} stack ${cell.stack}`;

export const SIDE_DROPS_FILE = path.join(__dirname, "recordings", "side-drops.json.zst");
let loaded: SideDrops | null = null;
export function sideDrops(): SideDrops {
    loaded ??= readCommittedJson<SideDrops>(SIDE_DROPS_FILE);
    return loaded;
}

/** What the recorder writes of a run: its job and each cell's facts */
export interface RawSideMeta {
    job: {belt: string; stack: number; hands: number; every: number; warmup: number; ticks: number};
    base: string;
    cells: {kind: string; quality: string; hand: number; target_pickup_count: number; source: string; drop_target: string}[];
}
/** A tick of a cell: held, status, the chest before the writes, after them, the stacks [piece, lane, position, count, id], the count a clear removed */
export type RawSideCell = [number, number, number, number, [number, number, number, number, number][], number];
export interface RawSideTick { t: number; c: RawSideCell[] }

/** The piece of the drop tile among the four watched pieces (the piece before it, the drop tile, two after), and its slot on the line of seven */
const DROP_PIECE = 1, DROP_SLOT = 3, PIECES = 7;

/** The cells of one run of the recorder. Throws where a cell is not seven whole hands, each fed, held and put down as the manifest says. */
export function cutSideDrops(meta: RawSideMeta, ticks: RawSideTick[]): {manifest: SideDropManifest; cells: SideDropCell[]} {
    const {job} = meta;
    const feeds = Array.from({length: job.hands}, (_, k) => job.warmup + k * job.every);
    const manifest: SideDropManifest = {
        factorio: meta.base, samples: [0, job.ticks], feeds, item: "iron-plate", source: "steel-chest", drop: {lane: 2, slot: DROP_SLOT, pieces: PIECES},
        order: "the writes of tick t (a clear, then a feed), the sample of tick t, the update of tick t",
        clears: "the chest is emptied at a tick whose sample shows the inserter holding items while the chest still has some",
    };
    if (ticks.length !== job.ticks + 1 || ticks.some((tick, at) => tick.t !== at)) throw new Error("the samples are not ticks 0 to the last, each once");
    const cells = meta.cells.map((cell_meta, index): SideDropCell => {
        const name = `${job.belt} stack ${job.stack}, ${cell_meta.quality} ${cell_meta.kind} hand ${cell_meta.hand}`;
        const fail = (what: string): never => { throw new Error(`${name}: ${what}`); };
        if (cell_meta.source !== manifest.source || cell_meta.drop_target !== job.belt) fail("another source or drop target");
        const hands: TrimmedHand[] = [], clears: number[] = [];
        const seen = new Set<number>();
        let current: TrimmedHand | null = null, left = 0;
        for (let t = 0; t <= job.ticks; t++) {
            const [held, , before, after, stacks, cleared] = ticks[t]!.c[index]!;
            const previous = t === 0 ? 0 : ticks[t - 1]!.c[index]![0];
            if (cleared > 0) clears.push(t);
            const fed = after - (cleared > 0 ? 0 : before);
            if (fed !== (feeds.includes(t) ? cell_meta.target_pickup_count : 0)) fail(`tick ${t}: the chest gained ${fed}`);
            if (feeds.includes(t) && before - cleared !== 0) fail(`tick ${t}: a feed into a chest that is not empty`);
            const fresh = stacks.filter(stack => !seen.has(stack[4]));
            for (const stack of stacks) seen.add(stack[4]);
            if (held > previous) {
                if (current !== null || previous !== 0 || !feeds.includes(t - 1)) fail(`tick ${t}: a pickup that is not the one after a feed`);
                current = {pickup: t, held, drops: []};
                left = held;
            }
            if (fresh.length > 0 || held < previous) {
                if (current === null || fresh.length !== 1) return fail(`tick ${t}: ${fresh.length} new stacks`);
                const [piece, lane, position, count] = fresh[0]!;
                if (piece !== DROP_PIECE || lane !== manifest.drop.lane || count !== previous - held) fail(`tick ${t}: a stack that is not this hand's drop on the drop tile`);
                current.drops.push([t, DROP_SLOT, lane, Math.round(position * 256 * 1000) / 1000, count, 1]);
                left -= count;
                if (held === 0) {
                    if (left !== 0) fail(`tick ${t}: the hand's drops do not add up`);
                    hands.push(current);
                    current = null;
                }
            }
        }
        if (current !== null || hands.length !== job.hands) fail(`${hands.length} whole hands`);
        return {kind: cell_meta.kind, quality: cell_meta.quality, hand: cell_meta.hand, belt: job.belt, stack: job.stack, target: cell_meta.target_pickup_count, clears, hands};
    });
    return {manifest, cells};
}

/** What a config says of one inserter's drop of an item onto a belt, as far as the side-drop cells are keyed */
export interface SideDropLookup {
    /** The cell's key: the inserter's kind and quality, its nominal hand, the sink belt's tier and the drop lane's belt stack size */
    key: string;
    /** The hand the config asks for: the inserter's stack size, or the hand the full research gives its kind */
    nominal: number;
    /** That hand cut to the item's stack size: what the inserter can hold of the item */
    capacity: number;
    /** The lane the item is dropped on, from 1 in the config's order */
    lane: number;
    /** The recorded cell of the key; none where the build was not recorded */
    cell: SideDropCell | undefined;
}

/**
 * The side-drop cell of an inserter that drops `item` onto a belt, or none where its sink is no belt of the config. The
 * lane: the one the sink's drop spot names, else the first that carries the item, else the first lane of the largest belt
 * stack size. A fixture lookup only: a config with no recorded cell is not refused or changed for it.
 */
export function sideDropLookup(
    config: {belts?: {id: number; type?: string; lanes: {ingredient: ItemRef | null; stack_size: number}[]}[]},
    inserter: {prototype?: string; quality?: string; stack_size?: number; sink: {type: string; id: number; drop?: {lane?: number}}},
    item: ItemRef, item_stack_size: number, research_hand: (prototype: string) => number,
): SideDropLookup | null {
    const belt = inserter.sink.type === "belt" ? config.belts?.find(it => it.id === inserter.sink.id) : undefined;
    if (belt === undefined) return null;
    const kind = inserter.prototype ?? "stack-inserter", quality = inserter.quality ?? "legendary";
    const nominal = inserter.stack_size ?? research_hand(kind);
    const named = inserter.sink.drop?.lane;
    const carried = belt.lanes.findIndex(lane => sameItem(lane.ingredient, item));
    const largest = belt.lanes.reduce((best, lane, index) => lane.stack_size > belt.lanes[best]!.stack_size ? index : best, 0);
    const lane = named !== undefined ? named - 1 : carried >= 0 ? carried : largest;
    const key = sideDropKey({kind, quality, hand: nominal, belt: belt.type ?? "turbo-transport-belt", stack: belt.lanes[lane]!.stack_size});
    return {key, nominal, capacity: Math.min(nominal, item_stack_size), lane: lane + 1, cell: sideDrops().cells[key]};
}
