import type { Config } from "../../config/schema";
import {
    fillTicksOf, aMinute, openTicksOf, stopTicksOf, TickLimitError, unlessLimited, wiredPlacesOf,
    type Candidate, type ClockChecks, type CopiesResult, type LimitedWalks, type PeriodPlan, type Place, type WalkStart, type Windows,
} from "./clock-checks";
import { DistinctClocks, lossesOf, type TickRange } from "./clock-parts";
import type { CopiesModel, LaneRun } from "./copies-model";
import { lastHalfOf, laneUsesOf, pacedClocks, rangesOf, walkAlone } from "./lane-pace";
import type { SupplyStop, WalkResult } from "./walk-state";

/** Chosen: the ticks of a walk of all copies, less for many inserters, and the window cycles that it has at least */
const WALK_TICKS = { least: 8000, most: 20_000, by_inserters: 4_000_000 };
const LEAST_CYCLES = 8;
/** Chosen: the window cycles that a walk goes on after a stop */
const CYCLES_AFTER_STOP = { least: 12, most: 200 };
/** Chosen: the places in the window cycle from which a clock at the pace of the lanes is started */
const STARTS = 12;
/** Chosen: the wasted looks a minute below which a clock counts as having none */
const FEW_MISSES = 0.5;
/** Chosen: the clocks whose windows at a belt are made longer, and the lengths that are tried for each */
const CLOCKS_WIDENED = 8;
const ROUNDS_WIDENED = 2;
/** Chosen: the ticks of a wait that a window at a belt has room for as it is */
const WAIT_IN_WINDOW = 5;
/** Chosen: the most clocks that are given */
const MAX_CLOCKS = 6;
/** What a count of hands may be short of the plan by rounding */
const HANDS_EPS = 1e-6;

/** A clock that was walked on all copies */
interface Tried {
    readonly candidate: Candidate & { readonly on_copies: CopiesResult };
    /** How it was made: of clocks that were made alike and do the same on the lanes one is enough */
    readonly origin: string;
    /** The ticks by which its inputs can be moved, where it was made at the pace of the lanes */
    readonly held_ticks: number;
}

/** The windows at a belt with `ticks` more at their end, but not those that the config gives. Each still closes before the next one opens. */
function withLongerBeltWindows({ model, own_windows }: PeriodPlan, windows: Windows, cycle_ticks: number, ticks: number): Windows {
    return Object.fromEntries(Object.entries(windows).map(([id, ranges]): [string, TickRange[]] => {
        const is_at_belt = model.inserters.find(it => it.id === id)?.source.kind === "lane";
        if (!is_at_belt || own_windows[id] || !ranges.length || ranges[0][1] - ranges[0][0] >= cycle_ticks - 1) return [id, ranges];
        const end = ranges[ranges.length - 1];
        // a window that goes over the end of the window cycle is one
        const goes_over = ranges.length > 1 && ranges[0][0] === 0 && end[1] === cycle_ticks - 1;
        const whole = goes_over ? [...ranges.slice(1, -1), [end[0], cycle_ticks + ranges[0][1]]] : ranges;
        const marks = new Uint8Array(cycle_ticks);
        whole.forEach(([first, last], index) => {
            const next = index + 1 < whole.length ? whole[index + 1][0] : whole[0][0] + cycle_ticks;
            for (let tick = first; tick <= Math.max(last, Math.min(last + ticks, next - 3)); tick++) marks[tick % cycle_ticks] = 1;
        });
        return [id, rangesOf(marks)];
    }));
}

/** The part of a copy's hands that a copy makes: all, or for the part copy what its inserters at the lanes bring of theirs */
function shareOfCopy({ model, part, copies }: CopiesModel, plan: PeriodPlan, copy: number): number {
    if (part === null || copy < copies - 1) return 1;
    const at_lanes = model.inserters.filter(it => it.copy === 0 && it.source.kind === "lane").map(it => it.id);
    const handsOf = (ids: string[]) => ids.reduce((sum, id) => sum + (plan.hands.get(id) ?? 0), 0), all = handsOf(at_lanes);
    return all ? handsOf(at_lanes.filter(id => part.has(id))) / all : 1;
}

