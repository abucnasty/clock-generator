// @vitest-environment happy-dom
import { ThemeProvider } from '@mui/material/styles';
import { describe, expect, it } from 'vitest';
import { show } from '../test/fixtures';
import { createAppTheme } from '../theme/theme';
import type { ClockStatus } from '../utils/clockSummary';
import { ClockStatusMark } from './ClockStatusMark';

const theme = createAppTheme('dark');
const markOf = (kind: ClockStatus['kind']) => {
    const { container } = show(<ThemeProvider theme={theme}><ClockStatusMark kind={kind} /></ThemeProvider>);
    return container.querySelector<SVGElement>('[data-status-mark]')!;
};

describe('the mark of a clock\'s status', () => {
    it('is a grey minus for a clock whose lanes were not checked, as the Not run box has, hidden from a screen reader', () => {
        const mark = markOf('no-lane-check');
        expect(mark.getAttribute('data-testid')).toBe('RemoveCircleOutlineIcon');
        expect(mark.getAttribute('data-status-mark')).toBe('no-lane-check');
        expect(mark.getAttribute('aria-hidden')).toBe('true');
        expect(getComputedStyle(mark).color.replace(/\s/g, '')).toBe(theme.palette.text.secondary.replace(/\s/g, ''));
    });

    it.each<[ClockStatus['kind'], string]>([
        ['underproduces', 'CancelIcon'],
        ['overproduces', 'CancelIcon'],
        ['oscillates', 'CancelIcon'],
        ['error', 'CancelIcon'],
        ['stable', 'CheckCircleIcon'],
        ['start-dependent', 'WarningIcon'],
        ['no-recovery', 'WarningIcon'],
    ])('keeps its mark for %s: %s', (kind, icon) => {
        const mark = markOf(kind);
        expect(mark.getAttribute('data-testid')).toBe(icon);
        expect(mark.getAttribute('data-status-mark')).toBe(kind);
        expect(mark.getAttribute('aria-hidden')).toBe('true');
    });

    it.each<ClockStatus['kind']>(['underproduces', 'overproduces', 'oscillates', 'error'])('keeps the red of a failed check for %s', kind => {
        expect(getComputedStyle(markOf(kind)).color.replace(/\s/g, '')).toBe(theme.palette.error.light);
    });
});
