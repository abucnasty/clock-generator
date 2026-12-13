import { EnableControlMode, type Config } from "../config/schema";
import { isFluidSetpoint } from "../config/setpoint-check";
import { OpenRange } from "../data-types";
import type { Logger } from "../common/logger";
import { FactorioInserterState as State } from "../state/factorio-state-names";
import { fuelRoomTicks, laneHandRoomTicks, type SerializableClockWindows } from "./clock";
import { inserterEnds } from "./inserter-counters";
import type { InserterHandSeries, StockRecording } from "./machine-stock";
import { clockOfPlan, exportClock, unclockedRun, type BlueprintGenerationResult, type GenerateClockOptions } from "./plan/unclocked-run";
import { windowsWithoutGhostWakeUps } from "./plan/ghost-windows";
import { costKey } from "./rank";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { clockWindowsOf, rangesOfWindowPart, windowRangesOf, type ClockWindow, type WindowRange } from "./timetable";
import type { TightenSelectedInput } from "./tighten-selected-task";
import { AS_BUILT_START_PHASES, FREE_RUNNING_CHECK_TICKS, FULL_CHECK_START_PHASES, runAsBuiltCheck, withTrialWiring, type AsBuiltRun } from "./trial";
import { ledgerOfStock, type LedgerRow } from "./wake-ledger";
import { ghostWakeUpsOfStock } from "./wake-ups";

export const MAX_TIGHTEN_SCREENS = 8;
export const MAX_TIGHTEN_CONFIRMS = 1;

const OFF = State.DISABLED_BY_CONTROL_BEHAVIOR;
const sleeps = new Set<string>([State.WAITING_FOR_SPACE_IN_DESTINATION, State.WAITING_FOR_SOURCE_ITEMS, State.WAITING_FOR_MORE_ITEMS]);
const mod = (tick: number, period: number): number => ((tick % period) + period) % period;
const endsAt = (window: ClockWindow, period: number): number => mod(window.start + window.ticks - 1, period);
const rangesOf = (windows: readonly ClockWindow[], period: number): WindowRange[] =>
    windows.flatMap(window => rangesOfWindowPart(window, 0, window.ticks - 1, period)).sort((a, b) => a.start - b.start);
const toMap = (windows: SerializableClockWindows): Map<string, OpenRange[]> =>
    new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))]));

interface Occurrence {
    series: InserterHandSeries;
    open: number;
    off: number;
}

function closingOccurrences(series: InserterHandSeries, windows: readonly ClockWindow[], period: number,
    check: AsBuiltRun["check"]): Map<number, Occurrence[]> {
    const first = check.first_judged_tick ?? 0;
    const offset = first - (check.clock_tick_at_first_judged ?? first);
    const by_end = new Map(windows.map(window => [endsAt(window, period), { window, occurrences: [] as Occurrence[] }]));
    // The stock of a proven run can end after just one repeat. Read closes in a second copy of that
    // repeat when the first would put a wrapped window's opening before the recording.
    const repeat_end = first + (check.long_run_cycle_window_cycles ?? 0) * period;
    let from = first;
    if (first < period && check.long_run_proven && repeat_end > first && repeat_end <= series.held.length) {
        const repeat = <T>(values: T[]) => [...values.slice(0, repeat_end), ...values.slice(first, repeat_end)];
        series = { ...series, held: repeat(series.held), factorio_state: repeat(series.factorio_state),
            at_pickup: series.at_pickup === undefined ? undefined : repeat(series.at_pickup) };
        from = repeat_end;
    }
    const states = series.factorio_state;
    for (let off = Math.max(from, 1); off < states.length; off++) {
        if (states[off] !== OFF || states[off - 1] === OFF) continue;
        const entry = by_end.get(mod(off - 1 - offset, period));
        if (entry !== undefined && off > entry.window.ticks) {
            entry.occurrences.push({ series, open: off - entry.window.ticks, off });
        }
    }
    return new Map([...by_end].map(([end, { occurrences }]) => [end, occurrences]));
}

function lastPickupBefore(held: readonly number[], open: number, off: number): number {
    for (let tick = off - 1; tick >= open; tick--) {
        if (held[tick] > held[tick - 1]) return tick;
    }
    return -1;
}

