import { ItemMap, ItemSet, sameItem } from '../../data/item-ref';
import type { ItemRef } from '../../data/item-ref';
import { outputLinesEvidenceOf, queuedHandsOf, type OutputLinesEvidence, type OutputLinesRouting } from '../plan/core-result';
import { windowCycleTicks, type WindowCycle } from '../../common/subtick-window-cycle';
import type { Config } from '../../config';
import type { Logger } from '../../common/logger';
import type { OpenRange } from '../../data-types';
import Fraction from '../../data-types/fraction';
import { Entity, EntityId } from '../../entities';
import { laneFactsOfConfig } from '../../entities/traits/build-traits';
import { beltSpeedOf, tilesPerTickOf } from '../../entities/belt/belt-speed';
import { handOfItem, traitsOf, traitsOfMachine } from '../../entities/traits/traits-of';
import type { SerializableClockWindows } from '../clock/clock';
import { computeMachineTargetRates } from '../generate/machine-target-rates';
import { OutputCyclePlan } from '../sequence/cycle/output-cycle';
import { targetInsertersOf, targetItemOf, targetMachinesOf } from '../sequence/cycle/target-ends';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import type { ModelLane } from './shared-lane-lanes';
import { copiesSpanSeamInput, HandDropped, ladderSeamInput, LaneRow, SharedLaneLayout } from './shared-lane-model';
import type { OutputBeltRun } from './output-belt-run';
import { claimedStacksOf, clockLaneLoadOf, CopySpacing, LoggedRun, pickupPhasesOf, SharedLanesForLog } from './shared-lane-log';
import { TargetProductionRate } from '../generate/target-production-rate';
import { clockSeamInputs } from '../trial/trial-core';
import { aloneLaneRun, copiesSpanRun, ladderLaneRun } from '../plan/run-backend';
import { lossLimitOf } from '../trial/disturbance-trial';
import { copyLaneTakes, laneFillForLog } from './shared-lane-verdict-types';
import type { BehindTarget, CopiesMade, CopyLaneTake, CopyLaneTakes, CopyMade, JoinFull, MissedInWindowCycle, MissedSwingCause, MissedSwingStops, OutputEnds, RateJudgeOpenCase, SharedLaneLoss, SharedLaneLossFacts, StoppedTick, TakerStops, TakerSwings } from './shared-lane-verdict-types';

/** The tick window cycle `k` of the clock starts in: the clock stands at 0 in the run's first tick */
export const cycleStart = (k: number, window_cycle_ticks: number) => Math.ceil(k * window_cycle_ticks - 1e-9);



/** The hands put down from tick `from` up to, not including, tick `to` */
const handsIn = (hands: readonly HandDropped[], from: number, to: number) => hands.filter(hand => hand.tick >= from && hand.tick < to);



/** Items of the hands */
const itemsOf = (hands: readonly HandDropped[]) => hands.reduce((sum, hand) => sum + hand.items, 0);



/** What one taker of one copy put down short of the run of one copy, over the judged window cycles of one run of the copies */
export interface Shortfall {
    /** Items short of the run of one copy */
    short: number;
    /** One hand of the taker for the lane's item */
    hand: number;
    loss: Omit<SharedLaneLoss, "text">;
    /** What the run shows beside the loss (`SharedLaneLossFacts`), the parts a later run adds left out */
    facts: SharedLaneLossFacts;
}



/** The run of one copy alone: what each taker put down, the run's last tick, and the hand of each taker for an item */
export interface AloneRun {
    recorders: Map<string, { hands: HandDropped[]; pickups: HandDropped[]; hand_ends: number[] }>;
    last_tick: number;
    handOf: (inserter_id: string, item: ItemRef) => number;
}



/**
 * Runs one copy alone, with a stock of each lane of its own, recording the takers named and the output inserters named
 * (`output_ids`: the copy's output swings alone, for a loss whose cause is the output belt); recorders change nothing in the run.
 * Through the run backend's hook above the seam (plan/run-backend.ts `aloneLaneRun`), given the run's seam input
 * (`clockSeamInputs`, the steps `runClockOnBuild` takes before the seam); with no backend installed, the run as it is.
 */
export function runAlone(under: Config, taker_ids: readonly string[], windows: Map<string, OpenRange[]>, window_cycle: WindowCycle,
    window_cycles: number, logger: Logger, output_ids: readonly string[] = []): AloneRun {
    const config: Config = { ...under, overrides: { ...under.overrides, derive_clock_windows: false } };
    const ids = [...new Set([...taker_ids, ...output_ids])];
    const [seam_config, options] = clockSeamInputs(config, windows, window_cycle, logger, {
        simulate_window_cycles: window_cycles, record_histories: false, factorio_states: false, align_fill: true,
    });
    return aloneLaneRun({ config: seam_config, options, ids, taker_ids });
}



/** One run of the copies, read over its judged window cycles: the takers short of the run of one copy, and what each copy made */
export interface RunOfCopies {
    shortfalls: Shortfall[];
    made: CopyMade[];
    /** The judged window cycles, from the tick `from` up to, not including, the tick `to` */
    from: number;
    to: number;
    /** The judged window cycles, by count */
    window_cycles: number;
    /** What each copy after the config's own holds, in order: every entity, or the ids of the entities a part copy holds */
    holds: SharedLaneLayout["copies"]["later"];
    /** Where the config states its output belt: by the copy (1 the config's own), the hands its side belt held in the span */
    join_full?: ReadonlyMap<number, JoinFull>;
    /** Where the config states its output belt: every copy's held hands and hands in the span, held or not */
    join_waits?: ReadonlyMap<number, JoinFull>;
    /** Where the config states its output belt: by the copy, its hands on the output belt in each window cycle of the span */
    output_swings?: ReadonlyMap<number, number[]>;
    /** Only where the maker log asked for it: the run as the log gives it, its count of losses left at 0 */
    for_log?: LoggedRun;
    /** Where the config's `output_lines` installed: their status and evidence over the judged window */
    output_lines?: OutputLinesEvidence;
    /** The core's member the evidence is read from, for the verdict's reading of it with the planned hands */
    lines_member?: unknown;
}



