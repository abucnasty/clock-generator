import Add from '@mui/icons-material/Add';
import ArrowDropDown from '@mui/icons-material/ArrowDropDown';
import Check from '@mui/icons-material/Check';
import ContentCopy from '@mui/icons-material/ContentCopy';
import DeleteOutline from '@mui/icons-material/DeleteOutlineOutlined';
import Download from '@mui/icons-material/Download';
import Edit from '@mui/icons-material/Edit';
import FolderOpen from '@mui/icons-material/FolderOpen';
import Undo from '@mui/icons-material/Undo';
import WarningAmber from '@mui/icons-material/WarningAmber';
import {
    Box,
    Button,
    Divider,
    IconButton,
    ListItemIcon,
    ListItemText,
    ListSubheader,
    Menu,
    MenuItem,
    Tooltip,
    useMediaQuery,
    useTheme,
} from '@mui/material';
import { useCallback, useEffect, useRef, useState, type Ref } from 'react';
import { BUILDS_HEADING, REFUSED_BUILD_DOWNLOAD, REFUSED_BUILD_REMOVE, REMOVED_BUILD_UNDO } from '@/utils/buildLibrary';
import type { RefusedBuild } from './libraryTypes';

interface BuildRow {
    id: string;
    title: string;
    /** The recipe's name under a name of the player's own; null otherwise */
    secondary: string | null;
    /** Why it is not opened: listed with Download and Remove instead, or with Undo once it is removed; null or absent otherwise */
    refused?: RefusedBuild | null;
}

interface BuildSwitcherProps {
    /** The switcher's button, for focus to go to when a dialog without an opener closes */
    ref?: Ref<HTMLButtonElement>;
    /** Most recently opened first */
    builds: BuildRow[];
    current_id: string;
    current_title: string;
    onOpen: (id: string) => void;
    onNew: () => void;
    onDuplicate: () => void;
    onRename: () => void;
    onDelete: () => void;
    /** Download of a refused build: its saved text as a file */
    onDownloadRefused?: (id: string) => void;
    /** Remove of a refused build */
    onRemoveRefused?: (id: string) => void;
    /** Undo of a removed build */
    onUndoRemoved?: (id: string) => void;
    /** A newer version of the site wrote the list of builds: what would change it is off */
    read_only?: boolean;
}

/**
 * Your builds, in the app bar after the title: the open build's name, which opens a menu of the builds and of New,
 * Duplicate, Rename and Delete build. Below 600px it is an icon button, with the name in its accessible name. A saved
 * build that is not opened comes last, with the reason, Download and Remove, and stays there with Undo once it is removed.
 */
