import Check from '@mui/icons-material/Check';
import ContentCopy from '@mui/icons-material/ContentCopy';
import Download from '@mui/icons-material/Download';
import Link from '@mui/icons-material/Link';
import MenuBook from '@mui/icons-material/MenuBook';
import RestartAlt from '@mui/icons-material/RestartAlt';
import Science from '@mui/icons-material/Science';
import Tune from '@mui/icons-material/Tune';
import Upload from '@mui/icons-material/Upload';
import { Divider, ListItemIcon, ListItemText, Menu, MenuItem } from '@mui/material';
import type { RefObject } from 'react';
import type { Config } from 'clock-generator/browser';
import { BUTTON_NAMES } from '@/utils/a11yLabels';
import { useDisplayPreferences } from '@/hooks/useDisplayPreferences';
import { THEME_CHOICES } from './configImportExportHelpers';
import type { ToolsMenuItem } from './configImportExportHelpers';

interface ConfigImportExportMenuProps {
    menu_anchor_el: HTMLElement | null;
    menu_open: boolean;
    menu_button_ref: RefObject<HTMLButtonElement | null>;
    compact_toolbar: boolean;
    config: Config | null;
    check_disabled?: boolean;
    tools_menu_items: ToolsMenuItem[];
    onCheckOnly?: () => void;
    onOpenResearchProfiles?: () => void;
    onInstall?: () => void;
    handleMenuClose: () => void;
    handleMenuImport: () => void;
    handleMenuExport: () => void;
    handleMenuCopyConfiguration: () => void;
    handleMenuShare: () => void;
    handleMenuResearchProfiles: () => void;
    handleMenuExamples: () => void;
    handleMenuGettingStarted: () => void;
    handleMenuReset: () => void;
}

export function ConfigImportExportMenu({
    menu_anchor_el, menu_open, menu_button_ref, compact_toolbar, config, check_disabled, tools_menu_items,
    onCheckOnly, onOpenResearchProfiles, onInstall,
    handleMenuClose, handleMenuImport, handleMenuExport, handleMenuCopyConfiguration, handleMenuShare,
    handleMenuResearchProfiles, handleMenuExamples, handleMenuGettingStarted, handleMenuReset,
}: ConfigImportExportMenuProps) {
    const { scheme, setScheme } = useDisplayPreferences();
    return (
        <Menu
            anchorEl={menu_anchor_el}
            open={menu_open}
            onClose={handleMenuClose}
            anchorOrigin={{
                vertical: 'bottom',
                horizontal: 'right',
            }}
            transformOrigin={{
                vertical: 'top',
                horizontal: 'right',
            }}
            // The sticky header keeps the opener in place without locking page scrolling.
            disableScrollLock
            slotProps={{
                paper: { role: 'region', 'aria-label': BUTTON_NAMES.moreOptions },
                list: { 'aria-label': BUTTON_NAMES.moreOptions },
            }}
        >
            {compact_toolbar && onCheckOnly && <MenuItem disabled={check_disabled}
                onClick={() => { handleMenuClose(); onCheckOnly(); }}>
                <ListItemIcon><Check fontSize="small" /></ListItemIcon>
                <ListItemText>Check only</ListItemText>
            </MenuItem>}
            {compact_toolbar && onCheckOnly && <Divider />}
            <MenuItem onClick={handleMenuImport}>
                <ListItemIcon>
                    <Upload fontSize="small" />
                </ListItemIcon>
                <ListItemText>Open configuration file…</ListItemText>
            </MenuItem>
            <MenuItem onClick={handleMenuExport} disabled={!config}>
                <ListItemIcon>
                    <Download fontSize="small" />
                </ListItemIcon>
                <ListItemText>Save configuration file</ListItemText>
            </MenuItem>
            <MenuItem onClick={handleMenuCopyConfiguration} disabled={!config}>
                <ListItemIcon>
                    <ContentCopy fontSize="small" />
                </ListItemIcon>
                <ListItemText>Copy configuration</ListItemText>
            </MenuItem>
            <MenuItem onClick={handleMenuShare} disabled={!config}>
                <ListItemIcon>
                    <Link fontSize="small" />
                </ListItemIcon>
                <ListItemText>Copy share link</ListItemText>
            </MenuItem>
            {onOpenResearchProfiles && <MenuItem onClick={handleMenuResearchProfiles}>
                <ListItemIcon>
                    <Tune fontSize="small" />
                </ListItemIcon>
                <ListItemText>Research profiles…</ListItemText>
            </MenuItem>}
            <Divider />
            <MenuItem onClick={handleMenuExamples}>
                <ListItemIcon>
                    <Science fontSize="small" />
                </ListItemIcon>
                <ListItemText>Try an example…</ListItemText>
            </MenuItem>
            <MenuItem onClick={handleMenuGettingStarted}>
                <ListItemIcon>
                    <MenuBook fontSize="small" />
                </ListItemIcon>
                <ListItemText>Getting started</ListItemText>
            </MenuItem>
            {onInstall && <MenuItem onClick={() => { handleMenuClose(); onInstall(); }}>
                <ListItemIcon><MenuBook fontSize="small" /></ListItemIcon>
                <ListItemText>Install guide</ListItemText>
            </MenuItem>}
            {/* one by one, not in a Fragment: the Menu reads its children for the keyboard */}
            {tools_menu_items.map(item => (
                <MenuItem
                    key={item.key}
                    role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                    aria-checked={item.checked}
                    onClick={() => {
                        handleMenuClose();
                        item.onClick(menu_button_ref.current);
                    }}
                >
                    <ListItemIcon>{item.icon}</ListItemIcon>
                    <ListItemText>{item.label}</ListItemText>
                    {item.checked && <Check fontSize="small" aria-hidden sx={{ ml: 2 }} />}
                </MenuItem>
            ))}
            <Divider />
            {THEME_CHOICES.map(choice => (
                <MenuItem
                    key={choice.scheme}
                    role="menuitemradio"
                    aria-checked={scheme === choice.scheme}
                    onClick={() => {
                        setScheme(choice.scheme);
                        handleMenuClose();
                    }}
                >
                    <ListItemIcon><choice.icon fontSize="small" /></ListItemIcon>
                    <ListItemText>{choice.label}</ListItemText>
                    {scheme === choice.scheme && <Check fontSize="small" aria-hidden sx={{ ml: 2 }} />}
                </MenuItem>
            ))}
            <Divider />
            {/* in the error text red (TEXT.error), 4.5:1 on the menu when hovered or focused: it throws the build away (Undo brings it back) */}
            <MenuItem onClick={handleMenuReset} sx={{ color: 'error.light' }}>
                <ListItemIcon sx={{ color: 'inherit' }}>
                    <RestartAlt fontSize="small" />
                </ListItemIcon>
                <ListItemText>Reset configuration</ListItemText>
            </MenuItem>
        </Menu>
    );
}
