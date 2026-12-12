import { describe, expect, it } from 'vitest';
import { alpha } from '@mui/material/styles';
import { AA, contrastRatio, parseColor } from './contrast';
import { createAppTheme } from './theme';
import { CONTROL, ROLE, SURFACE, TEXT, TOKEN_PAIRS, tokenPairsFor, tokensFor, type ResolvedColorScheme } from './tokens';

const has = (fg: string, bg: string) => TOKEN_PAIRS.some(pair => pair.fg === fg && pair.bg === bg);

describe('TOKEN_PAIRS', () => {
    it.each((['dark', 'light'] as const).flatMap(mode => tokenPairsFor(mode).map(pair => [`${mode}: ${pair.name}`, pair] as const)))('%s meets WCAG 2.2 AA', (_, pair) => {
        const ratio = contrastRatio(pair.fg, pair.bg);
        const needed = pair.kind === 'text' ? AA.text : AA.nonText;
        expect(ratio, `${pair.name}: ${ratio.toFixed(2)}:1, needs ${needed}:1`).toBeGreaterThanOrEqual(needed);
    });

    it('has primary and secondary text on every surface', () => {
        for (const surface of Object.values(SURFACE)) {
            expect(has(TEXT.primary, surface), surface).toBe(true);
            expect(has(TEXT.secondary, surface), surface).toBe(true);
        }
    });

    it('has each role\'s text on its main, dark and light shade, and its fill against a card', () => {
        for (const [role, { main, dark, light, on }] of Object.entries(ROLE)) {
            expect(has(on, main), `${role} main`).toBe(true);
            expect(has(on, dark), `${role} dark`).toBe(true);
            expect(has(on, light), `${role} light`).toBe(true);
            expect(TOKEN_PAIRS.some(pair => pair.fg === main && pair.bg === SURFACE.panel && pair.kind === 'nonText'), `${role} fill`).toBe(true);
        }
    });

    it('never puts green or red text straight on the page (the placement rule)', () => {
        const onPage = TOKEN_PAIRS.filter(pair => pair.kind === 'text' && pair.bg === SURFACE.page);
        expect(onPage.length).toBeGreaterThan(0);
        for (const pair of onPage) {
            expect([ROLE.green.main, ROLE.red.main], pair.name).not.toContain(pair.fg);
        }
    });

    it('measures the control lines and the focus ring on every surface', () => {
        for (const surface of Object.values(SURFACE)) {
            expect(has(CONTROL.border, surface), surface).toBe(true);
            expect(has(CONTROL.trackOff, surface), surface).toBe(true);
            expect(has(CONTROL.focus, surface), surface).toBe(true);
        }
    });
});

/** `tint` drawn over the opaque `under`, as one opaque colour: c = t·a + u·(1 − a) per channel, since contrastRatio blends a translucent background over black */
function composite(tint: string, under: string): string {
    const { r, g, b, a } = parseColor(tint);
    const base = parseColor(under);
    const mix = (over: number, below: number) => Math.round(over * a + below * (1 - a));
    return `rgb(${mix(r, base.r)}, ${mix(g, base.g)}, ${mix(b, base.b)})`;
}

describe('the grey mark of a clock with no lane check (text.secondary) in the clock list', () => {
    const cases = (['dark', 'light'] as const).flatMap((mode: ResolvedColorScheme) => {
        const tokens = tokensFor(mode);
        const { palette } = createAppTheme(mode);
        const { selectedOpacity, hoverOpacity } = palette.action;
        const selected = alpha(palette.primary.main, selectedOpacity);
        const selectedHovered = alpha(palette.primary.main, selectedOpacity + hoverOpacity);
        // the list rows sit in the body of a card (a Paper, `surface.panel`), as does the compare table in its dialog; `surface.row` is measured as well
        return (['row', 'panel'] as const).flatMap(surface => {
            const under = tokens.surface[surface];
            return [
                [`${mode}: resting on ${surface}`, under],
                [`${mode}: hovered on ${surface} (the token)`, tokens.hover[surface]],
                [`${mode}: hovered on ${surface} (the theme's action.hover)`, composite(palette.action.hover, under)],
                [`${mode}: selected on ${surface}`, composite(selected, under)],
                [`${mode}: selected and hovered on ${surface}`, composite(selectedHovered, under)],
            ] as const;
        }).map(([name, background]) => ({ name, mode, background }));
    });

    it.each(cases)('holds 3:1 on a row background: $name', ({ mode, background }) => {
        const ratio = contrastRatio(tokensFor(mode).text.secondary, background);
        expect(ratio, `${ratio.toFixed(2)}:1 on ${background}, needs ${AA.nonText}:1`).toBeGreaterThanOrEqual(AA.nonText);
    });
});

describe('timing colours', () => {
    const series = ['blue', 'skyBlue', 'orange', 'yellow', 'green', 'vermillion', 'reddishPurple', 'neutral'];

    it('pairs slate and warm stone surfaces with the same timing variables', () => {
        const dark = tokensFor('dark');
        const light = tokensFor('light');
        expect(dark.surface).toMatchObject({ page: '#0f1217', panel: '#161a22', inset: '#0a0d12' });
        expect(light.surface).toMatchObject({ page: '#d8d5ce', panel: '#ffffff' });
        expect(Object.keys(dark.studio).sort()).toEqual(Object.keys(light.studio).sort());
        expect(dark.studio).not.toHaveProperty('--studio-series-filter');
    });

    it.each(['dark', 'light'] as const)('keeps timing marks opaque and distinct in %s mode', mode => {
        const { studio } = tokensFor(mode);
        function check(mark: string, ...surfaces: string[]) {
            const color = studio[`--studio-${mark}`];
            expect(parseColor(color).a, mark).toBe(1);
            for (const surface of surfaces) {
                const ratio = contrastRatio(color, studio[`--studio-${surface}`]);
                expect(ratio, `${mark} on ${surface}`).toBeGreaterThanOrEqual(AA.nonText);
            }
        }
        for (const hue of series) check(hue, 'track');
        check('thumb', 'panel', 'rail', 'canvas', 'ruler');
        check('control', 'panel', 'ruler', 'track', 'canvas');
        check('other', 'panel', 'bar', 'canvas');
        check('stripe', 'stripe-alt');
    });
});
