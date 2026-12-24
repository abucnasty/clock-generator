/** Decode native simulator results into generator plans, recordings and typed errors. */
import { z } from 'zod';
import { ItemMap, sameItem, type ItemRef } from '../../data/item-ref';
import { timetableRecordsOf } from '../timetable';
import { chestName } from '../../common/entity-types';
import { textWords } from '../entity-name';
import type { AloneRun } from '../shared-lane-verdict-runs';
import type { CopyLaneTakes } from '../shared-lane-verdict-types';
import type { Config } from '../../config';
import { FactorioDataService } from '../../data/factorio-data-service';
import type { BuildRun, ClockOnlyRun, RunOptions } from './unclocked-run-types';
import type { TrialRun } from './unclocked-run-build';
import { wire_cycle_plan, wire_fuel, wire_item, wire_number, wire_plan_marks, wire_run_fields, wire_stability, wire_transfer_plan } from './core-run-wire';
import { Duration, OpenRange } from '../../data-types';
import { fractionOf, ratioOf } from '../../entities/traits/ratio';
import { Entity, EntityId, type EntityRegistry, type Inserter, type Machine } from '../../entities';
import { createEntityRegistryFromConfig, orderInsertersDownstreamFirst } from '../sequence/config-registry';
import Fraction from '../../data-types/fraction';
import { TargetProductionRate } from '../target-production-rate';
import { EntityTransferCountMap, type EntityTransferCount } from '../sequence/cycle/swing-counts';
import type { SwingDistributionMap } from '../sequence/cycle/swing-distribution';
import { markMachineOutputShares, markPlannedWithFractionalSwings, OutputCyclePlan, setPlannedTerminalSwingCount } from '../sequence/cycle/output-cycle';
import { composedPeriod } from '../../config/setpoint-rate';
import type { CompactStateTransitionHistory } from '../sequence/compact-history';
import type { InventoryTransferHistory } from '../sequence/inventory-transfer-history';
import type { InserterClock } from '../sequence/unplanned-inserter-clock';
import { beginShadow, beginTickLoop, countCutReasons, tickLedgerReadsShadows, type CutReasons, type TickLoop } from '../tick-ledger';
import { reportFill, type FillReport } from '../fill-report';
import { freeSpanOf, type OutputBeltRun, type OutputHand } from '../output-belt-run';
import { timelineOf } from './core-timeline';
import { handOfItem, traitsOf } from '../../entities/traits/traits-of';
import { decoded, finalHistoryOf, freshIdOf, rawTransfersOf, recordOf, registryOf, rememberLossWireWitnesses, stocksOf, transitionsOf } from './core-result-stock';
import { rememberWireWitness } from '../assessment';
import type { RunDerivations } from './core-result-stock';


const wire_hand = z.object({
    tick: z.number(),
    item: wire_item.nullable(),
    items: z.number(),
});


const wire_drop = z.object({
    id: z.string(),
    hands: z.array(wire_hand),
    pickups: z.array(wire_hand),
    hand_ends: z.array(z.number()),
    last_tick: z.number(),
    hand_sizes: z.array(z.tuple([wire_item, z.number()])),
});

const wire_flat_drops = z.object({
    items: z.array(wire_item),
    rows: z.array(wire_drop.extend({ hands: z.unknown(), pickups: z.unknown() })),
});

/** Flat triples of tick, item index (or null), and quantity. */
function handsOfTriples(flat: unknown, table: readonly ItemRef[]): z.infer<typeof wire_hand>[] {
    if (!Array.isArray(flat) || flat.length % 3 !== 0) throw new Error("the core's hands are not triples");
    const hands = [];
    for (let i = 0; i < flat.length; i += 3) {
        const tick = flat[i], code = flat[i + 1], items = flat[i + 2];
        if (!Number.isFinite(tick) || !Number.isFinite(items)
            || (code !== null && (!Number.isInteger(code) || code < 0 || code >= table.length))) {
            throw new Error("invalid hand in the core's drops");
        }
        hands.push({ tick, item: code === null ? null : table[code], items });
    }
    return hands;
}

function namedDropsOf(value: unknown, ids: readonly string[]) {
    if (Array.isArray(value)) return z.array(wire_drop).parse(value).filter(entry => ids.includes(entry.id));
    const { items, rows } = wire_flat_drops.parse(value);
    return rows.filter(entry => ids.includes(entry.id)).map(row => ({
        ...row, hands: handsOfTriples(row.hands, items), pickups: handsOfTriples(row.pickups, items),
    }));
}

/** The named inserters' hands and pickups in the reference run of one copy. */
export function aloneReadOf(answer: unknown, ids: readonly string[], taker_ids: readonly string[]): AloneRun {
    const named = namedDropsOf(recordOf(answer).drops, ids);
    const recorders = new Map(named.map(({ id, hands, pickups, hand_ends }) => [id, { hands, pickups, hand_ends }]));
    const sizes = new Map(named.filter(entry => taker_ids.includes(entry.id)).map(({ id, hand_sizes }) => [id, new ItemMap(hand_sizes)]));
    const last_tick = Math.max(0, ...named.map(entry => entry.last_tick));
    return { recorders, last_tick, handOf: (inserter_id, item) => {
        const hand = sizes.get(inserter_id)?.get(item);
        if (hand === undefined) {
            throw new Error(`missing simulator result: the hand of ${inserter_id} for ${FactorioDataService.itemErrorLabel(item)}`);
        }
        return hand;
    } };
}


/** What the copies made at an end of a ladder run (`copies_at_ends[i].made`, flat: `[tick, amount, ...]`), in the `copies` member's shape */
export function madeAtEndsOf(made: unknown): { copy: number; kind: "machine" | "output_inserter"; id: number; counts: { tick: number; amount: number }[] }[] {
    const rows = z.array(z.object({ copy: z.coerce.number(), kind: z.enum(["machine", "output_inserter"]), id: z.coerce.number(),
        counts: z.array(z.coerce.number()) })).parse(made);
    return rows.map(entry => {
        const flat = entry.counts;
        if (!Array.isArray(flat) || flat.length % 2 !== 0) throw new Error("the core's copies_at_ends: counts are no flat pairs");
        const counts: { tick: number; amount: number }[] = [];
        for (let index = 0; index < flat.length; index += 2) counts.push({ tick: Number(flat[index]), amount: Number(flat[index + 1]) });
        return { copy: Number(entry.copy), kind: entry.kind, id: Number(entry.id), counts };
    });
}


