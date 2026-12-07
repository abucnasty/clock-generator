import { Close, ContentPaste } from '@mui/icons-material';
import { Box, Button, IconButton, Typography } from '@mui/material';
import { useLayoutEffect, useRef } from 'react';
import { focusSetpointHeading } from '../utils/introCard';
import {
    INTRO_BUTTONS,
    INTRO_HEADING,
    INTRO_SENTENCE,
} from '../utils/wayIn';
import { Panel } from './Panel';

interface IntroCardProps {
    onPaste: () => void;
    onTryExample: () => void;
    onBuildByHand: () => void;
    onDismiss: () => void;
}

/**
 * Above Target Output on a first visit: what the tool does and the ways in.
 * Paste from Factorio is the next step; an example and building by hand are the others.
 */
export function IntroCard({ onPaste, onTryExample, onBuildByHand, onDismiss }: IntroCardProps) {
    // when the card goes (hidden, or the build replaced) with the focus in it, the focus moves to the Target Output
    // heading below it instead of falling to the page. Run before the card leaves the page, while the focus is still in it
    const rootRef = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const root = rootRef.current;
        return () => {
            if (root?.contains(document.activeElement)) {
                focusSetpointHeading();
            }
        };
    }, []);

    return (
        <Panel
            ref={rootRef}
            id="intro-card"
            title={INTRO_HEADING}
            actions={(
                <IconButton size="small" onClick={onDismiss} aria-label={INTRO_BUTTONS.hide} sx={{ minWidth: 32, minHeight: 32 }}>
                    <Close fontSize="small" />
                </IconButton>
            )}
        >
            <Typography variant="body2" sx={{ mb: 1 }}>
                {INTRO_SENTENCE}
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                <Button variant="contained" color="secondary" startIcon={<ContentPaste />} onClick={onPaste}>
                    {INTRO_BUTTONS.paste}
                </Button>
                <Button variant="outlined" color="inherit" onClick={onTryExample}>
                    {INTRO_BUTTONS.example}
                </Button>
                <Button variant="text" color="inherit" onClick={onBuildByHand}>
                    {INTRO_BUTTONS.byHand}
                </Button>
            </Box>
        </Panel>
    );
}
