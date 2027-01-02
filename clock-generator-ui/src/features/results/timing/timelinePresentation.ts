import { COLOR_BLIND_PALETTE as colors, DISABLED_GREY } from '@/theme/chartColors';
import type { ItemChartStyle } from '@/theme/beltCharts';

const STATE_LABELS: Record<string, string> = {
    working: 'Working', item_ingredient_shortage: 'Waiting for ingredients', full_output: 'Output buffer full',
    no_fuel: 'Waiting for fuel', waiting_for_source_items: 'Waiting for source items',
    waiting_for_more_items: 'Waiting for more items', waiting_for_space_in_destination: 'Waiting for destination space',
    disabled_by_control_behavior: 'Disabled by control', disabled: 'Disabled by control',
};
export function timelineStateLabel(state: string): string {
    const normalized = state.toLowerCase();
    const words = normalized.replaceAll('_', ' ');
    return STATE_LABELS[normalized] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

const STATE_STYLES: Record<string, ItemChartStyle> = {
    working: { color: colors.green, pattern: 'solid' },
    waiting_for_source_items: { color: colors.yellow, pattern: 'diagonal' },
    waiting_for_more_items: { color: colors.orange, pattern: 'horizontal' },
    item_ingredient_shortage: { color: colors.yellow, pattern: 'dots' },
    no_fuel: { color: colors.vermillion, pattern: 'diagonal' },
    full_output: { color: colors.reddishPurple, pattern: 'dots' },
    waiting_for_space_in_destination: { color: colors.reddishPurple, pattern: 'horizontal' },
    disabled_by_control_behavior: { color: DISABLED_GREY, pattern: 'horizontal' },
    disabled: { color: DISABLED_GREY, pattern: 'horizontal' },
};

/** Distinct recorded states keep distinct cues in both the legend and plotted bands. */
export function timelineStateStyle(state: string): ItemChartStyle {
    const value = state.toLowerCase();
    if (STATE_STYLES[value]) return STATE_STYLES[value];
    if (value.includes('full') || value.includes('space')) return { color: colors.reddishPurple, pattern: 'dots' };
    if (value.includes('shortage') || value.includes('waiting') || value === 'no_fuel') return { color: colors.yellow, pattern: 'diagonal' };
    return { color: DISABLED_GREY, pattern: 'solid' };
}