/** Checks clocks by walking through all copies of the build, with the lanes that they share between them */
export class CopiesChecks {
    private readonly config: Config;
    private readonly plan: PeriodPlan;
    private readonly copies: CopiesModel;
    private readonly walks: LimitedWalks;
    private readonly checks: ClockChecks;
    private readonly walk_ticks: number;
    private readonly stop_ticks: number;
    private readonly shares: readonly number[];

    constructor(config: Config, plan: PeriodPlan, copies: CopiesModel, walks: LimitedWalks, checks: ClockChecks) {
        this.config = config;
        this.plan = plan;
        this.copies = copies;
        this.walks = walks;
        this.checks = checks;
        this.walk_ticks = Math.max(WALK_TICKS.least, Math.min(WALK_TICKS.most, WALK_TICKS.by_inserters / copies.model.inserters.length));
        this.stop_ticks = stopTicksOf(fillTicksOf(plan) + this.emptyTicksOf(copies.ways[0]()), plan.period_ticks);
        this.shares = Array.from({ length: copies.copies }, (_, copy) => shareOfCopy(copies, plan, copy));
    }

    /** The ticks in which the copies take all that is on the lanes, for the lane that lasts longest */
    private emptyTicksOf({ lanes, takers }: LaneRun): number {
        const { hands, period_ticks } = this.plan, taken = new Map([...lanes.keys()].map(lane => [lane, 0]));
        for (const { inserter, item, reaches } of takers) {
            const a_tick = (hands.get(inserter.original_id) ?? 0) / inserter.items.length * item.hand / period_ticks / reaches.length;
            for (const { lane } of reaches) taken.set(lane, taken.get(lane)! + a_tick);
        }
        return Math.max(0, ...[...taken].map(([lane, a_tick]) => a_tick > 0 ? lane.most_stacks * lane.stack / a_tick : 0));
    }

    /** What the first copy that falls short makes of its output, null where none does */
    private shortfallOf(run: WalkResult, hands: ReadonlyMap<string, number>): number | null {
        const { model, copies } = this.copies, last = lastHalfOf(run), record = run.record.slice(-last);
        for (let copy = 0; copy < copies; copy++) {
            const outputs = model.inserters.filter(it => it.copy === copy && this.plan.judged.includes(it.original_id) && hands.has(it.id));
            const made = record.reduce((sum, cycle) => sum + outputs.reduce((of_cycle, { id }) => of_cycle + (cycle.get(id)?.length ?? 0), 0), 0);
            const wanted = outputs.reduce((sum, { id }) => sum + hands.get(id)! * last, 0);
            // inserters that share a machine may split its hands in another way than planned, and a walk that does not repeat can end between two hands
            if (made < wanted * this.shares[copy] - (run.repeat ? HANDS_EPS : 1)) return +(made / wanted).toFixed(3);
        }
        return null;
    }

    /** Walks a clock on all copies, for each way in which the lanes can lie until one does not hold */
    private run({ windows, window_cycle_ticks }: Pick<Candidate, "windows" | "window_cycle_ticks">, cycles: number, stop?: SupplyStop): CopiesResult {
        const { model, copies, ways } = this.copies, opened = openTicksOf(windows, window_cycle_ticks), places = wiredPlacesOf(this.plan.entity_registry, windows);
        const own_windows = new Map<string, Uint8Array>(), wired_places = new Map<string, number>(), hands = new Map<string, number>();
        for (const { id, original_id } of model.inserters) {
            const open = opened.get(original_id), count = this.plan.hands.get(original_id);
            if (open) own_windows.set(id, open);
            if (places.has(original_id)) wired_places.set(id, places.get(original_id)!);
            if (count !== undefined) hands.set(id, count * window_cycle_ticks / this.plan.period_ticks);
        }
        const at_lanes = model.inserters.filter(it => it.source.kind === "lane" && hands.has(it.id));
        let longest_pickup = 0, misses = 0, wakeups = 0;
        for (const newLanes of ways) {
            const run = this.walks.walk({ cycle_ticks: window_cycle_ticks, hands, dues: new Map(), slack: 0 },
                { cold: true, windows: own_windows, wired_places, cycles, stop, shared_lanes: newLanes(), counts_wakeups: !stop }, model);
            const last = lastHalfOf(run);
            for (const cycle of run.record.slice(-last)) {
                for (const { id } of at_lanes) for (const { start, end } of cycle.get(id) ?? []) longest_pickup = Math.max(longest_pickup, end - start);
            }
            misses = Math.max(misses, aMinute(run.misses, last, window_cycle_ticks) / copies);
            wakeups = Math.max(wakeups, aMinute(run.wakeups, last, window_cycle_ticks) / copies);
            const shortfall = this.shortfallOf(run, hands);
            if (shortfall !== null) return { holds: false, output_share: shortfall, misses, wakeups, longest_pickup, holds_alone: null, recovers: null };
        }
        return { holds: true, output_share: 1, misses, wakeups, longest_pickup, holds_alone: null, recovers: null };
    }

