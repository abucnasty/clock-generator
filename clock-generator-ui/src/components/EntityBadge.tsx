import { OVERLAY } from '@/theme/tokens';
import { Box } from '@mui/material';
import type { ReactNode } from 'react';
import { tileGridBackground } from '../theme/tileGrid';

/** Entity identity, sized to match the small form controls. */
export function EntityBadge({ id, children, size = 'medium' }: { id: number; children: ReactNode; size?: 'small' | 'medium' }) {
    const small = size === 'small';
    return <Box component="span" sx={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, width: small ? 36 : 52, height: small ? 28 : 40, boxSizing: 'border-box', border: 1, borderColor: 'divider', borderRadius: 0.5, bgcolor: 'action.hover',
        ...tileGridBackground(small ? 14 : 20), boxShadow: OVERLAY.badgeShadow }}>
        {children}
        <Box component="span" sx={{ position: 'absolute', right: 3, bottom: 1, fontWeight: 700, fontSize: small ? 11 : 12, lineHeight: 1.1, color: OVERLAY.label, bgcolor: OVERLAY.backing, px: '2px', borderRadius: '3px' }}>{id}</Box>
    </Box>;
}
