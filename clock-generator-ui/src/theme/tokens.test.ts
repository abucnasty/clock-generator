import { describe, expect, it } from 'vitest';
import { alpha } from '@mui/material/styles';
import { COLOR_BLIND_PALETTE as colors } from './chartColors';
import { itemChartStyles } from './beltCharts';
import { AA, contrastRatio, parseColor } from './contrast';
import { flowRouteStyle, flowNodeTitleColor, type FlowRouteKind } from './flowDiagram';
import { createAppTheme } from './theme';
import { TILE_GRID_SHADE } from './tileGrid';
import { PREVIEW_OPACITY, timingColor, timingPaint, UNRECORDED_PAINT } from './timingPaint';
import { CONTROL, ROLE, SURFACE, TEXT, tokensFor, type ResolvedColorScheme } from './tokens';

const modes = ['dark', 'light'] as const;

interface TokenPair {
    name: string;
    fg: string;
    bg: string;
    /** Text needs 4.5:1; a control's boundary, a fill against its surface and a focus ring need 3:1 */
    kind: 'text' | 'nonText';
    note?: string;
}

type SurfaceName = keyof typeof SURFACE;
const SURFACES = Object.keys(SURFACE) as SurfaceName[];
/**
 * Where green and red text may sit: not straight on the page (4.1:1), nor on a hovered or selected grey. The Valid and
 * Invalid chips' words are such text
 */
const STATUS_TEXT_SURFACES: SurfaceName[] = ['titleBar', 'bar', 'row', 'panel', 'inset'];
/** Blue text is an info alert's icon, on the alert's own tint, which is darker than any of these */
const INFO_TEXT_SURFACES: SurfaceName[] = ['titleBar', 'bar', 'row', 'panel', 'inset'];

/** Every pair of the tokens the site may draw, and what WCAG asks of it */
function tokenPairsFor(mode: ResolvedColorScheme): readonly TokenPair[] {
    const { surface: SURFACE, hover: SURFACE_HOVER, role: ROLE, text: TEXT, control: CONTROL } = tokensFor(mode);
    const on = (name: string, fg: string, surfaces: SurfaceName[], kind: TokenPair['kind'], note?: string): TokenPair[] =>
        surfaces.map(surface => ({ name: `${name} on ${surface}`, fg, bg: SURFACE[surface], kind, ...(note && { note }) }));
    const ALERT_FILLED_TEXT = mode === 'dark' ? 'rgba(0, 0, 0, 0.87)' : '#ffffff';
    return [
        // text (WCAG 1.4.3)
        ...on('text.primary', TEXT.primary, SURFACES, 'text'),
        ...on('text.secondary', TEXT.secondary, SURFACES, 'text', 'also placeholders, the help icon and the "+" of an empty slot'),
        ...on('orange text', ROLE.orange.main, SURFACES, 'text', 'not on a selected grey (4.0:1)'),
        ...on('yellow text', ROLE.yellow.main, SURFACES, 'text'),
        ...on('green text', ROLE.green.main, STATUS_TEXT_SURFACES, 'text', 'the placement rule: not on the page'),
        ...on('red text', ROLE.red.main, STATUS_TEXT_SURFACES, 'text', 'the placement rule: not on the page'),
        ...on('error text', TEXT.error, SURFACES, 'text', 'field problems, Discard, Clear rule, the red chips'),
        { name: 'error text on a hovered row', fg: TEXT.error, bg: SURFACE_HOVER.row, kind: 'text' },
        { name: 'error text on a hovered card or menu item', fg: TEXT.error, bg: SURFACE_HOVER.panel, kind: 'text' },
        ...on('blue text', ROLE.blue.main, INFO_TEXT_SURFACES, 'text', 'info alerts only'),
        // the clock table's Status chips carry their own panel fill, so a selected or hovered row's tint is not under them
        ...(['green', 'yellow', 'red'] as const).map(role => ({
            name: `Status chip, ${role} words on its panel fill`, fg: ROLE[role].main, bg: SURFACE.panel, kind: 'text' as const,
        })),
        // text on a role's fill: a filled button or chip, its hover and its lighter shade
        ...Object.entries(ROLE).flatMap(([role, { main, dark, light, on: text }]) => [
            { name: `${role} on-text on main`, fg: text, bg: main, kind: 'text' as const },
            { name: `${role} on-text on dark (hover)`, fg: text, bg: dark, kind: 'text' as const },
            { name: `${role} on-text on light`, fg: text, bg: light, kind: 'text' as const },
        ]),
        // a filled Alert; the info one is never filled (87% black on its dark blue is 4.28:1)
        { name: 'filled warning Alert text', fg: ALERT_FILLED_TEXT, bg: ROLE.yellow.dark, kind: 'text' },
        { name: 'filled error Alert text', fg: ALERT_FILLED_TEXT, bg: ROLE.red.dark, kind: 'text' },
        { name: 'filled success Alert text', fg: ALERT_FILLED_TEXT, bg: ROLE.green.dark, kind: 'text' },
        // non-text (WCAG 1.4.11)
        ...on('control border', CONTROL.border, SURFACES, 'nonText', 'inputs, outlined buttons and chips, slots'),
        ...on('switch track, off', CONTROL.trackOff, SURFACES, 'nonText', 'not on a selected grey (2.4:1)'),
        ...on('focus ring', CONTROL.focus, SURFACES, 'nonText'),
        ...Object.entries(ROLE).map(([role, { main }]) => ({ name: `${role} fill on panel`, fg: main, bg: SURFACE.panel, kind: 'nonText' as const })),
        ...on('green fill', ROLE.green.main, STATUS_TEXT_SURFACES, 'nonText'),
        ...on('red fill', ROLE.red.main, STATUS_TEXT_SURFACES, 'nonText'),
        ...on('yellow fill', ROLE.yellow.main, SURFACES, 'nonText'),
        ...(['yellow', 'red', 'green'] as const).map(role => ({
            name: `focus ring in a filled ${role} alert`, fg: CONTROL.focusOnFill, bg: ROLE[role].dark, kind: 'nonText' as const,
        })),
        { name: 'selected toggle fill on bar', fg: ROLE.orange.main, bg: SURFACE.bar, kind: 'nonText' },
        { name: 'switch thumb, off', fg: mode === 'dark' ? TEXT.primary : '#ffffff', bg: CONTROL.trackOff, kind: 'nonText' },
        { name: 'switch thumb, on', fg: ROLE.orange.on, bg: ROLE.orange.main, kind: 'nonText' },
    ];

}

