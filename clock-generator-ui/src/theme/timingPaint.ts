import { patternBackground, type ItemChartStyle } from './beltCharts';
import { COLOR_BLIND_PALETTE, DISABLED_GREY } from './chartColors';

const hues = ['blue', 'skyBlue', 'orange', 'yellow', 'green', 'vermillion', 'reddishPurple'] as const;
const series = new Map<string, string>(hues.map(key => [COLOR_BLIND_PALETTE[key], key]));
series.set(DISABLED_GREY, 'neutral');

/** Inactive clock previews still need 3:1 contrast against the track in either theme. */
export const PREVIEW_OPACITY = { dark: 0.65, light: 0.8 } as const;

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

function parseRgb(color: string): [number, number, number] | null {
    const trimmed = color.trim();
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
    if (hex) {
        const value = hex[1];
        if (value.length === 3) {
            return [parseInt(value[0] + value[0], 16), parseInt(value[1] + value[1], 16), parseInt(value[2] + value[2], 16)];
        }
        return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
    }
    const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(trimmed);
    if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    return null;
}

/** Mix two resolved sRGB colors, matching CSS `color-mix(in srgb, fg weight, bg)`. */
export function mixTimingColors(fg: string, bg: string, weight: number, alpha = 1): string {
    const a = parseRgb(fg);
    const b = parseRgb(bg);
    if (!a || !b) return fg;
    const w = Math.max(0, Math.min(1, weight));
    const r = Math.round(a[0] * w + b[0] * (1 - w));
    const g = Math.round(a[1] * w + b[1] * (1 - w));
    const bl = Math.round(a[2] * w + b[2] * (1 - w));
    return alpha < 1 ? `rgba(${r}, ${g}, ${bl}, ${alpha})` : `rgb(${r}, ${g}, ${bl})`;
}

/** Resolve a CSS color with alpha for canvas fills matching `color-mix(in srgb, color weight, transparent)`. */
export function timingColorWithAlpha(color: string, alpha: number): string {
    const rgb = parseRgb(color);
    if (!rgb) return color;
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, Math.min(1, alpha))})`;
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
