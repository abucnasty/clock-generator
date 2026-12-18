import { planningPeriodOf, type PlanningConfig } from "../config/planning-period";
import { EnableControlMode, type Config } from "../config/schema";
import { isFluidSetpoint } from "../config/setpoint-check";
import { OpenRange } from "../data-types";
import type { Logger } from "../common/logger";
import { FactorioInserterState as State } from "../state/factorio-state-names";
import { fuelRoomTicks, laneHandRoomTicks, rotateRanges, type SerializableClockWindows } from "./clock";
import { inserterEnds, type InserterCounters } from "./inserter-counters";
import type { InserterHandSeries, StockRecording } from "./machine-stock";
import { clockOfPlan, exportClock, unclockedRun, type BlueprintGenerationResult, type FractionalSwings, type GenerateClockOptions } from "./plan/unclocked-run";
import { windowsWithoutGhostWakeUps } from "./plan/ghost-windows";
import { costKey } from "./rank";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { clockWindowsOf, rangesOfWindowPart, windowRangesOf, type ClockWindow, type WindowRange } from "./timetable";
import type { TightenSelectedInput } from "./tighten-selected-task";
import { withTickPurpose } from "./tick-ledger";
import { AS_BUILT_START_PHASES, FREE_RUNNING_CHECK_TICKS, FULL_CHECK_START_PHASES, runAsBuiltCheck, runClockOnBuild, withTrialWiring, type AsBuiltRun } from "./trial";
import { ledgerOfStock } from "./wake-ledger";
import { EntityRouteError } from "./enable-control-router";
import { ghostWakeUpsOfStock } from "./wake-ups";

export const MAX_TIGHTEN_CONFIRMS = 3;
/** A second pass narrows the windows of the first from the stock its confirmation recorded, with no capture of its own. */
export const MAX_TIGHTEN_PASSES = 2;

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

function openingCut({ series: { held, factorio_state: states }, open, off }: Occurrence) {
    let first = open;
    while (first < off && held[first] <= held[first - 1]) first++;
    let awake = open;
    while (awake < off && sleeps.has(states[awake]) && held[awake] === held[open - 1]) awake++;
    return { pickup: first < off ? first - open : undefined, sleep: awake < off ? awake - open : undefined };
}

function closingCut({ series: { held, factorio_state: states }, open, off }: Occurrence, room: number) {
    const last = lastPickupBefore(held, open, off);
    const after_pickup = last >= open ? Math.max(0, off - last - 1 - room) : 0;
    if (held[off] > 0) {
        let pickup = off;
        while (pickup > open && (held[pickup - 1] !== 0 || held[pickup] === 0)) pickup--;
        const earlier_hand = pickup > open && lastPickupBefore(held, open, pickup) >= 0;
        return { carry: earlier_hand ? off - pickup : 0, after_pickup, sleep: 0, single_hand: !earlier_hand };
    }
    let sleep = off;
    for (let tick = off - 1; tick > open && held[tick] === 0; tick--) {
        if (sleeps.has(states[tick])) sleep = tick;
        if (held[tick - 1] > 0) break;
    }
    return { carry: 0, after_pickup, sleep: off - sleep, single_hand: false };
}

interface Member {
    id: string;
    wakes: number;
    ghost_wakes: number;
    occurrences: Map<number, Occurrence[]>;
}

interface Group {
    members: Member[];
    windows: WindowRange[];
    belt: boolean;
    room: number;
    allow_open: boolean;
    /** Every member takes from a machine and puts into a machine */
    machine_to_machine: boolean;
}

export interface TighteningGroupProposal {
    ids: string[];
    cands: WindowRange[][];
    fallback?: TighteningGroupProposal[];
    replace?: WindowRange[];
    /** Opens a whole repeat only after the ordinary per-window cuts were tried. */
    after_usual?: true;
    /** Later openings of a one-window group from a machine into a machine, screened after the usual sweep */
    late_open_cands?: WindowRange[][];
}

/** Whether late openings can change what the groups screen: late openings on two or more groups (the late sweep needs two). */
export function hasLateOpenings(groups: readonly TighteningGroupProposal[]): boolean {
    return groups.filter(group => (group.late_open_cands?.length ?? 0) > 0).length >= 2;
}

function lateOpeningsOf({ late_open_cands, fallback, ...group }: TighteningGroupProposal, use: boolean): TighteningGroupProposal {
    return {
        ...group,
        ...(fallback !== undefined && { fallback: fallback.map(it => lateOpeningsOf(it, use)) }),
        ...(use && late_open_cands !== undefined && { late_open_cands }),
    };
}

/**
 * The groups with their late openings kept, or without them. Without them, a group left with nothing to screen is dropped, as
 * `proposeTightenedWindows` drops one.
 */
export function withLateOpenings(groups: readonly TighteningGroupProposal[], use: boolean): TighteningGroupProposal[] {
    const edited = groups.map(group => lateOpeningsOf(group, use));
    return use ? edited : edited.filter(group => group.cands.length > 0 || (group.fallback?.length ?? 0) > 0);
}

interface ProposeTightenedWindowsInput {
    config: Config;
    selected: TightenSelectedInput;
    stock: StockRecording;
    check: AsBuiltRun["check"];
}

const enabledTicks = (ranges: readonly WindowRange[]): number =>
    ranges.reduce((sum, range) => sum + range.end - range.start + 1, 0);
const BASE_WINDOW_CUTS = 4;
const closeSlack = ({ carry, after_pickup, sleep }: ReturnType<typeof closingCut>) => Math.max(carry, after_pickup, sleep);
const minOrZero = (values: (number | undefined)[]): number => {
    const observed = values.filter(value => value !== undefined);
    return observed.length === 0 ? 0 : Math.min(...observed);
};
const maxOrZero = (values: (number | undefined)[]): number => {
    const observed = values.filter(value => value !== undefined);
    return observed.length === 0 ? 0 : Math.max(...observed);
};

function slackSignature(member: Member, group: Group): string {
    return JSON.stringify([...member.occurrences.values()].map(list => {
        const opens = list.map(openingCut);
        return [group.allow_open ? minOrZero(opens.map(it => it.pickup)) : 0,
            group.allow_open ? minOrZero(opens.map(it => it.sleep)) : 0,
            minOrZero(list.map(it => closeSlack(closingCut(it, group.room))))];
    }));
}