/** How the copies stand along a row in the run: `copy_offset`, else the length of a copy from the positions of the row's takers, else its width */
function spacingOf(config: Config, row: LaneRow): CopySpacing {
    if (row.step_stated) return "copy_offset";
    const takers = new Set(row.takers.map(taker => taker.inserter_id));
    const positioned = config.inserters.every((inserter, index) => !takers.has(EntityId.forInserter(inserter.id ?? index + 1).id) || inserter.position !== undefined);
    return positioned ? "copy_length" : "copy_width";
}



/**
 * The run of the copies as the log gives it: its span, and on each row the copies share the stacks they claim, from the
 * pickups of the run of one copy alone and the copies' reaches, with the motion of the lane at each copy's reach from
 * the record of the four conditions
 */
function loggedRunOf(under: Config, reading: number, layout: SharedLaneLayout, alone: AloneRun, clock_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number, window_cycles: number, first_cycle: number, end_cycle: number): LoggedRun {
    const from = cycleStart(first_cycle, window_cycle_ticks), to = cycleStart(end_cycle, window_cycle_ticks);
    const claimed_stacks = layout.rows.filter(row => row.copies > 1).flatMap(row => {
        const belt = under.belts.find(it => it.id === row.belt_id)!;
        const item = belt.lanes[row.lane - 1].ingredient;
        if (item === null) return [];
        const ids = [...new Set(row.takers.map(taker => taker.inserter_id))];
        const phases = new Map(ids.map(id => [id, pickupPhasesOf(alone.recorders.get(id)?.pickups ?? [], item, from, to, window_cycle_ticks)] as const));
        return [claimedStacksOf({ row, item, spacing: spacingOf(under, row), tiles_per_tick: tilesPerTickOf(beltSpeedOf(belt.type)), window_cycle_ticks, phases,
            takers_without_windows: ids.filter(id => (clock_windows.get(id) ?? []).length === 0) })];
    });
    const flow = layout.rows[0]?.flow ?? { x: 0, y: 0 };
    return { reading, flow: [flow.x, flow.y], window_cycles, first_cycle, end_cycle, losses: 0, claimed_stacks };
}



/**
 * The takers of the copies that put down fewer items of their lane's item than the run of one copy alone, over the whole
 * window cycles of the clock in the second half of both runs, and what each copy's machines and output inserters made
 */
export function shortfallsOf(under: Config, lanes: readonly ModelLane[], layout: SharedLaneLayout, alone: AloneRun, windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle, window_cycles: number, logger: Logger, ends: OutputEnds | null, for_log: { reading: number; errors: string[] } | null = null): RunOfCopies {
    return shortfallsSpanOf(under, lanes, layout, alone, windows, window_cycle, window_cycles, logger, ends, for_log).run;
}



/** A run of the copies as the judge reads it, and the last tick its judged span is read up to */
export interface CopiesSpan {
    run: RunOfCopies;
    last_tick: number;
}



/** `shortfallsOf`, with the last tick it judged up to */
export function shortfallsSpanOf(under: Config, lanes: readonly ModelLane[], layout: SharedLaneLayout, alone: AloneRun, windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle, window_cycles: number, logger: Logger, ends: OutputEnds | null, for_log: { reading: number; errors: string[] } | null = null): CopiesSpan {
    const taken = copyLaneTakes(under, windows, window_cycle, layout, window_cycles, logger, ends);
    return shortfallsViewOf(under, lanes, layout, alone, windows, windowCycleTicks(window_cycle), window_cycles, taken, for_log);
}