/**
 * The output belt of a run of the copies as its readers read it (shared-lane-verdict.ts `joinFullOf`, `joinWaitsOf`,
 * `outputSwingsOf`: `hands` and `held`), from the core's `copies.output_belt` (`{hands: [[copy, [{arrival,
 * last, stacks}, ...]], ...]}`, copies in the order each first had a hand done). `up_to`: only the hands done by that tick (the
 * belt as it stood at an end of a ladder run, which the core runs on past); a copy with none then is left out, as TypeScript's
 * Map has no copy before its first hand. `held` is `OutputBeltRun.held` on the hand's stacks (`freeSpanOf`).
 */
export function outputBeltOf(member: unknown, up_to?: number): OutputBeltRun {
    const hand = z.object({ arrival: z.coerce.number(), last: z.coerce.number(), stacks: z.coerce.number() });
    const rows = z.object({ hands: z.array(z.tuple([z.coerce.number(), z.array(hand)])) }).parse(member);
    const hands = new Map<number, OutputHand[]>();
    for (const [copy, list] of rows.hands) {
        const kept = list.filter(hand => up_to === undefined || hand.last <= up_to);
        if (kept.length > 0) hands.set(copy, kept);
    }
    const free_spans = new Map<number, number>();
    const held = (hand: OutputHand): boolean => {
        let free = free_spans.get(hand.stacks);
        if (free === undefined) {
            free = freeSpanOf(hand.stacks);
            free_spans.set(hand.stacks, free);
        }
        return hand.last - hand.arrival > free;
    };
    return { hands, held };
}


/** The join that held a hand: a side load (its sender and receiver lines), a splitter (its input and the output it gives onto), or a line's end */
export type OutputLinesJoin = { kind: "side_load"; sender: string; receiver: string } | { kind: "splitter"; input: string; output: string } | { kind: "end"; line: string };


/** The status of one drop, by the effective inserter id and the copy (from 1) */
export interface OutputLinesStatus {
    inserter: number;
    copy: number;
    /** `graph`: a drop of `output_lines` that installed; `hand`: a drop of `output_belt`; `fallback`: a drop off the lines, with its rule; `legacy`: a marked output drop with no section */
    status: "graph" | "hand" | "fallback" | "legacy";
    rule?: string;
    reason?: string;
    entity?: number | null;
}


/** A terminal `(belt, lane)` of the lines: the hands its drops' stacks reach it with */
export interface OutputLinesDelivery {
    belt?: number;
    lane?: number;
    /** The line with the end */
    line: string;
    /** The hands the plan puts down for it in the window (its drops' target transfers, routed by the lines), where the reader was given the rates */
    expected?: number;
    /**
     * The hands whose every stack made its merges in the window: a hand that met a queue by its crossing (the verdict's
     * count, `deliveredRunOf`), one that met no queue where it started in the window
     */
    crossed: number;
    /**
     * The hands started in the window, placed before its end and not crossed by then, that met no queue (no queue refusal, no
     * hold): on their way by free travel alone. The shortfall judgement does not count them short; they are not crossed.
     */
    free_travel: number;
}


/** A hand that waited in a queue: at a refused put that was not at free cadence, or with a placed stack held before a merge */
export interface OutputLinesWait {
    inserter: number;
    copy: number;
    /** The line the inserter drops on */
    line: string;
    belt?: number;
    lane?: number;
    /** The first queue refusal of a put, or the first tick a placed stack stood held, whichever came first: the queue delay's start */
    start: number;
    /** Its last stack down (where only a put was refused) or its last merge made; `open` where neither came before the window's end */
    recovery: number | "open";
    join: OutputLinesJoin | null;
}


/**
 * A merge-caused miss: the copy's inserter is behind its target by more than one hand beyond the run without the lines. The
 * join and tick are of that inserter's own first wait in the window; null where it has none there.
 */
export interface OutputLinesMiss {
    inserter: number;
    copy: number;
    belt?: number;
    lane?: number;
    join: OutputLinesJoin | null;
    tick: number | null;
}


/** The status and evidence of a run's output lines over a judged window `[from, to)` */
export interface OutputLinesEvidence {
    statuses: OutputLinesStatus[];
    window: [number, number];
    deliveries: OutputLinesDelivery[];
    waits: OutputLinesWait[];
    /** The merge-caused misses; null where the reading had no run without the lines to judge them by */
    misses: OutputLinesMiss[] | null;
}


/** The part of a config's `output_lines` the reader routes by */
export interface OutputLinesRouting {
    lines: readonly { id: string; feeds?: string; end?: string }[];
    side_loads: readonly { sender: string; receiver: string }[];
    splitters: readonly { inputs: { left: readonly string[]; right: readonly string[] }; outputs: { left: readonly string[]; right: readonly string[] }; output_priority: string }[];
    drops: readonly { inserter: number; copy: number; line: string }[];
    terminal_lanes?: readonly { line: string; belt: number; lane: number }[];
}


/**
 * The line with an end a stack dropped on `line` is planned to reach: on along `feeds`, onto the receiver of a side load, and
 * through a splitter onto the output of its output priority's side in the same lane (the left where it has none); null
 * where the way has no end or turns back on itself
 */
export function plannedTerminalOf(section: OutputLinesRouting, line: string): string | null {
    const seen = new Set<string>();
    let at = line;
    while (!seen.has(at)) {
        seen.add(at);
        const of = section.lines.find(it => it.id === at);
        if (of === undefined) return null;
        if (of.feeds !== undefined) {
            at = of.feeds;
            continue;
        }
        const load = section.side_loads.find(it => it.sender === at);
        if (load !== undefined) {
            at = load.receiver;
            continue;
        }
        const splitter = section.splitters.find(it => it.inputs.left.includes(at) || it.inputs.right.includes(at));
        if (splitter !== undefined) {
            const lane = splitter.inputs.left.includes(at) ? splitter.inputs.left.indexOf(at) : splitter.inputs.right.indexOf(at);
            at = splitter.outputs[splitter.output_priority === "right" ? "right" : "left"][lane];
            continue;
        }
        return of.end !== undefined ? at : null;
    }
    return null;
}


