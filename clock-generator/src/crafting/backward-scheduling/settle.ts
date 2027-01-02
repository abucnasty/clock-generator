import { mod } from "../../data-types/fraction";
import type { ModelInserter } from "./build-model";
import { lastCyclesOf, type LimitedWalks, type PeriodPlan, type WorkSize } from "./clock-checks";
import { answersOf } from "./clock-parts";
import type { HandTake } from "./place-hands";
import type { WalkResult } from "./walk-state";

/** The starts of each inserter in the order of their ticks */
export type PlannedStarts = Map<string, HandTake[]>;

/** The indexes of the starts that go on with the hand of the start before them */
const furtherOf = (takes: readonly HandTake[]): ReadonlySet<number> =>
    new Set(takes.flatMap((_, index) => takes[mod(index - 1, takes.length)].ends_hand ? [] : [index]));

export const inOrder = (takes: readonly HandTake[]) => [...takes].sort((a, b) => a.tick - b.tick);

/** Puts ticks into the widest gaps of the period until there are as many as hands */
function filledUp(ticks: number[], count: number, period_ticks: number): number[] {
    let filled = ticks;
    while (filled.length && filled.length < count) {
        let widest = 0, at = 0;
        filled.forEach((tick, index) => {
            const gap = (index + 1 < filled.length ? filled[index + 1] : filled[0] + period_ticks) - tick;
            if (gap > widest) {
                widest = gap;
                at = index;
            }
        });
        filled = [...filled, mod(filled[at] + (widest >> 1), period_ticks)].sort((a, b) => a - b);
    }
    return filled;
}

/**
 * The starts that a walk on demand made in the window cycle with the most planned hands. Where an inserter makes more or fewer hands
 * than planned, the starts that are filled up are spare: each goes with the hand after it.
 */
export function startsOnDemand({ hands: planned, period_ticks }: Pick<PeriodPlan, "hands" | "period_ticks">, run: WalkResult): PlannedStarts {
    const cycles = lastCyclesOf(run), last = run.record.slice(-cycles), hands = new Map(planned), has_spare = new Set<string>();
    for (const [id, count] of planned) {
        const made = last.map(cycle => cycle.get(id)?.length ?? 0);
        // an inserter whose hands were filled only in part makes more of them than planned, and one whose items another one brings fewer
        if (Math.abs(made.reduce((sum, it) => sum + it, 0) - count * cycles) > cycles / 2) {
            hands.set(id, Math.max(...made) + 1);
            has_spare.add(id);
        }
    }
    let fullest = last[last.length - 1], most = -1;
    for (const cycle of [...last].reverse()) {
        const made = [...hands].reduce((sum, [id, count]) => sum + Math.min(count, cycle.get(id)?.length ?? 0), 0);
        if (made > most) {
            most = made;
            fullest = cycle;
        }
    }
    const starts: PlannedStarts = new Map();
    for (const [id, count] of hands) {
        const made = (fullest.get(id) ?? []).map(hand => mod(hand.topped ? hand.end : hand.start, period_ticks));
        const own = [...new Set(made)].slice(0, count).sort((a, b) => a - b), ticks = filledUp(own, count, period_ticks);
        if (ticks.length) starts.set(id, ticks.map(tick => ({ tick, ends_hand: !has_spare.has(id) || own.includes(tick) })));
    }
    return starts;
}

function roleKeyOf(inserter: ModelInserter, planned_hands: number | undefined): string {
    const nodeRole = (node: ModelInserter["source"]) =>
        node.kind === "machine" ? `machine:${node.production.recipe_or_resource}` : node.kind;
    const items = [...inserter.items].map(it => `${it.key}:${it.hand}`).sort();
    return JSON.stringify([nodeRole(inserter.source), nodeRole(inserter.sink), items, planned_hands ?? 0]);
}

/**
 * Walks with latched starts and moves each start by the ticks that its hand came late, until none is late. Gives the round
 * with the least delay of those in which every start that ends a hand has a hand of its own, null where there is none.
 * With `group_by_role`, inserters with the same role and starts move together by the largest delay among them.
 */
export function settle(plan: Pick<PeriodPlan, "period_ticks" | "hands" | "dues"> & Partial<Pick<PeriodPlan, "model">>, walks: LimitedWalks,
    first: PlannedStarts, slack: number, size: Pick<WorkSize, "rounds" | "settle_cycles">, group_by_role = false): Map<string, number[]> | null {
    const { period_ticks, hands, dues, model } = plan;
    const role_by_id = group_by_role && model !== undefined
        ? new Map(model.inserters.map(it => [it.id, roleKeyOf(it, hands.get(it.id))]))
        : null;
    let planned = first;
    let best: { late: number; starts: Map<string, number[]> } | null = null;
    for (let round = 0; round < size.rounds; round++) {
        const starts = new Map([...planned].map(([id, takes]) => [id, takes.map(it => it.tick)]));
        const further = new Map([...planned].map(([id, takes]) => [id, furtherOf(takes)]));
        const run = walks.walk({ cycle_ticks: period_ticks, hands, dues, slack }, { cold: true, starts, further, cycles: size.settle_cycles });
        const last = lastCyclesOf(run), next: PlannedStarts = new Map();
        const delays_by_id = role_by_id ? new Map<string, number[]>() : null;
        let late = 0, missing = 0;
        for (const [id, ticks] of starts) {
            const delays = ticks.map(() => 0), goes_on = further.get(id);
            // a hand of several starts counts for the first of them
            const answered = new Map(ticks.flatMap((_, start) => goes_on?.has(start) ? [] : [[start, 0]]));
            const made = run.record.slice(run.record.length - last).flatMap(cycle => cycle.get(id) ?? []);
            for (const { start, late: delay } of answersOf(ticks, made, period_ticks, goes_on)) {
                delays[start] = Math.max(delays[start], delay);
                let first_start = start;
                while (goes_on?.has(first_start)) first_start = mod(first_start - 1, ticks.length);
                answered.set(first_start, answered.get(first_start)! + 1);
            }
            missing += [...answered.values()].reduce((sum, count) => sum + Math.max(0, last - count), 0);
            late += delays.reduce((sum, delay) => sum + delay, 0);
            if (delays_by_id) delays_by_id.set(id, delays);
            else next.set(id, inOrder(planned.get(id)!.map(({ tick, ends_hand }, start) => ({ tick: mod(tick + delays[start], period_ticks), ends_hand }))));
        }
        if (delays_by_id && role_by_id) {
            const groups = new Map<string, string[]>();
            for (const id of starts.keys()) {
                const key = JSON.stringify([role_by_id.get(id) ?? id, planned.get(id)]);
                const list = groups.get(key) ?? [];
                list.push(id);
                groups.set(key, list);
            }
            for (const ids of groups.values()) {
                const count = planned.get(ids[0])!.length;
                const max_delays = Array.from({ length: count }, (_, start) =>
                    Math.max(...ids.map(gid => delays_by_id.get(gid)![start])));
                for (const id of ids) {
                    next.set(id, inOrder(planned.get(id)!.map(({ tick, ends_hand }, start) => ({ tick: mod(tick + max_delays[start], period_ticks), ends_hand }))));
                }
            }
        }
        if (missing === 0 && (!best || late < best.late)) best = { late, starts };
        if (late === 0) break;
        planned = next;
    }
    return best?.starts ?? null;
}
