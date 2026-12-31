import { describe, expect, it } from 'vitest';
import { createLaneHitIndex, enableProfilePath, findBarAt, projectSpan, projectTick, snapLaneBar, type TickSpan } from './timingMarks';

function referenceFindBarAt<T extends TickSpan>(
    bars: readonly T[],
    domain: TickSpan,
    span: number,
    width_css: number,
    pointer_x: number,
    min_width_css = 2,
): T | null {
    if (bars.length === 0 || width_css <= 0 || span <= 0 || pointer_x < 0 || pointer_x > width_css + min_width_css) return null;
    for (let i = bars.length - 1; i >= 0; i--) {
        const projected = projectSpan(bars[i], domain, span, width_css, min_width_css);
        if (!projected) continue;
        if (pointer_x >= projected.x && pointer_x < projected.x + projected.width) return bars[i];
    }
    return null;
}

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
        const rect_1x = snapLaneBar({ start: 6, end: 26 }, { start: 0, end: 100 }, 100, 10, 24, 3, 539.75, 100.25, 1, 2);
        expect(rect_1x).toEqual({ left: 0, top: 3, width: 2, height: 18 });

        const rect_2x = snapLaneBar({ start: 6, end: 26 }, { start: 0, end: 100 }, 100, 10, 24, 3, 539.75, 100.25, 2, 2);
        expect(rect_2x).toEqual({ left: 0, top: 6, width: 4, height: 36 });

        const shifted = snapLaneBar({ start: 6, end: 26 }, { start: 0, end: 100 }, 100, 10, 24, 3, 539.95, 100.25, 1, 2);
        expect(shifted).toEqual({ left: 1, top: 3, width: 2, height: 18 });
    });

    it('preserves a 1 CSS pixel gap between adjacent bars that round to separate edges', () => {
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

describe('createLaneHitIndex + findBarAt', () => {
    it('matches exact bar starts even where pixel-to-tick math drifts below the tick', () => {
        const domain = { start: 0, end: 100 };
        const bars = [
            { start: 0, end: 29, label: 'before' },
            { start: 29, end: 40, label: 'exact-29' },
        ];
        const index = createLaneHitIndex(bars, domain, 100, 600, 2);
        expect(projectTick(29, 0, 100, 600)).toBe(174);
        // Confirm the old float bug still exists so this test genuinely guards against it.
        expect(174 / 600 * 100).toBeLessThan(29);
        expect(findBarAt(index, 174 - 1e-12, 600, 2)?.label).toBe('before');
        expect(findBarAt(index, 174, 600, 2)?.label).toBe('exact-29');
        expect(findBarAt(index, 174 + 1e-12, 600, 2)?.label).toBe('exact-29');
        expect(findBarAt(index, 240 - 1e-12, 600, 2)?.label).toBe('exact-29');
        expect(findBarAt(index, 240, 600, 2)).toBeNull();
    });

    it('matches start, middle, end, gaps, overlaps, and right-edge overhangs', () => {
        const bars = [
            { start: 0, end: 10, label: 'first' },
            { start: 8, end: 20, label: 'second' },
            { start: 50, end: 51, label: 'thin' },
            { start: 99, end: 100, label: 'edge' },
        ];
        const domain = { start: 0, end: 100 };
        const index = createLaneHitIndex(bars, domain, 100, 100, 2);
        expect(findBarAt(index, 0, 100, 2)?.label).toBe('first');
        expect(findBarAt(index, 5, 100, 2)?.label).toBe('first');
        expect(findBarAt(index, 9, 100, 2)?.label).toBe('second');
        expect(findBarAt(index, 19.9, 100, 2)?.label).toBe('second');
        expect(findBarAt(index, 35, 100, 2)).toBeNull();
        expect(findBarAt(index, 51.5, 100, 2)?.label).toBe('thin');
        expect(findBarAt(index, 52, 100, 2)).toBeNull();
        expect(findBarAt(index, 100.5, 100, 2)?.label).toBe('edge');
        expect(findBarAt(index, 101, 100, 2)).toBeNull();

        const outline_index = createLaneHitIndex([{ start: 999, end: 1000, label: 'edge' }], { start: 0, end: 1000 }, 1000, 100, 4);
        expect(outline_index.max_overhang).toBeCloseTo(3.9, 6);
        expect(findBarAt(outline_index, 101, 100, 4)?.label).toBe('edge');
        expect(findBarAt(outline_index, 103.9, 100, 4)).toBeNull();
    });

    it('matches brute-force reference lookup on random dense sorted and unsorted lanes at every boundary', () => {
        let seed = 0x12345678;
        const rand = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 0x100000000;
        };
        const eps = 1e-11;
        for (let trial = 0; trial < 40; trial++) {
            const span = trial % 2 === 0 ? 100 : 356.524;
            const domain = { start: 0, end: span };
            const width = [100, 300, 600, 743.5][trial % 4];
            const min_w = trial % 3 === 0 ? 4 : 2;
            const count = 40;
            const bars = Array.from({ length: count }, (_, id) => {
                const start = Math.floor(rand() * (span + 5)) - 2;
                const dur = rand() < 0.35 ? 0.5 : rand() * 12;
                return { start, end: start + dur, id };
            });
            if (trial < 30) bars.sort((a, b) => a.start - b.start);
            const index = createLaneHitIndex(bars, domain, span, width, min_w);
            expect(index.sorted).toBe(trial < 30 || index.sorted);

            const probes: number[] = [0, width, width + min_w, width + min_w + eps];
            for (const bar of bars) {
                const p = projectSpan(bar, domain, span, width, min_w);
                if (!p) continue;
                probes.push(p.x - eps, p.x, p.x + eps, p.x + p.width / 2, p.x + p.width - eps, p.x + p.width, p.x + p.width + eps);
            }
            for (const px of probes) {
                expect(findBarAt(index, px, width, min_w)?.id ?? null)
                    .toBe(referenceFindBarAt(bars, domain, span, width, px, min_w)?.id ?? null);
            }
        }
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
