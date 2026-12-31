import { describe, expect, it } from 'vitest';
import { createLaneHitIndex, enableProfilePath, findBarAt, projectSpan, projectTick, snapLaneBar, type TickSpan } from './timingMarks';

/** Exact BigInt rational oracle using no product projection code. */
function exactFindBarAt<T extends TickSpan>(
    bars: readonly T[],
    domain_start: number,
    span: number,
    width_64: number,
    pointer_64: number,
    min_width_css = 2,
): T | null {
    if (bars.length === 0 || width_64 <= 0 || span <= 0) return null;
    if (pointer_64 < 0 || pointer_64 > width_64 + min_width_css * 64) return null;
    const big_start = BigInt(domain_start);
    const big_span = BigInt(span);
    const big_w = BigInt(width_64);
    const big_p = BigInt(pointer_64) * big_span;
    const big_min = BigInt(min_width_css * 64) * big_span;
    const big_end = big_start + big_span;
    for (let i = bars.length - 1; i >= 0; i--) {
        const s = BigInt(bars[i].start) > big_start ? BigInt(bars[i].start) : big_start;
        const e = BigInt(bars[i].end) < big_end ? BigInt(bars[i].end) : big_end;
        if (e <= s) continue;
        const left_num = (s - big_start) * big_w;
        const raw_right_num = (e - big_start) * big_w;
        const min_right_num = left_num + big_min;
        const right_num = raw_right_num > min_right_num ? raw_right_num : min_right_num;
        if (big_p >= left_num && big_p < right_num) return bars[i];
    }
    return null;
}

describe('projectSpan', () => {
    it('clips to domain using a fractional span and preserves the minimum visible width', () => {
        const clipped = projectSpan({ start: 350, end: 361 }, { start: 0, end: 357 }, 356.524, 300, 1.5);
        expect(clipped).not.toBeNull();
        const tick = (at: number) => Math.round(at / 300 * 356.524 * 100) / 100;
        expect([tick(clipped!.x), tick(clipped!.right)]).toEqual([350, 357]);

        const thin = projectSpan({ start: 0, end: 0.1 }, { start: 0, end: 357 }, 356.524, 300, 1.5);
        expect(thin).toEqual({ x: 0, width: 1.5, right: 1.5 });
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
    it('matches reported exact boundaries [7, 40) at 42 px and [29, 40) at 174 px', () => {
        const domain = { start: 0, end: 100 };
        const bars = [
            { start: 0, end: 7, label: 'before-7' },
            { start: 7, end: 29, label: 'exact-7' },
            { start: 29, end: 40, label: 'exact-29' },
        ];
        const index = createLaneHitIndex(bars, domain, 100, 600, 2);
        // Confirm the old divide-before-multiply bug would have drifted at both boundaries.
        expect(7 / 100 * 600).toBeGreaterThan(42);
        expect(174 / 600 * 100).toBeLessThan(29);
        // Exact multiply-before-divide values.
        expect(projectTick(7, 0, 100, 600)).toBe(42);
        expect(projectTick(29, 0, 100, 600)).toBe(174);

        expect(findBarAt(index, 42 - 1 / 64, 600, 2)?.label).toBe('before-7');
        expect(findBarAt(index, 42, 600, 2)?.label).toBe('exact-7');
        expect(findBarAt(index, 42 + 1 / 64, 600, 2)?.label).toBe('exact-7');

        expect(findBarAt(index, 174 - 1 / 64, 600, 2)?.label).toBe('exact-7');
        expect(findBarAt(index, 174, 600, 2)?.label).toBe('exact-29');
        expect(findBarAt(index, 174 + 1 / 64, 600, 2)?.label).toBe('exact-29');

        expect(findBarAt(index, 240 - 1 / 64, 600, 2)?.label).toBe('exact-29');
        expect(findBarAt(index, 240, 600, 2)).toBeNull();
    });

    it('matches independent exact integer pixels for every tick 0..100 and 0..1000 at 600 px', () => {
        for (const span of [100, 1000]) {
            const bars = Array.from({ length: span }, (_, t) => ({ start: t, end: t + 1, t }));
            const domain = { start: 0, end: span };
            const width_64 = 600 * 64;
            const index = createLaneHitIndex(bars, domain, span, 600, 0);
            for (let t = 0; t < span; t++) {
                const edge_64 = Math.floor((t * width_64) / span);
                for (const p_64 of [edge_64 - 1, edge_64, edge_64 + 1]) {
                    const expected = exactFindBarAt(bars, 0, span, width_64, p_64, 0)?.t ?? null;
                    const actual = findBarAt(index, p_64 / 64, 600, 0)?.t ?? null;
                    expect(actual).toBe(expected);
                }
            }
            const end_64 = 600 * 64;
            expect(findBarAt(index, (end_64 - 1) / 64, 600, 0)?.t).toBe(span - 1);
            expect(findBarAt(index, end_64 / 64, 600, 0)).toBeNull();
        }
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

    it('matches independent BigInt oracle across random domains (non-zero start, span up to 200,000) and 1/64 px widths', () => {
        let seed = 0x12345678;
        const rand = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 0x100000000;
        };
        for (let trial = 0; trial < 40; trial++) {
            const domain_start = Math.floor(rand() * 50000);
            const span = [100, 1000, 26136, 200000][trial % 4];
            const width_64 = Math.floor(100 * 64 + rand() * 1400 * 64);
            const width_css = width_64 / 64;
            const min_w = trial % 3 === 0 ? 4 : 2;
            const count = 40;
            const bars: { start: number; end: number; id: number }[] = [];
            let cursor = domain_start;
            for (let id = 0; id < count; id++) {
                if (trial % 2 === 0 && id % 3 === 0) {
                    // Touching window right at previous end.
                    const dur = Math.max(1, Math.floor(rand() * (span / 20)));
                    bars.push({ start: cursor, end: cursor + dur, id });
                    cursor += dur;
                } else {
                    const start = domain_start + Math.floor(rand() * (span + 10)) - 5;
                    const dur = rand() < 0.3 ? 1 : Math.max(1, Math.floor(rand() * (span / 10)));
                    bars.push({ start, end: start + dur, id });
                    cursor = start + dur;
                }
            }
            if (trial < 30) bars.sort((a, b) => a.start - b.start);
            const index = createLaneHitIndex(bars, { start: domain_start, end: domain_start + span }, span, width_css, min_w);

            const probes_64: number[] = [0, width_64, width_64 + min_w * 64, width_64 + min_w * 64 + 1];
            for (const bar of bars) {
                const cs = Math.max(domain_start, bar.start);
                const ce = Math.min(domain_start + span, bar.end);
                if (ce <= cs) continue;
                const edge_s = Math.floor(((cs - domain_start) * width_64) / span);
                const edge_e = Math.max(edge_s + min_w * 64, Math.floor(((ce - domain_start) * width_64) / span));
                probes_64.push(edge_s - 1, edge_s, edge_s + 1, edge_e - 1, edge_e, edge_e + 1);
            }
            for (const p_64 of probes_64) {
                const expected = exactFindBarAt(bars, domain_start, span, width_64, p_64, min_w)?.id ?? null;
                const actual = findBarAt(index, p_64 / 64, width_css, min_w)?.id ?? null;
                expect(actual).toBe(expected);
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
