/** What the core's `output_lines` member says of the hands on a build's output lines. */
import { z } from 'zod';
import { recordOf } from './core-result-stock';
import { wire_number } from './core-run-wire';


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
