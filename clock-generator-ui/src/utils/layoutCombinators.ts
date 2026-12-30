import type { CombinatorLetter } from 'clock-generator/browser';
import { wiringGroupSummary, type ChestType, type ItemRef, type LabelKind } from 'clock-generator/light';
import type { ClockInstallFacts } from '../worker/installFacts';
import { entityLabelIn } from './entityLabel';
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

/** A combinator with what it moves in words: "3 inserters, Belt 1 to Machine 2" */
export type SummarisedCombinator = LayoutCombinator & { summary: string };

type End = { type: LabelKind; id: number };
interface CombinedRows {
    inserters: readonly { id: number; source: End; sink: End }[];
    drills: readonly { id: number; target: End }[];
    chests: readonly { id: number; type?: ChestType }[];
}

export function summarisedCombinatorsOf(install: Parameters<typeof layoutCombinatorsOf>[0], { inserters, drills, chests }: CombinedRows): SummarisedCombinator[] {
    const groups = layoutCombinatorsOf(install);
    if (groups.length === 0) return [];
    const labelOf = ({ type, id }: End) => entityLabelIn(chests, type, id);
    const moves = new Map<string, { from?: string; to: string }>([
        ...inserters.map(({ id, source, sink }) => [`inserter:${id}`, { from: labelOf(source), to: labelOf(sink) }] as const),
        ...drills.map(({ id, target }) => [`drill:${id}`, { to: labelOf(target) }] as const),
    ]);
    return groups.map(group => ({ ...group, summary: wiringGroupSummary(group.kind, group.ids.length, group.ids.flatMap(id => moves.get(`${group.kind}:${id}`) ?? [])) }));
}

/** The combinator that switches an inserter or a drill on, by "inserter:5" or "drill:2" */
export function combinatorOfEntity<T extends LayoutCombinator>(combinators: readonly T[]): Map<string, T> {
    return new Map(combinators.flatMap(combinator => combinator.ids.map(id => [`${combinator.kind}:${id}`, combinator] as const)));
}

/** "inserters 5, 14", "inserter 7", "drill 2": what a combinator switches on, in a sentence */
export const switchesText = (combinator: Pick<LayoutCombinator, 'kind' | 'ids'>): string =>
    `${combinator.kind}${combinator.ids.length > 1 ? 's' : ''} ${combinator.ids.join(', ')}`;
