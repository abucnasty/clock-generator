import { expect, it } from 'vitest';
import { COLOR_BLIND_PALETTE as colors } from '../components/colors';
import { AA, contrastRatio } from './contrast';
import { timingColor, timingPaint, UNRECORDED_PAINT } from './timingPaint';
import { tokensFor } from './tokens';

it.each([
    ['blue', colors.blue], ['skyBlue', colors.skyBlue], ['orange', colors.orange], ['yellow', colors.yellow],
    ['green', colors.green], ['vermillion', colors.vermillion], ['reddishPurple', colors.reddishPurple], ['neutral', '#707070'],
])('maps %s to a readable series colour with its original fallback', (key, color) => {
    const variable = `--studio-${key}`;
    expect(timingColor(color)).toBe(`var(${variable}, ${color})`);
    for (const mode of ['dark', 'light'] as const) {
        const { studio } = tokensFor(mode);
        expect(contrastRatio(studio[variable], studio['--studio-track']), mode).toBeGreaterThanOrEqual(AA.nonText);
    }
});

it.each([colors.darkGrey, colors.lightGrey, colors.white, '#123456'])('preserves unmapped %s', color => {
    expect(timingColor(color)).toBe(color);
});

it.each(['diagonal', 'horizontal', 'dots'] as const)('draws %s marks in the track colour', pattern => {
    const { background } = timingPaint({ color: colors.blue, pattern });
    expect(background).toContain('var(--studio-track)');
    expect(background).not.toContain('#000000');
    expect(background).toContain(timingColor(colors.blue));
});

it('frames idle bands with the series colour and vertical stripes', () => {
    const color = timingColor(colors.orange);
    const paint = timingPaint({ color: colors.orange, pattern: 'solid' }, true);
    expect(paint.background).toContain(`repeating-linear-gradient(90deg, ${color} 0 1px, transparent 1px 4px)`);
    expect(paint.boxShadow).toBe(`inset 0 0 0 1px ${color}`);
});

it('marks unrecorded time with a two-pixel stripe every ten pixels', () => {
    expect(UNRECORDED_PAINT).toBe('repeating-linear-gradient(135deg, var(--studio-stripe) 0 2px, var(--studio-stripe-alt) 2px 10px)');
});