/** What `shortfallsOf` reads of a run of the copies that is over, from what its recorders kept (`copyLaneTakes`) */
function shortfallsViewOf(under: Config, lanes: readonly ModelLane[], layout: SharedLaneLayout, alone: AloneRun, windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number, window_cycles: number, taken: CopyLaneTakes, for_log: { reading: number; errors: string[] } | null): CopiesSpan {
    const facts = laneFactsOfConfig(under);
    const { takes, made, last_tick, output_belt, output_lines, stops, taker_hands } = taken;
    const last = Math.min(alone.last_tick, last_tick);
    const first_cycle = Math.ceil(last / 2 / window_cycle_ticks), end_cycle = Math.floor((last + 1) / window_cycle_ticks + 1e-9);
    const from = cycleStart(first_cycle, window_cycle_ticks), to = cycleStart(end_cycle, window_cycle_ticks);
    const holds = layout.copies.later;
    const join_full = output_belt === undefined ? undefined : joinFullOf(output_belt, from, to);
    const join_waits = output_belt === undefined ? undefined : joinWaitsOf(output_belt, from, to);
    const output_swings = output_belt === undefined ? undefined : outputSwingsOf(output_belt, first_cycle, end_cycle, window_cycle_ticks);
    const logged_run = for_log === null ? undefined
        : forLog(() => loggedRunOf(under, for_log.reading, layout, alone, windows, window_cycle_ticks, window_cycles, first_cycle, end_cycle), for_log.errors);
    const joins = { ...(join_full !== undefined && { join_full }), ...(join_waits !== undefined && { join_waits }), ...(output_swings !== undefined && { output_swings }),
        ...(logged_run !== undefined && { for_log: logged_run }), ...linesOver(under, output_lines, from, to) };
    const span = Math.max(0, end_cycle - first_cycle);
    if (end_cycle <= first_cycle) return { run: { shortfalls: [], made, from, to, window_cycles: span, holds, ...joins }, last_tick: last };
    // a taker that takes one item from both lanes of its belt has the same hands on both: a hand cannot be told by its lane,
    // so it makes one loss for the item, which names both lanes
    const by_taker = new Map<string, ItemMap<CopyLaneTake[]>>();
    const take_groups: CopyLaneTake[][] = [];
    for (const take of takes) {
        const key = `${take.copy}|${take.inserter_id}|${take.belt_id}`;
        const by_item = by_taker.get(key) ?? new ItemMap<CopyLaneTake[]>();
        const group = by_item.get(take.item);
        if (group === undefined) {
            const next = [take];
            by_item.set(take.item, next);
            take_groups.push(next);
        } else group.push(take);
        by_taker.set(key, by_item);
    }
    const shortfalls = take_groups.flatMap(([take, ...others]) => {
        const alone_hands = handsIn((alone.recorders.get(take.inserter_id)?.hands ?? []).filter(hand => sameItem(hand.item, take.item)), from, to);
        const hands = handsIn(take.hands, from, to);
        const alone_items = itemsOf(alone_hands), items = itemsOf(hands);
        if (items >= alone_items) return [];
        const hand = alone.handOf(take.inserter_id, take.item);
        const lane = lanes.find(it => it.belt_id === take.belt_id && it.lane === take.lane)!;
        const row = layout.rows.find(it => it.belt_id === take.belt_id && it.lane === take.lane)!;
        const runAs = (of: 1 | 2) => facts.of(take.belt_id, of).lane_end.kind === "dead_end" ? "dead_end" as const : "infinite" as const;
        const other_lanes = others.map(other => ({ lane: other.lane, lane_end: lanes.find(it => it.belt_id === other.belt_id && it.lane === other.lane)!.stated.kind,
            run_as: runAs(other.lane) }));
        const loss = { belt_id: take.belt_id, lane: take.lane, lane_end: lane.stated.kind, run_as: runAs(take.lane),
            ...(other_lanes.length > 0 && { other_lanes }), item: take.item,
            copies: lane.shared ? under.setpoint.copies : 1, copy: take.copy + 1,
            inserter_id: Number(take.inserter_id.slice("inserter:".length)), items, alone_items,
            swings: hands.length, alone_swings: alone_hands.length, short_swings: hands.filter(it => it.items < hand).length,
            window_cycles: end_cycle - first_cycle, flow: row.flow };
        const step_tiles = row.step_tiles;
        const taker = row.takers.find(it => it.copy === take.copy && it.inserter_id === take.inserter_id)!;
        const tiles_a_tick = tilesPerTickOf(beltSpeedOf(under.belts.find(belt => belt.id === take.belt_id)!.type));
        const of_taker = stops.find(it => it.copy === take.copy && it.inserter_id === take.inserter_id);
        const loss_facts: SharedLaneLossFacts = { hand, step_tiles, travel_ticks: step_tiles / tiles_a_tick,
            ...(of_taker !== undefined && missedSwingStops(of_taker, stops.filter(it => it.copy === take.copy - 1),
                alone.recorders.get(take.inserter_id)?.hands ?? [], taker_hands.get(`${take.copy}|${take.inserter_id}`) ?? [],
                { first_cycle, end_cycle, window_cycle_ticks, travel_ticks: step_tiles / tiles_a_tick, reach_ticks: taker.length_tiles / tiles_a_tick })) };
        return [{ short: alone_items - items, hand, loss, facts: loss_facts }];
    });
    return { run: { shortfalls, made, from, to, window_cycles: span, holds, ...joins }, last_tick: last };
}



/**
 * What the output inserters of all the copies put down of the target's item over the judged span of a run of the copies;
 * null where the span is empty or no output inserter is recorded
 */
export function copiesMadeIn(run: RunOfCopies): CopiesMade | null {
    const outputs = run.made.filter(it => it.kind === "output_inserter");
    if (!(run.to > run.from) || outputs.length === 0) return null;
    const items = outputs.reduce((sum, { counts }) => counts.reduce((of, it) => it.tick >= run.from && it.tick < run.to ? of + it.amount : of, sum), 0);
    return { items_per_second: items / (run.to - run.from) * 60, window_cycles: run.window_cycles };
}



/**
 * The rate of the copies a judgement gives, of the runs the verdict judged by (one for each layout of the lanes and each
 * reading of an unknown lane end, the longer run where it was made), each with the losses that stood in it: of the runs
 * with a loss that stood, else of all, the one whose copies made the fewest items a second; the first of equals.
 * Undefined where no run has a rate.
 */
export function judgedCopiesMade(runs: readonly { made: CopiesMade | null; losses: number }[]): CopiesMade | undefined {
    const with_loss = runs.filter(it => it.losses > 0);
    const candidates = (with_loss.length > 0 ? with_loss : runs).flatMap(it => it.made === null ? [] : [it.made]);
    return candidates.reduce<CopiesMade | undefined>((low, it) => low === undefined || it.items_per_second < low.items_per_second ? it : low, undefined);
}



/** The window cycle a tick is in: the last that starts at or before it */
const cycleOf = (tick: number, window_cycle_ticks: number) => {
    let k = Math.floor(tick / window_cycle_ticks);
    while (k > 0 && cycleStart(k, window_cycle_ticks) > tick) k--;
    while (cycleStart(k + 1, window_cycle_ticks) <= tick) k++;
    return k;
};



