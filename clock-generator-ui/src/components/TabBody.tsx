import { Box, type SxProps, type Theme } from '@mui/material';
import type { ReactNode } from 'react';
import { tabIds } from '../utils/tabIds';

/**
 * A tab's panel, kept mounted so it keeps its filters and scroll position while another tab is shown. `focusable`: the page
 * can move the focus to it by script (a link that opens the tab)
 */
export function TabBody({ prefix, tab, shown, focusable = false, sx, children }: { prefix: string; tab: string; shown: boolean; focusable?: boolean; sx?: SxProps<Theme>; children: ReactNode }) {
    const ids = tabIds(prefix, tab);
    return (
        <Box
            role="tabpanel"
            id={ids.panel}
            aria-labelledby={ids.tab}
            hidden={!shown}
            tabIndex={focusable ? -1 : undefined}
            sx={[{ pt: 2 }, ...(Array.isArray(sx) ? sx : sx ? [sx] : []), { display: shown ? 'block' : 'none' }]}
        >
            {children}
        </Box>
    );
}
