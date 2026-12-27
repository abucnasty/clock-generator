import type { MiningDrill } from "../../entities";
import { moveBonusBar, moveMiningBar, type ProgressBar } from "./drill-bonus-bar";

/** What a drill mines in the ticks it is enabled, from both bars at 0, as every clock starts it */
export interface MinedInTicks {
    /** Items an enabled tick, on average over as many as there are */
    per_tick: number;
    /** The same as items in so many ticks; null where a bar was not followed to its repeat: rounding in its sums can then make it mine more, by less than `BAR_ROUNDING` of the rate */
    exact: { items: number; ticks: number } | null;
    /** No row of this many enabled ticks mines more; Infinity where that is not known */
    most(ticks: number): number;
}

/** The enabled ticks that a bar is followed for until it stands where it stood before */
const MOST_TICKS = 100_000;

/** The part of a mining bar's rate that the rounding in its sums stays below */
export const BAR_ROUNDING = 1e-11;

/** What a bar makes from 0 on: tick after tick, until it stands exactly where it stood before. From there on it repeats. */
function repeatOf(move: (bar: ProgressBar) => number): MinedInTicks | null {
    const bar: ProgressBar = { bar: 0 }, stood = new Map<number, number>();
    /** The items of the first n ticks */
    const made = [0];
    while (!stood.has(bar.bar)) {
        if (made.length > MOST_TICKS) return null;
        stood.set(bar.bar, made.length - 1);
        made.push(made[made.length - 1] + move(bar));
    }
    const ticks = made.length - 1, first = stood.get(bar.bar)!, period = ticks - first, items = made[ticks] - made[first];
    const until = (tick: number) => tick <= ticks ? made[tick] : made[first + (tick - first) % period] + Math.floor((tick - first) / period) * items;
    return {
        per_tick: items / period,
        exact: { items, ticks: period },
        most: count => Number.isFinite(count) ? made.reduce((most, before, tick) => Math.max(most, until(tick + count) - before), 0) : Infinity,
    };
}

/**
 * What a drill mines in its enabled ticks: the mining bar's items and the bonus bar's, each followed as the simulator moves it.
 * The bonus bar's tolerance near a whole item makes it pay more or less than its rate (docs/drills.md); null where it does not repeat.
 */
export function minedInTicks({ mining_step, bonus_step, resource: { minable: { mining_time } } }: MiningDrill): MinedInTicks | null {
    const bonus = repeatOf(bar => moveBonusBar(bar, bonus_step, mining_time));
    if (bonus === null) return null;
    // the mining bar has no tolerance: where it does not repeat in time, its rate is still known but for the rounding
    const mining = repeatOf(bar => moveMiningBar(bar, mining_step, mining_time)) ?? { per_tick: mining_step / mining_time, exact: null, most: () => Infinity };
    // each bar is followed for 100,000 ticks at most, so these are whole numbers that a double holds
    const exact = mining.exact && bonus.exact && {
        items: mining.exact.items * bonus.exact.ticks + bonus.exact.items * mining.exact.ticks,
        ticks: mining.exact.ticks * bonus.exact.ticks,
    };
    return { per_tick: mining.per_tick + bonus.per_tick, exact, most: ticks => mining.most(ticks) + bonus.most(ticks) };
}
