import { useEffect, useState } from 'react';
import { Box, IconButton, Tooltip, Typography } from '@mui/material';
import KeyboardOutlined from '@mui/icons-material/KeyboardOutlined';
import { AppDialog } from '@/controls/AppDialog';
import { canUseCommand, useIsNarrow } from '../narrow';
import { SHORTCUT_GROUPS } from './keyList';
import { subscribeKeyboardShortcuts, toggleKeyboardShortcuts } from './shortcutsBus';

const KBD = {
    display: 'inline-block',
    px: 0.75,
    py: 0.25,
    borderRadius: 0.75,
    fontFamily: 'monospace',
    fontSize: 12.5,
    fontWeight: 600,
    whiteSpace: 'nowrap',
    bgcolor: 'var(--studio-ruler)',
    border: '1px solid var(--studio-control)',
} as const;

/** Mounted as an overlay in every view (Layout, List, Diagram) so `?` always opens the list */
export function KeyboardShortcutsHost() {
    const [open, setOpen] = useState(false);
    const narrow = useIsNarrow();

    useEffect(() => subscribeKeyboardShortcuts(() => setOpen(current => !current)), []);

    if (!open) return null;
    const groups = SHORTCUT_GROUPS
        .map(group => ({ ...group, entries: group.entries.filter(entry => entry.command === undefined || canUseCommand(entry.command, narrow)) }))
        .filter(group => group.entries.length > 0);
    return <AppDialog onClose={() => setOpen(false)} title="Keyboard shortcuts"
        description="No shortcut runs while a text field, a picker or a dialog has focus. Browser shortcuts with Ctrl or Cmd stay with the browser, except select all and Undo/Redo below."
        cancel="Close" close_button max_width="md" dividers>
        <Box sx={{ display: 'grid', gap: 1.75 }}>
            {groups.map(group => <Box key={group.title} component="section" aria-label={group.title}>
                <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700, pb: 0.25, mb: 0.5, borderBottom: '1px solid', borderColor: 'divider' }}>
                    {group.title}
                </Typography>
                <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'auto minmax(0, 1fr)' }, columnGap: 2, rowGap: 0.5, alignItems: 'baseline' }}>
                    {group.entries.map(entry => <Box key={entry.keys} sx={{ display: 'contents' }}>
                        <Box component="dt" sx={{ m: 0 }}>
                            <Box component="kbd" sx={KBD}>{entry.keys}</Box>
                        </Box>
                        <Box component="dd" sx={{ m: 0, fontSize: 14 }}>
                            {narrow && entry.narrow_does ? entry.narrow_does : entry.does}
                            {entry.where && <Box component="span" sx={{ color: 'text.secondary', ml: 0.75, fontSize: 12.5 }}>({entry.where})</Box>}
                        </Box>
                    </Box>)}
                </Box>
            </Box>)}
        </Box>
    </AppDialog>;
}

/** Compact toolbar button opening the list of keyboard shortcuts (also toggled by `?` in the picture) */
export function KeyboardShortcutsButton() {
    return <Tooltip title="Keyboard shortcuts (?)">
        <IconButton size="small" color="inherit" aria-label="Keyboard shortcuts" aria-haspopup="dialog"
            onClick={() => toggleKeyboardShortcuts()} sx={{ display: { xs: 'none', md: 'inline-flex' }, width: 32, height: 32 }}>
            <KeyboardOutlined fontSize="small" />
        </IconButton>
    </Tooltip>;
}
