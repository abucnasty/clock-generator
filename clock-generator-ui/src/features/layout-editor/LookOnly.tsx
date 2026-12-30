import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';

/**
 * Settings to read in a view that changes nothing. `inert` keeps the pointer, the focus and the keys from all of them, whatever
 * control they use. What scrolls has to be around it.
 */
export function LookOnly({ hint, children }: { /** Where they are changed */ hint: string; children: ReactNode }) {
    return <>
        <Typography variant="body2" sx={{ py: 1, color: 'text.secondary' }}>{hint}</Typography>
        <Box inert data-look-only="" sx={{ opacity: 0.75 }}>{children}</Box>
    </>;
}
