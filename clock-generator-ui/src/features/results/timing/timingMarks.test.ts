import { describe, expect, it } from 'vitest';
import { enableProfilePath, findBarAt, findBarAtSorted, projectSpan, snapLaneBar } from './timingMarks';

describe('projectSpan', () => {
    it('clips to domain using a fractional span and preserves the minimum visible width', () => {
        const clipped = projectSpan({ start: 350, end: 361 }, { start: 0, end: 357 }, 356.524, 300, 1.5);
        expect(clipped).not.toBeNull();
        const tick = (at: number) => Math.round(at / 300 * 356.524 * 100) / 100;
        expect([tick(clipped!.x), tick(clipped!.x + clipped!.width)]).toEqual([350, 357]);

        const thin = projectSpan({ start: 0, end: 0.1 }, { start: 0, end: 357 }, 356.524, 300, 1.5);
        expect(thin).toEqual({ x: 0, width: 1.5 });
    });

    it('returns null when the bar falls outside domain or dimensions are non-positive', () => {
        expect(projectSpan({ start: 10, end: 20 }, { start: 0, end: 10 }, 10, 300, 1.5)).toBeNull();
        expect(projectSpan({ start: 0, end: 10 }, { start: 0, end: 10 }, 0, 300, 1.5)).toBeNull();
        expect(projectSpan({ start: 0, end: 10 }, { start: 0, end: 10 }, 10, 0, 1.5)).toBeNull();
    });
});

describe('snapLaneBar', () => {
    it('snaps bar edges in CSS pixels with fractional page origin before scaling by DPR', () => {
        // origin_x = 539.75 -> round(539.75) = 540.
        // Bar x = 0.6 -> origin+x = 540.35 -> round = 540 (left_css = 0).
        // Bar x+w = 2.6 -> origin+x+w = 542.35 -> round = 542 (right_css = 2).
        const rect_1x = snapLaneBar({ start: 6, end: 26 }, { start: 0, end: 100 }, 100, 10, 24, 3, 539.75, 100.25, 1, 2);
        expect(rect_1x).toEqual({ left: 0, top: 3, width: 2, height: 18 });

        // At 2x, edges still snap to whole CSS pixels first, then scale by 2.
        const rect_2x = snapLaneBar({ start: 6, end: 26 }, { start: 0, end: 100 }, 100, 10, 24, 3, 539.75, 100.25, 2, 2);
        expect(rect_2x).toEqual({ left: 0, top: 6, width: 4, height: 36 });

        // Shifting origin_x by 0.25px changes which side of .5 the bar edge lands on.
        const shifted = snapLaneBar({ start: 6, end: 26 }, { start: 0, end: 100 }, 100, 10, 24, 3, 539.95, 100.25, 1, 2);
        expect(shifted).toEqual({ left: 1, top: 3, width: 2, height: 18 });
    });

    it('preserves a 1 CSS pixel gap between adjacent bars that round to separate edges', () => {
        // In 100px over 100 ticks: bar A [0, 40) -> [0, 40), bar B [40.6, 80) -> [41, 80) => 1px gap at x=40.
        const a = snapLaneBar({ start: 0, end: 40 }, { start: 0, end: 100 }, 100, 100, 24, 3, 0, 0, 2, 2);
        const b = snapLaneBar({ start: 40.6, end: 80 }, { start: 0, end: 100 }, 100, 100, 24, 3, 0, 0, 2, 2);
        expect(a!.left + a!.width).toBe(80);
        expect(b!.left).toBe(82);
        expect(b!.left - (a!.left + a!.width)).toBe(2);
    });

    it('enforces the 2 CSS pixel minimum width on thin bars', () => {
        const thin = snapLaneBar({ start: 10, end: 10.1 }, { start: 0, end: 1000 }, 1000, 100, 24, 3, 0, 0, 2, 2);
        expect(thin).toEqual({ left: 2, top: 6, width: 4, height: 36 });
    });

    it('returns null when bar is outside domain or dimensions are non-positive', () => {
        expect(snapLaneBar({ start: 10, end: 20 }, { start: 0, end: 10 }, 10, 100, 24, 3, 0, 0, 1)).toBeNull();
        expect(snapLaneBar({ start: 0, end: 10 }, { start: 0, end: 10 }, 10, 100, 4, 3, 0, 0, 1)).toBeNull();
    });
});

describe('findBarAt', () => {
    it('matches start, middle, end, gaps, and picks the last drawn bar when overlapping', () => {
        const bars = [
            { start: 0, end: 10, label: 'first' },
            { start: 8, end: 20, label: 'second' },
            { start: 50, end: 51, label: 'thin' },
        ];
        const domain = { start: 0, end: 100 };
        expect(findBarAt(bars, domain, 100, 100, 0, 2)?.label).toBe('first');
        expect(findBarAt(bars, domain, 100, 100, 5, 2)?.label).toBe('first');
        // Overlap [8, 10): topmost (last drawn) bar wins.
        expect(findBarAt(bars, domain, 100, 100, 9, 2)?.label).toBe('second');
        expect(findBarAt(bars, domain, 100, 100, 19.9, 2)?.label).toBe('second');
        // Gap [20, 50)
        expect(findBarAt(bars, domain, 100, 100, 35, 2)).toBeNull();
        // Thin bar at x=50 with min_width=2 covers [50, 52)
        expect(findBarAt(bars, domain, 100, 100, 51.5, 2)?.label).toBe('thin');
        expect(findBarAt(bars, domain, 100, 100, 52, 2)).toBeNull();
    });

    it('matches right-edge minimum-width overhangs and agrees with findBarAtSorted', () => {
        const bars = [
            { start: 0, end: 20, label: 'a' },
            { start: 10, end: 15, label: 'b' },
            { start: 999, end: 1000, label: 'edge' },
        ];
        const prefix_max = [20, 20, 1000];
        const domain = { start: 0, end: 1000 };
        for (const px of [0, 12, 18, 50, 99.9, 100.5, 101.8, 102]) {
            expect(findBarAtSorted(bars, prefix_max, domain, 1000, 100, px, 2)?.label ?? null)
                .toBe(findBarAt(bars, domain, 1000, 100, px, 2)?.label ?? null);
        }
        expect(findBarAtSorted(bars, prefix_max, domain, 1000, 100, 101.5, 2)?.label).toBe('edge');
    });
});

describe('enableProfilePath', () => {
    it('emits one closed subpath per non-empty step', () => {
        const d = enableProfilePath([
            { tick: 0, on: ['inserter:1'] },
            { tick: 10, on: [] },
            { tick: 20, on: ['inserter:1', 'drill:1'] },
        ], 0, 30, 2);
        expect(d).toBe('M0 1h10v1h-10ZM20 0h10v2h-10Z');
    });
});
