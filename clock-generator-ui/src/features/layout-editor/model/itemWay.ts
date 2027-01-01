import type { InserterFormData } from '@/utils/configForm/formData';
import { firstOfEach, isRow, type EditorEntity, type RowRef } from './entities';

/** One station on the way of the items: the entities that are side by side there */
export type WayStop = readonly EditorEntity[];

const refKey = ({ type, id }: RowRef) => `${type}:${id}`;

/**
 * The way of the items through one entity: what brings them to it, the entity, and what takes them on. An inserter has its
 * two ends beside it, and beyond them the inserters that fill the one and empty the other. Only `subject` where nothing
 * reaches it.
 */
export function itemWayOf(entities: readonly EditorEntity[], subject: EditorEntity): WayStop[] {
    const rows = firstOfEach(entities);
    const inserters = rows.flatMap(entity => entity.kind === 'inserter' && entity.row !== null ? [{ entity, row: entity.row }] : []);
    const stopOf = (refs: readonly RowRef[]): WayStop => {
        const wanted = new Set(refs.map(refKey));
        return rows.filter(entity => entity.id !== null && wanted.has(refKey({ type: entity.kind, id: entity.id })));
    };
    const into = (ref: RowRef) => inserters.filter(({ row }) => refKey(row.sink) === refKey(ref));
    const outOf = (ref: RowRef) => inserters.filter(({ row }) => refKey(row.source) === refKey(ref));
    const arms = (found: { entity: EditorEntity }[]): WayStop => found.map(({ entity }) => entity);
    const endsOf = (found: { row: InserterFormData }[], end: 'source' | 'sink') => stopOf(found.map(({ row }) => row[end]));

    let stops: WayStop[];
    if (subject.kind === 'inserter') {
        stops = subject.row === null ? [[subject]]
            : [arms(into(subject.row.source)), stopOf([subject.row.source]), [subject], stopOf([subject.row.sink]), arms(outOf(subject.row.sink))];
    } else if (subject.id === null) {
        stops = [[subject]];
    } else {
        const ref = { type: subject.kind, id: subject.id };
        const before = into(ref), after = outOf(ref);
        stops = [endsOf(before, 'source'), arms(before), rows.filter(entity => isRow(entity, ref)), arms(after), endsOf(after, 'sink')];
    }
    return stops.filter(stop => stop.length > 0);
}
