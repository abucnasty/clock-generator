import type { QuickTrial, SearchResult, Tried } from "./search";

/**
 * The search over timings of which one run says how good they are and a dozen runs whether they hold (see search.ts for the
 * policy, which is the same). Every timing is first known by its `screen`, the one run, and the quick trial is made only as
 * the ranking comes to a timing, the best first, with its two neighbours.
 *
 * The screens are not made at every timing either. As a window moves by a tick, what the run finds moves in even steps, until
 * the window meets another event of the clock and it jumps. So a row is halved until both ends of a stretch and its middle
 * lie on one line (`between`), and the timings in it are expected on that line. The cost then follows the jumps, which are
 * events of the build, and not the ticks between two swings. A jump that lies wholly between three screens that agree is not
 * seen: the pick may then not be the very best, but it passed the quick trial and the confirmation. As in every search, one whose
 * two neighbours pass too comes first, and one without them is picked only where no such one is confirmed.
 */
export interface ScreenedSearch<C, Q extends S, R, S extends QuickTrial> {
    candidates: readonly C[];
    /** A run that comes before the quick trial: where it does not hold, neither does the quick trial, which else finds the same use */
    screen: (candidate: C, index: number) => S;
    quick: (candidate: C, index: number) => Q;
    /** What a candidate is expected to find, whether it holds or not, that lies `step` of `steps` from one end of a stretch to the other; null where nothing is */
    between: (first: S, last: S, step: number, steps: number) => S | null;
    /** Whether two candidates of the list belong to the same row; a row goes round, its last candidate next to its first */
    neighbours: (a: C, b: C) => boolean;
    /** The order between candidates of the same margin; what it reads of a trial is what `between` gives */
    tieBreak: (a: Tried<C, S>, b: Tried<C, S>) => number;
    /** True for a candidate that no other can come before in `tieBreak` but one before it in the list */
    unbeatable: (tried: Tried<C, S>) => boolean;
    confirm: (pick: Tried<C, Q>) => R | null;
    /** How many candidates are confirmed before the search gives up */
    max_confirmations: number;
}

/** Candidates next to each other whose screens lie on one line */
interface Stretch {
    first: number;
    last: number;
    /** True where the quick trials at both ends and in the middle failed */
    fails: boolean;
}

