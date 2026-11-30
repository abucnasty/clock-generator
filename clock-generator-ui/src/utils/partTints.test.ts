import { describe, expect, it } from 'vitest';
import { madeBuild } from '../test/madeBuild';
import { partTintsOf } from './partTints';
import { pictureKeyOf } from './selectionIds';

describe('the tint of each part on the picture', () => {
    const whole = madeBuild();
    const cut = madeBuild({ selection: [100, 105, 110] });

    it('tints every machine, chest, drill and inserter of a unit with the number of its part, by the whole\'s picture keys', () => {
        const tints = partTintsOf(whole);
        expect(tints.count).toBe(2);
        for (const unit of whole.units) {
            const part = whole.parts.findIndex(candidate => candidate.key === unit.part) + 1;
            expect(part).toBeGreaterThan(0);
            for (const number of [...unit.machines, ...unit.chests, ...unit.drills, ...unit.inserters]) {
                const key = pictureKeyOf(whole, number);
                expect(key, `entity ${number}`).not.toBeNull();
                expect(tints.of.get(key!), key!).toBe(part);
            }
        }
        // the lowest machines of the two parts, as the engine numbers them
        expect(tints.of.get(pictureKeyOf(whole, 63)!)).toBe(1);
        expect(tints.of.get(pictureKeyOf(whole, 100)!)).toBe(2);
        // no belt or pole is tinted: they stand between the parts
        expect([...tints.of.keys()].filter(key => key.startsWith('belt:'))).toEqual([]);
    });

    it('is the same on the whole paste\'s picture at every selection, and marks the parts the selection holds a unit of', () => {
        expect(partTintsOf(whole).picked.size).toBe(0);
        const tints = partTintsOf(cut);
        expect(tints.of).toEqual(partTintsOf(whole).of);
        expect([...tints.picked]).toEqual([2]);
        const across = partTintsOf(madeBuild({ selection: [73, 78, 100] }));
        expect([...across.picked]).toEqual([1, 2]);
    });

    it('gives nothing where the paste has no two parts', () => {
        const one = { ...whole, parts: [], units: [] };
        expect(partTintsOf(one).count).toBe(0);
        expect(partTintsOf(one).of.size).toBe(0);
    });
});
