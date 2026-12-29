import { lastCyclesOf, type LimitedWalks, type PeriodPlan, type WorkSize } from "./clock-checks";
import { answersOf, mod } from "./clock-parts";
import type { HandTake } from "./place-hands";

/** The starts of each inserter in the order of their ticks */
export type PlannedStarts = Map<string, HandTake[]>;

/** The indexes of the starts that go on with the hand of the start before them */
const furtherOf = (takes: readonly HandTake[]): ReadonlySet<number> =>
    new Set(takes.flatMap((_, index) => takes[mod(index - 1, takes.length)].ends_hand ? [] : [index]));

export const inOrder = (takes: readonly HandTake[]) => [...takes].sort((a, b) => a.tick - b.tick);

/** Walks with latched starts and moves each start by the ticks that its hand came late, until none is late. Gives the best round. */
export function settle(plan: Pick<PeriodPlan, "period_ticks" | "hands" | "dues">, walks: LimitedWalks,
    first: PlannedStarts, slack: number, size: Pick<WorkSize, "rounds" | "settle_cycles">): Map<string, number[]> {
    const { period_ticks, hands, dues } = plan;
    let planned = first;
    let best: { cost: number; starts: Map<string, number[]> } | null = null;
    for (let round = 0; round < size.rounds; round++) {
        const starts = new Map([...planned].map(([id, takes]) => [id, takes.map(it => it.tick)]));
        const further = new Map([...planned].map(([id, takes]) => [id, furtherOf(takes)]));
        const run = walks.walk({ cycle_ticks: period_ticks, hands, dues, slack }, { cold: true, starts, further, cycles: size.settle_cycles });
        const last = lastCyclesOf(run), next: PlannedStarts = new Map();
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
            next.set(id, inOrder(planned.get(id)!.map(({ tick, ends_hand }, start) => ({ tick: mod(tick + delays[start], period_ticks), ends_hand }))));
        }
        const cost = missing / last * period_ticks + late;
        if (!best || cost < best.cost) best = { cost, starts };
        if (late === 0) break;
        planned = next;
    }
    return best!.starts;
}
