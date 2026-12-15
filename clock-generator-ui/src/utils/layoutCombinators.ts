import type { CombinatorLetter } from 'clock-generator/browser';
import type { ItemRef } from 'clock-generator/light';
import type { ClockInstallFacts } from '../worker/installFacts';
import { itemsInWiringLine, wiringRowKey } from './installSteps';

/** One combinator of the clock that switches inserters or drills on, as the Layout view and the wiring list draw it */
export interface LayoutCombinator {
    /** `wiringRowKey`: "inserter:5,14", "drill:2" */
    key: string;
    kind: 'inserter' | 'drill';
    /** The config ids of what it switches on, ascending */
    ids: number[];
    letter: CombinatorLetter;
    /** Output item signals, with the description as a fallback for earlier clocks */
    items: ItemRef[];
}

/**
 * The combinators of a clock that has letters, in the order of the letters. A clock with none (a result kept from before
 * the letters), and a combinator whose row has none, give none.
 */
export function layoutCombinatorsOf(install: Pick<ClockInstallFacts, 'wiring' | 'drills' | 'lines' | 'letters' | 'outputItemsByGroup'> | null | undefined): LayoutCombinator[] {
    const letters = install?.letters;
    if (install === null || install === undefined || letters === undefined) return [];
    const rows = (kind: 'inserter' | 'drill', groups: number[][]) => groups.flatMap(ids => {
        const key = wiringRowKey(kind, ids);
        const letter = letters[key];
        return letter === undefined ? [] : [{ key, kind, ids: [...ids].sort((a, b) => a - b), letter,
            items: install.outputItemsByGroup?.[key] ?? itemsInWiringLine(install.lines[key]) } satisfies LayoutCombinator];
    });
    return [...rows('inserter', install.wiring), ...rows('drill', install.drills)];
}

/** The combinator that switches an inserter or a drill on, by "inserter:5" or "drill:2" */
export function combinatorOfEntity<T extends LayoutCombinator>(combinators: readonly T[]): Map<string, T> {
    return new Map(combinators.flatMap(combinator => combinator.ids.map(id => [`${combinator.kind}:${id}`, combinator] as const)));
}

/** "inserters 5, 14", "inserter 7", "drill 2": what a combinator switches on, in a sentence */
export const switchesText = (combinator: Pick<LayoutCombinator, 'kind' | 'ids'>): string =>
    `${combinator.kind}${combinator.ids.length > 1 ? 's' : ''} ${combinator.ids.join(', ')}`;