    private cyclesOf(window_cycle_ticks: number): number {
        return Math.ceil(this.walk_ticks / window_cycle_ticks);
    }

    /** The clock with what the walk of all copies finds of it */
    private walked(candidate: Candidate): Tried["candidate"] {
        return { ...candidate, on_copies: this.run(candidate, Math.max(LEAST_CYCLES, this.cyclesOf(candidate.window_cycle_ticks))) };
    }

    /**
     * Whether one copy also holds from every start and leaves no machine with a part of a transfer group, and every copy keeps its output after each stop.
     * The stops are asked last, since a walk of all copies takes the most work. No where the limit comes first.
     */
    private isGood(clock: Tried["candidate"]): boolean {
        const { on_copies } = clock;
        on_copies.holds_alone ??= unlessLimited(() => this.holdsAlone(clock));
        if (!on_copies.holds_alone) return false;
        // a clock that was not made at the pace of the lanes was asked before
        clock.completes_transfer_groups ??= unlessLimited(() => this.checks.completesTransferGroups(clock, from => this.holdsFrom(clock, from)));
        if (!clock.completes_transfer_groups) return false;
        on_copies.recovers ??= unlessLimited(() => this.recoversFromStops(clock));
        return on_copies.recovers;
    }

    /** Whether one copy holds from every start. A clock that was not made at the pace of the lanes was asked before. */
    private holdsAlone(clock: Candidate): boolean {
        if (clock.place.source !== "lane") return true;
        return Array.from({ length: STARTS }, (_, start) => Math.floor(start * clock.window_cycle_ticks / STARTS)).every(start => this.holdsFrom(clock, { start }));
    }

    private holdsFrom({ windows, window_cycle_ticks }: Candidate, from: WalkStart): boolean {
        const cycles = from.stop ? this.cyclesWithStop(from.stop, window_cycle_ticks) : Math.max(LEAST_CYCLES, this.cyclesOf(window_cycle_ticks));
        return walkAlone(this.plan, this.walks, windows, window_cycle_ticks, cycles, from).holds;
    }

    private cyclesWithStop({ to }: SupplyStop, window_cycle_ticks: number): number {
        return Math.ceil(to / window_cycle_ticks) + Math.max(CYCLES_AFTER_STOP.least, Math.min(CYCLES_AFTER_STOP.most, this.cyclesOf(window_cycle_ticks)));
    }

    private recoversFromStops(clock: Candidate): boolean {
        const { window_cycle_ticks } = clock, { model } = this.copies;
        return lossesOf(this.plan.model, this.plan.judged, window_cycle_ticks, this.stop_ticks).every(stop => {
            const inserters = stop.inserters && new Set(model.inserters.filter(it => stop.inserters!.has(it.original_id)).map(it => it.id));
            return this.run(clock, this.cyclesWithStop(stop, window_cycle_ticks), { ...stop, inserters }).holds;
        });
    }

    /** The clock with what the walks of all copies find of it, after a stop too. Null where the limit comes first. */
    asked(candidate: Candidate): Candidate | null {
        try {
            const clock = this.walked(candidate);
            if (clock.on_copies.holds) this.isGood(clock);
            return clock;
        } catch (error) {
            if (error instanceof TickLimitError) return null;
            throw error;
        }
    }