const TOKEN_PAIRS = tokenPairsFor('dark');

const has = (fg: string, bg: string) => TOKEN_PAIRS.some(pair => pair.fg === fg && pair.bg === bg);

describe('TOKEN_PAIRS', () => {
    it('meets WCAG 2.2 AA for every pair in both modes', () => {
        for (const mode of modes) {
            for (const pair of tokenPairsFor(mode)) {
                const ratio = contrastRatio(pair.fg, pair.bg);
                const needed = pair.kind === 'text' ? AA.text : AA.nonText;
                expect(ratio, `${mode}: ${pair.name}: ${ratio.toFixed(2)}:1, needs ${needed}:1`).toBeGreaterThanOrEqual(needed);
            }
        }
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
        const on_page = TOKEN_PAIRS.filter(pair => pair.kind === 'text' && pair.bg === SURFACE.page);
        expect(on_page.length).toBeGreaterThan(0);
        for (const pair of on_page) {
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
    const cases = modes.flatMap(mode => {
        const tokens = tokensFor(mode);
        const { palette } = createAppTheme(mode);
        const { selectedOpacity, hoverOpacity } = palette.action;
        const selected = alpha(palette.primary.main, selectedOpacity);
        const selected_hovered = alpha(palette.primary.main, selectedOpacity + hoverOpacity);
        // the list rows sit in the body of a card (a Paper, `surface.panel`), as does the compare table in its dialog; `surface.row` is measured as well
        return (['row', 'panel'] as const).flatMap(surface => {
            const under = tokens.surface[surface];
            return [
                [`${mode}: resting on ${surface}`, under],
                [`${mode}: hovered on ${surface} (the token)`, tokens.hover[surface]],
                [`${mode}: hovered on ${surface} (the theme's action.hover)`, composite(palette.action.hover, under)],
                [`${mode}: selected on ${surface}`, composite(selected, under)],
                [`${mode}: selected and hovered on ${surface}`, composite(selected_hovered, under)],
            ] as const;
        }).map(([name, background]) => ({ name, mode, background }));
    });

    it('holds 3:1 on every row background', () => {
        for (const { mode, name, background } of cases) {
            const ratio = contrastRatio(tokensFor(mode).text.secondary, background);
            expect(ratio, `${name}: ${ratio.toFixed(2)}:1 on ${background}, needs ${AA.nonText}:1`).toBeGreaterThanOrEqual(AA.nonText);
        }
    });
});

describe('timing colours', () => {
    const series = ['blue', 'skyBlue', 'orange', 'yellow', 'green', 'vermillion', 'reddishPurple', 'neutral'];

    it('pairs neutral dark and warm stone surfaces with the same timing variables', () => {
        const dark = tokensFor('dark');
        const light = tokensFor('light');
        expect(dark.surface).toMatchObject({ page: '#000000', panel: '#121212', inset: '#080808' });
        expect(dark.studio['--studio-panel']).toBe(dark.surface.panel);
        expect(dark.studio['--studio-accent']).toBe('#fca300');
        expect(dark.control.focus).toBe(dark.studio['--studio-accent']);
        expect(light.surface).toMatchObject({ page: '#d8d5ce', panel: '#ffffff' });
        expect(Object.keys(dark.studio).sort()).toEqual(Object.keys(light.studio).sort());
        expect(dark.studio).not.toHaveProperty('--studio-series-filter');
    });

    it('keeps timing marks opaque and distinct in both modes', () => {
        for (const mode of modes) {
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
        }
    });
});

describe('belt-charts identity', () => {
    it('keeps every plotted brand hue visible on the actual black plotting surface', () => {
        const styles = itemChartStyles(Array.from({ length: 28 }, (_, index) => ({ name: String(index).padStart(2, '0'), quality: "normal" })));
        for (const { color } of styles.values()) expect(contrastRatio(color, '#000000')).toBeGreaterThanOrEqual(3);
        expect(new Set([...styles.values()].map(style => `${style.color}:${style.pattern}`)).size).toBe(28);
    });
});

const app_theme = createAppTheme('dark');
const { palette } = app_theme;
const ROLES = ['primary', 'secondary', 'success', 'warning', 'error', 'info'] as const;

describe('appTheme', () => {
    it('keeps button and chip text readable on every shade of every role', () => {
        for (const role of ROLES) {
            const color = palette[role];
            for (const shade of [color.main, color.light, color.dark]) {
                expect(contrastRatio(color.contrastText, shade), `${role} ${shade}`).toBeGreaterThanOrEqual(AA.text);
            }
        }
    });

    // a filled Alert is the role's dark shade, in MUI's own choice of text for the main shade; the info Alert is never
    // filled (4.28:1)
    it('keeps filled Alert text at 4.5:1', () => {
        for (const role of ROLES.filter(role => role !== 'info')) {
            const color = palette[role];
            expect(contrastRatio(palette.getContrastText(color.main), color.dark), role).toBeGreaterThanOrEqual(AA.text);
        }
    });

    it('keeps 1.11\'s focus ring and removes no outline', () => {
        const components = JSON.stringify(app_theme.components);
        expect(components).not.toMatch(/"outline":\s*("none"|0)/);
        const button_base = app_theme.components?.MuiButtonBase?.styleOverrides?.root as Record<string, { outline: string }>;
        expect(button_base['&.Mui-focusVisible'].outline).toBe(`2px solid ${ROLE.orange.main}`);
    });
});

describe('studio colours', () => {
    it('exposes the native colour scheme and timing colours in both modes', () => {
        for (const mode of modes) {
            const { studio } = tokensFor(mode);
            expect(studio, mode).toHaveProperty('--studio-track');
            const { components } = createAppTheme(mode);
            expect(components?.MuiCssBaseline?.styleOverrides, mode).toMatchObject({
                ':root': { colorScheme: mode, ...studio },
            });
        }
    });
});

describe('diagram contrast', () => {
    it('keeps node titles, values and boundaries readable on the app background', () => {
        for (const mode of modes) {
            const tokens = tokensFor(mode);
            for (const role of ['orange', 'blue', 'green'] as const) {
                expect(contrastRatio(flowNodeTitleColor(tokens, role), tokens.surface.page)).toBeGreaterThanOrEqual(AA.text);
            }
            for (const text of [tokens.text.primary, tokens.text.secondary]) {
                expect(contrastRatio(text, tokens.surface.page)).toBeGreaterThanOrEqual(AA.text);
            }
            expect(contrastRatio(tokens.control.border, tokens.surface.page)).toBeGreaterThanOrEqual(AA.nonText);
        }
    });

    it('keeps every route visible on canvas and node surfaces in both modes', () => {
        const kinds = ['neutral', 'selected', 'transfer', 'recent'] satisfies FlowRouteKind[];
        for (const mode of modes) {
            const tokens = tokensFor(mode);
            const shaded_tile = composite(TILE_GRID_SHADE, tokens.surface.inset);
            for (const kind of kinds) {
                const style = flowRouteStyle(tokens, kind);
                const { r, g, b } = parseColor(style.stroke);
                // Measure the rendered stroke, including opacity.
                const rendered = `rgba(${r}, ${g}, ${b}, ${style.opacity})`;
                for (const surface of [tokens.surface.inset, shaded_tile, tokens.surface.panel, tokens.hover.panel, tokens.surface.page]) {
                    expect(contrastRatio(rendered, surface), `${mode}: ${kind} on ${surface}`).toBeGreaterThanOrEqual(AA.nonText);
                }
            }
        }
    });

    it('distinguishes transfers, recent activity and selection without fading the line', () => {
        for (const mode of modes) {
            const tokens = tokensFor(mode);
            const current = flowRouteStyle(tokens, 'transfer');
            const recent = flowRouteStyle(tokens, 'recent');
            const selected = flowRouteStyle(tokens, 'selected');
            expect(current.strokeWidth).toBeGreaterThan(recent.strokeWidth);
            expect(current.strokeDasharray).toBeUndefined();
            expect(recent.strokeDasharray).not.toBe(selected.strokeDasharray);
            expect(recent.strokeDasharray).toBeTruthy();
            expect(selected.strokeDasharray).toBeTruthy();
        }
    });
});

describe('timing paint', () => {
    it('maps series colours to readable tokens with original fallbacks', () => {
        const series = [
            ['blue', colors.blue], ['skyBlue', colors.skyBlue], ['orange', colors.orange], ['yellow', colors.yellow],
            ['green', colors.green], ['vermillion', colors.vermillion], ['reddishPurple', colors.reddishPurple], ['neutral', '#707070'],
        ] as const;
        for (const [key, color] of series) {
            const variable = `--studio-${key}`;
            expect(timingColor(color)).toBe(`var(${variable}, ${color})`);
            for (const mode of modes) {
                const { studio } = tokensFor(mode);
                expect(contrastRatio(studio[variable], studio['--studio-track']), mode).toBeGreaterThanOrEqual(AA.nonText);
                const inList = (paint: string) => composite(alpha(paint, PREVIEW_OPACITY[mode]), studio['--studio-rail']);
                expect(contrastRatio(inList(studio[variable]), inList(studio['--studio-track'])), `${mode} preview ${key}`).toBeGreaterThanOrEqual(AA.nonText);
            }
        }
    });

    it('preserves unmapped colours', () => {
        for (const color of [colors.darkGrey, colors.lightGrey, colors.white, '#123456']) {
            expect(timingColor(color), color).toBe(color);
        }
    });

    it('draws patterned marks in the track colour', () => {
        for (const pattern of ['diagonal', 'horizontal', 'dots'] as const) {
            const { background } = timingPaint({ color: colors.blue, pattern });
            expect(background).toContain('var(--studio-track)');
            expect(background).not.toContain('#000000');
            expect(background).toContain(timingColor(colors.blue));
        }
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
});

describe('contrastRatio', () => {
    it('measures opaque colours symmetrically and distinguishes the AA boundary', () => {
        expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
        expect(contrastRatio('#5eb664', '#5eb664')).toBeCloseTo(1, 5);
        expect(contrastRatio('#fca300', '#232323')).toBeCloseTo(contrastRatio('#232323', '#fca300'), 10);

        expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
        expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(AA.text);
        expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
        expect(contrastRatio('#777777', '#ffffff')).toBeLessThan(AA.text);
    });

    it('blends a translucent colour over the surface under it', () => {
        // 70% white over #232323: 0.7 * 255 + 0.3 * 35 = 189
        expect(contrastRatio('rgba(255, 255, 255, 0.7)', '#232323')).toBeCloseTo(contrastRatio('#bdbdbd', '#232323'), 2);
        expect(contrastRatio('rgba(255,255,255,0.7)', '#232323')).toBeCloseTo(8.37, 2);
    });

    it('checks the AA thresholds', () => {
        expect(AA.text).toBe(4.5);
        expect(AA.nonText).toBe(3);
    });
});

describe('parseColor', () => {
    it('reads the short and long hex and rgb() and rgba()', () => {
        expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
        expect(parseColor('#ffffff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
        expect(parseColor('rgb(1, 2, 3)')).toEqual({ r: 1, g: 2, b: 3, a: 1 });
        expect(parseColor('rgba(1, 2, 3, 0.5)')).toEqual({ r: 1, g: 2, b: 3, a: 0.5 });
    });

    it('throws on anything else', () => {
        expect(() => parseColor('red')).toThrow();
        expect(() => parseColor('#12')).toThrow();
        expect(() => parseColor('')).toThrow();
        expect(() => parseColor('rgb(300, 0, 0)')).toThrow();
    });
});
