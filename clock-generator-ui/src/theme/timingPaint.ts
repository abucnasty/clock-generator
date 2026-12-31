import { patternBackground, type ItemChartStyle } from './beltCharts';
import { COLOR_BLIND_PALETTE } from '../components/colors';

const hues = ['blue', 'skyBlue', 'orange', 'yellow', 'green', 'vermillion', 'reddishPurple'] as const;
const series = new Map<string, string>(hues.map(key => [COLOR_BLIND_PALETTE[key], key]));
series.set('#707070', 'neutral');

export const UNRECORDED_PAINT = 'repeating-linear-gradient(135deg, var(--studio-stripe) 0 2px, var(--studio-stripe-alt) 2px 10px)';

export function timingColor(color: string) {
    const key = series.get(color);
    return key ? `var(--studio-${key}, ${color})` : color;
}

const CSS_VAR = /^var\(\s*(--[^,\s)]+)(?:\s*,\s*(.+))?\s*\)$/;

/** Resolve a CSS color or `var(--token, fallback)` expression for canvas drawing. */
export function resolveTimingColor(color: string, element: Element | null, tokens?: Readonly<Record<string, string>>): string {
    const match = CSS_VAR.exec(color.trim());
    if (!match) return color;
    const [, name, fallback] = match;
    const computed = element && typeof getComputedStyle === 'function' ? getComputedStyle(element).getPropertyValue(name).trim() : '';
    if (computed) return computed;
    const token = tokens?.[name];
    if (token) return token;
    return fallback ? resolveTimingColor(fallback, element, tokens) : color;
}

/** Preserve a hard item-coloured edge, even around a single idle tick. */
export function timingPaint(style: ItemChartStyle, idle = false) {
    const color = timingColor(style.color);
    if (idle) return {
        background: `repeating-linear-gradient(90deg, ${color} 0 1px, transparent 1px 4px), color-mix(in srgb, ${color} 20%, var(--studio-track))`,
        boxShadow: `inset 0 0 0 1px ${color}`,
    };
    return { background: patternBackground({ ...style, color }).replaceAll('#000000', 'var(--studio-track)') };
}
