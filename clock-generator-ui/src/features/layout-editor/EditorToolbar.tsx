import { useState, type ReactNode } from 'react';
import { Box, Button, ToggleButton, Typography } from '@mui/material';
import Add from '@mui/icons-material/Add';
import ArrowDropDown from '@mui/icons-material/ArrowDropDown';
import NearMe from '@mui/icons-material/NearMe';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { entriesOf, useEditor, useEditorParts } from './editorPart';
import { canUseCommand, canUseTool, touchHeight, WIDER_SCREEN_MESSAGE } from './narrow';
import { LayersMenu } from './pictureLayers/LayersMenu';
import { AddEntityTray } from './placing/AddEntityTray';

const BAR_BUTTON = { py: 0.5, px: 1.25, fontSize: 13.5, minHeight: touchHeight(32), whiteSpace: 'nowrap' } as const;

function BarToggle({ value, on, disabled, onClick, children, ...aria }: { value: string; on: boolean; disabled?: boolean; onClick: () => void; children: ReactNode; 'aria-expanded'?: boolean }) {
    return <ToggleButton value={value} selected={on} disabled={disabled} size="small" onClick={onClick} sx={BAR_BUTTON} {...aria}>{children}</ToggleButton>;
}

/** The bar above the picture, and under it what Add entity offers */
export function EditorToolbar() {
    const editor = useEditor();
    const parts = useEditorParts();
    const { narrow } = editor;
    const tools = entriesOf(parts, part => part.tools);
    const added = tools.filter(tool => tool.adds);
    const can_add = canUseCommand('add-entity', narrow);
    const can_turn = canUseCommand('turn', narrow);
    const in_hand = tools.find(tool => tool.key === editor.tool) ?? null;
    const is_empty = editor.entities.length === 0;
    // open on an empty grid until the user closes it, and closed on any other until the user opens it
    const [wanted, setWanted] = useState<{ open: boolean; on_empty: boolean } | null>(null);
    const adding = can_add && (wanted?.on_empty === is_empty ? wanted.open : is_empty);
    const nothing = editor.selection.size === 0;
    const plain = (label: string, onClick: () => void, disabled: boolean) => (
        <Button key={label} size="small" color="inherit" onClick={onClick} disabled={disabled} sx={{ ...BAR_BUTTON, textTransform: 'none', minWidth: 0 }}>{label}</Button>
    );
    return <>
        <Box role="toolbar" aria-label="Edit the layout" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, px: 1.25, py: 0.75, minHeight: 46, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-frame)' }}>
            <BarToggle value="select" on={editor.tool === null} onClick={() => editor.takeTool(null)}><NearMe sx={{ fontSize: 16, mr: 0.75 }} />Select</BarToggle>
            {can_add && <BarToggle value="add" on={adding || in_hand?.adds === true} aria-expanded={adding} onClick={() => setWanted({ open: !adding, on_empty: is_empty })}>
                {in_hand?.adds && in_hand.icon ? <Box component="span" sx={{ display: 'inline-flex', mr: 0.75 }}><FactorioIcon name={in_hand.icon} size={18} alt="" /></Box> : <Add sx={{ fontSize: 16, mr: 0.5 }} />}
                Add entity<ArrowDropDown sx={{ fontSize: 18, mr: -0.5 }} />
            </BarToggle>}
            {tools.filter(tool => !tool.adds && canUseTool(tool, narrow)).map(({ key, label, icon, needs_entities }) => (
                <BarToggle key={key} value={key} on={editor.tool === key} disabled={needs_entities && is_empty} onClick={() => editor.takeTool(editor.tool === key ? null : key)}>
                    {icon && <Box component="span" sx={{ display: 'inline-flex', mr: 0.75 }}><FactorioIcon name={icon} size={18} alt="" /></Box>}{label}
                </BarToggle>
            ))}
            <LayersMenu />
            {entriesOf(parts, part => part.bar_controls).map(control => <control.content key={control.key} />)}
            <Box sx={{ flex: 1 }} />
            {plain('Undo', editor.undo, !editor.can_undo)}
            {plain('Redo', editor.redo, !editor.can_redo)}
            {can_turn && plain('Turn', () => editor.turn(), in_hand === null && nothing)}
            {plain('Remove', editor.remove, nothing)}
        </Box>
        {adding && <AddEntityTray tools={added} />}
        {narrow && !is_empty && <Typography variant="caption" color="textSecondary" data-wider-screen-note="" sx={{ display: 'block', px: 1.5, py: 0.5, bgcolor: 'var(--studio-ruler)', borderBottom: '1px solid var(--studio-frame)' }}>{WIDER_SCREEN_MESSAGE}</Typography>}
    </>;
}
