import { Add } from '@mui/icons-material';
import { Box, Button, Menu, MenuItem, type ButtonProps } from '@mui/material';
import { cloneElement, type ReactElement, type ReactNode } from 'react';
import { useMenuAnchor } from '../hooks/useMenuAnchor';

/** The kinds a section can add, when it has more than one */
type AddMenuItems = { label: string; icon?: ReactNode; onSelect: () => void }[];

interface AddRowProps {
    /** What the row says, and what it is called: "Add chest" */
    label: string;
    onClick?: () => void;
    /** When there is more than one kind to add: the row opens a menu of them */
    menu?: AddMenuItems;
    /** For whoever needs to find the row: `data-row-add`, which a deleted row's focus falls back to */
    [dataAttribute: `data-${string}`]: string | undefined;
}

/**
 * An empty part of the build, folded to its Add action.
 */
export function AddRow({ label, onClick, menu, ...data }: AddRowProps) {
    const row = (
        <Button
            variant="text"
            color="inherit"
            size="small"
            startIcon={<Add />}
            onClick={onClick}
            sx={{
                justifyContent: 'flex-start',
                minHeight: 30,
                px: 1,
            }}
            {...data}
        >
            {label}
        </Button>
    );
    return menu ? <AddMenu label={label} items={menu} button={row} /> : row;
}

/**
 * A section's Add button, in its title bar. The first of a section's is marked `data-row-add`: the focus goes to it once
 * the section's last row is deleted.
 */
export function AddButton({ label, focus_target = true, ...button }: { label: string; focus_target?: boolean } & Omit<ButtonProps, 'children'>) {
    return <Button startIcon={<Add />} color="inherit" variant="text" size="small" data-row-add={focus_target ? '' : undefined} {...button}>
        {label}
    </Button>;
}

/** An `AddButton` that opens a menu of the kinds it adds */
export function AddMenuButton({ label, items, focus_target }: { label: string; items: AddMenuItems; focus_target?: boolean }) {
    return <AddMenu label={label} items={items} button={<AddButton label={label} focus_target={focus_target} />} />;
}

/** `button`, opening a menu named `label` of `items` */
function AddMenu({ label, items, button }: { label: string; items: AddMenuItems; button: ReactElement<ButtonProps> }) {
    const menu = useMenuAnchor();
    return <>
        {cloneElement(button, menu.button)}
        <Menu {...menu.menu} slotProps={{ list: { 'aria-label': label } }}>
            {items.map(item => <MenuItem key={item.label} onClick={menu.choose(item.onSelect)}>
                {item.icon}<Box component="span" sx={{ ml: item.icon ? 1 : 0 }}>{item.label}</Box>
            </MenuItem>)}
        </Menu>
    </>;
}
