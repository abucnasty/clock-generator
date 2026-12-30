import { useState, type ReactNode } from 'react';
import { Box, Button, ToggleButton, ToggleButtonGroup } from '@mui/material';
import { entriesOf, useEditor, useEditorParts } from './editorPart';

/** What List shows beside the picture: the tables that the parts give, and the register while there are none */
export function ListTables({ register }: { register: ReactNode }) {
    const { entities, undo, redo, can_undo, can_redo } = useEditor();
    const tables = entriesOf(useEditorParts(), part => part.tables);
    const [chosen, setChosen] = useState<string | null>(null);
    // an empty build has nothing to list: the register says how to begin
    const open = entities.length === 0 ? undefined : tables.find(({ key }) => key === chosen) ?? tables[0];
    const Table = open?.content;
    return <>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, px: 1, py: 0.75, minHeight: 46, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-frame)' }}>
            {open && <ToggleButtonGroup size="small" exclusive value={open.key} onChange={(_, key: string | null) => { if (key !== null) setChosen(key); }} aria-label="What the list shows">
                {tables.map(({ key, label }) => <ToggleButton key={key} value={key}>{label}</ToggleButton>)}
            </ToggleButtonGroup>}
            <Box sx={{ flex: 1 }} />
            <Button size="small" color="inherit" onClick={undo} disabled={!can_undo} sx={{ textTransform: 'none' }}>Undo</Button>
            <Button size="small" color="inherit" onClick={redo} disabled={!can_redo} sx={{ textTransform: 'none' }}>Redo</Button>
        </Box>
        {Table ? <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}><Table /></Box> : register}
    </>;
}