/** A belt closing edge must leave room after the final pickup and cannot interrupt a hand still filling. */
export function canCloseWindow(series: InserterHandSeries, open: number, off: number, belt: boolean, room: number): boolean {
    if (off <= open) return false;
    if (!belt) return true;
    const { held, at_pickup } = series;
    const last = lastPickupBefore(held, open, off);
    const interrupted = held[off - 1] > 0 && (held[off] > held[off - 1] || at_pickup?.[off - 1] === true);
    const started_at_switch_off = series.factorio_state[off] === OFF && held[off] > 0 && at_pickup?.[off] === true;
    return !interrupted && !started_at_switch_off && (last < 0 ? room === 0 : off - 1 >= last + room);
}

function closingCuts({ series: { held, factorio_state: states }, open, off }: Occurrence) {
    if (held[off] > 0) {
        let pickup = off;
        while (pickup > open && (held[pickup - 1] !== 0 || held[pickup] === 0)) pickup--;
        return { carry: pickup > open && lastPickupBefore(held, open, pickup) >= 0 ? off - pickup : 0,
            single_hand: pickup === open || lastPickupBefore(held, open, pickup) < 0, sleep: 0 };
    }
    let sleep = off;
    for (let tick = off - 1; tick > open && held[tick] === 0; tick--) {
        if (sleeps.has(states[tick])) sleep = tick;
        if (held[tick - 1] > 0) break;
    }
    return { carry: 0, single_hand: false, sleep: Math.max(0, off - sleep) };
}

interface Group {
    ids: string[];
    windows: WindowRange[];
    belt: boolean;
    room: number;
    machine_wakes: number;
    inserter_wakes: number;
}

export interface TighteningGroupProposal {
    ids: string[];
    cands: WindowRange[][];
}

interface ProposeTightenedWindowsInput {
    config: Config;
    selected: TightenSelectedInput;
    stock: StockRecording;
    check: AsBuiltRun["check"];
}