/**
 * What stopped a taker's hand in the window cycles of the judged span in which it made fewer swings (hands of any of its
 * items) than the same inserter in the run of one copy alone: a window cycle with n fewer swings counts n missed swings,
 * each with what its stopped ticks show (`TakerStops`). An empty reach is the copy before's gap where a taker of that copy
 * took the held item the ticks an item takes from it to this copy before, within the ticks an item takes over the reach. Read from the records of the runs made; it makes no run.
 * With the counts, the same window cycle by window cycle (`TakerSwings`).
 */
function missedSwingStops(taker: TakerStops, before: readonly TakerStops[], alone_hands: readonly HandDropped[], hands: readonly HandDropped[],
    span: { first_cycle: number; end_cycle: number; window_cycle_ticks: number; travel_ticks: number; reach_ticks: number }): { stops: MissedSwingStops; swings: TakerSwings } {
    const { first_cycle, end_cycle, window_cycle_ticks, travel_ticks, reach_ticks } = span;
    const perCycle = (ticks: readonly number[]) => {
        const counts = new Map<number, number>();
        for (const tick of ticks) {
            const k = cycleOf(tick, window_cycle_ticks);
            if (k >= first_cycle && k < end_cycle) counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        return counts;
    };
    const alone = perCycle(alone_hands.map(it => it.tick)), copies = perCycle(hands.map(it => it.tick));
    const missed_cycles: MissedInWindowCycle[] = [];
    const stopped = new Map<number, StoppedTick[]>();
    for (const it of taker.stopped) {
        const k = cycleOf(it.tick, window_cycle_ticks);
        if (k >= first_cycle && k < end_cycle) stopped.set(k, [...stopped.get(k) ?? [], it]);
    }
    const fromBefore = (it: StoppedTick) => before.some(other => (other.pickups.get(it.item) ?? []).some(pickup => Math.abs(it.tick - pickup - travel_ticks) <= reach_ticks));
    const found: MissedSwingStops = { missed: 0, lane_empty: 0, gap_from_copy_before: 0, machine_full: 0, both: 0, neither: 0, lane_items: [], gap_items: [] };
    const items = new ItemSet(), gap_items = new ItemSet();
    for (let k = first_cycle; k < end_cycle; k++) {
        const fewer = (alone.get(k) ?? 0) - (copies.get(k) ?? 0);
        if (fewer <= 0) continue;
        const of_cycle = stopped.get(k) ?? [];
        const empty = of_cycle.filter(it => it.stop === "lane_empty");
        const full = of_cycle.some(it => it.stop === "machine_full");
        empty.forEach(it => items.add(it.item));
        found.missed += fewer;
        if (empty.length > 0) found.lane_empty += fewer;
        const gaps = empty.filter(fromBefore);
        gaps.forEach(it => gap_items.add(it.item));
        if (gaps.length > 0) found.gap_from_copy_before += fewer;
        if (full) found.machine_full += fewer;
        if (empty.length > 0 && full) found.both += fewer;
        if (empty.length === 0 && !full) found.neither += fewer;
        const cause: MissedSwingCause = gaps.length > 0 ? (full ? "both" : "gap") : full ? "full" : "neither";
        missed_cycles.push({ window_cycle: k - first_cycle + 1, missed: fewer, cause, lane_empty: empty.length > 0 });
    }
    found.lane_items = [...items];
    found.gap_items = [...gap_items];
    const alone_by_cycle = Array.from({ length: Math.max(0, end_cycle - first_cycle) }, (_, i) => alone.get(first_cycle + i) ?? 0);
    return { stops: found, swings: { items: [...new ItemSet(alone_hands.flatMap(it => it.item === null ? [] : [it.item]))], alone: alone_by_cycle, missed: missed_cycles } };
}



/**
 * The config with each output inserter dropping on a tile of its own: the run of the copies as it was before the output belt,
 * with neither the hand section (`output_belt`) nor the output lines (`output_lines`)
 */
export function withoutOutputBelt(config: Config): Config {
    const { output_belt: _output_belt, output_lines: _output_lines, ...without } = config as Config & { output_lines?: unknown };
    return without as Config;
}



/** The config's `output_lines` as the reader routes by them, where it states them with lines */
export function routingOf(config: Config): OutputLinesRouting | undefined {
    const section = (config as Config & { output_lines?: OutputLinesRouting }).output_lines;
    return section !== undefined && Array.isArray(section.lines) ? section : undefined;
}



/** The output lines' evidence over `[from, to)`, where the core gave their member, routed by the config's lines */
function linesOver(config: Config, output_lines: unknown, from: number, to: number): { output_lines?: OutputLinesEvidence; lines_member?: unknown } {
    if (output_lines === undefined || output_lines === null) return {};
    const section = routingOf(config);
    return { output_lines: outputLinesEvidenceOf(output_lines, [from, to], section === undefined ? {} : { section }), lines_member: output_lines };
}



/** Whether the output lines installed in a run: a drop of them has the status `graph` */
export function linesInstalled(run: RunOfCopies): boolean {
    return run.output_lines?.statuses.some(it => it.status === "graph") === true;
}



/** `deliveredRunOf` of each run read so far: a run is read once for each end, and never changed */
const delivered_runs = new WeakMap<RunOfCopies, RunOfCopies>();



/**
 * The run as its output lines deliver: each output inserter's items of a hand that met a queue (`queuedHandsOf`) counted at
 * the tick the hand crossed its merges, not at its puts, and not at all where it had not crossed by the judged window's end;
 * the items of a hand that met no queue at their puts (free travel). The run as it is where no line installed. Made once
 * for each run, with the queued hands gathered once by inserter and copy.
 */
export function deliveredRunOf(run: RunOfCopies): RunOfCopies {
    if (run.lines_member === undefined || !linesInstalled(run)) return run;
    const known = delivered_runs.get(run);
    if (known !== undefined) return known;
    const queued = queuedHandsOf(run.lines_member, run.to);
    // each put of a queued hand, by inserter and copy, to the tick its hand crossed
    const crossings = new Map<string, Map<number, number | null>>();
    for (const hand of queued.filter(it => it.puts.length > 0)) {
        const key = `${hand.inserter}|${hand.copy}`;
        const crossing = crossings.get(key) ?? new Map<number, number | null>();
        for (const put of hand.puts) crossing.set(put, hand.crossed);
        crossings.set(key, crossing);
    }
    const delivered = crossings.size === 0 ? run : { ...run, made: run.made.map(entry => {
        const crossing = entry.kind === "output_inserter" ? crossings.get(`${entry.id}|${entry.copy + 1}`) : undefined;
        if (crossing === undefined) return entry;
        const counts = entry.counts.flatMap(it => {
            if (!crossing.has(it.tick)) return [it];
            const at = crossing.get(it.tick)!;
            return at === null ? [] : [{ tick: at, amount: it.amount }];
        }).sort((a, b) => a.tick - b.tick);
        return { ...entry, counts };
    }) };
    delivered_runs.set(run, delivered);
    return delivered;
}



/**
 * One run of the copies, read over the whole window cycles of the second half of the run: every copy of `layout` built, on
 * the lanes of its rows (none for a run on the output belt alone), each output inserter putting its stacks onto the output
 * belt where `config` states it, else on a tile of its own; what each copy's machines and output inserters made, and its
 * hands on the output belt. It makes no run of one copy alone, so it finds no taker short.
 */
export function copiesRunOf(config: Config, layout: SharedLaneLayout, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, window_cycles: number,
    logger: Logger, ends: OutputEnds | null): RunOfCopies {
    return copiesSpanOf(config, layout, windows, window_cycle, window_cycles, logger, ends).run;
}



/** `copiesRunOf`, with the last tick it judged up to */
export function copiesSpanOf(config: Config, layout: SharedLaneLayout, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, window_cycles: number,
    logger: Logger, ends: OutputEnds | null): CopiesSpan {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    // through the run backend's hook above the seam (plan/run-backend.ts `copiesSpanRun`); with none installed, the run as it is
    return copiesSpanRun(copiesSpanSeamInput(config, windows, window_cycle, layout, window_cycles, logger),
        (made, last_tick, output_belt, output_lines) => ({ run: copiesViewOf(config, layout, made, last_tick, window_cycle_ticks, output_belt, output_lines), last_tick }));
}



/** What `copiesRunOf` reads of a run of the copies whose last tick so far is `last_tick` */
function copiesViewOf(config: Config, layout: SharedLaneLayout, made: CopyMade[], last_tick: number, window_cycle_ticks: number, output_belt: OutputBeltRun | undefined,
    output_lines: unknown): RunOfCopies {
    const first_cycle = Math.ceil(last_tick / 2 / window_cycle_ticks), end_cycle = Math.floor((last_tick + 1) / window_cycle_ticks + 1e-9);
    const from = cycleStart(first_cycle, window_cycle_ticks), to = cycleStart(end_cycle, window_cycle_ticks);
    return { shortfalls: [], made, from, to, window_cycles: Math.max(0, end_cycle - first_cycle), holds: layout.copies.later,
        ...(output_belt !== undefined && { join_full: joinFullOf(output_belt, from, to), join_waits: joinWaitsOf(output_belt, from, to),
            output_swings: outputSwingsOf(output_belt, first_cycle, end_cycle, window_cycle_ticks) }), ...linesOver(config, output_lines, from, to) };
}



/**
 * The rate judge's runs of the copies on one layout (`judgedByRate`) as one run from tick 0 of four times the long run's
 * window cycles. At the end of the long run's window cycles, and of twice as many, it is read as a run of that length
 * (`copiesSpanOf`) and goes on only where `goOn` says so. Where it runs to its end, it is read as `shortfallsSpanOf` reads its
 * run, against the run of one copy alone that `aloneOf` gives then. Recorders change nothing in a run, and nothing before
 * an end reads how long the run is: each reading is that of a run made for its own window cycles. An end is where such a
 * run has run its last tick, the repeat of its stability check included (`go_on_at`). A run stopped at an end runs that
 * repeat on as it ends, and its recorders record it, so each reading at an end is made when the run is asked there.
 */
export function ladderRunOf(under: Config, lanes: readonly ModelLane[], layout: SharedLaneLayout, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle,
    window_cycles: number, logger: Logger, ends: OutputEnds | null, for_log: { reading: number; errors: string[] } | null,
    goOn: (run: RunOfCopies, multiple: 1 | 2) => boolean, aloneOf: () => AloneRun): { spans: CopiesSpan[]; four?: CopiesSpan & { alone: AloneRun } } {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const end_counts = [window_cycles, 2 * window_cycles];
    const judge = (span: CopiesSpan, count: number) => goOn(span.run, count === window_cycles ? 1 : 2);
    // through the run backend's hook above the seam (plan/run-backend.ts `ladderLaneRun`); with none installed, the run as it is
    return ladderLaneRun<CopiesSpan, CopiesSpan & { alone: AloneRun }>({
        input: () => ladderSeamInput(under, windows, window_cycle, layout, 4 * window_cycles, logger, { window_cycles: end_counts, stop_at: null }),
        window_cycles: end_counts,
        // a config's output belt: its hands done by the end's tick, from the core's `copies` member (run-backend.ts `ladderCoreCalls`)
        spanOf: (made, last_tick, output_belt, output_lines) => ({ run: copiesViewOf(under, layout, made, last_tick, window_cycle_ticks, output_belt, output_lines), last_tick }),
        fourOf: taken => {
            const alone = aloneOf();
            return { ...shortfallsViewOf(under, lanes, layout, alone, windows, window_cycle_ticks, 4 * window_cycles, taken, for_log), alone };
        },
    }, judge);
}



/** Items of the target's item that copy `copy`'s output inserters put down over the judged window cycles of `run` */
export function outputItemsOf(run: RunOfCopies, copy: number): number {
    return run.made.filter(it => it.copy + 1 === copy && it.kind === "output_inserter")
        .reduce((sum, { counts }) => counts.reduce((of, it) => it.tick >= run.from && it.tick < run.to ? of + it.amount : of, sum), 0);
}



/** The copies whose side belt held a hand of their output inserter from tick `from` up to, not including, `to` */
function joinFullOf(output_belt: OutputBeltRun, from: number, to: number): Map<number, JoinFull> {
    const full = new Map<number, JoinFull>();
    for (const [copy, hands] of output_belt.hands) {
        const in_span = hands.filter(hand => hand.arrival >= from && hand.arrival < to);
        const held_hands = in_span.filter(hand => output_belt.held(hand)).length;
        if (held_hands > 0) full.set(copy, { held_hands, hands: in_span.length });
    }
    return full;
}



/** Every copy's hands on the output belt from tick `from` up to, not including, `to`, and those its side belt held */
function joinWaitsOf(output_belt: OutputBeltRun, from: number, to: number): Map<number, JoinFull> {
    const waits = new Map<number, JoinFull>();
    for (const [copy, hands] of output_belt.hands) {
        const in_span = hands.filter(hand => hand.arrival >= from && hand.arrival < to);
        waits.set(copy, { held_hands: in_span.filter(hand => output_belt.held(hand)).length, hands: in_span.length });
    }
    return waits;
}



/** Every copy's hands on the output belt in each window cycle from `first_cycle` up to, not including, `end_cycle`, by the tick they come */
function outputSwingsOf(output_belt: OutputBeltRun, first_cycle: number, end_cycle: number, window_cycle_ticks: number): Map<number, number[]> {
    const swings = new Map<number, number[]>();
    for (const [copy, hands] of output_belt.hands) {
        const counts = Array.from({ length: Math.max(0, end_cycle - first_cycle) }, () => 0);
        for (const hand of hands) {
            const k = cycleOf(hand.arrival, window_cycle_ticks);
            if (k >= first_cycle && k < end_cycle) counts[k - first_cycle]++;
        }
        swings.set(copy, counts);
    }
    return swings;
}



/** The output inserters of a config and the item of its target (target-ends.ts); null where they cannot be worked out */
export function outputEndsOf(config: Config): OutputEnds | null {
    try {
        const registry = createEntityRegistryFromConfig(config);
        const target = targetItemOf(config.setpoint);
        const inserter_ids = new Set(targetMachinesOf(target, registry).flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.number)));
        return { item: target.item, inserter_ids };
    } catch {
        return null;
    }
}



