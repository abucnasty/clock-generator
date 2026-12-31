import { describe, expect, it } from 'vitest';
import { marksOf } from './timingMarks';

describe('marksOf', () => {
    it('merges touching and same-pixel neighbours of the same paint into bounded marks', () => {
        const bars = Array.from({ length: 5000 }, (_, i) => ({ start: i * 4, end: i * 4 + 1, color: 'a' }));
        const marks_1x = marksOf({ bars, domain: { start: 0, end: 20000 }, width: 300, device_pixel_ratio: 1, min_width: 1.5, paintOf: bar => bar.color });
        const marks_2x = marksOf({ bars, domain: { start: 0, end: 20000 }, width: 300, device_pixel_ratio: 2, min_width: 1.5, paintOf: bar => bar.color });
        expect(marks_1x).toEqual([{ x: 0, width: 301.44, paint: 'a' }]);
        expect(marks_2x.length).toBeLessThanOrEqual(600);
    });

    it('keeps the minimum visible width and clips to domain using a fractional span', () => {
        const marks = marksOf({
            bars: [{ start: 350, end: 361, color: 'a' }, { start: 0, end: 0.1, color: 'b' }],
            domain: { start: 0, end: 357 },
            span: 356.524,
            width: 300,
            device_pixel_ratio: 1,
            min_width: 1.5,
            paintOf: bar => bar.color,
        });
        expect(marks).toHaveLength(2);
        const by_paint = new Map(marks.map(mark => [mark.paint, mark]));
        const tick = (at: number) => Math.round(at / 300 * 356.524 * 100) / 100;
        expect([tick(by_paint.get('a')!.x), tick(by_paint.get('a')!.x + by_paint.get('a')!.width)]).toEqual([350, 357]);
        expect(by_paint.get('b')!.width).toBe(1.5);
    });

    it('handles unsorted bars and keeps distinct paints separate', () => {
        const marks = marksOf({
            bars: [
                { start: 60, end: 70, color: 'a' },
                { start: 0, end: 10, color: 'a' },
                { start: 2, end: 8, color: 'b' },
                { start: 10, end: 20, color: 'a' },
            ],
            domain: { start: 0, end: 100 },
            width: 100,
            device_pixel_ratio: 2,
            paintOf: bar => bar.color,
        });
        expect(marks).toEqual([
            { x: 0, width: 20, paint: 'a' },
            { x: 60, width: 10, paint: 'a' },
            { x: 2, width: 6, paint: 'b' },
        ]);
    });
});
