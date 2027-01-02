import { COLOR_BLIND_PALETTE, DISABLED_GREY } from './chartColors';
import { ROLE } from './tokens';

/** The replay is painted on the same dark ground in both modes. Its legend and inspector use the same marks. */
export const REPLAY = {
    craft: COLOR_BLIND_PALETTE.green,
    bonus: '#b678f5',
    held: ROLE.yellow.main,
    output: ROLE.green.main,
    disabled: DISABLED_GREY,
    count: 'rgba(13, 16, 22, 0.88)',
    countEdge: 'rgba(223, 230, 241, 0.55)',
    countText: '#f3f6fc',
    edge: '#647189',
    pivot: '#1b2029',
} as const;

export const ARM_COLOURS: Readonly<Record<string, { shaft: string; rim: string }>> = {
    'burner-inserter': { shaft: '#8f8478', rim: '#1a1816' }, 'inserter': { shaft: '#e8b838', rim: '#1a1816' },
    'long-handed-inserter': { shaft: '#e05648', rim: '#1a1816' }, 'fast-inserter': { shaft: '#4a9ee8', rim: '#1a1816' },
    'bulk-inserter': { shaft: '#68c44a', rim: '#1a1816' }, 'stack-inserter': { shaft: '#e8c65a', rim: '#141820' },
};