/** One inserter that takes from a machine, and the hands it moves in one output cycle of one copy */
interface MachineTaker {
    inserter_id: string;
    transfers: number;
}



/**
 * The target rates of one copy: crafts a second of each machine, and items of the target a second of each output inserter,
 * with its hand; and the takers of each machine, with their transfers
 */
export interface TargetRates {
    crafts_per_second: ReadonlyMap<number, number>;
    output_inserters: ReadonlyMap<number, { items_per_second: number; hand: number }>;
    /** The inserters that take from each machine, by the config's machine number */
    takers: ReadonlyMap<number, readonly MachineTaker[]>;
}



/**
 * The target rates of one copy of the config: each machine's from the planner's at-target rates (`computeMachineTargetRates`)
 * over what one of its crafts makes of its main product, and each output inserter's from the output cycle's transfers of the
 * target's item. Null where the planner cannot work them out.
 */
export function targetRatesOf(config: Config, ends: OutputEnds): TargetRates | null {
    try {
        const traits = traitsOf(config);
        const crafts_per_second = new Map(computeMachineTargetRates(config).map(rate => [rate.machine_id,
            rate.output_rate_per_second / traitsOfMachine(traits, EntityId.forMachine(rate.machine_id).id).yield.results[0].expected_per_craft]));
        const registry = createEntityRegistryFromConfig(config);
        const cycle = OutputCyclePlan.forRates(TargetProductionRate.fromConfig(config.setpoint), registry, config);
        const seconds = cycle.total_duration_ticks.divide(60);
        const output_inserters = new Map<number, { items_per_second: number; hand: number }>();
        // the machine each inserter of the config takes from, by the inserter's id
        const source_machines = new Map(config.inserters.flatMap((inserter, index) => inserter.source.type === "machine"
            ? [[EntityId.forInserter(inserter.id ?? index + 1).id, inserter.source.id] as const] : []));
        const takers = new Map<number, MachineTaker[]>();
        for (const transfer of cycle.entity_transfer_map.values()) {
            const number = transfer.entity.entity_id.number;
            if (!Entity.isInserter(transfer.entity)) continue;
            const machine = source_machines.get(transfer.entity.entity_id.id);
            if (machine !== undefined) {
                takers.set(machine, [...takers.get(machine) ?? [], { inserter_id: transfer.entity.entity_id.id, transfers: transfer.total_transfer_count.toDecimal() }]);
            }
            if (!ends.inserter_ids.has(number)) continue;
            const of_target = transfer.item_transfers.find(it => sameItem(it.item_name, ends.item));
            if (of_target === undefined) continue;
            const hand = handOfItem(traits, transfer.entity.entity_id.id, ends.item);
            output_inserters.set(number, { items_per_second: of_target.transfer_count.multiply(hand).divide(seconds).toDecimal(), hand });
        }
        return { crafts_per_second, output_inserters, takers };
    } catch {
        return null;
    }
}



