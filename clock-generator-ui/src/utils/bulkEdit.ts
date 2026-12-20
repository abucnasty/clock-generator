import { ItemSet, type ItemRef } from 'clock-generator/light';
import { sortedJson } from './inserterDraft';
import { entityListLabel } from './entityLabel';

export function selectionLabel(ids: number[]): string {
    return entityListLabel('inserter', ids);
}

export function pruneSelection(selected: ReadonlySet<string>, uuids: string[]): ReadonlySet<string> {
    const present = new Set(uuids);
    if ([...selected].every(id => present.has(id))) return selected;
    return new Set([...selected].filter(id => present.has(id)));
}

/** Shift selects an inclusive range; a missing anchor selects just the target. */
export function rangeSelect(uuids: string[], anchor: string | null, target: string, selected: ReadonlySet<string>): Set<string> {
    const next = new Set(selected);
    const to = uuids.indexOf(target);
    if (to === -1) return next;
    const from = anchor === null ? -1 : uuids.indexOf(anchor);
    for (const uuid of uuids.slice(from === -1 ? to : Math.min(from, to), from === -1 ? to + 1 : Math.max(from, to) + 1)) next.add(uuid);
    return next;
}

/** Null means mixed (or no rows); undefined can be the common Automatic value. */
export function commonValue<R, T>(rows: readonly R[], pick: (row: R) => T): T | null {
    if (rows.length === 0) return null;
    const value = pick(rows[0]);
    const key = sortedJson(value);
    return rows.every((row, index) => index === 0 || sortedJson(pick(row)) === key) ? value : null;
}

export function itemsUnion(lists: ItemRef[][]): ItemRef[] {
    return [...new ItemSet(lists.flat())];
}