/**
 * The hands the plan puts down for each terminal line over `[from, to)`: for each drop with the status `graph`, its output
 * inserter's target rate over the window in hands (`rateOf`: the target items a second and the hand), routed to the terminal
 * line its way is planned to reach (`plannedTerminalOf`); a key with several drops shares its hands among them, and an inserter
 * with no target rate counts none. From the plan and the lines alone: no observed hand is read.
 */
export function expectedHandsOf(section: OutputLinesRouting, statuses: readonly OutputLinesStatus[], window: [number, number],
    rateOf: (inserter: number) => { items_per_second: number; hand: number } | undefined): Map<string, number> {
    const expected = new Map<string, number>();
    for (const status of statuses) {
        if (status.status !== "graph") continue;
        const rate = rateOf(status.inserter);
        if (rate === undefined) continue;
        const drops = section.drops.filter(it => it.inserter === status.inserter && it.copy === status.copy);
        const hands = rate.items_per_second * (window[1] - window[0]) / 60 / rate.hand;
        for (const drop of drops) {
            const terminal = plannedTerminalOf(section, drop.line);
            if (terminal === null) continue;
            expected.set(terminal, Math.round(((expected.get(terminal) ?? 0) + hands / drops.length) * 1e9) / 1e9);
        }
    }
    return expected;
}


/** One hand of the core's member as it stood before tick `to` (its events at or after `to` left out) */
interface HandAt {
    inserter: number;
    copy: number;
    line: string;
    arrival: number;
    /** Each stack put by then: its merge and the terminal it reached, where by then */
    stacks: { put: number; merged: number | null; terminal: { line: string; belt?: number; lane?: number } | null }[];
    last: number | null;
    /** The queue delay's start: the first queue refusal or hold */
    queued: number | null;
    held: number | null;
    join: OutputLinesJoin | null;
    crossed: number | null;
}


/** A hand of the core's member cut back to tick `to`: every event carries its tick, so the cut is exact */
const wire_join = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("side_load"), sender: z.string(), receiver: z.string() }),
    z.object({ kind: z.literal("splitter"), input: z.string(), output: z.string() }),
    z.object({ kind: z.literal("end"), line: z.string() }),
]);

const wire_line_hand = z.object({
    inserter: z.coerce.number(), copy: z.coerce.number(), line: z.string(), arrival: z.coerce.number(),
    stacks: z.array(z.object({ put: z.coerce.number(), merged: wire_number.nullish(),
        terminal: z.object({ line: z.string(), belt: wire_number.optional(), lane: wire_number.optional() }).nullish() })).default([]),
    last: wire_number.nullish(), queued: wire_number.nullish(), held: wire_number.nullish(), crossed: wire_number.nullish(),
    join: wire_join.nullish(),
});

const wire_line_status = z.object({
    inserter: wire_number, copy: wire_number, status: z.enum(["graph", "hand", "fallback", "legacy"]),
    rule: z.string().optional(), reason: z.string().optional(), entity: wire_number.nullish(),
});

function handAt(hand: z.infer<typeof wire_line_hand>, to: number): HandAt {
    const by = (tick: unknown): number | null => typeof tick === "number" && tick < to ? tick : null;
    const stacks = hand.stacks.filter(it => it.put < to).map(it => {
        const merged = by(it.merged);
        return { put: it.put, merged, terminal: merged === null ? null : (it.terminal ?? null) };
    });
    const [queued, held] = [by(hand.queued), by(hand.held)];
    return { inserter: hand.inserter, copy: hand.copy, line: hand.line, arrival: hand.arrival, stacks, last: by(hand.last),
        queued, held, join: queued === null && held === null ? null : hand.join ?? null, crossed: by(hand.crossed) };
}


/** A ladder's compact rows have a nine-field header and a triple per stack.
 * Read one hand at a time, cutting events at the same tick as handAt. */
function* handsAt(member: Readonly<Record<string, unknown>>, to: number): Generator<HandAt> {
    if (member.events === undefined) {
        for (const hand of z.array(wire_line_hand).parse(member.hands)) {
            if (hand.arrival < to) yield handAt(hand, to);
        }
        return;
    }
    const terminals = z.array(z.object({ line: z.string(), belt: wire_number.optional(), lane: wire_number.optional() })).parse(member.terminals);
    const number = (v: unknown): number => {
        if (typeof v !== "number") throw new Error("the core's output line event needs a number");
        return v;
    };
    const by = (v: unknown) => v === null || number(v) >= to ? null : v as number;
    const terminalOf = (v: unknown) => {
        const terminal = terminals[number(v)];
        if (terminal === undefined) throw new Error("the core's output line event has an unknown line");
        return terminal;
    };
    if (!Array.isArray(member.events)) throw new Error("the core's output line events are not an array");
    for (const row of member.events) {
        if (!Array.isArray(row) || row.length < 9 || row.length % 3 !== 0) throw new Error("invalid output line event");
        const arrival = number(row[3]);
        if (arrival >= to) continue;
        const queued = by(row[5]), held = by(row[6]);
        const join = row[8] === null || (queued === null && held === null) ? null : wire_join.parse(row[8]);
        const stacks: HandAt["stacks"] = [];
        for (let i = 9; i < row.length; i += 3) {
            const put = number(row[i]);
            if (put >= to) continue;
            const merged = by(row[i + 1]);
            const terminal = merged === null || row[i + 2] === null ? null : terminalOf(row[i + 2]);
            stacks.push({ put, merged, terminal });
        }
        yield { inserter: number(row[0]), copy: number(row[1]), line: terminalOf(row[2]).line, arrival,
            last: by(row[4]), queued, held, crossed: by(row[7]), join, stacks };
    }
}

/**
 * The hands of the core's member that met a queue before tick `to` (a queue refusal of a put, or a placed stack held before
 * a merge), as they stood then: each with the puts of its stacks and the tick it crossed (null where not before `to`). The
 * graph judge counts a hand of these as delivered at its crossing, not at its puts; a hand that met no queue is in free
 * travel after its placement and counts at its puts.
 */
export function queuedHandsOf(member: unknown, to: number): { inserter: number; copy: number; puts: number[]; crossed: number | null }[] {
    const source = recordOf(member);
    if (source.events === undefined && !Array.isArray(source.hands)) return [];
    const queued = [];
    for (const hand of handsAt(source, to)) {
        if (hand.queued !== null || hand.held !== null) {
            queued.push({ inserter: hand.inserter, copy: hand.copy, puts: hand.stacks.map(it => it.put), crossed: hand.crossed });
        }
    }
    return queued;
}


