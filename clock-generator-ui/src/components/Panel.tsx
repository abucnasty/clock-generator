import { Box, Paper, Typography, type SxProps, type Theme } from '@mui/material';
import { useId, type FocusEventHandler, type ReactNode, type Ref } from 'react';
import { themeTokens } from '../theme/runtimeTokens';
import { HelpButton } from '@/controls/HelpButton';

interface PanelProps {
    title: string;
    /** The heading's level: 2 for a card of the page, 3 for a card inside a section, 4 for a card inside that */
    level?: 2 | 3 | 4;
    /** The heading's id is `${id}-title`; one is made up when not given */
    id?: string;
    /**
     * For a heading the page moves the focus to (as to Target Output when the intro card goes): its id instead, and
     * focusable by script only
     */
    focusable_title_id?: string;
    /** A "?" after the title that opens this */
    help?: { label: string; content: ReactNode };
    /** At the right of the title bar */
    actions?: ReactNode;
    children: ReactNode;
    sx?: SxProps<Theme>;
    ref?: Ref<HTMLElement>;
    /** For whoever needs to find the card: a capture script, a test */
    [dataAttribute: `data-${string}`]: string | undefined;
}

/**
 * A card in the game's look: a title bar (a lighter band with the heading, its help and the card's actions), over the
 * dark body. A section of the page, named by its heading.
 */
export function Panel({ title, level = 2, id, focusable_title_id, help, actions, children, sx, ref, ...data }: PanelProps) {
    const made_up_id = useId();
    const title_id = focusable_title_id ?? `${id ?? made_up_id}-title`;
    return (
        <Paper
            ref={ref as Ref<HTMLDivElement> | undefined}
            variant="outlined"
            component="section"
            aria-labelledby={title_id}
            sx={[{ mb: 2 }, ...(Array.isArray(sx) ? sx : [sx])]}
            {...data}
        >
            <TitleBar component="header" title={title} title_id={title_id} level={level} focusable={Boolean(focusable_title_id)} help={help} actions={actions}
                variant={level === 2 ? 'h6' : level === 3 ? 'subtitle1' : 'subtitle2'} title_sx={{ fontWeight: 600 }} sx={{
                    minHeight: 40,
                    px: 2,
                    py: 0.5,
                    bgcolor: (theme: Theme) => themeTokens(theme).surface.titleBar,
                    borderBottom: (theme: Theme) => `1px solid ${themeTokens(theme).surface.inset}`,
                }} />
            <Box sx={{ p: 2 }}>{children}</Box>
        </Paper>
    );
}

interface PanelSectionProps {
    title: string;
    /** 3 for a section of a card, 4 for a part of a section */
    level: 3 | 4;
    compact?: boolean;
    /** A "?" after the title that opens this */
    help?: { label: string; content: ReactNode };
    /** At the right of the heading */
    actions?: ReactNode;
    children?: ReactNode;
    sx?: SxProps<Theme>;
    ref?: Ref<HTMLElement>;
    /** The focus comes into the section, or moves within it (React's focus events bubble) */
    onFocus?: FocusEventHandler<HTMLElement>;
    onBlur?: FocusEventHandler<HTMLElement>;
    /** For whoever needs to find the section: a capture script, a test */
    [dataAttribute: `data-${string}`]: string | undefined;
}

/**
 * A section inside a card: a bold heading, then the help and the section's actions, then its rows. A section (h3) has a
 * rule under its heading; a part of one (h4) is smaller, grey and has none, so the two read apart and their rules do not
 * stack. No band of its own, so the card's title bar stays the one band. A section of the page, named by its heading.
 */
export function PanelSection({ title, level, compact = false, help, actions, children, sx, ref, onFocus, onBlur, ...data }: PanelSectionProps) {
    const title_id = `${useId()}-title`;
    const part = compact || level === 4;
    return (
        <Box
            ref={ref}
            component="section"
            aria-labelledby={title_id}
            sx={[{ mb: part ? 0.75 : 1, '&:last-child': { mb: 0 } }, ...(Array.isArray(sx) ? sx : [sx])]}
            onFocus={onFocus}
            onBlur={onBlur}
            {...data}
        >
            <TitleBar title={title} title_id={title_id} level={level} help={help} actions={actions} variant={part ? 'subtitle2' : 'subtitle1'}
                title_sx={part ? { fontWeight: 600, color: 'text.secondary' } : { fontWeight: 700, fontSize: '1.0625rem' }} sx={{
                    minHeight: 32,
                    mb: 0.5,
                    borderBottom: part ? 'none' : (theme: Theme) => `1px solid ${themeTokens(theme).control.edge}`,
                }} />
            {children}
        </Box>
    );
}

/** A card's or a section's heading, its help after it and its actions at the right, wrapping under it when they do not fit */
function TitleBar({ component = 'div', title, title_id, level, focusable = false, variant, title_sx, help, actions, sx }: {
    component?: 'header' | 'div'; title: string; title_id: string; level: 2 | 3 | 4; focusable?: boolean;
    variant: 'h6' | 'subtitle1' | 'subtitle2'; title_sx: SxProps<Theme>;
    help?: { label: string; content: ReactNode }; actions?: ReactNode; sx: SxProps<Theme>;
}) {
    return <Box component={component} sx={[{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }, ...(Array.isArray(sx) ? sx : [sx])]}>
        {/* the level is set: the theme makes a subtitle a paragraph */}
        <Typography id={title_id} tabIndex={focusable ? -1 : undefined} component={`h${level}`} variant={variant} sx={title_sx}>
            {title}
        </Typography>
        {help && <HelpButton label={help.label}>{help.content}</HelpButton>}
        {actions && <Box sx={{ ml: 'auto', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>{actions}</Box>}
    </Box>;
}
