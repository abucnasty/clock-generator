import { entityListLabel } from './entityLabel';
import { entityLabel, type LabelKind, isItemRef, ItemSet, type ItemRef } from 'clock-generator/light';
/**
 * The steps that put a generated clock into the game, as the page shows them. Every word is a named constant here, so
 * that a change of wording is one edit; each claim is from the code that builds the blueprint (2.5 spec, its checkpoint
 * on the install and wiring steps).
 */

import type { CombinatorLetter, CompactEntityStateTransitions } from 'clock-generator/browser';
import { richTextParts } from './richText';

interface InstallInput {
    /** The string is a book of two blueprints of the same clock */
    book: boolean;
    /** The config ids of the inserters wired to each combinator that switches inserters on */
    wiring: number[][];
    /** The config ids of the mining drills wired to each combinator that switches drills on */
    drills: number[][];
    /** The first line of each combinator's description, by `wiringRowKey`; a combinator with no line is missing */
    lines?: Record<string, string>;
    /** The letter, colour and tag shape of each combinator, by `wiringRowKey`; a combinator with none is missing */
    letters?: Record<string, CombinatorLetter>;
}

export type InstallStepId = 'import' | 'book' | 'place' | 'wire' | 'enable' | 'drills' | 'others' | 'none' | 'lock';

export interface InstallStep {
    id: InstallStepId;
    title: string;
    detail: string;
}

/** What a letter is for: the first line of a combinator's description in the game has the letter the page gives it, last */
const LETTER_SENTENCE = ' The first line of the combinator\'s description has its letter last, such as (E). The wiring reference and the Layout view show the same letter.';

/** Every player-facing string of the install steps */
export const INSTALL_COPY = {
    stale: 'Generate again for a new clock and its steps.',
    wiringCaption: 'Combinator → what to wire to its output',
    oneCombinator: 'one combinator for all of these',
    import: {
        title: 'Import it in Factorio 2.1.',
        detail: 'Press Copy blueprint. In Factorio 2.1, open the blueprint library and import the string: Import '
            + 'string, or Ctrl+V. Older versions cannot read these clocks: they use a feature that came with 2.1.',
    },
    book: {
        title: 'Pick one blueprint from the book.',
        detail: 'The book holds the same clock twice. Use the first blueprint, whose name ends in "(modulo clock)"; the '
            + 'book opens on it. The second does the same with more conditions.',
    },
    place: {
        title: 'Put the combinators next to your build.',
        detail: 'Put the blueprint on clear ground near your inserters. It has only combinators: no inserters and no '
            + 'machines. They are wired to each other already; do not rewire them. A wire reaches 9 tiles, so keep each '
            + 'combinator within reach of its inserters.',
    },
    wire: {
        title: 'Wire the output of each combinator to its inserters.',
        detail: 'A combinator whose description starts with a count of inserters, such as "2 inserters", switches them on; '
            + 'the wiring reference gives each inserter’s source, item and sink, such as "[car] → [iron plate] → [electric furnace]". '
            + 'The count can follow "Fuel:" or "By-product:".'
            + LETTER_SENTENCE + ' '
            + 'With a green wire, connect its output to each inserter in the wiring reference; the numbers are the ones on '
            + 'Configure. Open a group’s inserter details for the full list. The Clock, the '
            + 'Clock lock and every combinator described "Part of the clock" are the clock itself: leave them.',
        drills: ' A combinator whose first line starts with a count of drills, such as "1 drill", switches those mining drills on: wire it the same way.',
    },
    enable: {
        title: 'Set each wired inserter to switch on with that wire.',
        detail: 'Open the inserter, find Circuit network connection, choose Enable if, and set the condition to '
            + 'Anything > 0. The combinator puts out one of the inserter\'s item only while the clock is in an enable '
            + 'window, so the inserter works only then.',
        drills: ' A mining drill is wired and set the same way, with Read resources off: a drill that reads its resources '
            + 'puts its ore on the wire, and Anything > 0 then keeps it on.',
    },
    drills: {
        title: 'Wire each combinator\'s output to its mining drills, and set them to switch on with it.',
        detail: 'A combinator whose description starts with a count of drills, such as "1 drill", switches that mining drill on.'
            + LETTER_SENTENCE + ' With '
            + 'a green wire, connect its output to each drill in the wiring reference; the numbers are the ones on Configure. '
            + 'Then open the drill, find Circuit network connection, choose Enable if, and set the condition to '
            + 'Anything > 0, with Read resources off: a drill that reads its resources puts its ore on the wire, and '
            + 'Anything > 0 then keeps it on. The Clock, the Clock lock and every combinator described "Part of the clock" '
            + 'are the clock itself: leave them.',
    },
    others: {
        title: 'Leave the other inserters alone.',
        // the engine gives no wake windows, so no combinator, to an inserter set to Always on
        detail: 'An inserter that is not in the list gets no combinator. One set to Always on, or with nothing to wait '
            + 'for, runs all the time: do not wire it. If this clock replaces an older one, an inserter the old clock '
            + 'switched and this list does not name stays off for good: remove its wire, or untick Enable if.',
    },
    none: {
        title: 'Nothing to put down or wire.',
        detail: 'No inserter or drill is on the clock, so this build needs no clock.',
    },
    lock: {
        title: 'Know the lock.',
        detail: 'The small constant combinator under the clock is the lock. It is off: leave it off. Switch it on to '
            + 'stop the clock; no inserter is switched on while it is on. Switch it off and the clock starts again from '
            + 'its beginning, and the first window cycle after may be a tick off.',
    },
} as const;

