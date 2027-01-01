import ViewQuilt from '@mui/icons-material/ViewQuilt';
import Build from '@mui/icons-material/Build';
import Close from '@mui/icons-material/Close';
import ContentPaste from '@mui/icons-material/ContentPaste';
import Science from '@mui/icons-material/Science';
import { Box, Button, IconButton, Paper, Typography } from '@mui/material';
import { useLayoutEffect, useRef } from 'react';
import { focusSetpointHeading } from '../utils/introCard';
import {
    INTRO_BUTTONS,
    INTRO_HEADING,
    INTRO_SENTENCE,
    INTRO_WAYS,
    INTRO_WAYS_LAYOUT,
} from '../utils/wayIn';

interface IntroCardProps {
    onPaste: () => void;
    onTryExample: () => void;
    /** Omitted while a Layout build is open, where the form is not shown */
    onBuildByHand?: () => void;
    /** None while no build can be added */
    onBuildInLayout?: () => void;
    onDismiss: () => void;
}

/** The first-visit actions above Target Output. */
export function IntroCard({ onPaste, onTryExample, onBuildByHand, onBuildInLayout, onDismiss }: IntroCardProps) {
    // Move focus before the card unmounts so it does not fall to the page.
    const root_ref = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const root = root_ref.current;
        return () => {
            if (root?.contains(document.activeElement)) {
                focusSetpointHeading();
            }
        };
    }, []);

    return (
        <Paper
            ref={root_ref}
            id="intro-card"
            component="section"
            aria-labelledby="intro-card-title"
            variant="outlined"
            sx={{
                mb: 2,
                p: { xs: 2, sm: 2.5 },
                borderColor: 'var(--studio-frame)',
                borderTop: '3px solid var(--studio-pulse)',
                background: 'linear-gradient(110deg, var(--studio-head), var(--studio-panel) 68%)',
                position: 'relative',
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: { xs: 'wrap', lg: 'nowrap' }, justifyContent: 'space-between', gap: 2 }}>
                <Box aria-hidden="true" sx={{ display: { xs: 'none', lg: 'block' }, flex: '0 0 92px' }}>
                    <svg viewBox="0 0 92 64" width="92" height="64">
                        <rect width="92" height="64" rx="7" fill="var(--studio-track)" />
                        {[0, 1, 2].map(i => <g key={i} transform={`translate(0 ${12 + i * 16})`}>
                            <path d="M7 4H85" stroke="var(--studio-grid)" />
                            <rect x={9 + i * 8} width="16" height="8" rx="2" fill="var(--studio-pulse)" />
                            <rect x={51 + i * 8} width="16" height="8" rx="2" fill="var(--studio-pulse)" />
                        </g>)}
                        <path d="M30 6h10l-5 6zM34 11h2v47h-2z" fill="var(--studio-accent)" />
                    </svg>
                </Box>
                <Box sx={{ flex: '1 1 480px' }}>
                    <Typography id="intro-card-title" component="h2" variant="h5" sx={{ fontWeight: 700, color: 'var(--studio-title)', mb: 0.75, letterSpacing: '-0.01em' }}>
                        {INTRO_HEADING}
                    </Typography>
                    <Typography variant="body2" sx={{ color: 'var(--studio-secondary)', lineHeight: 1.5 }}>
                        {INTRO_SENTENCE}
                    </Typography>
                    <Typography variant="body2" sx={{ color: 'var(--studio-secondary)', lineHeight: 1.5, mt: 0.75 }}>
                        {onBuildByHand ? INTRO_WAYS : INTRO_WAYS_LAYOUT}
                    </Typography>
                </Box>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.25 }}>
                    <Button variant="contained" color="secondary" size="medium" startIcon={<ContentPaste />} onClick={onPaste}
                        sx={{ fontWeight: 700, px: 2, py: 0.85 }}>
                        {INTRO_BUTTONS.paste}
                    </Button>
                    <Button variant="outlined" color="inherit" size="medium" startIcon={<Science />} onClick={onTryExample}
                        sx={{ borderColor: 'var(--studio-control)', color: 'var(--studio-title)', fontWeight: 600, px: 2, py: 0.85, '&:hover': { borderColor: 'var(--studio-accent)', bgcolor: 'color-mix(in srgb, var(--studio-accent) 8%, transparent)' } }}>
                        {INTRO_BUTTONS.example}
                    </Button>
                    {onBuildByHand && <Button variant="text" color="inherit" size="medium" startIcon={<Build fontSize="small" />} onClick={onBuildByHand}
                        sx={{ color: 'var(--studio-secondary)', '&:hover': { color: 'var(--studio-title)' } }}>
                        {INTRO_BUTTONS.byHand}
                    </Button>}
                    <Button variant="text" color="inherit" size="medium" startIcon={<ViewQuilt fontSize="small" />} onClick={onBuildInLayout} disabled={onBuildInLayout === undefined}
                        sx={{ color: 'var(--studio-secondary)', '&:hover': { color: 'var(--studio-title)' } }}>
                        {INTRO_BUTTONS.layout}
                    </Button>
                </Box>
                <IconButton size="small" onClick={onDismiss} aria-label={INTRO_BUTTONS.hide} sx={{ color: 'var(--studio-muted)', minWidth: 32, minHeight: 32 }}>
                    <Close fontSize="small" />
                </IconButton>
            </Box>
        </Paper>
    );
}