/** Shortest shift that maps each window to one of the same length, including across the cycle boundary. */
function repeatPeriodOf(windows: readonly ClockWindow[], period: number): number {
    const repeatsAt = repeatsAtOf(windows, period);
    const count = windows.length;
    for (let intervals = count; intervals >= 2; intervals--) {
        if (count % intervals !== 0 || period % intervals !== 0) continue;
        const shift = period / intervals;
        if (repeatsAt(shift)) return shift;
    }
    return period;
}

function repeatsAtOf(windows: readonly ClockWindow[], period: number): (shift: number) => boolean {
    const by_start = new Map(windows.map(window => [window.start, window.ticks]));
    return shift => windows.every(window => by_start.get(mod(window.start + shift, period)) === window.ticks);
}

/** The indices in the same position of each repeat, or each index on its own for a whole-cycle repeat. */
export function repeatClassesOf(windows: readonly ClockWindow[], period: number, repeat = repeatPeriodOf(windows, period)): number[][] {
    const by_phase = new Map<number, number[]>();
    windows.forEach(({ start }, index) => {
        const phase = start % repeat;
        const members = by_phase.get(phase) ?? [];
        members.push(index);
        by_phase.set(phase, members);
    });
    return windows.map(({ start }) => by_phase.get(start % repeat)!);
}

/** The service periods still recorded for an inserter after a metering or staggering step took its proposal. */
function recordedServicePeriods(selected: TightenSelectedInput, id: string): number[] {
    const input = selected.metered_input_windows?.[id];
    const output = selected.metered_output_windows?.[id];
    const staggered = selected.staggered_input_windows?.[id];
    return [input?.kind === "bounded" ? input.service_ticks : selected.period,
        output?.kind === "bounded" ? output.service_ticks : selected.period,
        staggered?.kind === "staggered" ? staggered.service_ticks : selected.period].filter(ticks => ticks !== selected.period);
}