export function proposeTightenedWindows({ config, selected, stock, check }: ProposeTightenedWindowsInput): TighteningGroupProposal[] {
    const { period, clock_windows } = selected;
    const ends = inserterEnds(config);
    const records = new Map(stock.inserters.map(series => [series.inserter_id, series]));
    const first = check.first_judged_tick ?? 0;
    const ledger = ledgerOfStock(stock, ends, first);
    const by_id = new Map<string, LedgerRow>(ledger.rows.map(row => [row.inserter_id, row]));
    const registry = createEntityRegistryFromConfig(config);
    const room = laneHandRoomTicks(registry);
    // A planned chest drill's enable window depends on when its takers open. Keep those takers in place
    // along with the drill's own windows.
    const planned_drill_chests = new Set(selected.chest_drills?.filter(drill => drill.planned && drill.enabled_ticks !== null)
        .map(drill => drill.chest_id));
    const fixed = new Set([...fuelRoomTicks(registry).keys(), ...Object.keys(selected.fuel_hand_room_ticks),
        ...Object.keys(selected.always_on_reasons ?? {}), ...Object.keys(selected.unplanned_inserter_clocks ?? {}),
        ...config.inserters.flatMap((inserter, index) => inserter.overrides?.enable_control?.mode === EnableControlMode.ALWAYS
            || (inserter.source.type === "chest" && planned_drill_chests.has(inserter.source.id))
            ? [`inserter:${inserter.id ?? index + 1}`] : [])]);
    const belts = beltInputs(config);
    const groups = new Map<string, Group>();
    for (const { inserter_id: id, input, output } of ledger.rows) {
        const machine = input.machine + output.machine;
        const inserter = input.inserter + output.inserter;
        const windows = clock_windows[id];
        if (machine + inserter === 0 || !id.startsWith("inserter:") || fixed.has(id) || !windows?.length || !records.has(id)) continue;
        const belt = belts.has(id);
        const hand_room = room.get(id) ?? 0;
        const key = JSON.stringify([belt, hand_room, windows]);
        const group = groups.get(key) ?? { ids: [], windows, belt, room: hand_room, machine_wakes: 0, inserter_wakes: 0 };
        groups.set(key, group);
        group.ids.push(id);
        group.machine_wakes += machine;
        group.inserter_wakes += inserter;
    }

    const ghosts = ghostWakeUpsOfStock(stock, ends, first);
    const original = toMap(clock_windows);
    const shaped = windowsWithoutGhostWakeUps(original, period, stock, ghosts, fixed,
        first - (check.clock_tick_at_first_judged ?? first));
    const ghost_windows = windowRangesOf(shaped?.windows ?? original);
    return [...groups.values()].sort((a, b) => b.machine_wakes + b.inserter_wakes - a.machine_wakes - a.inserter_wakes)
        .flatMap(group => {
            const windows = clockWindowsOf(group.windows, period);
            const observed = group.ids.map(id => closingOccurrences(records.get(id)!, windows, period, check));
            const occurrences = windows.map(window => observed.flatMap(it => it.get(endsAt(window, period)) ?? []));
            const cuts = occurrences.map(list => list.map(closingCuts));
            const single_hand = !group.belt && cuts.some(list => list.some(it => it.single_hand));
            const safeCut = (index: number, proposed: number): number => {
                const window = windows[index];
                const minimum = 1 + (window.start + window.ticks > period ? period - window.start : 0);
                for (let cut = Math.min(window.ticks - minimum, proposed); cut > 0; cut--) {
                    if (occurrences[index].every(it => canCloseWindow(it.series, it.open, it.off - cut, group.belt, group.room))) return cut;
                }
                return 0;
            };
            const primary = cuts.map((list, index) => safeCut(index, Math.max(single_hand ? 1 : 0, ...list.map(it => Math.max(it.sleep, it.carry)))));
            const plus_one = cuts.map((list, index) => safeCut(index, Math.max(single_hand ? 1 : 0,
                ...list.map(it => Math.max(it.sleep, it.carry > 0 ? it.carry + 1 : 0)))));
            const close = (trim: number[]) => rangesOf(windows.map((window, index) => ({ ...window, ticks: window.ticks - trim[index] })), period);
            const opening = rangesOf(windows.map(window => window.ticks > 1 && window.start !== period - 1
                ? { start: window.start + 1, ticks: window.ticks - 1 } : window), period);
            const [id] = group.ids;
            const ghost_logical = clockWindowsOf(ghost_windows[id], period);
            const ghost = !group.belt && group.room === 0 && group.ids.every(it =>
                JSON.stringify(ghost_windows[it]) === JSON.stringify(ghost_windows[id]))
                && ghost_logical.length === windows.length && windows.every(window =>
                    ghost_logical.some(it => it.start === window.start
                        && (window.start + window.ticks <= period || it.start + it.ticks > period)))
                ? ghost_windows[id] : group.windows;
            const cands: WindowRange[][] = [];
            const seen = new Set([JSON.stringify(group.windows)]);
            const add = (ranges: WindowRange[]) => {
                const key = JSON.stringify(ranges);
                if (ranges.length > 0 && !seen.has(key)) {
                    seen.add(key);
                    cands.push(ranges);
                }
            };
            const opening_first = group.machine_wakes === 0 || !primary.some(Boolean);
            if (opening_first && group.inserter_wakes > 0) add(opening);
            // A group with only switch-off ghosts may only need the particular windows that left a sleeper on a list.
            if (group.ids.every(it => {
                const row = by_id.get(it)!;
                return row.ghost.input + row.ghost.output > 0;
            }) && !single_hand && !cuts.some(list => list.some(it => it.carry))) add(ghost);
            if (primary.some(Boolean)) add(close(primary));
            if (!opening_first && group.inserter_wakes > 0) add(opening);
            add(ghost);
            if (primary.some(cut => cut > 1)) add(close(primary.map((cut, index) => cut > 0 ? safeCut(index, 1) : 0)));
            if (plus_one.some(Boolean)) add(close(plus_one));
            return cands.length === 0 ? [] : [{ ids: group.ids, cands }];
        });
}

function beltInputs(config: Config): Set<string> {
    return new Set(config.inserters.flatMap((inserter, index) =>
        inserter.source.type === "belt" ? [`inserter:${inserter.id ?? index + 1}`] : []));
}

