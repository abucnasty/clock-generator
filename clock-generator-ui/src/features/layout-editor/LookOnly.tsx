import type { ReactNode } from 'react';
import { LookOnlyContext } from '@/controls/lookOnly';
import { Box, ThemeProvider, Typography, createTheme, type Theme } from '@mui/material';

const DISABLED = { defaultProps: { disabled: true } };
// a fieldset disables the inputs and buttons in it, but MUI's selects are neither
const lookOnlyTheme = (theme: Theme) => createTheme(theme, { components: { MuiFormControl: DISABLED, MuiTextField: DISABLED, MuiSelect: DISABLED, MuiAutocomplete: DISABLED } });

/** Settings to read in a view that changes nothing, with the way to where they are changed */
export function LookOnly({ children, inset = false }: { children: ReactNode; /** What is around it gives no space at the sides */ inset?: boolean }) {
    return <LookOnlyContext value><ThemeProvider theme={lookOnlyTheme}>
        <Typography variant="body2" sx={{ px: inset ? 1.5 : 0, py: 1, color: 'text.secondary' }}>The Diagram only shows these. Change them in Layout.</Typography>
        <Box component="fieldset" disabled sx={{ m: 0, p: 0, border: 0, minWidth: 0 }}>{children}</Box>
    </ThemeProvider></LookOnlyContext>;
}