/**
 * The clock names no inserter and no drill to wire (each runs all the time, as far as the engine is concerned), so
 * there is no clock to place
 */
export function needsNoClock(input: Pick<InstallInput, 'wiring' | 'drills'>): boolean {
    return input.wiring.length === 0 && input.drills.length === 0;
}

const step = (id: 'import' | 'book' | 'place' | 'drills' | 'others' | 'none' | 'lock'): InstallStep => ({ id, ...INSTALL_COPY[id] });

/**
 * The steps for a clock, in order (the page numbers them by their place): import; pick from the book (only for a
 * book); place; then wire, switch on and leave the others alone (a drill is wired with the inserters, or in a step of
 * its own when no inserter is on the clock); and the lock. A build whose inserters and drills all run all the time
 * needs no clock: one step says so.
 */
export function installSteps(input: InstallInput): InstallStep[] {
    if (needsNoClock(input)) {
        return [step('none')];
    }
    const inserters = input.wiring.length > 0;
    const drills = input.drills.length > 0;
    const wiring = inserters
        ? [
            { id: 'wire', title: INSTALL_COPY.wire.title, detail: INSTALL_COPY.wire.detail + (drills ? INSTALL_COPY.wire.drills : '') },
            { id: 'enable', title: INSTALL_COPY.enable.title, detail: INSTALL_COPY.enable.detail + (drills ? INSTALL_COPY.enable.drills : '') },
        ] satisfies InstallStep[]
        : [step('drills')];
    return [
        step('import'),
        ...(input.book ? [step('book')] : []),
        step('place'),
        ...wiring,
        step('others'),
        step('lock'),
    ];
}

/** One end of a route: "Belt 1", "Machine 2", and the id of the recipe when the end is a machine (the page shows it as an icon) */
export interface WiringEnd {
    label: string;
    recipe?: string;
}

/**
 * What an inserter or drill moves and between which ends: the item ids (the page shows them as icons), the two ends
 * (a drill has no `from`: it is its own source) and the same in words, "Belt 1 to Machine 1", for a run that does not
 * name the ends
 */
export interface WiringMoves {
    items: ItemRef[];
    route: string;
    from?: WiringEnd;
    to?: WiringEnd;
}

const LABEL_KINDS: Record<string, LabelKind> = {
    machine: 'machine',
    furnace: 'machine',
    inserter: 'inserter',
    belt: 'belt',
    drill: 'drill',
};

/** "Belt 1" from "belt:1", the name every view gives an entity; the engine's label when the id is not one of those */
function endLabel(end: { entity_id: string; label: string } | undefined): string | null {
    if (!end) {
        return null;
    }
    const match = /^([a-z]+):(\d+)$/.exec(end.entity_id);
    const kind = match ? LABEL_KINDS[match[1]] : undefined;
    return match && kind ? entityLabel(kind, Number(match[2])) : end.label;
}

/** The end as the wiring reference names it: its name from its id, and for a sink the recipe the engine's label carries, "Machine 2 (iron-gear-wheel)" */
function rowEnd(end: { entity_id: string; label: string } | undefined, with_recipe: boolean): WiringEnd | undefined {
    const label = endLabel(end);
    if (label === null) {
        return undefined;
    }
    const recipe = with_recipe ? /^Machine \d+ \((.+)\)$/.exec(end?.label ?? '')?.[1] : undefined;
    return { label, ...(recipe !== undefined ? { recipe } : {}) };
}