/** What the reader is given beside the member: the lines to route the planned hands by and the target rates; the keys judged missed */
export interface OutputLinesReading {
    /** The config's `output_lines`, for the planned routing and the terminal lanes */
    section?: OutputLinesRouting;
    /** The target rate of each output inserter: with `section`, each delivery's `expected` */
    rateOf?: (inserter: number) => { items_per_second: number; hand: number } | undefined;
    /** The keys behind their target by more than one hand beyond the run without the lines, where that run judged them; else misses are null */
    missed?: readonly { inserter: number; copy: number }[];
    /** On a failed one-copy run, infer misses only from unfinished hands that met a queue. */
    infer_misses_from_waits?: boolean;
}


/**
 * The core's `output_lines` member read over the window `[from, to)`: every hand cut back to `to` from the ticks of its
 * events, so a reading at an earlier end of a ladder run is the reading of a run stopped there.
 * - `waits`: queue delay only. A refusal at free cadence (the hand's own stacks moving off freely) is none.
 * - `deliveries`: by terminal line, at the terminal their stacks reached, the hands crossed in the window: a hand that met a
 *   queue at its crossing (one started before `from` included), as the verdict counts it; one that met no queue where it
 *   started in the window. The hands in free travel at `to` at their planned terminal, apart (`free_travel`).
 * - `misses`: each key of `reading.missed` with the join and tick of its own first wait in the window.
 */
export function outputLinesEvidenceOf(value: unknown, window: [number, number], reading: OutputLinesReading = {}): OutputLinesEvidence {
    const member = z.object({ statuses: z.array(wire_line_status),
        window: z.tuple([wire_number, wire_number]).optional() }).parse(value);
    const [from, to] = window;
    // the core gives every event before its own window's end: a reading past it would miss what came after
    if (member.window !== undefined && member.window[1] < to) {
        throw new Error(`the core's output_lines go up to tick ${member.window[1]}, and the reading asks up to ${to}`);
    }
    const { section, rateOf, missed } = reading;
    const statuses = member.statuses;
    const lanes = new Map((section?.terminal_lanes ?? []).map(it => [it.line, { belt: it.belt, lane: it.lane }]));
    const deliveries = new Map<string, OutputLinesDelivery>();
    const deliveryOf = (terminal: { line: string; belt?: number; lane?: number }): OutputLinesDelivery => {
        let delivery = deliveries.get(terminal.line);
        if (delivery === undefined) {
            const where = terminal.belt !== undefined ? { belt: terminal.belt, lane: terminal.lane! } : lanes.get(terminal.line) ?? {};
            delivery = { ...where, line: terminal.line, crossed: 0, free_travel: 0 };
            deliveries.set(terminal.line, delivery);
        }
        return delivery;
    };
    if (section !== undefined && rateOf !== undefined) {
        for (const [line, hands] of expectedHandsOf(section, statuses, window, rateOf)) deliveryOf({ line }).expected = hands;
    }
    const waits: OutputLinesWait[] = [];
    const terminals_by_drop = new Map<string, { belt?: number; lane?: number }>();
    const hand_counts = new Map<string, { delivered: number; held: number }>();
    const planned_by_line = new Map<string, string | null>();
    for (const hand of handsAt(recordOf(value), to)) {
        let latest: HandAt["stacks"][number] | undefined;
        for (const stack of hand.stacks) {
            if (stack.terminal !== null && (latest === undefined || stack.merged! >= latest.merged!)) latest = stack;
        }
        const reached = latest?.terminal ?? null;
        if (reached === null && section !== undefined && !planned_by_line.has(hand.line)) {
            planned_by_line.set(hand.line, plannedTerminalOf(section, hand.line));
        }
        const planned = planned_by_line.get(hand.line) ?? null;
        const terminal: { line: string; belt?: number; lane?: number } | null = reached ?? (planned === null ? null : { line: planned });
        const where: { belt?: number; lane?: number } = terminal === null ? {} : terminal.belt !== undefined ? { belt: terminal.belt, lane: terminal.lane! } : lanes.get(terminal.line) ?? {};
        const starts = [hand.queued, hand.held].filter((tick): tick is number => tick !== null);
        const key = `${hand.inserter}/${hand.copy}`;
        if (where.belt !== undefined && (reached !== null || !terminals_by_drop.has(key))) terminals_by_drop.set(key, where);
        if (reading.infer_misses_from_waits) {
            const count = hand_counts.get(key) ?? { delivered: 0, held: 0 };
            if (starts.length > 0) {
                if (hand.crossed !== null && hand.crossed >= from) count.delivered++;
                if (hand.crossed === null && hand.arrival >= from) count.held++;
            } else if (hand.arrival >= from && hand.last !== null) count.delivered++;
            hand_counts.set(key, count);
        }
        if (starts.length > 0) {
            // a hand held at a merge recovers at its last merge; one only refused a put, at its last stack down
            const recovery = hand.held !== null ? hand.crossed : hand.last;
            if (recovery === null || recovery >= from) {
                waits.push({ inserter: hand.inserter, copy: hand.copy, line: hand.line, ...where, start: Math.min(...starts), recovery: recovery ?? "open", join: hand.join });
            }
        }
        if (terminal === null) continue;
        // a hand that met a queue counts at its crossing, as the verdict counts it (`deliveredRunOf`): one started before the
        // window and crossed in it counts; one that met no queue counts by its start, as the verdict counts it at its puts
        if (starts.length > 0) {
            if (hand.crossed !== null && hand.crossed >= from) deliveryOf(terminal).crossed++;
            continue;
        }
        if (hand.arrival < from) continue;
        if (hand.crossed !== null) deliveryOf(terminal).crossed++;
        // placed by the end and met no queue: in free travel, not crossed and not short
        else if (hand.last !== null) deliveryOf(terminal).free_travel++;
    }
    waits.sort((a, b) => a.start - b.start);
    const inferred = reading.infer_misses_from_waits ? statuses.filter(row => {
        if (row.status !== "graph") return false;
        const count = hand_counts.get(`${row.inserter}/${row.copy}`);
        const rate = rateOf?.(row.inserter);
        if (count === undefined || rate === undefined) return false;
        const expected = rate.items_per_second * (to - from) / 60 / rate.hand;
        return Math.min(expected - count.delivered, count.held) > 1 + 1e-9;
    }) : undefined;
    const misses = (missed ?? inferred)?.map(key => {
        const own = waits.find(it => it.inserter === key.inserter && it.copy === key.copy);
        const drop = section?.drops.find(it => it.inserter === key.inserter && it.copy === key.copy);
        const planned = section === undefined || drop === undefined ? null : plannedTerminalOf(section, drop.line);
        const where = own?.belt !== undefined ? { belt: own.belt, lane: own.lane }
            : terminals_by_drop.get(`${key.inserter}/${key.copy}`) ?? (planned === null ? {} : lanes.get(planned) ?? {});
        return { inserter: key.inserter, copy: key.copy, ...where, join: own?.join ?? null, tick: own?.start ?? null };
    }).sort((a, b) => (a.tick ?? Infinity) - (b.tick ?? Infinity) || a.copy - b.copy || a.inserter - b.inserter) ?? null;
    return { statuses, window, deliveries: [...deliveries.values()], waits, misses };
}


