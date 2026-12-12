import { expect, it } from 'vitest';
import { clampTick, tickFromFraction, tickGridStep } from './tickScrub';

it('rounds and clamps ticks to the exclusive recording domain', () => {
    const domain = { start: 40, end: 60 };
    expect(clampTick(39, domain)).toBe(40);
    expect(clampTick(49.6, domain)).toBe(50);
    expect(clampTick(60, domain)).toBe(59);
    expect(tickFromFraction(-3, domain)).toBe(40);
    expect(tickFromFraction(0.5, domain)).toBe(50);
    expect(tickFromFraction(3, domain)).toBe(59);
});

it.each([0, -5])('uses the start tick and a finite grid step for span %s', span => {
    const domain = { start: 40, end: 40 + span };
    expect(clampTick(100, domain)).toBe(40);
    expect(tickFromFraction(0.5, domain)).toBe(40);
    expect(tickFromFraction(Number.NaN, domain)).toBe(40);
    expect(tickGridStep(span)).toBe(10);
});

it('chooses whole-tick label spacing for each span', () => {
    expect([49, 50, 119, 120, 299, 300].map(tickGridStep)).toEqual([10, 20, 20, 50, 50, 100]);
});