function proposalsOf(group: Group, period: number, ghost_windows: SerializableClockWindows,
    slice_three: WeakSet<WindowRange>,
    per_window?: { uniform: boolean; must_repeat: boolean; service_periods: readonly number[] }): TighteningGroupProposal {
    const ids = group.members.map(it => it.id);
    const windows = clockWindowsOf(group.windows, period);
    const can_edit_windows = per_window !== undefined && windows.length > 1 && windows.length <= 24;
    const repeat = can_edit_windows && (per_window.uniform || per_window.must_repeat)
        ? repeatPeriodOf(windows, period) : period;
    const separate = can_edit_windows ? windows.map(() => new Map<string, WindowRange[]>()) : [];
    const classes = can_edit_windows ? repeatClassesOf(windows, period, per_window.uniform ? repeat : period) : [];
    // Lifted windows stay together. If they have no common repeat, there is no repeat class for a uniform opening delay.
    const can_delay = can_edit_windows && (!per_window.must_repeat || (repeat < period
        && per_window.service_periods.every(service => service > 0 && period % service === 0 && service % repeat === 0)));
    const delayed_repeat = can_delay && per_window.must_repeat && !per_window.uniform;
    const delay_classes = delayed_repeat ? repeatClassesOf(windows, period, repeat) : classes;
    const occurrences = windows.map(window => group.members.flatMap(member => member.occurrences.get(endsAt(window, period)) ?? []));
    const opening = occurrences.map(list => list.map(openingCut));
    const closing = occurrences.map(list => list.map(it => closingCut(it, group.room)));
    const single_hand = !group.belt && closing.some(list => list.some(it => it.single_hand));
    const min_sleep = opening.map(list => group.allow_open ? minOrZero(list.map(it => it.sleep)) : 0);
    const min_open = opening.map((list, index) => {
        return group.allow_open ? Math.min(windows[index].ticks - 1, Math.max(min_sleep[index], minOrZero(list.map(it => it.pickup)))) : 0;
    });
    const max_open = opening.map((list, index) => group.allow_open
        ? Math.min(windows[index].ticks - 1, Math.max(min_open[index], maxOrZero(list.map(it => it.pickup)))) : 0);
    const starts = [min_open, min_open.map(cut => Math.max(0, cut - 1)), min_open.map(cut => Math.floor(cut / 2)),
        min_open.map(cut => Math.floor(cut / 4)), min_sleep.map((cut, index) => Math.min(cut, min_open[index])),
        min_open.map((cut, index) => min_sleep[index] > 0 ? Math.min(cut, 1) : 0)];
    const safeClose = (index: number, open: number, proposed: number) => {
        for (let cut = Math.min(windows[index].ticks - open - 1, proposed); cut > 0; cut--) {
            if (occurrences[index].every(it => canCloseWindow(it.series, it.open + open, it.off - cut, group.belt, group.room))) return cut;
        }
        return 0;
    };
    const min_sleep_close = closing.map(list => list.length === 0 ? 0 : Math.max(single_hand ? 1 : 0,
        minOrZero(list.map(it => Math.max(it.sleep, it.carry)))));
    const max_sleep_close = closing.map(list => Math.max(0, ...list.map(it => Math.max(it.sleep, it.carry))));
    const sleep_plus_one = closing.map(list => Math.max(0,
        ...list.map(it => Math.max(it.sleep, it.carry > 0 ? it.carry + 1 : 0))));
    const min_close = closing.map(list => list.length === 0 ? 0 : Math.max(single_hand ? 1 : 0, minOrZero(list.map(closeSlack))));
    const max_close = closing.map(list => list.length === 0 ? 0 : Math.max(single_hand ? 1 : 0, ...list.map(closeSlack)));
    const half_close = max_close.map(cut => Math.floor(cut / 2));
    const plus_one = closing.map(list => list.length === 0 ? 0 : Math.max(single_hand ? 1 : 0,
        ...list.map(it => closeSlack({ ...it, carry: it.carry > 0 ? it.carry + 1 : 0 }))));
    // a long carried hand: back the closing cut off in steps, in case the full cut fails
    const has_carry = closing.map(list => list.some(it => it.carry > 0));
    const carry_backoffs = [64, 48, 32, 16].map(step => max_close.map((cut, index) => has_carry[index] && cut > step ? step : 0));
    const original_ranges = rangesOf(windows, period);
    const seen = new Map([[JSON.stringify(original_ranges), original_ranges]]);
    const cands: WindowRange[][] = [];
    // the opening delays of each window, screened after its usual per-window cuts so they never push one of those out
    const delays = separate.map(() => new Map<string, WindowRange[]>());
    const sleep_first = new Set<WindowRange[]>();
    const remember = (options: Map<string, WindowRange[]>, key: string, ranges: WindowRange[], gentle: boolean) => {
        if (options.has(key)) return false;
        options.set(key, ranges);
        if (gentle) sleep_first.add(ranges);
        return true;
    };
    const add = (edited: ClockWindow[], collect = true, gentle = false) => {
        if (edited.some(window => window.ticks <= 0)) return;
        const ranges = rangesOf(edited, period);
        if (ranges.length === 0 || clockWindowsOf(ranges, period).length !== windows.length) return;
        const key = JSON.stringify(ranges);
        if (remember(seen, key, ranges, gentle)) {
            cands.push(ranges);
        }
        if (!collect) return;
        separate.forEach((options, index) => {
            if (edited[index].start === windows[index].start && edited[index].ticks === windows[index].ticks) return;
            if (classes[index].length > 1) {
                if (classes[index][0] !== index) return;
                // the same opening and the deepest closing cut that every window of the class can take
                const open = mod(edited[index].start - windows[index].start, period);
                const proposed = windows[index].ticks - open - edited[index].ticks;
                if (open >= windows[index].ticks || proposed < 0) return;
                const cut = Math.min(...classes[index].map(other => safeClose(other, open, proposed)));
                addAlike(index, classes[index], open, cut, gentle, separate);
                return;
            }
            const one = rangesOf(windows.map((window, i) => i === index ? edited[i] : window), period);
            if (clockWindowsOf(one, period).length === windows.length) {
                const part = rangesOf([edited[index]], period);
                const key = JSON.stringify(part);
                remember(options, key, part, gentle);
            }
        });
    };
    /** One per-window edit made alike on every window of the class of `index` */
    const addAlike = (index: number, indices: readonly number[], open: number, cut: number,
        gentle: boolean, into: Map<string, WindowRange[]>[]) => {
        if (open === 0 && cut === 0) return;
        const members = new Set(indices);
        const edited = windows.map((window, i) => members.has(i) ? { start: mod(window.start + open, period), ticks: window.ticks - open - cut } : window);
        if (edited.some(window => window.ticks <= 0)) return;
        if (clockWindowsOf(rangesOf(edited, period), period).length !== windows.length) return;
        const part = rangesOf(indices.map(i => edited[i]), period);
        const key = JSON.stringify(part);
        remember(into[index], key, part, gentle);
    };
    const edit = (opens: number[], closes: number[]) => windows.map((window, index) => ({
        start: mod(window.start + opens[index], period),
        ticks: window.ticks - opens[index] - safeClose(index, opens[index], closes[index]),
    }));
    const zero = windows.map(() => 0);
    const [first] = ids;
    const ghost = clockWindowsOf(ghost_windows[first], period);
    const shared_ghost = !group.belt && group.room === 0
        && ghost.length === windows.length && ghost.every((window, index) => window.start === windows[index].start)
        && ids.every(id => JSON.stringify(ghost_windows[id]) === JSON.stringify(ghost_windows[first]));
    // Prefer the ghost edit when it keeps at least as much closing margin as the sleep or carry cut.
    const ghost_first = shared_ghost && group.members.every(it => it.ghost_wakes > 0)
        && !single_hand && !closing.some(list => list.some(it => it.carry > 0))
        && ghost.every((window, index) => window.ticks >= windows[index].ticks - min_sleep_close[index]);
    if (ghost_first) add(ghost);
    const [preferred] = cands;
    // Preserve closing margin when removing sleep or carry already saves the wake-up.
    for (const closes of [min_sleep_close, max_sleep_close, sleep_plus_one]) {
        if (closes.some(Boolean)) add(edit(zero, closes), true, true);
    }
    for (const opens of starts) {
        add(edit(opens, min_close));
        add(edit(opens, zero));
    }
    for (const closes of [max_close, plus_one, min_close, half_close]) add(edit(zero, closes));
    const carry_position = cands.length;
    add(edit(zero, max_close.map(cut => Math.min(cut, 1))));
    if (shared_ghost && !ghost_first) add(ghost);

    // Leaving one window alone can improve a clock whose fully tightened version fails the zero-wake proof.
    for (const edited of [edit(min_open, zero), edit(zero, max_close), edit(min_open, min_close)]) {
        const changed = edited.map((window, index) => window.start !== windows[index].start || window.ticks !== windows[index].ticks);
        if (windows.length > 1 && changed.every(Boolean)) {
            add(edited.map((window, index) => index === windows.length - 1 ? windows[index] : window), false);
        }
    }

    const byTicks = (a: WindowRange[], b: WindowRange[]) =>
        Number(b === preferred) - Number(a === preferred)
        || Number(sleep_first.has(b)) - Number(sleep_first.has(a)) || enabledTicks(a) - enabledTicks(b);
    // The same generator has now emitted all of base's cuts with the extra steps off. Base allows four
    // per-window cuts on one-cycle orbits only. Reserve those slots before adding any new candidates.
    const base_window_cuts = !per_window?.uniform
        ? separate.map(options => [...options.values()].sort(byTicks).slice(0, BASE_WINDOW_CUTS)) : [];
    const base_cuts = new Set([...cands, ...base_window_cuts.flat()]);
    const base_whole_count = cands.length;
    for (const closes of carry_backoffs) if (closes.some(Boolean)) add(edit(zero, closes));
    // Retain the order of distinct whole-group carry steps when two cuts leave the same number of ticks.
    cands.splice(carry_position, 0, ...cands.splice(base_whole_count));

    // A one-window group from a machine into a machine can open as late as its last tick: screened after the usual sweep.
    const late_open_seen = new Set([JSON.stringify(original_ranges)]);
    const late_open_cands: WindowRange[][] = [];
    const addLate = (edited: ClockWindow[]) => {
        if (edited.some(window => window.ticks <= 0)) return;
        const ranges = rangesOf(edited, period);
        if (ranges.length === 0 || clockWindowsOf(ranges, period).length !== 1) return;
        const key = JSON.stringify(ranges);
        if (late_open_seen.has(key)) return;
        late_open_seen.add(key);
        late_open_cands.push(seen.get(key) ?? ranges);
    };
    if (group.allow_open && group.machine_to_machine && windows.length === 1) {
        const W = windows[0].ticks;
        for (const delay of [W - 1, W - 2, W - 3, W - 4, max_open[0] + 1, max_open[0], Math.floor(W / 2)]) {
            if (delay <= 0 || delay >= W) continue;
            addLate(edit([delay], [0]));
            if (min_close[0] > 0 && delay + min_close[0] < W) addLate(edit([delay], min_close));
        }
        late_open_cands.sort((a, b) => enabledTicks(a) - enabledTicks(b));
    }

    // Each window alone opened later by a few ticks, the same for every inserter of the group.
    if (group.allow_open && can_delay) {
        windows.forEach((window, index) => {
            for (const step of [16, 8, 4, 2, 1]) {
                if (step >= window.ticks) continue;
                if (delay_classes[index].length > 1) {
                    if (delay_classes[index][0] === index) addAlike(index, delay_classes[index], step, 0, false, delays);
                    continue;
                }
                const edited = { start: mod(window.start + step, period), ticks: window.ticks - step };
                const one = rangesOf(windows.map((it, i) => i === index ? edited : it), period);
                if (clockWindowsOf(one, period).length !== windows.length) continue;
                const part = rangesOf([edited], period);
                const key = JSON.stringify(part);
                delays[index].set(key, part);
            }
        });
    }

    const sorted = cands.sort(byTicks);

    const original_ticks = new Map(windows.map(window => [window.start, window.ticks]));
    const tagExtras = (candidates: readonly WindowRange[][]) => {
        for (const ranges of candidates) {
            if (base_cuts.has(ranges)) continue;
            // Cutting a wrapped window can leave a range identical to one of its original pieces.
            // Compare whole windows, then tag the range objects that screening will actually copy.
            const changed_starts = new Set(clockWindowsOf(ranges, period)
                .filter(window => original_ticks.get(window.start) !== window.ticks)
                .flatMap(window => rangesOfWindowPart(window, 0, window.ticks - 1, period).map(range => range.start)));
            for (const range of ranges) {
                if (changed_starts.has(range.start)) slice_three.add(range);
            }
        }
    };
    tagExtras(sorted);
    tagExtras(late_open_cands);

    // A carried hand longer than 16 ticks keeps more per-window cuts, so the stepped backoffs are screened.
    const cap = closing.some(list => list.some(it => it.carry > 16)) ? 8 : BASE_WINDOW_CUTS;
    const fallback = separate.flatMap<TighteningGroupProposal>((options, index) => {
        const base = base_window_cuts[index] ?? [];
        const extras = base.length === cap ? [] : [...options.values()].filter(part => !base_cuts.has(part))
            .sort(byTicks).slice(0, cap - base.length);
        const usual = [...base, ...extras];
        const screened = new Set(usual.map(part => JSON.stringify(part)));
        const later = [...delays[index].entries()].filter(([key]) => !screened.has(key)).map(([, part]) => part).sort(byTicks);
        tagExtras(extras);
        tagExtras(later);
        if (delayed_repeat) return [
            ...(usual.length === 0 ? [] : [{ ids, cands: usual, replace: rangesOf(classes[index].map(i => windows[i]), period) }]),
            ...(later.length === 0 ? [] : [{ ids, cands: later, replace: rangesOf(delay_classes[index].map(i => windows[i]), period), after_usual: true as const }]),
        ];
        return usual.length + later.length === 0 ? []
            : [{ ids, cands: [...usual, ...later], replace: rangesOf(classes[index].map(i => windows[i]), period) }];
    });
    return { ids, cands: sorted, ...(fallback.length > 0 && { fallback }),
        ...(late_open_cands.length > 0 && { late_open_cands }) };
}