/** The rounding of a float rate times a span, below which a figure counts as on its target: not an allowance */
const ROUNDING = 1e-9;



/**
 * The share of a whole copy's target that a machine of a copy is held to: all of it for a whole copy; for a part copy, the
 * share of the machine's takers' transfers that the part copy holds. A machine that no inserter takes from, or whose
 * takers move nothing in the output cycle, is held to all of it.
 */
function machineShareOf(holds: "whole" | ReadonlySet<string>, takers: readonly MachineTaker[] | undefined): number {
    if (holds === "whole" || takers === undefined) return 1;
    const all = takers.reduce((sum, taker) => sum + taker.transfers, 0);
    if (!(all > 0)) return 1;
    return takers.reduce((sum, taker) => holds.has(taker.inserter_id) ? sum + taker.transfers : sum, 0) / all;
}



/**
 * The machines of every copy behind their target rate by more than one craft, and the output inserters of every copy
 * behind theirs by more than one hand, over the judged window cycles of one run of the copies; the furthest behind first.
 * A part copy's machine is held to the whole copy's target times the share of the machine's takers' transfers that the
 * part copy holds (`machineShareOf`): a machine of which it holds two of four equal takers is held to half. An output
 * inserter of a part copy is held to its own target, as one of a whole copy.
 */
