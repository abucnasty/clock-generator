import { useId, useState } from 'react';
import { Box, Button, ButtonBase, Popover, Tab, Tabs, Typography } from '@mui/material';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import { TabBody } from '@/components/TabBody';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { POPOVER_MS } from '@/theme/tokens';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { tabProps } from '@/utils/tabIds';
import { countOf } from '@/utils/undoSnapshot';
import { entriesOf, useEditor, useEditorParts } from './editorPart';
import { EntityIcon } from './EntityIcon';
import { LookOnly } from './LookOnly';
import type { EditorEntity } from './model/entities';
import { overrideFieldId, overridesOf } from './model/overrides';
import { EntityOpenQuestions } from './questions/QuestionMark';
import { OutsideSectionNote } from './sections/SectionMark';
import { useEntityWords } from './useEntityWords';
import { useWarnings } from './useWarnings';

const CHIP = { px: 1, minHeight: 26, borderRadius: 1, bgcolor: 'var(--studio-panel)', fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 } as const;

/** The number of values set in place of calculated ones, with the way to the field of each */
function OverrideCount({ entity }: { entity: EditorEntity }) {
    const { openTab } = useEditor();
    const crafting_machines = useCraftingMachines();
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const [wanted, setWanted] = useState<string | null>(null);
    const overrides = overridesOf(entity, crafting_machines);
    if (overrides.length === 0) return null;
    return <>
        <ButtonBase aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={event => setAnchor(event.currentTarget)} sx={{ ...CHIP, color: 'info.main' }}>
            {countOf(overrides.length, 'override', 'overrides')}
        </ButtonBase>
        <Popover open={anchor !== null} anchorEl={anchor} onClose={() => setAnchor(null)} transitionDuration={POPOVER_MS} anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            // the field takes the focus once the popover has given it back
            slotProps={{ paper: { role: 'dialog', 'aria-label': 'Overrides', sx: { py: 0.5 } }, transition: { onExited: () => {
                if (wanted !== null) document.getElementById(wanted)?.querySelector<HTMLElement>('input, [role="combobox"]')?.focus();
                setWanted(null);
            } } }}>
            {overrides.map(({ name, label, tab }) => <ButtonBase key={name} onClick={() => { openTab(entity.kind, tab); setWanted(overrideFieldId(name)); setAnchor(null); }}
                sx={{ display: 'block', width: '100%', textAlign: 'left', px: 2, py: 0.75, typography: 'body2', '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' } }}>{label}</ButtonBase>)}
        </Popover>
    </>;
}

/** The settings of the selected entity: a head that stays, and the tabs that the parts give its kind. `onBack` where they stand in the place of the register. */
export function EntitySettings({ entity, onBack }: { entity: EditorEntity; onBack?: () => void }) {
    const { tabOf, openTab, view } = useEditor();
    const parts = useEditorParts();
    const { titleOf, detailOf, nameOf } = useEntityWords();
    const warnings = useWarnings(entity);
    const id = useId();
    const tabs = entriesOf(parts, part => part.tabs, ({ kind, key }) => `${kind}:${key}`).filter(({ kind }) => kind === entity.kind).sort((a, b) => a.order - b.order);
    const open = tabs.find(({ key }) => key === tabOf(entity.kind)) ?? tabs[0];
    // what is typed in a tab belongs to its entity
    const bodies = tabs.map(tab => <TabBody key={`${entity.key}:${tab.key}`} prefix={id} tab={tab.key} shown={tab.key === open.key}>{tab.key === open.key && <tab.content entity={entity} />}</TabBody>);
    return <Box id={ELEMENT_IDS.layoutSettings} component="section" tabIndex={-1} aria-label={`Settings of ${nameOf(entity)}`} sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, outline: 'none', '&:focus': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'var(--studio-pulse)', outlineOffset: '-2px' } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1, minHeight: 46, bgcolor: 'var(--studio-head)', borderLeft: '4px solid var(--studio-pulse)', borderBottom: '1px solid var(--studio-frame)' }}>
            {onBack && <Button size="small" color="inherit" variant="outlined" startIcon={<ChevronLeft sx={{ mr: -0.75 }} />} onClick={onBack} sx={{ textTransform: 'none', minWidth: 0, flexShrink: 0 }}>Back</Button>}
            <EntityIcon entity={entity} size={26} itself />
            <Typography component="h2" variant="subtitle1" noWrap sx={{ fontWeight: 700, flexShrink: 0 }}>{titleOf(entity)}</Typography>
            <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }}>{detailOf(entity)}</Typography>
            {entriesOf(parts, part => part.marks).map(mark => <mark.content key={mark.key} entity={entity} />)}
            {warnings.length > 0 && <Box component="span" sx={{ ...CHIP, display: 'inline-flex', alignItems: 'center', color: 'warning.main' }}>! Check</Box>}
            <OverrideCount entity={entity} />
        </Box>
        {tabs.length > 0 && <Tabs value={open.key} onChange={(_, key: string) => openTab(entity.kind, key)} aria-label={`Settings of ${titleOf(entity)}`} variant="scrollable" scrollButtons="auto"
            sx={{ flexShrink: 0, borderBottom: '1px solid var(--studio-frame)', minHeight: 40 }}>
            {tabs.map(({ key, label }) => <Tab key={key} value={key} label={label} {...tabProps(id, key)} sx={{ minHeight: 40, textTransform: 'none', minWidth: 0, '&.Mui-selected': { color: 'text.primary' } }} />)}
        </Tabs>}
        <Box data-settings-scroll="" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 1.75, pb: 2, '&:focus-visible': { outline: '2px solid var(--studio-pulse)', outlineOffset: -2 } }}
            // no field in it takes the focus there, so it does itself: the keys scroll it
            {...(view === 'diagram' && { tabIndex: 0, role: 'region', 'aria-label': `Values of ${nameOf(entity)}` })}>
            {warnings.map(text => <Typography key={text} variant="body2" sx={{ pt: 1.5, color: 'error.light', fontWeight: 600 }}>{text}</Typography>)}
            <OutsideSectionNote entity={entity} />
            <EntityOpenQuestions entity={entity} />
            {view === 'diagram' ? <LookOnly hint="The Diagram only shows these. Change them in List or Layout.">{bodies}</LookOnly> : bodies}
        </Box>
    </Box>;
}