export function proposeTightenedWindows({ config, selected, stock, check }: ProposeTightenedWindowsInput,
    slice_three = new WeakSet<WindowRange>()): TighteningGroupProposal[] {
    const { period, clock_windows } = selected;
    const ends = inserterEnds(config);
    const records = new Map(stock.inserters.map(series => [series.inserter_id, series]));
    const first = check.first_judged_tick ?? 0;
    const ledger = ledgerOfStock(stock, ends, first);
    const registry = createEntityRegistryFromConfig(config);
    const room = laneHandRoomTicks(registry);
    const planned_drill_chests = new Set(selected.chest_drills?.filter(drill => drill.planned && drill.enabled_ticks !== null)
        .map(drill => drill.chest_id));
    const drill_takers = new Set<string>();
    const machine_to_machines = new Set<string>();
    const fixed = new Set([...fuelRoomTicks(registry).keys(), ...Object.keys(selected.fuel_hand_room_ticks),
        ...Object.keys(selected.always_on_reasons ?? {}), ...Object.keys(selected.unplanned_inserter_clocks ?? {})]);
    config.inserters.forEach((inserter, index) => {
        const id = `inserter:${inserter.id ?? index + 1}`;
        if (inserter.overrides?.enable_control?.mode === EnableControlMode.ALWAYS) fixed.add(id);
        if (inserter.source.type === "chest" && planned_drill_chests.has(inserter.source.id)) drill_takers.add(id);
        if (inserter.source.type === "machine" && inserter.sink.type === "machine") machine_to_machines.add(id);
    });
    const belts = beltInputs(config);
    const lifted = new Set(selected.region_layer?.lifted);
    const lifted_windows = new Set([...lifted].map(id => JSON.stringify(clock_windows[id])));
    const groups = new Map<string, Group>();
    for (const { inserter_id: id, input, output, ghost } of ledger.rows) {
        const wakes = input.machine + output.machine + input.inserter + output.inserter;
        const windows = clock_windows[id];
        const series = records.get(id);
        const shared = lifted_windows.has(JSON.stringify(windows));
        if ((!shared && wakes === 0) || !id.startsWith("inserter:") || fixed.has(id) || !windows?.length || series === undefined) continue;
        const belt = belts.has(id);
        const hand_room = room.get(id) ?? 0;
        const allow_open = !drill_takers.has(id);
        const machine_to_machine = machine_to_machines.has(id);
        const key = shared ? JSON.stringify(windows) : JSON.stringify([belt, hand_room, allow_open, windows]);
        const group = groups.get(key) ?? { members: [], windows, belt, room: hand_room, allow_open, machine_to_machine };
        groups.set(key, group);
        group.belt ||= belt;
        group.room = Math.max(group.room, hand_room);
        group.allow_open &&= allow_open;
        group.machine_to_machine &&= machine_to_machine;
        group.members.push({ id, wakes, ghost_wakes: ghost.input + ghost.output,
            occurrences: closingOccurrences(series, clockWindowsOf(windows, period), period, check) });
    }

    const ghosts = ghostWakeUpsOfStock(stock, ends, first);
    const original = toMap(clock_windows);
    const shaped = windowsWithoutGhostWakeUps(original, period, stock, ghosts, fixed,
        first - (check.clock_tick_at_first_judged ?? first));
    const ghost_windows = windowRangesOf(shaped?.windows ?? original);
    const can_ungroup = (check.long_run_cycle_window_cycles ?? 1) <= 1;
    const metered_takers = new Set(selected.metered_takers);
    const split = [...groups.values()].flatMap(group => {
        const shared = lifted_windows.has(JSON.stringify(group.windows));
        if (shared && [...lifted].some(id => JSON.stringify(clock_windows[id]) === JSON.stringify(group.windows)
            && !group.members.some(member => member.id === id))) return [];
        if (!group.members.some(member => member.wakes > 0)) return [];
        if (!can_ungroup || shared || group.members.length === 1) return [group];
        const by_slack = new Map<string, Member[]>();
        for (const member of group.members) {
            const key = slackSignature(member, group);
            const same = by_slack.get(key) ?? [];
            same.push(member);
            by_slack.set(key, same);
        }
        return [...by_slack.values()].map(members => ({ ...group, members }));
    });
    const wakesOf = ({ members }: Group) => members.reduce((total, member) => total + member.wakes, 0);
    return split.sort((a, b) => wakesOf(b) - wakesOf(a)).flatMap(group => {
        const shared = lifted_windows.has(JSON.stringify(group.windows));
        const service_periods = [...new Set(group.members.flatMap(({ id }) => recordedServicePeriods(selected, id)))];
        const must_repeat = shared || service_periods.length > 0 || group.members.some(({ id }) => metered_takers.has(id));
        const proposal = proposalsOf(group, period, ghost_windows, slice_three, {
            uniform: !can_ungroup, must_repeat, service_periods,
        });
        if (can_ungroup && proposal.ids.length > 1 && !shared) {
            const individuals = group.members.map(member =>
                proposalsOf({ ...group, members: [member] }, period, ghost_windows, slice_three));
            proposal.fallback = [...(proposal.fallback ?? []), ...individuals];
        }
        return proposal.cands.length > 0 || proposal.fallback?.length || proposal.late_open_cands?.length ? [proposal] : [];
    });
}