export function behindTargetIn(run: RunOfCopies, rates: TargetRates): BehindTarget[] {
    return howFarBehind(run, rates).filter(it => it.behind > 1 + ROUNDING).sort((a, b) => b.behind - a.behind);
}



/** How far each machine and output inserter of every copy is behind its target over the judged window cycles, ahead or not */
export function howFarBehind(run: RunOfCopies, rates: TargetRates): BehindTarget[] {
    const seconds = (run.to - run.from) / 60;
    return run.made.flatMap(({ copy, kind, id, counts }): BehindTarget[] => {
        const made = counts.reduce((sum, it) => it.tick >= run.from && it.tick < run.to ? sum + it.amount : sum, 0);
        if (kind === "machine") {
            const rate = rates.crafts_per_second.get(id);
            if (rate === undefined) return [];
            const target = rate * seconds * machineShareOf(copy === 0 ? "whole" : run.holds[copy - 1] ?? "whole", rates.takers.get(id));
            return [{ copy: copy + 1, kind, id, made, target, behind: target - made }];
        }
        const output = rates.output_inserters.get(id);
        if (output === undefined) return [];
        const target = output.items_per_second * seconds;
        return [{ copy: copy + 1, kind, id, made, target, behind: (target - made) / output.hand }];
    });
}



/** The grain of the rate judge: one craft of a machine, one hand of an output inserter (a unit of the judge, not set on any clock) */
export const RATE_GRAIN = 1 + ROUNDING;



export function rateOpenCaseOf(config: Config, rates: TargetRates | null): RateJudgeOpenCase | null {
    if (!Number.isInteger(config.setpoint.copies)) return "part_copy";
    if (rates === null || rates.output_inserters.size === 0) return "targets_unknown";
    const registry = createEntityRegistryFromConfig(config);
    if (registry.getAll().some(entity => Entity.isMachine(entity) && entity.fuel_slot !== undefined)) return "fuel";
    if (lossLimitOf(registry) !== null) return "spoiling_item";
    return null;
}



/** The machines and output inserters of a run, by copy, kind and id */
export const behindKey = (it: { copy: number; kind: string; id: number }) => `${it.copy}|${it.kind}|${it.id}`;



/**
 * What the rate judge reads of one run of the copies: each machine of each copy against its target (`howFarBehind`), and
 * the output inserters of each copy together against the sum of their targets, in hands of the largest of them, named by
 * the first. A clock can give one output inserter of a machine the hands another's target counts (two output inserters
 * into one chest): a copy's output is judged over all of them, never inserter by inserter.
 */
export function rateBehind(run: RunOfCopies, rates: TargetRates): BehindTarget[] {
    const each = howFarBehind(run, rates);
    const outputs = new Map<number, { id: number; made: number; target: number; hand: number }>();
    for (const it of each.filter(it => it.kind === "output_inserter")) {
        const hand = rates.output_inserters.get(it.id)!.hand;
        const known = outputs.get(it.copy);
        outputs.set(it.copy, known === undefined ? { id: it.id, made: it.made, target: it.target, hand }
            : { id: Math.min(known.id, it.id), made: known.made + it.made, target: known.target + it.target, hand: Math.max(known.hand, hand) });
    }
    return [...each.filter(it => it.kind === "machine"),
        ...[...outputs].map(([copy, it]): BehindTarget => ({ copy, kind: "output_inserter", id: it.id, made: it.made, target: it.target, behind: (it.target - it.made) / it.hand }))];
}



/**
 * The machines and output inserters whose behind side grew from `before` to `after` by more than the grain, and that are
 * behind by more than the grain in `after`: the behind side only, so a machine that runs ahead as its stock fills never counts
 */