export function screenedSearch<C, Q extends S, R, S extends QuickTrial>(it: ScreenedSearch<C, Q, R, S>): SearchResult<C, Q, R> {
    const tried: Tried<C, Q>[] = [];
    const tryAt = (index: number) => tried[index] ??= { candidate: it.candidates[index], index, quick: it.quick(it.candidates[index], index) };
    const screened: Tried<C, S>[] = [];
    const screenAt = (index: number) => screened[index] ??= { candidate: it.candidates[index], index, quick: it.screen(it.candidates[index], index) };
    /** What each candidate found or is expected to find, and the stretch it was expected in */
    const known: Tried<C, S>[] = [];
    const stretches: Stretch[] = [];
    const middleOf = ({ first, last }: { first: number; last: number }) => Math.floor((first + last) / 2);
    const isAs = (found: Tried<C, S>, expected: S | null) => expected !== null && found.quick.holds === expected.holds
        && it.tieBreak(found, { ...found, quick: expected }) === 0;

    /** Screens a stretch: its ends and middle where they lie on one line, else its two halves */
    const screenStretch = (first: number, last: number): void => {
        const from = screenAt(first), to = screenAt(last), steps = last - first;
        const expect = (index: number) => it.between(from.quick, to.quick, index - first, steps);
        const middle = middleOf({ first, last });
        if (steps > 1 && !isAs(screenAt(middle), expect(middle))) {
            screenStretch(first, middle);
            screenStretch(middle, last);
            return;
        }
        const stretch = { first, last, fails: false };
        for (let index = first; index <= last; index++) {
            known[index] = screened[index] ?? { candidate: it.candidates[index], index, quick: expect(index)! };
            stretches[index] = stretch;
        }
    };

    /** The places in a screened row where a line ends and the next begins, counted from the row's start */
    const jumpsOf = (row: { first: number; last: number }): number[] => {
        const jumps: number[] = [];
        let from = row.first;
        for (let index = from + 2; index <= row.last; index++) {
            if (isAs(known[from + 1], it.between(known[from].quick, known[index].quick, 1, index - from))) continue;
            jumps.push(index - 1 - row.first, index - row.first);
            from = index++;
        }
        return jumps;
    };

    const rows: { first: number; last: number }[] = [];
    it.candidates.forEach((candidate, index) => {
        if (index > 0 && it.neighbours(it.candidates[index - 1], candidate)) rows[rows.length - 1].last = index;
        else rows.push({ first: index, last: index });
    });
    const row_of = rows.flatMap(row => Array.from({ length: row.last - row.first + 1 }, () => row));

    const passes = (index: number) => screenAt(index).quick.holds && tryAt(index).quick.holds;
    const hasMargin = (index: number) => {
        const { first, last } = row_of[index];
        return first !== last && passes(index === last ? first : index + 1) && passes(index === first ? last : index - 1);
    };
    const confirmed = new Map<number, R | null>();
    const confirmOnce = (index: number) => {
        if (!confirmed.has(index)) confirmed.set(index, it.confirm(tryAt(index)));
        return confirmed.get(index)!;
    };
    const ended = (index: number | null, picked: R | null): SearchResult<C, Q, R> =>
        ({ picked, pick: picked === null || index === null ? null : tryAt(index), tried: tried.filter(t => t !== undefined) });

    /**
     * Whether a candidate the search has come to passes. A stretch where one fails is tried at its ends and middle: it
     * fails as a whole where all three do and none in it is known to pass, and else each half is a stretch of its own.
     */
    const passesInItsStretch = (index: number): boolean => {
        if (passes(index)) return true;
        for (let stretch = stretches[index]; stretch.last - stretch.first > 2; stretch = stretches[index]) {
            const middle = middleOf(stretch);
            const known_pass = tried.slice(stretch.first, stretch.last + 1).some(t => t?.quick.holds);
            if (!known_pass && ![stretch.first, middle, stretch.last].some(passes)) {
                stretch.fails = true;
                break;
            }
            const second = { first: middle + 1, last: stretch.last, fails: false };
            stretch.last = middle;
            for (let at = second.first; at <= second.last; at++) stretches[at] = second;
        }
        return false;
    };

    // Candidates that pass, are unbeatable and have a margin head the ranking in the list's order, so they are confirmed as
    // soon as their row is screened: the rows after it are not needed where one is confirmed.
    // Rows jump at nearly the same places, so each row but the first is cut where the one before it jumped.
    let cuts: number[] = [];
    for (const row of rows) {
        const ends = [...cuts.map(cut => row.first + cut).filter(cut => cut > row.first && cut < row.last), row.last];
        ends.forEach((end, place) => { screenStretch(place === 0 ? row.first : ends[place - 1], end); });
        cuts = jumpsOf(row);
        for (let index = row.first; index <= row.last; index++) {
            if (!known[index].quick.holds || !it.unbeatable(known[index]) || stretches[index].fails) continue;
            if (!it.unbeatable(screenAt(index)) || !passesInItsStretch(index) || !hasMargin(index)) continue;
            const result = confirmOnce(index);
            if (result !== null || confirmed.size >= it.max_confirmations) return ended(index, result);
        }
    }

    /** The candidates that hold as far as is known, the best first */
    const inLine = () => known.filter(t => t.quick.holds).sort((a, b) => it.tieBreak(a, b) || a.index - b.index);
    for (const with_margin of [true, false]) {
        let line = inLine();
        for (let place = 0; place < line.length; place++) {
            const { index } = line[place];
            if (stretches[index].fails) continue;
            if (!isAs(screenAt(index), known[index].quick)) {
                // a jump the halving did not see: the stretch is screened again on both sides of it, and the ranking made anew
                const { first, last } = stretches[index];
                screenStretch(first, index);
                screenStretch(index, last);
                line = inLine();
                place = -1;
                continue;
            }
            if (confirmed.has(index) || !passesInItsStretch(index) || hasMargin(index) !== with_margin) continue;
            const result = confirmOnce(index);
            if (result !== null || confirmed.size >= it.max_confirmations) return ended(index, result);
        }
    }
    return ended(null, null);
}