/** Screen one combined edit first, then breadth first across groups that have yet to improve. */
export function screenTightening(baseline: SerializableClockWindows, groups: readonly TighteningGroupProposal[],
    baseline_cost: number, screen: (windows: SerializableClockWindows, below: number, extraScreen: () => boolean) => number | null): SerializableClockWindows | null {
    let best = baseline;
    let cost = baseline_cost;
    let screens = 0;
    const improved = new Set<TighteningGroupProposal>();
    const seen = new Set<string>();
    const tryGroups = (edits: readonly TighteningGroupProposal[], depth: number) => {
        const candidate = { ...best };
        for (const { ids, cands } of edits) for (const id of ids) candidate[id] = cands[depth];
        const key = JSON.stringify(candidate);
        if (seen.has(key)) return;
        seen.add(key);
        screens++;
        const found = screen(candidate, cost, () => {
            if (screens >= MAX_TIGHTEN_SCREENS) return false;
            screens++;
            return true;
        });
        if (found === null || found >= cost) return;
        best = candidate;
        cost = found;
        // A combined improvement does not tell which of its individual edits cut wakes.
        if (edits.length === 1) improved.add(edits[0]);
    };
    if (groups.length > 1) tryGroups(groups, 0);
    const depths = Math.max(0, ...groups.map(group => group.cands.length));
    for (let depth = 0; depth < depths && screens < MAX_TIGHTEN_SCREENS && cost > 0; depth++) {
        for (const group of groups) {
            if (screens === MAX_TIGHTEN_SCREENS || cost === 0) break;
            if (!improved.has(group) && group.cands.length > depth && best[group.ids[0]] !== group.cands[depth]) {
                tryGroups([group], depth);
            }
        }
    }
    return best === baseline ? null : best;
}

interface TightenVerifiedClockInput {
    config: Config;
    selected: TightenSelectedInput;
    options: GenerateClockOptions;
    logger: Logger;
    recorded?: { stock: StockRecording; check: AsBuiltRun["check"] };
}

function changedWindows(baseline: SerializableClockWindows, windows: SerializableClockWindows, period: number) {
    return Object.entries(windows).flatMap(([id, ranges]) => {
        if (ranges === baseline[id]) return [];
        const original = clockWindowsOf(baseline[id], period);
        const narrowed = clockWindowsOf(ranges, period);
        return [{ id, narrowed, changed: narrowed.filter(window =>
            !original.some(it => it.start === window.start && it.ticks === window.ticks)) }];
    });
}

/** The -1 margin applies to the true closing edge of each edited logical window. */
function marginOf(baseline: SerializableClockWindows, windows: SerializableClockWindows, period: number): SerializableClockWindows | null {
    const margin = { ...windows };
    for (const { id, narrowed, changed } of changedWindows(baseline, windows, period)) {
        if (changed.some(it => it.ticks <= 1 || endsAt(it, period) === 0 && it.start > 0)) return null;
        margin[id] = rangesOf(narrowed.map(it => changed.includes(it) ? { ...it, ticks: it.ticks - 1 } : it), period);
    }
    return margin;
}