function beltInputs(config: Config): Set<string> {
    return new Set(config.inserters.flatMap((inserter, index) =>
        inserter.source.type === "belt" ? [`inserter:${inserter.id ?? index + 1}`] : []));
}

/**
 * Try whole-clock and whole-group edits before ungrouping the groups that did not improve. When that leaves wake-ups and two or
 * more groups have late openings, sweep again from the selected clock with the late openings first.
 */
export function screenTightening(baseline: SerializableClockWindows, groups: readonly TighteningGroupProposal[],
    baseline_cost: number, screen: (windows: SerializableClockWindows, below: number) => number | null): SerializableClockWindows[] {
    const branch = (batch: readonly TighteningGroupProposal[], usual: boolean) => {
        let best = baseline;
        let cost = baseline_cost;
        const checkpoints: { windows: SerializableClockWindows; cost: number }[] = [];
        let first_single: SerializableClockWindows | undefined;
        const seen = new Set<string>();
        const tryGroups = (edits: readonly TighteningGroupProposal[], depth: number): boolean => {
            const candidate = { ...best };
            for (const { ids, cands, replace } of edits) for (const id of ids) {
                const ranges = cands[depth];
                candidate[id] = replace === undefined ? ranges : [
                    ...candidate[id].filter(range => !replace.some(it => range.start === it.start && range.end === it.end)), ...ranges,
                ].sort((a, b) => a.start - b.start);
            }
            const key = JSON.stringify(candidate);
            if (seen.has(key)) return false;
            seen.add(key);
            const found = screen(candidate, cost);
            if (found === null || found >= cost) return false;
            best = candidate;
            cost = found;
            checkpoints.push({ windows: candidate, cost });
            if (edits.length === 1) first_single ??= candidate;
            return true;
        };
        const sweep = (edits: readonly TighteningGroupProposal[], continue_after_improvement: boolean) => {
            const improved = new Set<TighteningGroupProposal>();
            const depths = Math.max(0, ...edits.map(group => group.cands.length));
            for (let depth = 0; depth < depths && cost > 0; depth++) {
                for (const group of edits) {
                    if (cost === 0) break;
                    if (group.cands.length > depth && (continue_after_improvement || !improved.has(group)) && tryGroups([group], depth)) {
                        improved.add(group);
                    }
                }
            }
            return improved;
        };
        let joint: (typeof checkpoints)[number] | undefined;
        if (usual && batch.length > 1 && batch.every(group => group.cands.length > 0) && tryGroups(batch, 0)) {
            // Keep independent edits available for confirmation even when the combined edit screens well.
            joint = checkpoints.pop();
            best = baseline;
            cost = baseline_cost;
        }
        const improved = sweep(batch, true);
        if (usual) {
            // Per-window edits first; a group's per-inserter edits only where neither its whole-group nor a per-window edit improved.
            const pending = batch.filter(group => !improved.has(group));
            const window_wins = sweep(pending.flatMap(group =>
                group.fallback?.filter(it => it.replace !== undefined && !it.after_usual) ?? []), false);
            const remaining = pending.filter(group => !group.fallback?.some(it => window_wins.has(it)));
            const repeat_wins = sweep(remaining.flatMap(group => group.fallback?.filter(it => it.after_usual) ?? []), false);
            sweep(remaining.flatMap(group => group.fallback?.some(it => repeat_wins.has(it))
                ? [] : group.fallback?.filter(it => it.replace === undefined) ?? []), false);
        }
        return { cost, checkpoints, first_single, joint };
    };
    const usual = branch(groups, true);
    const late = groups.filter(group => group.late_open_cands !== undefined && group.late_open_cands.length > 0);
    if (usual.cost === 0 || late.length < 2) {
        const ranked = usual.checkpoints.slice(-2).reverse();
        if (usual.joint !== undefined) ranked.push(usual.joint);
        ranked.sort((a, b) => a.cost - b.cost);
        return [...new Set([ranked[0]?.windows, ranked[1]?.windows, usual.first_single ?? usual.joint?.windows])]
            .filter(checkpoint => checkpoint !== undefined);
    }
    const found = [...usual.checkpoints, ...(usual.joint === undefined ? [] : [usual.joint]),
        ...branch([...late.map(group => ({ ids: group.ids, cands: group.late_open_cands! })),
            ...groups.map(group => ({ ids: group.ids, cands: group.cands }))], false).checkpoints];
    const cheapest = new Map<string, (typeof found)[number]>();
    for (const checkpoint of found) {
        const key = JSON.stringify(checkpoint.windows);
        const known = cheapest.get(key);
        if (known === undefined || checkpoint.cost < known.cost) cheapest.set(key, checkpoint);
    }
    const ranked = [...cheapest.values()].sort((a, b) => a.cost - b.cost);
    return [...new Set([ranked[0]?.windows, ranked[1]?.windows, usual.first_single ?? usual.joint?.windows, ranked[2]?.windows])]
        .filter(checkpoint => checkpoint !== undefined).slice(0, MAX_TIGHTEN_CONFIRMS);
}

