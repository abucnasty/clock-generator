import type { PastedBlueprint } from '../worker/types';
import type { UnitOutline } from './layoutRegions';

/**
 * Three identities name an entity of a selection, and this file joins them. (a) The entity number: the blueprint's own, which
 * never moves. (b) The cut row: `{ list, id }` in the outcome's own `entities`, what Import writes. (c) The whole row: the same
 * in `whole.entities`, what the picture draws. A cut row goes to its entity number, then to the whole row of that number; an
 * entity the cut took out has no cut row, and one the whole has no row for (a beacon) has none in either.
 */
interface Row { list: 'machines' | 'drills' | 'inserters' | 'belts' | 'chests'; id: number }

type Entities = { entities: readonly PastedBlueprint['entities'][number][] };
type Identified = Entities & Pick<PastedBlueprint, 'whole'>;

const sameRow = (a: Row | undefined, b: Row) => a !== undefined && a.list === b.list && a.id === b.id;

/** The entity number of a cut row (or, with the whole's own `entities`, of a whole row); null for a row that no entity has */
export const toEntityNumber = ({ entities }: Entities, row: Row): number | null => entities.find(entity => sameRow(entity.row, row))?.entity_number ?? null;

/** The row an entity has in a list of entities, or null */
const rowOf = ({ entities }: Entities, number: number): Row | null => entities.find(entity => entity.entity_number === number)?.row ?? null;

/** The whole paste's row for a cut row; the same row where the paste has no selection */
export function toWholeRow(pasted: Identified, row: Row): Row | null {
    const number = toEntityNumber(pasted, row);
    return number === null ? null : rowOf(pasted.whole ?? pasted, number);
}

/** The cut's row for a whole row; null for an entity the selection took out */
export function toCutRow(pasted: Identified, row: Row): Row | null {
    const number = toEntityNumber(pasted.whole ?? pasted, row);
    return number === null ? null : rowOf(pasted, number);
}

/** What the picture draws, as the question layout feed numbers it */
type Picture = Pick<PastedBlueprint, 'entities' | 'layout'>;


/**
 * The key a layout view gives an entity: "machine:3". A machine and a chest carry their whole row's id, a drill its place, and
 * an inserter its id in the layout lines (a held-back one has no row). Null for a belt, a pole or an entity the picture does not draw.
 */
export function pictureKeyOf(whole: Picture, number: number): string | null {
    const row = rowOf(whole, number);
    if (row?.list === 'machines') return `machine:${row.id}`;
    if (row?.list === 'chests') return `chest:${row.id}`;
    const inserter = whole.layout.inserter_lines.find(line => line.entity_number === number);
    if (inserter !== undefined) return `inserter:${inserter.id}`;
    const drill = whole.layout.drills.find(line => line.entity_number === number);
    return drill === undefined ? null : `drill:${drill.place}`;
}

/** An entity as the record of a message holds it: by its number in the blueprint (of a belt, a piece), or a belt by its line's first piece */
export type MessageEntity = { entity_number: number } | { line: number };

/** Where the picture draws an entity: the key of its item in the scene, or a belt's line, with the piece a message names */
export type PicturePlace = { key: string } | { line: number; piece?: number };

/**
 * Where the picture of the whole paste draws an entity; null where it does not. Beside what `pictureKeyOf` knows, it draws by
 * entity number the machines and drills without a row, the inserters at the `ground` and the pieces of belts.
 */
export function placeInPicture(whole: Picture, ground: readonly { entity_number: number }[], entity: MessageEntity): PicturePlace | null {
    const { layout } = whole;
    if ('line' in entity) return layout.route_pieces?.some(piece => piece.line === entity.line) ? { line: entity.line } : null;
    const number = entity.entity_number;
    const isEntity = (row: { entity_number: number }) => row.entity_number === number;
    if (layout.not_clocked.some(isEntity)) return { key: `not-clocked:${number}` };
    if (layout.left_out_drills.some(isEntity)) return { key: `left-out-drill:${number}` };
    if (ground.some(isEntity)) return { key: `ground:${number}` };
    const piece = layout.route_pieces?.find(isEntity);
    if (piece !== undefined) return { line: piece.line, piece: number };
    // a drill has a place also where neither the lists nor the held-back rows draw it
    const drill = layout.drills.find(isEntity);
    if (drill?.drill === null && !layout.held_back.drills.some(held => held.id === drill.place)) return null;
    const key = pictureKeyOf(whole, number);
    return key === null ? null : { key };
}