/** Make one full confirmation, on the narrow clock's own starts, before rebuilding its export. */
export function tightenVerifiedClock({ config, selected, options, logger, recorded }: TightenVerifiedClockInput): BlueprintGenerationResult | null {
    const { period, clock_windows } = selected;
    if (!Number.isInteger(period) || period <= 0 || selected.wake_ups <= 0 || !selected.as_built_holds || isFluidSetpoint(config)) return null;
    const swings = { fractional_swings: selected.fractional_swings, equal_output_shares: selected.equal_output_shares,
        exact_window_cycle: selected.exact_window_cycle };
    const planned: Config = { ...config, overrides: { ...config.overrides, derive_clock_windows: false,
        terminal_swing_count: selected.used_terminal_swing_count, lcm: config.overrides?.lcm ?? selected.used_lcm } };
    const wired = new Set(selected.wired_inserters.map(id => `inserter:${id}`));
    const build = withTrialWiring(planned, () => wired);
    const observed = selected.strategy.id === "moved_output_swing" || selected.strategy.id === "time_study_windows";
    const input = (windows: SerializableClockWindows, phases: number) =>
        [build, toMap(windows), period, logger, phases, undefined, FREE_RUNNING_CHECK_TICKS, undefined, observed, "wake-ups", swings] as const;
    const capture = recorded ?? runAsBuiltCheck(...input(clock_windows, 1), "long-run");
    if (capture.stock === undefined || !capture.check.holds) return null;
    const groups = proposeTightenedWindows({ config: planned, selected, stock: capture.stock, check: capture.check });
    const baseline_cost = costKey(capture.check.wake_ups ?? { wake_ups_per_minute: selected.wake_ups });
    const belt = beltInputs(config);
    const room = laneHandRoomTicks(createEntityRegistryFromConfig(config));
    const edgeIsSafe = (candidate: SerializableClockWindows, run: AsBuiltRun, empty: boolean): boolean => {
        const by_id = new Map(run.stock?.inserters.map(series => [series.inserter_id, series]));
        return changedWindows(clock_windows, candidate, period).every(({ id, changed }) => {
            const belt_input = belt.has(id);
            if (!belt_input && !empty) return true;
            const series = by_id.get(id);
            if (series === undefined) return false;
            return [...closingOccurrences(series, changed, period, run.check).values()].every(list =>
                list.length > 0 && list.every(it => (!empty || it.series.held[it.off] === 0)
                    && (!belt_input || canCloseWindow(it.series, it.open, it.off, true, room.get(id) ?? 0))));
        });
    };
    const windows = screenTightening(clock_windows, groups, baseline_cost, (candidate, below, extraScreen) => {
        const run = runAsBuiltCheck(...input(candidate, AS_BUILT_START_PHASES), wakeups => costKey({ wake_ups_per_minute: wakeups }) >= below);
        if (!run?.check.holds || run.check.wake_ups === undefined) return null;
        const cost = costKey(run.check.wake_ups);
        if (!edgeIsSafe(candidate, run, cost === 0)) return null;
        if (cost === 0) {
            const margin = marginOf(clock_windows, candidate, period);
            if (margin === null || !extraScreen()) return null;
            const proof = runAsBuiltCheck(...input(margin, AS_BUILT_START_PHASES));
            if (!proof.check.holds || proof.check.wake_ups?.wake_ups_per_minute !== 0 || !edgeIsSafe(margin, proof, false)) return null;
        }
        return cost;
    });
    if (windows === null) return null;

    const confirmation = runAsBuiltCheck(...input(windows, FULL_CHECK_START_PHASES));
    const { check } = confirmation;
    if (!check.holds || check.confirmation_cut !== undefined || check.wake_ups === undefined
        || costKey(check.wake_ups) >= baseline_cost || !edgeIsSafe(windows, confirmation, costKey(check.wake_ups) === 0)) return null;

    const plan = unclockedRun(planned, { ...options, ...swings, logger });
    if (plan.run.duration.ticks !== period) return null;
    const clock = clockOfPlan(plan, { lane_hand_room: "never" });
    plan.run.stability_check.as_built = check;
    plan.run.stability_check.holds = check.holds;
    const made = exportClock(plan, clock, toMap(windows), options, {
        histories: confirmation.result,
        left_open: new Map(Object.entries(selected.always_on_reasons ?? {})),
        fuel_hand_room_ticks: selected.fuel_hand_room_ticks,
        search: selected.search,
        derived_clock_windows: selected.derived_clock_windows,
    });
    // Fixed and separate clocks must still be exported with their original windows and moduli.
    if (JSON.stringify(made.unplanned_inserter_clocks ?? {}) !== JSON.stringify(selected.unplanned_inserter_clocks ?? {})
        || Object.keys(windows).length !== Object.keys(made.clock_windows).length
        || Object.entries(windows).some(([id, ranges]) => JSON.stringify(ranges) !== JSON.stringify(made.clock_windows[id]))) return null;
    return { ...made, used_terminal_swing_count: selected.used_terminal_swing_count, belt: selected.belt,
        coordinated_sources: selected.coordinated_sources, region_layer: selected.region_layer,
        metered_takers: selected.metered_takers, round_robin_polling: selected.round_robin_polling,
        window_maker: selected.window_maker, pickups_from_entry: selected.pickups_from_entry,
        chest_drills: selected.chest_drills, always_on_reasons: selected.always_on_reasons };
}