/**
 * The output lines of a one-copy run read by `builtRunOf`, or how to ask for them where the run was made without: a property
 * of the run that no enumeration sees (the run's copies, `withOwnStabilityCheck`, keep it with its other descriptors). The run
 * and its copies share one object, so what one of them asks for all of them have.
 */
interface RunLines { recorded?: OutputLinesEvidence; ask?: () => OutputLinesEvidence | undefined }
const RUN_LINES = Symbol("output_lines");
type LinedRun = (BuildRun | TrialRun | ClockOnlyRun) & { [RUN_LINES]?: RunLines };

/** Gives a result made from a run (`trialRunOf`, `clockOnlyRunOf`) the run's output lines, read or still to be asked for */
export function withOutputLinesFrom<T extends object>(result: T, run: LinedRun): T {
    return Object.defineProperty(result, RUN_LINES, { value: run[RUN_LINES] });
}

/**
 * The output lines of a run of one copy (`builtRunOf`): the core's member read over its own window, with the config's lines
 * routing the hands; undefined where the config states none, or those of several copies. The first read of a run made
 * `without_output_lines` simulates that run once more, with them.
 */
export function outputLinesOfRun(run: LinedRun): OutputLinesEvidence | undefined {
    const lines = run[RUN_LINES];
    if (lines?.ask !== undefined) {
        lines.recorded = lines.ask();
        lines.ask = undefined;
    }
    return lines?.recorded;
}


/**
 * What `copyLaneTakes` reads of a run of the copies over (`recorded.read`, shared-lane-verdict.ts), from the core's `copies`
 * member: its lists as they are; a stop record's `pickups` and the `taker_hands`, given as
 * `[key, value]` pairs, as the Maps TypeScript keeps them in; the `output_belt` where the run has one (`outputBeltOf`, every
 * hand: the run's end). No `conditions` and no `timetable` (the maker log's: such a run is not asked).
 */
const wire_copies = z.object({
    takes: z.array(z.object({
        belt_id: z.number(), lane: z.union([z.literal(1), z.literal(2)]), item: wire_item, copy: z.number(), inserter_id: z.string(), hands: z.array(wire_hand),
    })),
    made: z.array(z.object({
        copy: z.number(), kind: z.enum(["machine", "output_inserter"]), id: z.number(),
        counts: z.array(z.object({ tick: z.number(), amount: z.number() })),
    })),
    last_tick: z.number(),
    stops: z.array(z.object({
        copy: z.number(), inserter_id: z.string(),
        stopped: z.array(z.object({ tick: z.number(), item: wire_item, stop: z.enum(["lane_empty", "machine_full", "other"]) })),
        pickups: z.array(z.tuple([wire_item, z.array(z.number())])),
    })),
    taker_hands: z.array(z.tuple([z.string(), z.array(wire_hand)])),
    output_belt: z.unknown().optional(),
});


const wire_without_made = wire_copies.omit({ made: true });

const wire_flat_takes = wire_without_made.extend({
    items: z.array(wire_item),
    takes: z.array(wire_copies.shape.takes.element.extend({ hands: z.number().int().nonnegative() })),
    stops: z.array(wire_copies.shape.stops.element.extend({ stopped: z.unknown() })),
    taker_hands: z.array(z.tuple([z.string(), z.unknown()])),
});

function flatTakesOf(value: unknown): z.infer<typeof wire_without_made> {
    const { items, takes, stops, taker_hands, ...rest } = wire_flat_takes.parse(value);
    const hands = taker_hands.map(([id, flat]) => [id, handsOfTriples(flat, items)] as [string, z.infer<typeof wire_hand>[]]);
    return {
        ...rest,
        taker_hands: hands,
        takes: takes.map(({ hands: index, ...take }) => {
            const recorder = hands[index];
            if (recorder === undefined) throw new Error("missing recorder for the core's take");
            return { ...take, hands: recorder[1].filter(hand => sameItem(hand.item, take.item)) };
        }),
        stops: stops.map(({ stopped: flat, ...row }) => {
            if (!Array.isArray(flat) || flat.length % 3 !== 0) throw new Error("the core's stops are not triples");
            const stopped = [];
            for (let k = 0; k < flat.length; k += 3) {
                const tick = flat[k], code = flat[k + 1], stop = flat[k + 2];
                if (!Number.isFinite(tick) || !Number.isInteger(code) || code < 0 || code >= items.length
                    || (stop !== "lane_empty" && stop !== "machine_full" && stop !== "other")) {
                    throw new Error("invalid stop in the core's copies");
                }
                stopped.push({ tick, item: items[code], stop });
            }
            return { ...row, stopped };
        }),
    };
}

export function copiesTakesOf(value: unknown): CopyLaneTakes {
    if (value !== null && typeof value === "object" && "refused" in value) {
        throw new Error(`the core's copies refused: ${String(value.refused)}`);
    }
    const { made_flat, items } = recordOf(value);
    const copies = items === undefined && made_flat === undefined ? wire_copies.parse(value) : {
        ...(items === undefined ? wire_without_made.parse(value) : flatTakesOf(value)),
        made: made_flat === undefined ? wire_copies.shape.made.parse(recordOf(value).made) : madeAtEndsOf(made_flat),
    };
    return {
        takes: copies.takes,
        made: copies.made,
        last_tick: copies.last_tick,
        ...(copies.output_belt !== undefined && { output_belt: outputBeltOf(copies.output_belt) }),
        stops: copies.stops.map(({ pickups, ...stop }) => ({ ...stop, pickups: new ItemMap(pickups) })),
        taker_hands: new Map(copies.taker_hands),
    };
}


