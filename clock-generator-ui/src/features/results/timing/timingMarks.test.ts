import { describe, expect, it } from 'vitest';
import { projectSpan } from './timingMarks';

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
