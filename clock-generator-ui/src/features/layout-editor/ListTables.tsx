import { memo, useState, type ReactNode } from 'react';
import { Box, Button, ToggleButton, ToggleButtonGroup } from '@mui/material';
import Add from '@mui/icons-material/Add';
import ArrowDropDown from '@mui/icons-material/ArrowDropDown';
import { entriesOf, useBuildEditor, useEditorParts } from './editorPart';
import { listedOf } from './model/entities';
import { ReadStatusNotice } from './EditorPicture';
import { AddEntityTray } from './placing/AddEntityTray';

const BAR_BUTTON = { py: 0.5, px: 1.25, fontSize: 13.5, minHeight: 32, textTransform: 'none', whiteSpace: 'nowrap' } as const;

/**
 * What List shows beside the picture: the tables that the parts give, and the register while there are none. It is not
 * drawn again while the picture moves.
 */
export const ListTables = memo(function ListTables({ chosen, onChoose, register }: { /** The key of the open table */ chosen: string | null; onChoose: (key: string) => void; register: ReactNode }) {
    const { entities, tool, undo, redo, can_undo, can_redo } = useBuildEditor();
    const parts = useEditorParts();
    const top = entriesOf(parts, part => part.register_top);
    const tables = entriesOf(parts, part => part.tables).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const added = entriesOf(parts, part => part.tools).filter(({ adds }) => adds);
    const [adding, setAdding] = useState(false);
    // an empty build has nothing to list: the register says how to begin
    const open = entities.length === 0 ? undefined : tables.find(({ key }) => key === chosen) ?? tables[0];
    const Table = open?.content;
    return <>
        {top.map(piece => <piece.content key={piece.key} />)}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, px: 1, py: 0.75, minHeight: 46, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-frame)' }}>
            {open && <ToggleButtonGroup size="small" exclusive value={open.key} onChange={(_, key: string | null) => { if (key !== null) onChoose(key); }} aria-label="What the list shows">
                {tables.map(table => <ToggleButton key={table.key} value={table.key} sx={BAR_BUTTON}>
                    {table.kinds ? `${table.label} (${listedOf(entities, table.kinds).length})` : <>{table.label}{table.badge && <table.badge />}</>}
                </ToggleButton>)}
            </ToggleButtonGroup>}
            <Box sx={{ flex: 1 }} />
            {/* what is chosen here is only in hand: a click in the picture beside the table places it */}
            {open && added.length > 0 && <ToggleButton value="add" size="small" selected={adding || added.some(({ key }) => key === tool)} aria-expanded={adding} onClick={() => setAdding(!adding)} sx={BAR_BUTTON}>
                <Add sx={{ fontSize: 16, mr: 0.5 }} />Add entity<ArrowDropDown sx={{ fontSize: 18, mr: -0.5 }} />
            </ToggleButton>}
            <Button size="small" color="inherit" onClick={undo} disabled={!can_undo} sx={{ textTransform: 'none' }}>Undo</Button>
            <Button size="small" color="inherit" onClick={redo} disabled={!can_redo} sx={{ textTransform: 'none' }}>Redo</Button>
        </Box>
        {open && adding && <AddEntityTray tools={added} />}
        <ReadStatusNotice />
        {Table ? <Box data-list-table={open.key} sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}><Table /></Box> : register}
    </>;
});
