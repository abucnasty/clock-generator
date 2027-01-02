import { Box, Button, ToggleButton, Typography } from '@mui/material';
import { ActionLink } from '@/controls/ActionLink';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { EMPTY_START_ATTRIBUTE } from '@/utils/introCard';
import { entriesOf, useBuildEditor, useEditorParts } from './editorPart';
import { canUseCommand, WIDER_SCREEN_MESSAGE } from './narrow';
import { FIRST_MACHINES } from './placing/palette';

/** What an empty grid offers to begin with */
function EmptyRegister({ onPaste, onTryExample }: { onPaste: () => void; onTryExample: () => void }) {
    const { tool, takeTool, narrow } = useBuildEditor();
    if (!canUseCommand('add-entity', narrow)) {
        return <Box sx={{ p: 2 }}>
            <Typography component="h2" variant="h6" tabIndex={-1} {...{ [EMPTY_START_ATTRIBUTE]: '' }} sx={{ fontWeight: 700 }}>Start with a blueprint</Typography>
            <Typography variant="body2" color="textSecondary" data-wider-screen-note="" sx={{ mt: 0.5 }}>{WIDER_SCREEN_MESSAGE}</Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.75, mt: 2 }}>
                <Button size="small" color="secondary" variant="contained" sx={{ textTransform: 'none' }} onClick={onPaste}>Paste from Factorio</Button>
                <ActionLink variant="body2" sx={{ fontWeight: 600 }} onClick={onTryExample}>Try an example</ActionLink>
            </Box>
        </Box>;
    }
    return <Box sx={{ p: 2 }}>
        <Typography component="h2" variant="h6" sx={{ fontWeight: 700 }}>Place the first machine</Typography>
        <Typography variant="body2" sx={{ mt: 0.5, mb: 1.25 }}>Choose a machine, then click a square on the grid.</Typography>
        <Box sx={{ display: 'grid', gap: 1.25 }}>
            {FIRST_MACHINES.map(({ key, label, icon }, index) => <ToggleButton key={key} value={key} selected={tool === key}
                {...(index === 0 ? { [EMPTY_START_ATTRIBUTE]: '' } : undefined)}
                onClick={() => takeTool(tool === key ? null : key)}
                sx={{ justifyContent: 'flex-start', gap: 1, minHeight: 54, color: 'text.primary' }}>
                <FactorioIcon name={icon!} size={32} alt="" /><Box component="span" sx={{ flex: 1, textAlign: 'left' }}>{label}</Box>{tool === key && <span>In hand</span>}
            </ToggleButton>)}
        </Box>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.75, mt: 2.5 }}>
            <Button size="small" color="inherit" variant="outlined" sx={{ textTransform: 'none' }} onClick={onPaste}>Paste from Factorio</Button>
            <ActionLink variant="body2" sx={{ fontWeight: 600 }} onClick={onTryExample}>Try an example</ActionLink>
        </Box>
    </Box>;
}

/** The entities of the build at the left of the picture, by the filter that is open */
export function Register({ filter, onFilterChange, onPaste, onTryExample }: { filter: string; onFilterChange: (key: string) => void; onPaste: () => void; onTryExample: () => void }) {
    const editor = useBuildEditor();
    const parts = useEditorParts();
    if (editor.entities.length === 0) return <EmptyRegister onPaste={onPaste} onTryExample={onTryExample} />;
    const filters = entriesOf(parts, part => part.register_filters).map(it => ({ ...it, number: it.count?.(editor) ?? null }))
        .filter(({ key, number }) => key !== 'drills' || number !== 0).sort((a, b) => a.order - b.order);
    const open = filters.find(({ key }) => key === filter) ?? filters[0];
    const Rows = open.content;
    return <>
        <Box role="group" aria-label="What the register lists" sx={{ position: 'sticky', top: 0, zIndex: 1, display: 'flex', flexWrap: 'wrap', gap: 0.25, px: 1, py: 0.5, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-frame)' }}>
            {filters.map(({ key, label, number }) => <ToggleButton key={key} value={key} size="small" selected={open.key === key} onClick={() => onFilterChange(key)}
                sx={{ px: 1, py: 0.25, minHeight: { md: 30 }, fontSize: 13, ...(open.key !== key && { borderColor: 'transparent' }) }}>
                {number === null ? label : `${label} (${number})`}
            </ToggleButton>)}
        </Box>
        <Rows />
    </>;
}