/**
 * The run's window cycle as `runWindowCyclesOf` makes it (unclocked-run.ts): its ticks, and under the option `exact_window_cycle`
 * its `exact_ticks` the option's ratio (the composed case, a pair with neither option nor `window_cycle_ticks`, never reaches the
 * core: `exactFallbackOf`)
 */
function durationOf(window_cycle_ticks: number, options: RunOptions): Duration {
    const duration = Duration.ofTicks(window_cycle_ticks);
    if (options.exact_window_cycle) duration.exact_ticks = ratioOf(fractionOf(options.exact_window_cycle));
    return duration;
}


/** A pair `[numerator, denominator]` of the answer as a Fraction */
const pairOf = ([n, d]: [number, number]): Fraction => new Fraction(n, d);


function stabilityOf(registry: EntityRegistry, value: z.infer<typeof wire_stability>): BuildRun["stability_check"] {
    const { full_output_chests, ...stability } = value;
    if (full_output_chests === undefined) return stability;
    return {
        ...stability,
        full_output_chests: full_output_chests.map(row => {
            const chest = registry.get(row.chest);
            if (!chest || !Entity.isChest(chest)) throw new Error(`Unknown output chest ${row.chest}`);
            return { chest_id: chest.entity_id.number, chest_type: chest.chest_type, name: chestName(chest.chest_type, chest.entity_id.number),
                item: row.item, item_label: textWords().item(row.item), held: row.held, capacity: chest.getCapacity(row.item),
                inserter_ids: row.inserters.map(id => freshIdOf(registry, id).number) };
        }),
    };
}


function parseRunFields(value: unknown) {
    const raw = decoded(value);
    const fields = wire_run_fields.parse(raw);
    if (typeof raw === "object" && raw !== null) {
        const record = raw as Record<string, unknown>;
        if (fields.repeat_proof?.status === "proved") {
            rememberWireWitness(fields.repeat_proof, record.return_witness);
        } else if (fields.state_repeat?.certification !== undefined) {
            rememberWireWitness(fields.state_repeat, record.return_witness);
        }
        if (fields.disturbance_trial !== undefined) {
            rememberLossWireWitnesses(record.disturbance_trial, fields.disturbance_trial);
        }
    }
    return fields;
}

