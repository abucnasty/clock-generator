import { useState, type ReactNode } from 'react';
import { Box, Button, Checkbox, FormControlLabel, Popover, ToggleButton } from '@mui/material';
import Add from '@mui/icons-material/Add';
import ArrowDropDown from '@mui/icons-material/ArrowDropDown';
import Layers from '@mui/icons-material/Layers';
import NearMe from '@mui/icons-material/NearMe';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { POPOVER_MS } from '@/theme/tokens';
import { entriesOf, useEditor, useEditorParts, type EditorLayer } from './editorPart';

const BAR_BUTTON = { py: 0.5, px: 1.25, fontSize: 13.5, minHeight: 32, whiteSpace: 'nowrap' } as const;

function BarToggle({ value, on, onClick, children, ...aria }: { value: string; on: boolean; onClick: () => void; children: ReactNode; 'aria-expanded'?: boolean }) {
    return <ToggleButton value={value} selected={on} size="small" onClick={onClick} sx={BAR_BUTTON} {...aria}>{children}</ToggleButton>;
}

function LayersMenu({ layers }: { layers: readonly EditorLayer[] }) {
    const { layers_on, toggleLayer } = useEditor();
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    return <>
        <Button size="small" color="inherit" variant="outlined" startIcon={<Layers />} endIcon={<ArrowDropDown />} aria-haspopup="dialog" aria-expanded={anchor !== null}
            onClick={event => setAnchor(event.currentTarget)} sx={{ ...BAR_BUTTON, textTransform: 'none' }}>Layers</Button>
        <Popover open={anchor !== null} anchorEl={anchor} onClose={() => setAnchor(null)} transitionDuration={POPOVER_MS} anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            slotProps={{ paper: { role: 'dialog', 'aria-label': 'Layers', sx: { px: 2, py: 1, display: 'flex', flexDirection: 'column' } } }}>
            {layers.map(({ key, label }) => <FormControlLabel key={key} label={label} control={<Checkbox size="small" checked={layers_on.has(key)} onChange={() => toggleLayer(key)} />} />)}
        </Popover>
    </>;
}

/** The bar above the picture, and under it what Add entity offers */
export function EditorToolbar() {
    const editor = useEditor();
    const parts = useEditorParts();
    const tools = entriesOf(parts, part => part.tools);
    const added = tools.filter(tool => tool.adds);
    const layers = entriesOf(parts, part => part.layers).filter(layer => layer.label !== undefined);
    const in_hand = tools.find(tool => tool.key === editor.tool) ?? null;
    const is_empty = editor.entities.length === 0;
    // open on an empty grid until the user closes it, and closed on any other until the user opens it
    const [wanted, setWanted] = useState<{ open: boolean; on_empty: boolean } | null>(null);
    const adding = wanted?.on_empty === is_empty ? wanted.open : is_empty;
    const nothing = editor.selection.size === 0;
    const plain = (label: string, onClick: () => void, disabled: boolean) => (
        <Button key={label} size="small" color="inherit" onClick={onClick} disabled={disabled} sx={{ ...BAR_BUTTON, textTransform: 'none', minWidth: 0 }}>{label}</Button>
    );
    return <>
        <Box role="toolbar" aria-label="Edit the layout" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, px: 1.25, py: 0.75, minHeight: 46, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-frame)' }}>
            <BarToggle value="select" on={editor.tool === null} onClick={() => editor.takeTool(null)}><NearMe sx={{ fontSize: 16, mr: 0.75 }} />Select</BarToggle>
            <BarToggle value="add" on={adding || in_hand?.adds === true} aria-expanded={adding} onClick={() => setWanted({ open: !adding, on_empty: is_empty })}>
                {in_hand?.adds && in_hand.icon ? <Box component="span" sx={{ display: 'inline-flex', mr: 0.75 }}><FactorioIcon name={in_hand.icon} size={18} alt="" /></Box> : <Add sx={{ fontSize: 16, mr: 0.5 }} />}
                Add entity<ArrowDropDown sx={{ fontSize: 18, mr: -0.5 }} />
            </BarToggle>
            {tools.filter(tool => !tool.adds).map(({ key, label, icon }) => (
                <BarToggle key={key} value={key} on={editor.tool === key} onClick={() => editor.takeTool(editor.tool === key ? null : key)}>
                    {icon && <Box component="span" sx={{ display: 'inline-flex', mr: 0.75 }}><FactorioIcon name={icon} size={18} alt="" /></Box>}{label}
                </BarToggle>
            ))}
            {layers.length > 0 && <LayersMenu layers={layers} />}
            {entriesOf(parts, part => part.bar_controls).map(control => <control.content key={control.key} />)}
            <Box sx={{ flex: 1 }} />
            {plain('Undo', editor.undo, !editor.can_undo)}
            {plain('Redo', editor.redo, !editor.can_redo)}
            {plain('Turn', editor.turn, in_hand === null && nothing)}
            {plain('Remove', editor.remove, nothing)}
        </Box>
        {adding && <Box role="group" aria-label="Add entity" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, px: 1.25, py: 0.5, bgcolor: 'var(--studio-ruler)', borderBottom: '1px solid var(--studio-frame)' }}>
            {added.map(({ key, label, icon }) => (
                <ToggleButton key={key} value={key} size="small" selected={editor.tool === key} onClick={() => editor.takeTool(editor.tool === key ? null : key)}
                    sx={{ border: 0, flexDirection: 'column', px: 1.25, py: 0.5, fontSize: 12, lineHeight: 1.3 }}>
                    {icon && <FactorioIcon name={icon} size={26} alt="" />}{label}
                </ToggleButton>
            ))}
        </Box>}
    </>;
}
