import { describe, expect, it } from 'vitest';
import median from '../../scripts/ci/median';

describe('the duration updaters’ median', () => {
    it.each([
        [[7], 7],
        [[10, 2, 8], 8],
        [[10, 2], 6],
        [[3, -8, 3, -2], 0.5],
        [[2, 10, 100], 10],
        [[2.24, 4.26], 3.25],
    ])('takes the numeric middle of %j', (values, expected) => {
        expect(median(values)).toBe(expected);
    });

    it('sorts a copy without changing the input', () => {
        const values = Object.freeze([10, 2, 8]);
        expect(median(values)).toBe(8);
        expect(values).toEqual([10, 2, 8]);
    });

    it('keeps the empty and NaN sorting behavior', () => {
        expect(median([])).toBeNaN();
        expect(median([NaN])).toBeNaN();
        expect(median([1, NaN, 3])).toBeNaN();
        expect(median([NaN, 1, 3])).toBe(1);
    });

    it('keeps infinities and adds the centers before division', () => {
        expect(median([Infinity])).toBe(Infinity);
        expect(median([-Infinity])).toBe(-Infinity);
        expect(median([-Infinity, 1, Infinity])).toBe(1);
        expect(median([-Infinity, Infinity])).toBeNaN();
        expect(median([Number.MAX_VALUE, Number.MAX_VALUE])).toBe(Infinity);
    });

    it('preserves the zero sign produced by selection or averaging', () => {
        expect(Object.is(median([-0]), -0)).toBe(true);
        expect(Object.is(median([-0, -0]), -0)).toBe(true);
        expect(Object.is(median([-0, 0]), 0)).toBe(true);
        expect(Object.is(median([0, -0]), 0)).toBe(true);
        expect(Object.is(median([-1, 0, 1]), 0)).toBe(true);
    });
});
