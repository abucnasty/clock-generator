import { ItemSet, type ItemRef } from 'clock-generator/light';
import { sortedJson } from './sortedJson';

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