export function BuildSwitcher({ ref, builds, current_id, current_title, onOpen, onNew, onDuplicate, onRename, onDelete, onDownloadRefused, onRemoveRefused, onUndoRemoved,
    read_only = false }: BuildSwitcherProps) {
    const wide = useMediaQuery(useTheme().breakpoints.up('sm'));
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const open = anchor !== null;
    const [tooltip_open, setTooltipOpen] = useState(false);
    const effective_tooltip_open = tooltip_open && !open;
    // ArrowUp opens the menu on its last item, as a menu button does
    const [from_end, setFromEnd] = useState(false);
    const close = useCallback(() => setAnchor(null), []);
    // The full-name tooltip stays inside the banner, anchored below all its controls.
    const button_ref = useRef<HTMLButtonElement | null>(null);
    const container = useCallback(() => button_ref.current?.closest('header') ?? document.body, []);
    const setButton = useCallback((element: HTMLButtonElement | null) => {
        button_ref.current = element;
        if (typeof ref === 'function') ref(element);
        else if (ref) ref.current = element;
    }, [ref]);

    // Keep hover help readable while the pointer crosses the header to its tooltip below. Resolve the header on
    // every render so a replaced header/trigger loses its listener too; no listener remains while the menu is open.
    useEffect(() => {
        if (!effective_tooltip_open) return;
        const header = button_ref.current?.closest('header');
        if (!header) return;
        const leaveHeader = () => {
            if (!button_ref.current?.matches(':focus-visible')) setTooltipOpen(false);
        };
        header.addEventListener('mouseleave', leaveHeader);
        return () => header.removeEventListener('mouseleave', leaveHeader);
    });

    // after MUI has focused the first item
    useEffect(() => {
        if (!open || !from_end) return;
        const timer = window.setTimeout(() => {
            const items = document.querySelectorAll<HTMLElement>(`[role="menu"][aria-label="${BUILDS_HEADING}"] [role^="menuitem"]:not(.Mui-disabled)`);
            items[items.length - 1]?.focus();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [open, from_end]);

    const run = (action: () => void) => () => {
        close();
        action();
    };
    const pick = (id: string) => () => {
        close();
        if (id !== current_id) onOpen(id);
    };

    const name = `Build: ${current_title}`;
    const button_props = {
        ref: setButton,
        color: 'inherit' as const,
        onClick: (event: React.MouseEvent<HTMLElement>) => {
            setFromEnd(false);
            setAnchor(event.currentTarget);
        },
        // a menu button opens on the arrow keys too
        onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                setFromEnd(event.key === 'ArrowUp');
                setAnchor(event.currentTarget);
            }
        },
        'aria-label': name,
        'aria-haspopup': 'menu' as const,
        'aria-expanded': open,
    };

    return (
        <>
            {/* Keep the full name inside the banner, below all its controls, even when this button is icon-only. */}
            <Tooltip
                title={`${BUILDS_HEADING}: ${current_title}`}
                describeChild
                open={effective_tooltip_open}
                onOpen={() => setTooltipOpen(true)}
                onClose={(event) => {
                    // Escape, blur and touch end still close normally. Only mouseleave waits for the pointer to
                    // leave the owning header (including its interactive tooltip), or the trigger to lose focus.
                    if (event.type === 'mouseleave' && (container().matches(':hover') || button_ref.current?.matches(':focus-visible'))) return;
                    setTooltipOpen(false);
                }}
                placement="bottom"
                slotProps={{ popper: {
                    disablePortal: true,
                    anchorEl: container,
                    modifiers: [
                        { name: 'flip', enabled: false },
                        { name: 'preventOverflow', options: { mainAxis: true, altAxis: false } },
                    ],
                } }}
            >
                {wide ? (
                    <Button
                        {...button_props}
                        variant="text"
                        size="small"
                        startIcon={<FolderOpen />}
                        endIcon={<ArrowDropDown />}
                        sx={{ ml: 1, minWidth: 0, minHeight: { xs: 40, md: 0 }, flexShrink: 1, textTransform: 'none', fontSize: '1rem', fontWeight: 400 }}
                    >
                        <Box
                            component="span"
                            sx={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                maxWidth: { sm: '12ch', md: '20ch', lg: '32ch' },
                            }}
                        >
                            {current_title}
                        </Box>
                    </Button>
                ) : (
                    <IconButton {...button_props} size="small" sx={{ ml: 0.5, minWidth: 40, minHeight: 40 }}>
                        <FolderOpen />
                    </IconButton>
                )}
            </Tooltip>
            <Menu
                anchorEl={anchor}
                open={open}
                onClose={close}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
                transformOrigin={{ vertical: 'top', horizontal: 'left' }}
                disableScrollLock
                slotProps={{
                    list: { 'aria-label': BUILDS_HEADING },
                    paper: { role: 'region', 'aria-label': BUILDS_HEADING, sx: { maxWidth: 'min(28rem, calc(100vw - 32px))' } },
                }}
            >
                <ListSubheader sx={{ lineHeight: 2.5, bgcolor: 'background.paper' }}>{BUILDS_HEADING}</ListSubheader>
                {builds.map((build) => !build.refused && (
                    <MenuItem key={build.id} role="menuitemradio" aria-checked={build.id === current_id} onClick={pick(build.id)}>
                        <ListItemIcon>{build.id === current_id && <Check fontSize="small" />}</ListItemIcon>
                        <ListItemText
                            primary={build.title}
                            secondary={build.secondary}
                            slotProps={{ primary: { noWrap: true }, secondary: { noWrap: true } }}
                        />
                    </MenuItem>
                ))}
                <Divider />
                <MenuItem onClick={run(onNew)}>
                    <ListItemIcon>
                        <Add fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>New build</ListItemText>
                </MenuItem>
                <MenuItem onClick={run(onDuplicate)} disabled={read_only}>
                    <ListItemIcon>
                        <ContentCopy fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Duplicate build</ListItemText>
                </MenuItem>
                <MenuItem onClick={run(onRename)} disabled={read_only}>
                    <ListItemIcon>
                        <Edit fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Rename build…</ListItemText>
                </MenuItem>
                {/* in the error text red (TEXT.error), as Reset build: it throws the build away (Undo brings it back) */}
                <MenuItem onClick={run(onDelete)} disabled={read_only} sx={{ color: 'error.light' }}>
                    <ListItemIcon sx={{ color: 'inherit' }}>
                        <DeleteOutline fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>Delete build</ListItemText>
                </MenuItem>
                {/* last, since there can be many: the builds that open and the actions stay in reach */}
                {builds.some((build) => build.refused) && <Divider />}
                {builds.map((build) => build.refused && [
                    <Box key={build.id} role="presentation" sx={{ display: 'flex', alignItems: 'center', px: 2, pt: 0.75, gap: 2 }}>
                        <WarningAmber fontSize="small" sx={{ color: 'warning.main' }} />
                        <ListItemText
                            primary={build.title}
                            secondary={build.refused.sentence}
                            slotProps={{ primary: { noWrap: true } }}
                        />
                    </Box>,
                    <MenuItem key={`${build.id}-download`} dense onClick={run(() => onDownloadRefused?.(build.id))} sx={{ pl: 7 }}
                        aria-label={`${REFUSED_BUILD_DOWNLOAD} ${build.title}`}>
                        <ListItemIcon><Download fontSize="small" /></ListItemIcon>
                        <ListItemText>{REFUSED_BUILD_DOWNLOAD}</ListItemText>
                    </MenuItem>,
                    build.refused.removed
                        ? <MenuItem key={`${build.id}-undo`} dense onClick={run(() => onUndoRemoved?.(build.id))} sx={{ pl: 7 }}
                            aria-label={`${REMOVED_BUILD_UNDO} ${build.title}`}>
                            <ListItemIcon><Undo fontSize="small" /></ListItemIcon>
                            <ListItemText>{REMOVED_BUILD_UNDO}</ListItemText>
                        </MenuItem>
                        : <MenuItem key={`${build.id}-remove`} dense onClick={run(() => onRemoveRefused?.(build.id))} disabled={read_only}
                            sx={{ pl: 7, color: 'error.light' }} aria-label={`${REFUSED_BUILD_REMOVE} ${build.title}`}>
                            <ListItemIcon sx={{ color: 'inherit' }}><DeleteOutline fontSize="small" /></ListItemIcon>
                            <ListItemText>{REFUSED_BUILD_REMOVE}</ListItemText>
                        </MenuItem>,
                ])}
            </Menu>
        </>
    );
}
