import { subtickClockForWindowCycle } from "../../common/subtick-window-cycle";
import { decimalOf, type Ratio } from "../../entities/traits/ratio";
import { isDrill, type Windows } from "./clock-checks";
import { goesOverEnd, type TickRange } from "./clock-parts";

/** From so many ticks on, the simulator counts no wakeups for a window cycle (`FREE_RUNNING_CHECK_TICKS`) */
const UNCOUNTED_TICKS = 36_000;

/**
 * The period p/q of a build that is walked on p whole ticks, null where a clock on it would gain nothing or cannot be built: a subtick
 * clock is worth it only where p ticks are too long for a wakeup count and p/q ticks are not.
 */
export function fractionalPeriodOf(exact_ticks: Ratio): Ratio | null {
    const ticks = decimalOf(exact_ticks);
    return exact_ticks.numerator >= UNCOUNTED_TICKS && ticks < UNCOUNTED_TICKS && subtickClockForWindowCycle(ticks, exact_ticks) !== null ? exact_ticks : null;
}

/** The windows of an inserter, where one that goes over the end of the window cycle is one */
const countOf = (ranges: readonly TickRange[], cycle_ticks: number) => ranges.length - Number(ranges.length > 1 && goesOverEnd(ranges, cycle_ticks));

/** The places from 0 to `period_ticks` that the ticks of the windows have on a period of p/q, in parts of 1/q tick, as ranges */
function placesOf(ranges: readonly TickRange[], { numerator: period_ticks, denominator: cycles }: Ratio): TickRange[] {
    const open = new Uint8Array(period_ticks);
    for (const [first, last] of ranges) for (let tick = first; tick <= last; tick++) open[tick * cycles % period_ticks] = 1;
    const places: TickRange[] = [];
    for (let place = open.indexOf(1); place >= 0; place = open.indexOf(1, place)) {
        const end = open.indexOf(0, place), last = (end < 0 ? period_ticks : end) - 1;
        places.push([place, last]);
        place = last + 1;
    }
    return places;
}

/**
 * The windows over p whole ticks as windows on the period p/q, in ticks and parts of a tick, null where the clock does not repeat after p/q ticks. p and q have no common
 * divisor, so each of the p ticks has a place of its own, (tick x q) mod p in parts of 1/q tick, and the simulator asks a subtick clock
 * in just this way. The clock therefore gives the same signal on every tick, and what a walk found of it still holds. A clock
 * repeats after p/q ticks where each of its new windows opens once in each of the q window cycles.
 */
export function onFractionalPeriod(windows: Readonly<Windows>, exact_ticks: Ratio): Windows | null {
    const { numerator: period_ticks, denominator: cycles } = exact_ticks, folded: Windows = {};
    for (const [id, ranges] of Object.entries(windows)) {
        const places = placesOf(ranges, exact_ticks);
        const is_always_open = places.length === 1 && places[0][1] - places[0][0] === period_ticks - 1;
        if (!isDrill(id) && !is_always_open && countOf(places, period_ticks) * cycles !== countOf(ranges, period_ticks)) return null;
        folded[id] = places.map(([first, last]) => [first / cycles, last / cycles]);
    }
    return folded;
}