/** Rebuild the plan with registry-owned entity IDs and retain the native start and duration of this run. */
export function builtRunOf(config: Config, options: RunOptions, value: unknown, derive: RunDerivations, historyAnswer: () => unknown,
    /** The `output_lines` member, from the same run made with it: given where the config states lines and this run left them out */
    linesAnswer?: () => unknown): BuildRun {
    const answer = recordOf(value);
    const drops = answer.final_hand_drops;
    if (options.final_hand_drops && (typeof drops !== "number" || !Number.isSafeInteger(drops) || drops < 0)) {
        throw new Error(`The simulator returned no valid drop count for ${options.final_hand_drops}.`);
    }
    const planning = options.cold_start !== true;
    if (planning && options.exact_window_cycle !== undefined) throw new Error("a planning run with a window cycle of its own");
    const registry = planning ? createEntityRegistryFromConfig(config) : registryOf(config);
    const entityOf = (id: string): Entity => {
        const entity = registry.get(id);
        if (entity === undefined) throw new Error(`planning: ${id} is not in the config's registry`);
        return entity;
    };
    const idOf = (id: string): EntityId => entityOf(id).entity_id;
    const fields = parseRunFields(answer.fields);
    const plan_member = wire_cycle_plan.parse(decoded(answer.output_cycle_plan));
    const marks = wire_plan_marks.parse(decoded(answer.plan_marks));
    const transfer_plan = wire_transfer_plan.parse(decoded(answer.transfer_plan));

    // the target: one object for the run and its plan (I8)
    const target_production_rate = TargetProductionRate.fromConfig(config.setpoint);
    // the transfer map in the plan's order: `serializable_transfer_plan`'s entities with `plan_marks.transfer_counts`
    const counts = new Map<string, { total: [number, number]; needed?: [number, number] }>(
        marks.transfer_counts.map(([id, total, needed]) => [id, { total, needed }]));
    const entries: [EntityId, EntityTransferCount][] = transfer_plan.serializable_transfer_plan.entities.map(e => {
        const c = counts.get(e.entity_id);
        if (c === undefined) throw new Error(`planning: plan_marks has no counts of ${e.entity_id}`);
        const entity = entityOf(e.entity_id);
        if (!Entity.isInserter(entity) && !Entity.isDrill(entity)) throw new Error(`planning: ${e.entity_id} cannot transfer items`);
        const value: EntityTransferCount = {
            entity,
            item_transfers: e.item_transfers.map(t => ({ item_name: t.item_name, transfer_count: new Fraction(t.numerator, t.denominator) })),
            total_transfer_count: pairOf(c.total),
            ...(c.needed !== undefined && { needed_transfer_count: pairOf(c.needed) }),
            stack_size: e.stack_size,
        };
        return [idOf(e.entity_id), value];
    });
    if (entries.length !== marks.transfer_counts.length) throw new Error("planning: plan_marks and the transfer plan hold other entities");
    const entity_transfer_map = new EntityTransferCountMap(entries);
    // the swing distribution in the transfer map's order (the member sends it sorted by id), each entity's id the map's key (I5)
    let swing_distribution: SwingDistributionMap | undefined;
    if (plan_member.swing_distribution !== undefined) {
        const by_id = new Map(plan_member.swing_distribution);
        swing_distribution = new Map();
        for (const [key, value] of entries) {
            const swings = by_id.get(key.id);
            if (swings === undefined) throw new Error(`planning: swing_distribution has no ${key.id}`);
            swing_distribution.set(key.id, { entity_id: key, swings_per_subcycle: swings,
                total_swings: Math.round(value.total_transfer_count.multiply(plan_member.cycle_multiplier).toDecimal()),
                cycle_multiplier: plan_member.cycle_multiplier });
        }
        if (swing_distribution.size !== by_id.size) throw new Error("planning: swing_distribution holds an entity the plan does not");
    }
    const total_duration_ticks = pairOf(plan_member.total_duration_ticks);
    const exact = target_production_rate.exact_setpoint;
    const output_cycle_plan: OutputCyclePlan = {
        total_duration: Duration.ofTicks(total_duration_ticks.toDecimal(), exact && ratioOf(total_duration_ticks)),
        total_duration_ticks,
        ...(plan_member.fluid_per_cycle !== undefined && { fluid_per_cycle: pairOf(plan_member.fluid_per_cycle) }),
        entity_transfer_map,
        production_rate: target_production_rate,
        fractional_swings_enabled: plan_member.fractional_swings_enabled,
        ...(swing_distribution !== undefined && { swing_distribution, cycle_multiplier: plan_member.cycle_multiplier }),
        terminal_swing_count_overridden: plan_member.terminal_swing_count_overridden,
        ...(marks.output_swing_pruning !== undefined && { output_swing_pruning: marks.output_swing_pruning }),
    };
    if (marks.fractional_start !== undefined) derive.setFractionalStart(output_cycle_plan, pairOf(marks.fractional_start));
    if (marks.planned_terminal_swing_count !== undefined) setPlannedTerminalSwingCount(output_cycle_plan, marks.planned_terminal_swing_count);
    if (marks.planned_with_fractional_swings === true) markPlannedWithFractionalSwings(output_cycle_plan);
    if (marks.has_output_shares === true) markMachineOutputShares(output_cycle_plan, options.equal_output_shares === true);

    // the plan's window cycle as `runWindowCyclesOf` makes it for a run with no window cycle of its own; the run's is the one
    // stated where it states one (`window_cycle_ticks`, else the timeline's: unclocked-run.ts, `window_cycle_ticks ?? timeline's`)
    const recipe_lcm: number = transfer_plan.recipe_lcm;
    const period = exact ? composedPeriod(total_duration_ticks, recipe_lcm, exact) : undefined;
    const planned = Duration.ofTicks(period?.toDecimal() ?? OutputCyclePlan.ticksOfCycles(output_cycle_plan, recipe_lcm));
    if (period) planned.exact_ticks = ratioOf(period);
    if (planned.ticks !== plan_member.window_cycle_ticks) throw new Error(`planning: window cycle ${planned.ticks} against the core's ${plan_member.window_cycle_ticks}`);
    const stated = options.window_cycle_ticks ?? options.timeline_recording?.window_cycle_ticks;
    const duration = stated === undefined ? (planning ? planned : durationOf(wire_number.parse(recordOf(decoded(answer.shadow)).window_cycle_ticks), options)) : durationOf(stated, options);

    // the outputs by id, the fresh registry's entities (static facts only: unclocked-run.ts `RunOutputCycle`)
    const inserterOf = (id: string): Inserter => {
        const entity = entityOf(id);
        if (!Entity.isInserter(entity)) throw new Error(`planning: ${id} is no inserter`);
        return entity;
    };
    const machineOf = (id: string): Machine => {
        const entity = entityOf(id);
        if (!Entity.isMachine(entity)) throw new Error(`planning: ${id} is no machine`);
        return entity;
    };
    const all_output_inserters: Inserter[] = plan_member.all_output_inserters.map(inserterOf);
    const output_inserters: Inserter[] = plan_member.output_inserters.map(inserterOf);
    const output_machine_state_machines: Machine[] = plan_member.output_machines.map(machineOf);

    let history: InventoryTransferHistory | undefined;
    let transitions: CompactStateTransitionHistory | undefined;
    const clocks = fields.inserter_clocks ?? {};
    const inserter_clocks = new Map<string, InserterClock>(Object.entries(clocks).map(([id, c]) => [id, {
        inserter_id: idOf(id), kind: c.kind, modulus: c.modulus, own_clock: c.own_clock, window: OpenRange.from(c.window.start, c.window.end),
    }]));
    // the late output hands in the order the controls were made, the context's inserters' (`orderInsertersDownstreamFirst` of the
    // registry's; the member sends them sorted as text)
    const inserter_order = new Map(orderInsertersDownstreamFirst(registry.getAll().filter(Entity.isInserter), inserter => inserter)
        .map((it, at) => [it.entity_id.id, at]));
    const late_ids = transfer_plan.late_output_hands;
    for (const id of late_ids) if (!inserter_order.has(id)) throw new Error(`planning: late_output_hands: ${id} is no inserter of the context`);
    // the crafting shares in the registry's machine order, as `plannedCraftingShares` makes them (the member sends them sorted as text)
    const registry_order = new Map(registry.getAll().map((e, at) => [e.entity_id.id, at]));
    const shares = transfer_plan.crafting_shares;
    for (const [id] of shares) if (!registry_order.has(id)) throw new Error(`planning: crafting_shares: ${id} is not in the registry`);
    const late = transfer_plan.late_output_hands_check;
    const run: BuildRun = {
        ...(options.record_timetable && { timetable: timetableRecordsOf(answer.timetable) }),
        clock_tick_at_start: fields.clock_tick_at_start,
        every_clock_runs_through: fields.every_clock_runs_through,
        ...(answer.first_cycle_stability !== undefined && { first_cycle_stability: stabilityOf(registry, wire_stability.parse(decoded(answer.first_cycle_stability))) }),
        ...(options.final_hand_drops && typeof drops === "number" && { final_hand_drops: drops }),
        entity_registry: registry,
        target_production_rate,
        output_machine_state_machines,
        output_inserters,
        all_output_inserters,
        output_inserter_ids: new Set(plan_member.all_output_inserters),
        output_cycle_plan,
        swing_counts: entity_transfer_map,
        recipe_lcm,
        computed_lcm: transfer_plan.computed_lcm,
        serializable_transfer_plan: transfer_plan.serializable_transfer_plan,
        crafting_shares: new Map([...shares].sort((a, b) => registry_order.get(a[0])! - registry_order.get(b[0])!)),
        always_enabled_by_config: derive.alwaysEnabledByConfig(config),
        inserter_clocks,
        duration,
        recorded_duration: Duration.ofTicks(fields["recorded_duration.ticks"]),
        ticks_simulated: fields.ticks_simulated,
        state_repeat: fields.state_repeat,
        ...(fields.repeat_proof !== undefined && { repeat_proof: fields.repeat_proof }),
        get final_history() { return history ??= finalHistoryOf(registry, recordOf(historyAnswer()).final_history); },
        get state_transition_history() { return transitions ??= transitionsOf(registry, recordOf(historyAnswer()).transitions); },
        fuel_levels: options.fuel_levels === true ? wire_fuel.parse(decoded(answer.fuel_levels)) : undefined,
        // `simulateClockOnly`'s run from a named start records its stock, as `builtRunOf` takes it
        ...stocksOf(options, answer.stock, fields.state_repeat),
        ...(fields.output_dropped_at_first_tick !== undefined && { output_dropped_at_first_tick: fields.output_dropped_at_first_tick }),
        ...(options.raw_transfers === true && { raw_transfers: rawTransfersOf(answer.transfers) }),
        timeline_recording: options.timeline_recording === undefined ? undefined
            : timelineOf(registry, options.timeline_recording, target_production_rate.copies, decoded(answer.timeline_recording)),
        stability_check: stabilityOf(registry, fields.stability_check),
        total_expected_output: fields.total_expected_output,
        used_terminal_swing_count: fields.used_terminal_swing_count,
        disturbance_trial: fields.disturbance_trial,
        pickups_from_the_take: fields.pickups_from_the_take,
        late_output_hands: new Set([...late_ids].sort((a, b) => inserter_order.get(a)! - inserter_order.get(b)!)),
        ...(late !== undefined && { late_output_hands_check: late }),
    };
    const built = run;
    const given = answer.output_lines ?? undefined;
    if (given !== undefined || linesAnswer !== undefined) {
        const section = (config as { output_lines?: OutputLinesRouting }).output_lines;
        const rateOf = plannedRatesOf(config, entries, total_duration_ticks, new Set(plan_member.all_output_inserters));
        const clocked = options.cold_start === true || config.inserters.some(row => row.overrides?.enable_control?.mode === "CLOCKED");
        // settled now: a caller can write to the run's stability check before the lines are read
        const reading = section !== undefined && Array.isArray(section.lines) ? { section, rateOf, infer_misses_from_waits: clocked && !built.stability_check.holds } : {};
        const evidenceOf = (value: unknown) => {
            const member = recordOf(value);
            return outputLinesEvidenceOf(member, z.tuple([wire_number, wire_number]).parse(member.window), reading);
        };
        const lines: RunLines = given !== undefined ? { recorded: evidenceOf(given) } : { ask: () => {
            const value = linesAnswer!();
            return value === undefined ? undefined : evidenceOf(value);
        } };
        Object.defineProperty(built, RUN_LINES, { value: lines });
    }
    return built;
}


