import { useState } from 'react';
import { Box, ToggleButton } from '@mui/material';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { useBuildEditor, type EditorTool } from '../editorPart';

const ROW = { display: 'flex', flexWrap: 'wrap', gap: 0.5, px: 1.25, py: 0.5, borderBottom: '1px solid var(--studio-frame)' } as const;
const GROUP_BUTTON = { border: 0, flexDirection: 'column', px: 1.25, py: 0.5, fontSize: 12, lineHeight: 1.3 } as const;
const ENTRY_BUTTON = { border: 0, gap: 0.75, px: 1, py: 0.25, minHeight: { md: 32 }, fontSize: 13, textTransform: 'none' } as const;

/** What Add entity offers: the groups in a row, and under it the entries of the open one. An entry without a group stands in the row itself. */
export function AddEntityTray({ tools }: { tools: readonly EditorTool[] }) {
    const { tool, takeTool } = useBuildEditor();
    const [open, setOpen] = useState<string | null>(null);
    const take = (key: string) => takeTool(tool === key ? null : key);
    const groups = new Map<string, { icon: string; entries: EditorTool[] }>();
    for (const entry of tools) {
        if (entry.group === undefined) continue;
        const { label, icon } = entry.group;
        const group = groups.get(label);
        if (group === undefined) groups.set(label, { icon, entries: [entry] });
        else group.entries.push(entry);
    }
    const entries = open === null ? undefined : groups.get(open)?.entries;
    return <>
        <Box role="group" aria-label="Add entity" sx={{ ...ROW, bgcolor: 'var(--studio-ruler)' }}>
            {[...groups].map(([label, { icon, entries }]) => (
                <ToggleButton key={label} value={label} size="small" selected={open === label || entries.some(({ key }) => key === tool)} aria-expanded={open === label} onClick={() => setOpen(open === label ? null : label)} sx={GROUP_BUTTON}>
                    <FactorioIcon name={icon} size={26} alt="" />{label}
                </ToggleButton>
            ))}
            {tools.filter(({ group }) => group === undefined).map(({ key, label, icon }) => (
                <ToggleButton key={key} value={key} size="small" selected={tool === key} onClick={() => take(key)} sx={GROUP_BUTTON}>
                    {icon && <FactorioIcon name={icon} size={26} alt="" />}{label}
                </ToggleButton>
            ))}
        </Box>
        {entries && <Box role="group" aria-label={open!} sx={{ ...ROW, bgcolor: 'var(--studio-bar)' }}>
            {entries.map(({ key, label, icon }) => (
                <ToggleButton key={key} value={key} size="small" selected={tool === key} onClick={() => take(key)} sx={ENTRY_BUTTON}>
                    {icon && <FactorioIcon name={icon} size={22} alt="" />}{label}
                </ToggleButton>
            ))}
        </Box>}
    </>;
}
