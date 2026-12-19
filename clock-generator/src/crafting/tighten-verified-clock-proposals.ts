import { EnableControlMode, type Config } from '../config/schema';
import { OpenRange } from '../data-types';
import { FactorioInserterState as State } from '../state/factorio-state-names';
import { fuelRoomTicks, laneHandRoomTicks, type SerializableClockWindows } from './clock';
import { inserterEnds } from './inserter-counters';
import type { InserterHandSeries, StockRecording } from './machine-stock';
import { windowsWithoutGhostWakeUps } from './plan/ghost-windows';
import { createEntityRegistryFromConfig } from './sequence/config-registry';
import { clockWindowsOf, rangesOfWindowPart, windowRangesOf, type ClockWindow, type WindowRange } from './timetable';
import type { TightenSelectedInput } from './tighten-selected-task';
import type { AsBuiltRun } from './trial';
import { ledgerOfStock } from './wake-ledger';
import { ghostWakeUpsOfStock } from './wake-ups';

export const MAX_TIGHTEN_CONFIRMS = 3;

/** A second pass narrows the windows of the first from the stock its confirmation recorded, with no capture of its own. */
export const MAX_TIGHTEN_PASSES = 2;


const OFF = State.DISABLED_BY_CONTROL_BEHAVIOR;

const sleeps = new Set<string>([State.WAITING_FOR_SPACE_IN_DESTINATION, State.WAITING_FOR_SOURCE_ITEMS, State.WAITING_FOR_MORE_ITEMS]);

export const mod = (tick: number, period: number): number => ((tick % period) + period) % period;

export const endsAt = (window: ClockWindow, period: number): number => mod(window.start + window.ticks - 1, period);

export const rangesOf = (windows: readonly ClockWindow[], period: number): WindowRange[] =>
    windows.flatMap(window => rangesOfWindowPart(window, 0, window.ticks - 1, period)).sort((a, b) => a.start - b.start);

export const toMap = (windows: SerializableClockWindows): Map<string, OpenRange[]> =>
    new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))]));


interface Occurrence {
    series: InserterHandSeries;
    open: number;
    off: number;
}


export function closingOccurrences(series: InserterHandSeries, windows: readonly ClockWindow[], period: number,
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


/** Materialize one requested edit against the caller's latest windows. Preserve range identity for confirmation. */
export function applyTighteningEdit(best: SerializableClockWindows, edits: readonly TighteningGroupProposal[],
    depth: number): SerializableClockWindows {
    const candidate = { ...best };
    for (const { ids, cands, replace } of edits) {
        if (!ids.length) continue;
        const ranges = cands[depth];
        for (const id of ids) {
            candidate[id] = replace === undefined ? ranges : [
                ...candidate[id].filter(range => !replace.some(it => range.start === it.start && range.end === it.end)), ...ranges,
            ].sort((a, b) => a.start - b.start);
        }
    }
    return candidate;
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


export function beltInputs(config: Config): Set<string> {
    return new Set(config.inserters.flatMap((inserter, index) =>
        inserter.source.type === "belt" ? [`inserter:${inserter.id ?? index + 1}`] : []));
}
