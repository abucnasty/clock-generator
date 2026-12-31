import { useMemo, type ReactNode } from 'react';
import { createTheme, ThemeProvider, useTheme, type Components, type Theme } from '@mui/material/styles';
import { TOUCH_TARGET_PX, TouchTargetsContext } from './touchTargetState';

/**
 * Components that receive a 40 px minimum touch height below `md` (900 px).
 * `MuiIconButton` also receives 40 px minimum width.
 *
 * Named exceptions (not stretched here):
 * - `MuiCheckbox`, `MuiRadio`, `MuiSwitch`: keep their native shapes (their `MuiFormControlLabel` gets 40 px).
 * - `MuiLink`: inline links inside sentences keep text height; standalone links use `ActionLink`.
 * - `NumberField` +/- arrows: `NumberField` sets `minWidth: 0, minHeight: 0` in `sx` so both arrows stay inside the field.
 * - `MuiButtonBase`: not targeted globally; row buttons inside the Layout view set `minHeight: { xs: 40, md: ... }` directly.
 */
function touchTargetComponents(parent: Theme): Components<Omit<Theme, 'components'>> {
    const narrow = parent.breakpoints.down('md');
    const min_height = { [narrow]: { minHeight: TOUCH_TARGET_PX } };
    return {
        MuiButton: { styleOverrides: { root: min_height } },
        MuiToggleButton: { styleOverrides: { root: min_height } },
        MuiIconButton: { styleOverrides: { root: { [narrow]: { minWidth: TOUCH_TARGET_PX, minHeight: TOUCH_TARGET_PX } } } },
        MuiTab: { styleOverrides: { root: min_height } },
        MuiMenuItem: { styleOverrides: { root: min_height } },
        MuiFormControlLabel: { styleOverrides: { root: min_height } },
    };
}

/**
 * Nests a ThemeProvider that raises interactive controls to 40 px below `md` (900 px),
 * extending the parent theme's component overrides without global CSS.
 * React context passes through MUI portals, so menus and dialogs opened inside are covered.
 * Always renders the same provider tree so toggling `active` never remounts children.
 */
export function TouchTargets({ active = true, children }: { active?: boolean; children: ReactNode }) {
    const parent = useTheme();
    const theme = useMemo(
        () => (active ? createTheme(parent, { components: touchTargetComponents(parent) }) : parent),
        [active, parent],
    );
    return (
        <TouchTargetsContext value={active}>
            <ThemeProvider theme={theme}>{children}</ThemeProvider>
        </TouchTargetsContext>
    );
}