function rowRouteText(source: string | null, sink: string | null): string {
    // each end's word and number stay together when the row wraps
    const [from, to] = [source, sink].map(end => end?.replace(' ', '\u00a0') ?? null);
    return from && to ? `${from} to ${to}` : to ? `into ${to}` : from ? `from ${from}` : '';
}

/** Wiring needs only the recorded endpoints and items. A switch absent from the history has no route to show. */
export function wiringMoves(entities: readonly Pick<CompactEntityStateTransitions, 'entity_id' | 'entity_type' | 'source' | 'sink' | 'items'>[]) {
    const moves = new Map<string, WiringMoves>();
    for (const entity of entities) {
        if (entity.entity_type !== 'inserter' && entity.entity_type !== 'drill') continue;
        const from = entity.entity_type === 'inserter' ? rowEnd(entity.source, false) : undefined;
        const to = rowEnd(entity.sink, true);
        moves.set(entity.entity_id, {
            items: [...entity.items],
            route: rowRouteText(from?.label ?? null, to?.label ?? null),
            ...(from && { from }),
            ...(to && { to }),
        });
    }
    return (id: string): WiringMoves => moves.get(id) ?? { items: [], route: '' };
}

/** One inserter or drill to wire to a combinator's output */
interface WiringEntry extends WiringMoves {
    /** "Inserter 1", "Drill 2" */
    label: string;
}

/** One combinator's row of the wiring list */
export interface WiringRow {
    /** As its description starts: "Inserters 1, 5", "Drill 2" */
    combinator: string;
    kind: 'inserter' | 'drill';
    /** The config ids of its inserters or drills, ascending */
    ids: number[];
    /** Its letter, colour and tag shape; absent when the clock has none for it */
    letter?: CombinatorLetter;
    /** The first line of the combinator's description as the game shows it, rich text and all; absent when the clock has none */
    line?: string;
    /** What to wire to it, one line each */
    entries: WiringEntry[];
}

/** Where the first line of the combinator that switches these inserters or drills on is kept: "inserter:1,5", "drill:2" */
export const wiringRowKey = (kind: 'inserter' | 'drill', ids: readonly number[]) => `${kind}:${[...ids].sort((a, b) => a - b).join(',')}`;

/** The first line of a description: what the game shows of a combinator on the map, and the line the clock's players match */
export const firstLineOf = (description: string) => description.split('\n', 1)[0];

export function wiringItemOf({ name, quality }: { name: string; quality?: string }): ItemRef | null {
    const item = { name, quality: quality ?? 'normal' };
    return isItemRef(item) ? item : null;
}

export function itemsInWiringLine(line: string | undefined): ItemRef[] {
    const items = new ItemSet();
    for (const part of richTextParts(line ?? '')) {
        if (part.kind !== 'icon' || part.icon !== 'item') continue;
        const item = wiringItemOf(part);
        if (item !== null) items.add(item);
    }
    return [...items];
}

/**
 * The wiring list: one row per combinator, inserters first and then drills, each ordered by its first number, with
 * what each inserter or drill moves and between which ends (`movesOf`, keyed "inserter:3"; empty when unknown), and the
 * first line of the combinator's description when the clock has it.
 */
export function wiringList(
    facts: Pick<InstallInput, 'wiring' | 'drills' | 'lines' | 'letters'>,
    movesOf: (id: string) => WiringMoves,
): WiringRow[] {
    const rows = (kind: WiringRow['kind'], groups: number[][]): WiringRow[] => groups
        .map(ids => [...ids].sort((a, b) => a - b))
        .filter(ids => ids.length > 0)
        .sort((a, b) => a[0] - b[0])
        .map(ids => {
            const key = wiringRowKey(kind, ids);
            const line = facts.lines?.[key], letter = facts.letters?.[key];
            return {
                combinator: entityListLabel(kind, ids, ids => ids.join(', ')),
                kind,
                ids,
                ...(line !== undefined ? { line } : {}),
                ...(letter !== undefined ? { letter } : {}),
                entries: ids.map(id => ({ label: entityLabel(kind, id), ...movesOf(`${kind}:${id}`) })),
            };
        });
    return [...rows('inserter', facts.wiring), ...rows('drill', facts.drills)];
}

