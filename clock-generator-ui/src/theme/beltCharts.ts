import { compareItems, ItemMap, ItemSet, type ItemRef } from "clock-generator/light";
import { COLOR_BLIND_PALETTE as colors } from '../components/colors';

/** Browser rendering of belt-charts/src/charts/constants.ts and styles.ts (belt-charts 1.24). */
export const BELT_CHART = {
    background: '#000000', row: '#0b0b0b', grid: '#303030', edge: '#585858', text: '#ffffff', muted: '#bcbcbc',
    entity: { machine: colors.blue, inserter: colors.yellow, drill: colors.reddishPurple },
} as const;

export type ChartPattern = 'solid' | 'diagonal' | 'dots' | 'horizontal';
export interface ItemChartStyle { color: string; pattern: ChartPattern }
const ITEM_COLORS = [colors.blue, colors.orange, colors.green, colors.skyBlue, colors.vermillion, colors.reddishPurple, colors.yellow];
const PATTERNS: ChartPattern[] = ['solid', 'diagonal', 'dots', 'horizontal'];

/** Matching belt-charts: reuse hues with a new pattern before repeating a colour/pattern pair. */
export function itemChartStyles(items: Iterable<ItemRef>): ItemMap<ItemChartStyle> {
    return new ItemMap([...new ItemSet(items)].sort(compareItems).map((item, index) => [item, {
        color: ITEM_COLORS[index % ITEM_COLORS.length],
        pattern: PATTERNS[Math.floor(index / ITEM_COLORS.length) % PATTERNS.length],
    }]));
}

export function patternBackground({ color, pattern }: ItemChartStyle): string {
    if (pattern === 'diagonal') return `repeating-linear-gradient(135deg, transparent 0 5px, #000000 5px 7px), linear-gradient(${color}, ${color})`;
    if (pattern === 'dots') return `radial-gradient(#000000 1.2px, transparent 1.2px) 0 0 / 7px 7px, linear-gradient(${color}, ${color})`;
    if (pattern === 'horizontal') return `repeating-linear-gradient(0deg, transparent 0 4px, #000000 4px 5px), linear-gradient(${color}, ${color})`;
    return color;
}

/** All timeline rows share the same plotting grid, including the canvas based state chart. */