interface TightenVerifiedClockInput {
    config: Config;
    selected: TightenSelectedInput;
    options: GenerateClockOptions;
    logger: Logger;
    recorded?: RecordedCapture;
    /** The windows the first pass started from: every edge moved since is proven against them (default: the selected windows) */
    original?: SerializableClockWindows;
    /** Cache for older requests that supply the untightened windows without their exported blueprint. */
    legacy_export?: { combinators: number | undefined };
    /** Takes or refuses a confirmed clock; `counted_before` are the counters of the clock the pass started from */
    accept?: (result: BlueprintGenerationResult, confirmed: RecordedCapture | undefined,
        counted_before: InserterCounters | undefined, uses_slice_three: boolean) => boolean;
    /** Screen late openings (default: yes) */
    late_openings?: boolean;
    /** Told when the proposals hold late openings that could change what is screened */
    onLateOpenings?: () => void;
    /** Told of the run of the clock as built that this pass captured, when it captured one */
    onCapture?: (captured: RecordedCapture) => void;
}

/**
 * The window deciders of a clock's planned inserters: inserters with the same windows share one (`deduplicateEntityTransfers`).
 * Inserters with a fuel clock have deciders of their own and are left out, as are inserters with no windows.
 */
export function deciderGroupsOf(windows: SerializableClockWindows, wired: readonly number[],
    unplanned?: Readonly<Record<string, unknown>>): string[][] {
    const groups = new Map<string, string[]>();
    for (const number of wired) {
        const id = `inserter:${number}`;
        const ranges = windows[id];
        if (ranges === undefined || unplanned?.[id] !== undefined) continue;
        const key = JSON.stringify([...ranges].sort((x, y) => x.start - y.start));
        groups.set(key, [...(groups.get(key) ?? []), id]);
    }
    return [...groups.values()];
}

/** Inserters that shared a decider still share one, and there are no more deciders; inserters may join a decider */
export function keepsDeciderGroups(before: readonly (readonly string[])[], after: readonly (readonly string[])[]): boolean {
    const decider = new Map<string, number>();
    after.forEach((ids, index) => ids.forEach(id => decider.set(id, index)));
    return after.length <= before.length && before.every(ids => new Set(ids.map(id => decider.get(id) ?? -1)).size === 1);
}

/** The signals a minute the deciders of these inserters send (the inserter part of `signalsPerMinuteOf`) */
export function inserterSignalsOf(groups: readonly (readonly string[])[], counters: InserterCounters): number {
    const switched_on = new Map(counters.inserters.map(it => [it.inserter_id, it.switch_ons_per_minute]));
    return groups.reduce((sum, ids) => sum + Math.max(0, ...ids.map(id => switched_on.get(id) ?? 0)), 0);
}

/** The stock and check of a run of the clock as built, which a later pass reads instead of capturing its own */
export interface RecordedCapture {
    stock: StockRecording;
    check: AsBuiltRun["check"];
}

/** Every phase of a period of up to twice the dozen, so a cut that holds from the dozen and fails another phase is not kept */
function screenPhasesOf(period: number): number {
    return period > AS_BUILT_START_PHASES && period <= 2 * AS_BUILT_START_PHASES ? period : AS_BUILT_START_PHASES;
}

function changedWindows(baseline: SerializableClockWindows, windows: SerializableClockWindows, period: number) {
    return Object.entries(windows).flatMap(([id, ranges]) => {
        if (ranges === baseline[id] || JSON.stringify(ranges) === JSON.stringify(baseline[id])) return [];
        const original = clockWindowsOf(baseline[id], period);
        const narrowed = clockWindowsOf(ranges, period);
        return [{ id, narrowed, changed: narrowed.filter(window =>
            !original.some(it => it.start === window.start && it.ticks === window.ticks)) }];
    });
}

/** Give each edge that moved one more tick of slack in the zero-wake proof. */
export function marginOf(baseline: SerializableClockWindows, windows: SerializableClockWindows, period: number): SerializableClockWindows | null {
    const margin = { ...windows };
    for (const { id, narrowed } of changedWindows(baseline, windows, period)) {
        const original = clockWindowsOf(baseline[id], period);
        const trimmed: ClockWindow[] = [];
        const hosts = new Set<ClockWindow>();
        for (const window of narrowed) {
            const host = original.find(it => mod(window.start - it.start, period) + window.ticks <= it.ticks);
            if (host === undefined || hosts.has(host)) return null;
            hosts.add(host);
            const open = Number(window.start !== host.start);
            const close = Number(endsAt(window, period) !== endsAt(host, period));
            const next = { start: mod(window.start + open, period), ticks: window.ticks - open - close };
            if (next.ticks <= 0) return null;
            trimmed.push(next);
        }
        const ranges = rangesOf(trimmed, period);
        if (ranges.length === 0 || clockWindowsOf(ranges, period).length !== narrowed.length) return null;
        margin[id] = ranges;
    }
    return margin;
}