export function growing(before: readonly BehindTarget[], after: readonly BehindTarget[]): BehindTarget[] {
    const was = new Map(before.map(it => [behindKey(it), it.behind] as const));
    return after.filter(it => it.behind > RATE_GRAIN && it.behind - (was.get(behindKey(it)) ?? 0) > RATE_GRAIN);
}



/**
 * The hands that the target rates of copy `copy`'s output inserters put down over the judged window cycles of `run`, to the
 * nearest whole hand; undefined where the copy has no output inserter with a target
 */
export function targetSwingsOf(run: RunOfCopies, rates: TargetRates, copy: number): number | undefined {
    const seconds = (run.to - run.from) / 60;
    const of_copy = run.made.filter(it => it.copy + 1 === copy && it.kind === "output_inserter").flatMap(it => {
        const output = rates.output_inserters.get(it.id);
        return output === undefined ? [] : [output.items_per_second * seconds / output.hand];
    });
    return of_copy.length === 0 ? undefined : Math.round(of_copy.reduce((sum, it) => sum + it, 0));
}



/**
 * The hands that the target rates of copy `copy`'s output inserters put down in one window cycle, to the ninth decimal place;
 * undefined where the copy has no output inserter with a target
 */
export function targetSwingsInCycleOf(run: RunOfCopies, rates: TargetRates, copy: number, window_cycle_ticks: number): number | undefined {
    const of_copy = run.made.filter(it => it.copy + 1 === copy && it.kind === "output_inserter").flatMap(it => {
        const output = rates.output_inserters.get(it.id);
        return output === undefined ? [] : [output.items_per_second * window_cycle_ticks / 60 / output.hand];
    });
    return of_copy.length === 0 ? undefined : Math.round(of_copy.reduce((sum, it) => sum + it, 0) * 1e9) / 1e9;
}



/**
 * The output inserter that names each copy's loss on its hand-stated output belt: of the copy's output inserters behind
 * their target in `run` (`behindTargetIn`, the furthest first), the first whose shortfall the belt or the lines make
 * (`joinIsTheCause` against `reference`, asked only where one is behind).
 */
export function handJoinCausedBehind(run: RunOfCopies, reference: () => RunOfCopies, rates: TargetRates): BehindTarget[] {
    const chosen = new Map<number, BehindTarget>();
    for (const behind of behindTargetIn(run, rates)) {
        if (behind.kind !== "output_inserter" || chosen.has(behind.copy)) continue;
        if (joinIsTheCause(behind, reference(), rates)) chosen.set(behind.copy, behind);
    }
    return [...chosen.values()];
}



/**
 * Whether the output belt makes a copy's entity further behind: by more than one craft or hand (the measure of
 * behindTargetIn) against the same run with each output inserter dropping on a tile of its own (`reference`)
 */
export function joinIsTheCause(behind: BehindTarget, reference: RunOfCopies, rates: TargetRates): boolean {
    const there = howFarBehind(reference, rates).find(it => it.copy === behind.copy && it.kind === behind.kind && it.id === behind.id);
    return there === undefined || behind.behind - there.behind > 1 + ROUNDING;
}



/** `make`, made at its first call and kept */
export function madeOnce<T>(make: () => T): () => T {
    let made: { value: T } | undefined;
    return () => (made ??= { value: make() }).value;
}



/** A part of the log, made where it can be: an error of it goes to `errors` and never into the judgement */
export function forLog<T>(make: () => T, errors: string[]): T | undefined {
    try {
        return make();
    } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
        return undefined;
    }
}



/**
 * What the log gives of one reading of the lanes from its run of one copy alone: for each item of each belt, the lane load
 * of the clock and the fill after each opening of its takers' windows, over the judged half of the run as the fast check
 * reads it
 */
export function readingForLog(under: Config, reading: number, groups: readonly { rows: LaneRow[]; supply: Fraction; item: ItemRef }[], alone: AloneRun,
    pickups: ReadonlyMap<string, readonly HandDropped[]>, clock_windows: SerializableClockWindows, window_cycle_ticks: number, from_tick: number): SharedLanesForLog["readings"][number] {
    const first_cycle = Math.ceil(alone.last_tick / 2 / window_cycle_ticks), end_cycle = Math.floor((alone.last_tick + 1) / window_cycle_ticks + 1e-9);
    const lane_load = groups.flatMap(group => {
        const ids = [...new Set(group.rows.flatMap(row => row.takers.map(taker => taker.inserter_id)))];
        const load = clockLaneLoadOf({ belt_id: group.rows[0].belt_id, item: group.item, lanes: group.rows.map(row => row.lane),
            copies: group.rows.some(row => row.copies > 1) ? under.setpoint.copies : 1, supply_per_second: group.supply,
            taker_pickups: ids.map(id => alone.recorders.get(id)?.pickups ?? []), window_cycle_ticks, first_cycle, end_cycle });
        return load === null ? [] : [load];
    });
    const fill = groups.map(group => laneFillForLog(group.rows[0].belt_id, group.rows, group.supply, pickups, group.item, clock_windows, window_cycle_ticks, from_tick, alone.last_tick));
    return { reading, lane_load, fill };
}



/** What the judgement keeps for the log: the readings, each run judged by with the losses that stood in it, and each loss's missed swings with its run */
export function lanesForLog(readings: SharedLanesForLog["readings"], judged_runs: readonly { run: RunOfCopies; losses: number }[]): Omit<SharedLanesForLog, "errors"> {
    const logged_runs = judged_runs.filter(it => it.run.for_log !== undefined);
    return { readings, runs: logged_runs.map(it => ({ ...it.run.for_log!, losses: it.losses })) };
}