    /**
     * Up to six clocks, the best first: those that keep the output of every copy, also after a stop and with a part of a transfer group, with
     * the fewest wasted looks. Each is given once, and each that holds was asked for these. `found` has the clocks that one copy accepts. Where
     * none of them does without wasted looks, clocks at the pace of the lanes are tried too, and where still none holds, longer
     * windows at the belts. At the limit it gives what it has found.
     */
    choose(found: readonly Candidate[], output_turns = true): Candidate[] {
        const tried: Tried[] = [];
        try {
            this.tryAll(found, tried, output_turns);
        } catch (error) {
            if (!(error instanceof TickLimitError)) throw error;
        }
        const distinct = new DistinctClocks(), holding = this.holdingOf(tried).filter(it => distinct.add(it.candidate)), best: Tried[] = [], known = new Set<string>();
        // first one of the clocks that were made alike, then the others
        for (const with_alike of [false, true]) {
            for (const it of holding) {
                if (best.length >= MAX_CLOCKS) break;
                const { misses, longest_pickup } = it.candidate.on_copies, key = `${it.origin} ${Math.round(misses)} ${longest_pickup}`;
                if (best.includes(it) || !with_alike && known.has(key) || !this.isGood(it.candidate)) continue;
                known.add(key);
                best.push(it);
            }
        }
        const short = tried.filter(it => !it.candidate.on_copies.holds).sort((a, b) => b.candidate.on_copies.output_share - a.candidate.on_copies.output_share)
            .filter(it => distinct.add(it.candidate));
        return [...best, ...holding.filter(it => !best.includes(it)), ...short].slice(0, MAX_CLOCKS).map(it => it.candidate);
    }

    /** The clocks that hold, those with the fewest wasted looks first, then those whose inputs can be moved the furthest */
    private holdingOf(tried: readonly Tried[]): Tried[] {
        return tried.filter(it => it.candidate.on_copies.holds).sort((a, b) =>
            Math.round(a.candidate.on_copies.misses) - Math.round(b.candidate.on_copies.misses) || b.held_ticks - a.held_ticks);
    }

    /** Walks clocks on all copies and adds them to `tried`, more of them as long as none is good */
    private tryAll(found: readonly Candidate[], tried: Tried[], output_turns: boolean): void {
        const seen = new Set<string>();
        const add = (candidate: Candidate, origin: string, held_ticks: number): Tried | null => {
            const key = JSON.stringify([candidate.window_cycle_ticks, candidate.windows]);
            if (seen.has(key)) return null;
            seen.add(key);
            const added = { candidate: this.walked(candidate), origin, held_ticks };
            tried.push(added);
            return added;
        };

        const places: Place[] = [];
        for (const candidate of found) {
            const { place, spare } = candidate;
            if (!places.includes(place)) places.push(place);
            add(candidate, `place ${places.indexOf(place)} ${spare.kind === "after_every_hand"}`, 0);
        }
        if (!this.holdingOf(tried).some(it => it.candidate.on_copies.misses < FEW_MISSES && this.isGood(it.candidate)) && !this.walks.is_at_limit) {
            for (const { candidate, origin, held_ticks } of pacedClocks(this.config, this.plan, this.copies, this.walks, output_turns)) add(candidate, origin, held_ticks);
        }
        if (this.holdingOf(tried).some(it => this.isGood(it.candidate))) return;

        // a hand waits while the gaps that the copies before it left pass by, so the windows stay open for the longest wait
        const hand_ticks = this.handTicks(), most_hands = Math.max(1, this.copies.copies - 1);
        for (const { candidate, origin, held_ticks } of tried.filter(it => !it.candidate.on_copies.holds).slice(0, CLOCKS_WIDENED)) {
            let last: CopiesResult = candidate.on_copies;
            for (let round = 0; round < ROUNDS_WIDENED && !last.holds; round++) {
                const hands = Math.min(most_hands, Math.max(1, Math.ceil((last.longest_pickup - WAIT_IN_WINDOW) / hand_ticks))) + round;
                const windows = withLongerBeltWindows(this.plan, candidate.windows, candidate.window_cycle_ticks, hands * hand_ticks);
                const longer = add({ ...candidate, windows }, `${origin} ${hands} longer`, held_ticks);
                if (!longer) break;
                last = longer.candidate.on_copies;
            }
        }
    }

    /** The ticks in which the largest hand passes on its lane */
    private handTicks(): number {
        return Math.max(...laneUsesOf(this.copies.ways[0]()).flatMap(({ lane, takers }) =>
            takers.map(({ item }) => Math.ceil(item.hand / lane.stack) * lane.stack_ticks)));
    }
}