export function editedGroupsHoldMargin(config: Config, windows: SerializableClockWindows, groups: readonly string[][],
    period: number, logger: Logger, swings: FractionalSwings): boolean {
    const baseline = toMap(windows);
    return groups.every(ids => [-1, 1].every(shift => {
        const moved = new Map(baseline);
        for (const id of ids) {
            moved.set(id, OpenRange.reduceRanges(rotateRanges(baseline.get(id)!, period + shift, period)));
        }
        return withTickPurpose("margin_check", () =>
            runClockOnBuild(config, moved, period, logger, { ...swings, factorio_states: false }).stability_check.holds);
    }));
}

/** Rebuild a clock only after the narrower windows pass their own full confirmation. */
export function tightenVerifiedClock({ config, selected, options, logger, recorded, original, legacy_export, accept, late_openings = true, onLateOpenings,
    onCapture }: TightenVerifiedClockInput): BlueprintGenerationResult | null {
    const { period, clock_windows } = selected;
    const proven = original ?? clock_windows;
    const screen_phases = screenPhasesOf(period);
    if (!Number.isInteger(period) || period <= 0 || selected.wake_ups <= 0 || !selected.as_built_holds || isFluidSetpoint(config)) return null;
    const swings = { fractional_swings: selected.fractional_swings, equal_output_shares: selected.equal_output_shares,
        exact_window_cycle: selected.exact_window_cycle };
    const planned: PlanningConfig = { ...config, overrides: { ...config.overrides, derive_clock_windows: false,
        terminal_swing_count: selected.used_terminal_swing_count, lcm: planningPeriodOf(config) ?? selected.used_lcm } };
    const wired = new Set(selected.wired_inserters.map(id => `inserter:${id}`));
    const build = withTrialWiring(planned, () => wired);
    const observed = selected.strategy.id === "moved_output_swing" || selected.strategy.id === "time_study_windows";
    const input = (windows: SerializableClockWindows, phases: number) =>
        [build, toMap(windows), period, logger, phases, undefined, FREE_RUNNING_CHECK_TICKS, undefined, observed, "wake-ups", swings] as const;
    const capture = recorded ?? runAsBuiltCheck(...input(clock_windows, 1), "long-run");
    if (capture.stock === undefined || !capture.check.holds) return null;
    if (recorded === undefined) onCapture?.({ stock: capture.stock, check: capture.check });
    // a narrower clock keeps the deciders of the clock it starts from: two inserters that share one get the same windows
    const deciders = deciderGroupsOf(clock_windows, selected.wired_inserters, selected.unplanned_inserter_clocks);
    // Screening copies range references, so replacing an edit also drops its origin. Only confirmations need to read it.
    const slice_three = new WeakSet<WindowRange>();
    const proposed = proposeTightenedWindows({ config: planned, selected, stock: capture.stock, check: capture.check }, slice_three);
    if (hasLateOpenings(proposed)) onLateOpenings?.();
    const groups = withLateOpenings(proposed, late_openings);
    const baseline_cost = costKey(capture.check.wake_ups ?? { wake_ups_per_minute: selected.wake_ups });
    const belt = beltInputs(config);
    const room = laneHandRoomTicks(createEntityRegistryFromConfig(config));
    const edgeIsSafe = (candidate: SerializableClockWindows, run: AsBuiltRun, empty: boolean): boolean => {
        const by_id = new Map(run.stock?.inserters.map(series => [series.inserter_id, series]));
        return changedWindows(proven, candidate, period).every(({ id, changed }) => {
            const belt_input = belt.has(id);
            if (!belt_input && !empty) return true;
            const series = by_id.get(id);
            if (series === undefined) return false;
            return [...closingOccurrences(series, changed, period, run.check).values()].every(list =>
                list.length > 0 && list.every(it => (!empty || it.series.held[it.off] === 0)
                    && (!belt_input || canCloseWindow(it.series, it.open, it.off, true, room.get(id) ?? 0))));
        });
    };
    const checkpoints = screenTightening(clock_windows, groups, baseline_cost, (candidate, below) => {
        if (!keepsDeciderGroups(deciders, deciderGroupsOf(candidate, selected.wired_inserters, selected.unplanned_inserter_clocks))) return null;
        const run = runAsBuiltCheck(...input(candidate, screen_phases), {
            screen: "tightening",
            discardAfterLongRun: wakeups => costKey({ wake_ups_per_minute: wakeups }) >= below,
        });
        if (!run?.check.holds || run.check.wake_ups === undefined) return null;
        const cost = costKey(run.check.wake_ups);
        if (cost >= below || !edgeIsSafe(candidate, run, cost === 0)) return null;
        if (cost === 0) {
            const margin = marginOf(proven, candidate, period);
            if (margin === null) return null;
            const proof = runAsBuiltCheck(...input(margin, screen_phases));
            if (!proof.check.holds || proof.check.wake_ups?.wake_ups_per_minute !== 0 || !edgeIsSafe(margin, proof, false)) return null;
        }
        const by_ranges = new Map<string, string[]>();
        for (const { id } of changedWindows(proven, candidate, period)) {
            const key = JSON.stringify(candidate[id]);
            const ids = by_ranges.get(key) ?? [];
            ids.push(id);
            by_ranges.set(key, ids);
        }
        return editedGroupsHoldMargin(build, candidate, [...by_ranges.values()], period, logger, swings) ? cost : null;
    });
    if (checkpoints.length === 0) return null;

    let plan: ReturnType<typeof unclockedRun> | undefined;
    for (const windows of checkpoints) {
        const confirmation = runAsBuiltCheck(...input(windows, FULL_CHECK_START_PHASES));
        const { check } = confirmation;
        if (!check.holds || check.confirmation_cut !== undefined || check.wake_ups === undefined
            || (capture.check.long_run_proven === true && check.long_run_proven !== true)
            || costKey(check.wake_ups) >= baseline_cost || !edgeIsSafe(windows, confirmation, costKey(check.wake_ups) === 0)) continue;
        plan ??= unclockedRun(planned, { ...options, ...swings, logger });
        if (plan.run.duration.ticks !== period) return null;

        try {
            const clock = clockOfPlan(plan, { lane_hand_room: "never" });
            const verified = { ...plan, run: { ...plan.run, stability_check: {
                ...plan.run.stability_check, as_built: check, holds: check.holds,
            } } };
            const uses_slice_three = accept !== undefined
                && Object.values(windows).some(ranges => ranges.some(range => slice_three.has(range)));
            let countBaseline: (() => number) | undefined;
            const made = exportClock(verified, clock, toMap(windows), options, {
                histories: confirmation.result,
                left_open: new Map(Object.entries(selected.always_on_reasons ?? {})),
                fuel_hand_room_ticks: selected.fuel_hand_room_ticks,
                search: selected.search,
                derived_clock_windows: selected.derived_clock_windows,
                ...(uses_slice_three && legacy_export !== undefined && legacy_export.combinators === undefined && {
                    count_baseline: { windows: () => toMap(proven), receive: count => { countBaseline = count; } },
                }),
            });
            const exported_wiring = new Set(made.schedule.inserter_combinators.flatMap(it => it.inserter_ids));
            if (JSON.stringify(made.chest_drills ?? []) !== JSON.stringify(selected.chest_drills ?? [])
                || JSON.stringify(made.unplanned_inserter_clocks ?? {}) !== JSON.stringify(selected.unplanned_inserter_clocks ?? {})
                || Object.keys(windows).length !== Object.keys(made.clock_windows).length
                || Object.entries(windows).some(([id, ranges]) => JSON.stringify(ranges) !== JSON.stringify(made.clock_windows[id]))
                || exported_wiring.size !== wired.size || selected.wired_inserters.some(id => !exported_wiring.has(id))) continue;
            const result = { ...made, used_terminal_swing_count: selected.used_terminal_swing_count, belt: selected.belt,
                coordinated_sources: selected.coordinated_sources, region_layer: selected.region_layer,
                metered_takers: selected.metered_takers, round_robin_polling: selected.round_robin_polling,
                window_maker: selected.window_maker, pickups_from_entry: selected.pickups_from_entry,
                chest_drills: selected.chest_drills, always_on_reasons: selected.always_on_reasons,
                // the decisions of the steps that made the windows: the tightened clock keeps their shape (see `repeatClassesOf`)
                ...(selected.metered_input_windows && { metered_input_windows: selected.metered_input_windows }),
                ...(selected.metered_output_windows && { metered_output_windows: selected.metered_output_windows }),
                ...(selected.staggered_input_windows && { staggered_input_windows: selected.staggered_input_windows }),
                ...(selected.region_copies && { region_copies: selected.region_copies }) };
            const confirmed = confirmation.stock === undefined ? undefined : { stock: confirmation.stock, check };
            if (legacy_export !== undefined && countBaseline !== undefined) legacy_export.combinators = countBaseline();
            if (accept?.(result, confirmed, capture.check.counters, uses_slice_three) !== false) return result;
        } catch (error) {
            if (!(error instanceof EntityRouteError)) throw error;
        }
    }
    return null;
}

