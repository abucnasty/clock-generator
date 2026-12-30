import { Box } from '@mui/material';

/** The height of its one line; the bar also has the safe area above it */
export const PREVIEW_BAR_LINE = '16px';

/**
 * A thin bar above the header of the preview of `master`: `preview <commit>`. The build sets the commit; production and
 * local builds set none, so they show no bar. It is in the page's flow, not fixed, so it scrolls away and the header's
 * height is the one the sticky offsets measure.
 */
export function PreviewBanner() {
    const commit = typeof PREVIEW_COMMIT !== 'undefined' ? PREVIEW_COMMIT : '';
    if (commit === '') return null;
    return (
        <Box
            sx={{
                bgcolor: 'warning.main',
                color: 'warning.contrastText',
                fontSize: '0.6875rem',
                lineHeight: PREVIEW_BAR_LINE,
                textAlign: 'center',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                pt: 'env(safe-area-inset-top)',
                pl: 'env(safe-area-inset-left)',
                pr: 'env(safe-area-inset-right)',
            }}
        >
            {`preview ${commit}`}
        </Box>
    );
}