/**
 * The target rate of each output inserter of a run of one copy, by its number, from the plan's transfers: the setpoint item's
 * transfers of the output cycle in hands of the inserter's hand, over the cycle's ticks (the rate judge's `targetRatesOf`
 * from the plan the run was given)
 */
function plannedRatesOf(config: Config, entries: readonly [EntityId, EntityTransferCount][], total_duration_ticks: Fraction, output_ids: ReadonlySet<string>):
    (inserter: number) => { items_per_second: number; hand: number } | undefined {
    const traits = traitsOf(config);
    const seconds = total_duration_ticks.divide(60);
    const item = config.setpoint.item;
    const rates = new Map<number, { items_per_second: number; hand: number }>();
    for (const [key, transfer] of entries) {
        if (!output_ids.has(key.id)) continue;
        const of_target = transfer.item_transfers.find(it => sameItem(it.item_name, item));
        if (of_target === undefined) continue;
        const hand = handOfItem(traits, key.id, item);
        rates.set(key.number, { items_per_second: of_target.transfer_count.multiply(hand).divide(seconds).toDecimal(), hand });
    }
    return inserter => rates.get(inserter);
}


/** The core's loops of a run, through the ledger's own bookkeeping (`beginTickLoop`), one loop each as TypeScript's steps begin them */
const LOOP_ORDER = [
    ["prepare_step", "prepare"], ["prepare_step", "backpressure_prepare"], ["prepare_step", "fill"],
    ["warmup_step", "warm_up"], ["simulate_step", "span"], ["simulate_step", "extra_span"], ["loss_trials", "loss"],
] as const satisfies readonly [TickLoop, string][];


type WireLoopLedger = Partial<Record<typeof LOOP_ORDER[number][1], { stepped: number; left_out: number; continuation_credited?: number; warmup_reused?: number } | null>>
    & { cut_reasons?: CutReasons };


export function feedTheLoops(loops: Record<string, number | null | undefined>, ledger?: WireLoopLedger, credited_loss = 0): void {
    for (const [loop, name] of LOOP_ORDER) {
        const work = ledger?.[name];
        const ticks = ledger === undefined ? loops[name] : work?.stepped;
        if (ticks === null || ticks === undefined) continue;
        beginTickLoop(loop, () => ticks, work?.left_out, name === "loss" ? credited_loss : (work?.warmup_reused ?? 0))?.close();
    }
    countCutReasons(ledger?.cut_reasons);
}


/** The core's warm-up shadow, through the ledger's own `beginShadow`, where a ledger is open (as `shadowOfOutputs` begins it) */
export function feedTheShadow(shadow: unknown): void {
    if (!tickLedgerReadsShadows() || shadow === undefined) return;
    const s = decoded(shadow) as { window_cycle_ticks: number; asked: number; warm_up: number[][]; judged: number[] | null; row: { outcome: string } };
    const queue: number[][] = [...s.warm_up];
    const outputs = s.row.outcome === "no_output" ? 0 : Math.max(1, s.warm_up[0]?.length ?? 1);
    const watch = beginShadow(s.window_cycle_ticks, s.asked, outputs, () => queue.shift()!);
    if (watch === undefined) return;
    if (watch.warm_up !== undefined) {
        for (let cycle = 1; cycle < s.warm_up.length; cycle++) watch.warm_up.cycleEnded();
        const judged = s.judged;
        queue.push(new Array<number>(judged?.length ?? outputs).fill(0));
        if (judged !== null) queue.push(judged);
        const recorder = watch.judged(() => judged === null ? 0 : s.window_cycle_ticks);
        if (judged !== null) recorder?.record();
    }
    watch.finish();
}


/** The core's fill reports, to whoever watches the fills (`reportFill`) */
export function feedTheFills(fills: unknown[] | undefined): void {
    for (const fill of fills ?? []) reportFill(decoded(fill) as FillReport);
}