type AcceptTightening<T> = (result: BlueprintGenerationResult, selected: TightenSelectedInput,
    counted_before: InserterCounters | undefined, uses_slice_three: boolean) => T | null;

/**
 * Tightens the selected clock, then once more from the clock the first pass accepted, reading the stock its confirmation
 * recorded. `acceptOf` takes or refuses each confirmed clock against the clock that pass started from; `nextOf` gives the
 * input of the next pass from an accepted clock (undefined: none). A pass that finds nothing keeps the clock before it.
 *
 * Late openings can win a first pass that the second can then only narrow, ending above the clock the passes reach without
 * them. So the passes run without late openings first; where some pass proposed late openings, they run again with them, from
 * the same capture, and the clock with fewer wake-ups is kept (on a tie, the one without).
 */
export function tightenInPasses<T>(input: Omit<TightenVerifiedClockInput, "recorded" | "original" | "accept">,
    acceptOf: AcceptTightening<T>,
    nextOf: (accepted: T) => TightenSelectedInput | undefined,
    shippedWakeUpsOf?: (accepted: T) => number | undefined): T | null {
    let late = false;
    let captured: RecordedCapture | undefined;
    const without = passesOf(input, acceptOf, nextOf, { late_openings: false, onLateOpenings: () => { late = true; },
        onCapture: capture => { captured ??= capture; } });
    if (!late) return without?.value ?? null;
    let with_late: { value: T; wake_ups?: number } | null = null;
    try {
        with_late = passesOf(input, acceptOf, nextOf, { late_openings: true }, captured);
    } catch (error) {
        if (!(error instanceof EntityRouteError)) throw error;
    }
    if (without === null || with_late === null) return (without ?? with_late)?.value ?? null;
    const wakeUpsOf = ({ value, wake_ups }: { value: T; wake_ups?: number }) => shippedWakeUpsOf?.(value) ?? nextOf(value)?.wake_ups ?? wake_ups ?? 0;
    return wakeUpsOf(with_late) < wakeUpsOf(without) ? with_late.value : without.value;
}

/** The passes of `tightenInPasses` with these late-opening settings: the clock accepted last and its confirmed wake-ups */
function passesOf<T>(input: Omit<TightenVerifiedClockInput, "recorded" | "original" | "accept">,
    acceptOf: AcceptTightening<T>,
    nextOf: (accepted: T) => TightenSelectedInput | undefined,
    late: Pick<TightenVerifiedClockInput, "late_openings" | "onLateOpenings" | "onCapture">,
    first?: RecordedCapture): { value: T; wake_ups?: number } | null {
    const original = input.selected.clock_windows;
    let selected = input.selected;
    let recorded = first;
    let inherited_origin = false;
    let accepted: { value: T; wake_ups?: number } | null = null;
    for (let pass = 0; pass < MAX_TIGHTEN_PASSES; pass++) {
        let found: { value: T; confirmed?: RecordedCapture } | undefined;
        const from = selected;
        try {
            tightenVerifiedClock({ ...input, ...late, selected: from, recorded, original, accept: (result, confirmed, counted_before, uses_slice_three) => {
                const value = acceptOf(result, from, counted_before, inherited_origin || uses_slice_three);
                if (value === null) return false;
                inherited_origin ||= uses_slice_three;
                found = { value, confirmed };
                return true;
            } });
        } catch (error) {
            if (pass === 0 || !(error instanceof EntityRouteError)) throw error;
        }
        if (found === undefined) break;
        accepted = { value: found.value, wake_ups: found.confirmed?.check.wake_ups?.wake_ups_per_minute };
        if (pass + 1 >= MAX_TIGHTEN_PASSES || found.confirmed === undefined) break;
        const next = nextOf(found.value);
        if (next === undefined) break;
        selected = next;
        recorded = found.confirmed;
    }
    return accepted;
}
