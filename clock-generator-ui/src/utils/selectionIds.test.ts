import { describe, expect, it } from 'vitest';
import { madeBuild } from '../test/madeBuild';
import { toCutRow, toEntityNumber, toWholeRow } from './selectionIds';

const PART_100 = [100, 105, 110];

describe('the identities of an entity in a selection', () => {
    const cut = madeBuild({ selection: PART_100 });
    const whole = madeBuild();
    const rowOf = (build: { entities: readonly { entity_number: number; row?: unknown }[] }, number: number) => build.entities.find(entity => entity.entity_number === number)?.row as { list: 'machines'; id: number };

    it('maps the cut row of entity 100 to its whole row and back, by the entity number', () => {
        const cutRow = rowOf(cut, 100), wholeRow = rowOf(cut.whole!, 100);
        expect(cutRow).toBeDefined();
        // the cut renumbers its machines: the two ids differ, so a label by the wrong one would show
        expect(cutRow.id).not.toBe(wholeRow.id);
        expect(toEntityNumber(cut, cutRow)).toBe(100);
        expect(toWholeRow(cut, cutRow)).toEqual(wholeRow);
        expect(toCutRow(cut, wholeRow)).toEqual(cutRow);
    });

    it('gives a removed entity no cut row, and the whole row of an entity the cut kept the same list', () => {
        const removed = rowOf(cut.whole!, 63);
        expect(removed).toBeDefined();
        expect(rowOf(cut, 63)).toBeUndefined();
        expect(toCutRow(cut, removed)).toBeNull();
        expect(toEntityNumber(cut.whole!, removed)).toBe(63);
    });

    it('agrees between the whole and the cut on every entity number the cut keeps', () => {
        const kept = cut.entities.filter(entity => entity.row !== undefined);
        expect(kept.length).toBeGreaterThan(0);
        for (const entity of kept) {
            const counterpart = cut.whole!.entities.find(other => other.entity_number === entity.entity_number);
            expect(counterpart?.name).toBe(entity.name);
            expect(counterpart?.row?.list).toBe(entity.row!.list);
            expect(toWholeRow(cut, entity.row!)).toEqual(counterpart!.row);
        }
    });

    it('is the identity where the paste has no selection', () => {
        const row = rowOf(whole, 100);
        expect(whole.whole).toBeNull();
        expect(toWholeRow(whole, row)).toEqual(row);
        expect(toCutRow(whole, row)).toEqual(row);
        expect(toEntityNumber(whole, row)).toBe(100);
    });
});