/**
 * Source of truth: the number the picture and the messages call a machine without a row by, by its entity number. It is the
 * blueprint's own where no machine of the lists has it as its id, else the next one after the lists' that is free.
 */
export function notClockedNumbers({ machines, layout }: Pick<PastedBlueprint, 'machines'> & { layout: Pick<PastedBlueprint['layout'], 'not_clocked'> }): Map<number, number> {
    const ids = new Set(machines.map(machine => machine.id));
    const taken = new Set([...ids, ...layout.not_clocked.map(row => row.entity_number)]);
    let next = 1 + machines.reduce((most, machine) => Math.max(most, machine.id), 0);
    return new Map(layout.not_clocked.map(({ entity_number }) => {
        if (!ids.has(entity_number)) return [entity_number, entity_number];
        while (taken.has(next)) next++;
        return [entity_number, next++];
    }));
}

/** The number the picture of the whole paste shows for an entity, a belt piece by its line's place; the blueprint's own where it shows none */
export function pictureNumberOf(pasted: PastedBlueprint, number: number): number {
    const whole = pasted.whole ?? pasted;
    const place = placeInPicture(whole, whole.ground_inserters ?? [], { entity_number: number });
    if (place === null) return number;
    if ('key' in place) return notClockedNumbers(whole).get(number) ?? Number(place.key.split(':')[1]);
    return whole.layout.lines.find(line => line.first === place.line)?.place ?? number;
}

/** The belt line under a hand of a pasted inserter: a belt row can hold several lines. Null where that hand reaches no line, or the inserter is none of the paste */
export function lineUnderHand({ layout }: { layout: Pick<PastedBlueprint['layout'], 'inserter_lines'> }, inserter: number, slot: 'source' | 'sink'): MessageEntity | null {
    const line = layout.inserter_lines.find(it => it.entity_number === inserter)?.[`${slot}_line`];
    return line === undefined || line === null ? null : { line };
}

/** The entity number of what the picture drew at `kind` and `id`, the way back from a click; null for none */
export function entityAtPicture(whole: Picture, kind: string, id: number): number | null {
    if (kind === 'machine' || kind === 'chest') return toEntityNumber(whole, { list: kind === 'machine' ? 'machines' : 'chests', id });
    if (kind === 'inserter') return whole.layout.inserter_lines.find(line => line.id === id)?.entity_number ?? null;
    if (kind === 'drill') return whole.layout.drills.find(line => line.place === id)?.entity_number ?? null;
    return null;
}

/** The first piece of the belt line the picture prints as Belt `place`; null for none. A printed number is a place, never a list row. */
export function lineAtPlace(whole: Pick<PastedBlueprint, 'layout'>, place: number): number | null {
    return whole.layout.lines.find(line => line.place === place)?.first ?? null;
}

const LIST_OF: Record<string, Row['list']> = { machine: 'machines', inserter: 'inserters', chest: 'chests' };

/**
 * A plan's unit outline, which names the entities of the cut's config, in the numbers the picture draws. A machine, inserter or
 * chest goes cut row, entity number, whole row (where there is no selection, the cut is the whole and they stay as they are); a drill goes to the place its question calls it by, and the belts it names to
 * the places of their lines. An entity the whole has no picture of for is left out.
 */
export function outlineToWhole(pasted: PastedBlueprint, outline: UnitOutline): UnitOutline {
    const of = new Map<string, number>();
    for (const [key, unit] of outline.of) {
        const [kind, text] = key.split(':'), id = Number(text);
        if (kind === 'drill') of.set(`drill:${pasted.layout.drills.find(drill => drill.drill === id)?.place ?? id}`, unit);
        else if (pasted.whole === null || LIST_OF[kind] === undefined) of.set(key, unit);
        else {
            const row = toWholeRow(pasted, { list: LIST_OF[kind], id });
            if (row !== null) of.set(`${kind}:${row.id}`, unit);
        }
    }
    return { ...outline, of, ...(outline.named_belts && { named_belts: new Set(pasted.layout.lines.filter(line => line.belt !== null && outline.named_belts!.has(line.belt)).map(line => line.place)) }) };
}
