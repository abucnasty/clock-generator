import { useId, useMemo, useState } from 'react';
import { Box, Button, ButtonBase, Popover, Tab, Tabs, Typography } from '@mui/material';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import { TabBody } from '@/components/TabBody';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { POPOVER_MS } from '@/theme/tokens';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { tabProps } from '@/utils/tabIds';
import { countOf } from '@/utils/undoSnapshot';
import { beltOverridesOf } from './belts/beltState';
import { entriesOf, useEditor, useEditorParts } from './editorPart';
import { EntityIcon } from './EntityIcon';
import { LookOnly } from './LookOnly';
import { NARROW_BELOW } from './narrow';
import type { EditorEntity } from './model/entities';
import { overrideFieldId, overridesOf } from './model/overrides';
import { beltTraceRouteOf } from './pictureLayers/beltRoute';
import { useTracedLane } from './pictureLayers/laneTrace';
import { EntityOpenQuestions } from './questions/QuestionMark';
import { OutsideSectionNote } from './sections/SectionMark';
import { MultiSetpointWarning } from './setpointLimits/SetpointLimitWarning';
import { useEntityWords } from './useEntityWords';
import { useWarnings } from './useWarnings';

const CHIP = { px: 1, minHeight: 26, borderRadius: 1, bgcolor: 'var(--studio-panel)', fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 } as const;

/** The number of values set in place of calculated ones, with the way to the field of each */
function OverrideCount({ entity }: { entity: EditorEntity }) {
    const { openTab, facts } = useEditor();
    const crafting_machines = useCraftingMachines();
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const [wanted, setWanted] = useState<string | null>(null);
    const items = entity.kind === 'belt'
        ? beltOverridesOf(entity, facts)
        : overridesOf(entity, crafting_machines).map(({ name, label, tab }) => ({
            key: name, label, tab, field_id: overrideFieldId(name),
        }));
    if (items.length === 0) return null;
    return <>
        <ButtonBase aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={event => setAnchor(event.currentTarget)} sx={{ ...CHIP, minHeight: { xs: 40, md: 26 }, color: 'info.main' }}>
            {countOf(items.length, 'override', 'overrides')}
        </ButtonBase>
        <Popover open={anchor !== null} anchorEl={anchor} onClose={() => setAnchor(null)} transitionDuration={POPOVER_MS} anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            // the field takes the focus once the popover has given it back
            slotProps={{ paper: { role: 'dialog', 'aria-label': 'Overrides', sx: { py: 0.5 } }, transition: { onExited: () => {
                if (wanted !== null) document.getElementById(wanted)?.querySelector<HTMLElement>('input, [role="combobox"], button')?.focus();
                setWanted(null);
            } } }}>
            {items.map(({ key, label, tab, field_id }) => <ButtonBase key={key} onClick={() => { openTab(entity.kind, tab); setWanted(field_id); setAnchor(null); }}
                sx={{ display: 'block', width: '100%', textAlign: 'left', minHeight: { xs: 40, md: 0 }, px: 2, py: 0.75, typography: 'body2', '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' } }}>{label}</ButtonBase>)}
        </Popover>
    </>;
}

/** Summary line shown directly under a belt's heading on every tab while a lane is followed. */
function BeltLaneSummary({ entity }: { entity: Extract<EditorEntity, { kind: 'belt' }> }) {
    const { scene, entities, facts } = useEditor();
    const traced_lane = useTracedLane(entity.entity_number);
    const trace = useMemo(
        () => traced_lane === null || scene === undefined ? null : beltTraceRouteOf(scene, entities, entity, traced_lane, facts),
        [scene, entities, entity, traced_lane, facts],
    );
    if (trace === null || trace.summary.length === 0) return null;
    return (
        <Typography
            role="status"
            data-belt-lane-summary=""
            variant="caption"
            color="textSecondary"
            sx={{ px: 1.75, py: 0.75, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-frame)', flexShrink: 0 }}
        >
            {trace.summary}
        </Typography>
    );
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
    return <Box id={ELEMENT_IDS.layoutSettings} component="section" tabIndex={-1} aria-label={`Settings of ${nameOf(entity)}`} sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, scrollMarginTop: 'calc(var(--app-header-height, 54px) + 8px)', outline: 'none', '&:focus': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'var(--studio-pulse)', outlineOffset: '-2px' } }}>
        <Box sx={{ display: 'flex', flexWrap: { xs: 'wrap', [NARROW_BELOW]: 'nowrap' }, alignItems: 'center', columnGap: 1, rowGap: { xs: 0.5, [NARROW_BELOW]: 1 }, px: 1, py: { xs: 0.5, [NARROW_BELOW]: 0 }, minHeight: 46, bgcolor: 'var(--studio-head)', borderLeft: '4px solid var(--studio-pulse)', borderBottom: '1px solid var(--studio-frame)' }}>
            {onBack && <Button size="small" color="inherit" variant="outlined" startIcon={<ChevronLeft sx={{ mr: -0.75 }} />} onClick={onBack} sx={{ textTransform: 'none', minWidth: 0, flexShrink: 0 }}>Back</Button>}
            <EntityIcon entity={entity} size={26} itself />
            <Typography component="h2" variant="subtitle1" noWrap sx={{ fontWeight: 700, flexShrink: 0 }}>{titleOf(entity)}</Typography>
            <Typography variant="body2" sx={{ flex: { xs: '1 0 100%', [NARROW_BELOW]: 1 }, order: { xs: 10, [NARROW_BELOW]: 0 }, minWidth: 0, whiteSpace: { xs: 'normal', [NARROW_BELOW]: 'nowrap' }, overflow: { xs: 'visible', [NARROW_BELOW]: 'hidden' }, textOverflow: { xs: 'clip', [NARROW_BELOW]: 'ellipsis' } }}>{detailOf(entity)}</Typography>
            {entriesOf(parts, part => part.marks).map(mark => <mark.content key={mark.key} entity={entity} />)}
            {warnings.length > 0 && <Box component="span" sx={{ ...CHIP, display: 'inline-flex', alignItems: 'center', color: 'warning.main' }}>! Check</Box>}
            <OverrideCount entity={entity} />
        </Box>
        {entity.kind === 'belt' && <BeltLaneSummary entity={entity} />}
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

/** Override count across many selected entities of one kind, jumping to each overridden field. */
function MultiOverrideCount({ entities }: { entities: readonly EditorEntity[] }) {
    const { openTab } = useEditor();
    const crafting_machines = useCraftingMachines();
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const [wanted, setWanted] = useState<string | null>(null);
    const kind = entities[0].kind;
    const by_name = new Map<string, { name: ReturnType<typeof overridesOf>[number]['name']; label: string; tab: string; count: number }>();
    let total = 0;
    for (const entity of entities) {
        for (const info of overridesOf(entity, crafting_machines)) {
            total += 1;
            const prev = by_name.get(info.name);
            by_name.set(info.name, { ...info, count: (prev?.count ?? 0) + 1 });
        }
    }
    if (total === 0) return null;
    const entries = [...by_name.values()];
    return <>
        <ButtonBase aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={event => setAnchor(event.currentTarget)} sx={{ ...CHIP, minHeight: { xs: 40, md: 26 }, color: 'info.main' }}>
            {countOf(total, 'override', 'overrides')}
        </ButtonBase>
        <Popover open={anchor !== null} anchorEl={anchor} onClose={() => setAnchor(null)} transitionDuration={POPOVER_MS} anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            slotProps={{ paper: { role: 'dialog', 'aria-label': 'Overrides', sx: { py: 0.5 } }, transition: { onExited: () => {
                if (wanted !== null) document.getElementById(wanted)?.querySelector<HTMLElement>('input, [role="combobox"], button')?.focus();
                setWanted(null);
            } } }}>
            {entries.map(({ name, label, tab, count }) => <ButtonBase key={name} onClick={() => { openTab(kind, tab); setWanted(overrideFieldId(name)); setAnchor(null); }}
                sx={{ display: 'block', width: '100%', textAlign: 'left', minHeight: { xs: 40, md: 0 }, px: 2, py: 0.75, typography: 'body2', '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' } }}>
                {label} ({count})
            </ButtonBase>)}
        </Popover>
    </>;
}

/** The settings of many selected entities of one kind, with the tabs their part provides. */
export function MultiEntitySettings({ entities, onBack }: { entities: readonly EditorEntity[]; onBack?: () => void }) {
    const { tabOf, openTab, view } = useEditor();
    const parts = useEditorParts();
    const { iconLabel } = useGameNames();
    const id = useId();
    const first = entities[0];
    const kind = first.kind;
    const tabs = entriesOf(parts, part => part.multi_tabs, ({ kind: tab_kind, key }) => `${tab_kind}:${key}`)
        .filter(({ kind: tab_kind }) => tab_kind === kind)
        .sort((a, b) => a.order - b.order);
    if (tabs.length === 0) return null;
    const open = tabs.find(({ key }) => key === tabOf(kind)) ?? tabs[0];
    const same_prototype = entities.every(entity => entity.prototype === first.prototype);
    const heading = kind === 'inserter' ? countOf(entities.length, 'inserter', 'inserters') : countOf(entities.length, 'entity', 'entities');
    const detail = same_prototype ? iconLabel(first.prototype) : 'Mixed types';
    const selection_key = entities.map(entity => entity.entity_number).sort((a, b) => a - b).join(',');
    const bodies = tabs.map(tab => <TabBody key={`many:${selection_key}:${tab.key}`} prefix={id} tab={tab.key} shown={tab.key === open.key}>
        {tab.key === open.key && <tab.content entities={entities} />}
    </TabBody>);
    return <Box id={ELEMENT_IDS.layoutSettings} component="section" tabIndex={-1} aria-label={`Settings of ${heading}`}
        sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, scrollMarginTop: 'calc(var(--app-header-height, 54px) + 8px)', outline: 'none', '&:focus': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'var(--studio-pulse)', outlineOffset: '-2px' } }}>
        <Box sx={{ display: 'flex', flexWrap: { xs: 'wrap', [NARROW_BELOW]: 'nowrap' }, alignItems: 'center', columnGap: 1, rowGap: { xs: 0.5, [NARROW_BELOW]: 1 }, px: 1, py: { xs: 0.5, [NARROW_BELOW]: 0 }, minHeight: 46, bgcolor: 'var(--studio-head)', borderLeft: '4px solid var(--studio-pulse)', borderBottom: '1px solid var(--studio-frame)' }}>
            {onBack && <Button size="small" color="inherit" variant="outlined" startIcon={<ChevronLeft sx={{ mr: -0.75 }} />} onClick={onBack} sx={{ textTransform: 'none', minWidth: 0, flexShrink: 0 }}>Back</Button>}
            <EntityIcon entity={first} size={26} itself />
            <Typography component="h2" variant="subtitle1" noWrap sx={{ fontWeight: 700, flexShrink: 0 }}>{heading}</Typography>
            <Typography variant="body2" sx={{ flex: { xs: '1 0 100%', [NARROW_BELOW]: 1 }, order: { xs: 10, [NARROW_BELOW]: 0 }, minWidth: 0, whiteSpace: { xs: 'normal', [NARROW_BELOW]: 'nowrap' }, overflow: { xs: 'visible', [NARROW_BELOW]: 'hidden' }, textOverflow: { xs: 'clip', [NARROW_BELOW]: 'ellipsis' } }}>{detail}</Typography>
            <MultiOverrideCount entities={entities} />
        </Box>
        {tabs.length > 0 && <Tabs value={open.key} onChange={(_, key: string) => openTab(kind, key)} aria-label={`Settings of ${heading}`} variant="scrollable" scrollButtons="auto"
            sx={{ flexShrink: 0, borderBottom: '1px solid var(--studio-frame)', minHeight: 40 }}>
            {tabs.map(({ key, label }) => <Tab key={key} value={key} label={label} {...tabProps(id, key)} sx={{ minHeight: 40, textTransform: 'none', minWidth: 0, '&.Mui-selected': { color: 'text.primary' } }} />)}
        </Tabs>}
        <Box data-settings-scroll="" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 1.75, pb: 2, '&:focus-visible': { outline: '2px solid var(--studio-pulse)', outlineOffset: -2 } }}
            {...(view === 'diagram' && { tabIndex: 0, role: 'region', 'aria-label': `Values of ${heading}` })}>
            <MultiSetpointWarning entities={entities} />
            {view === 'diagram' ? <LookOnly hint="The Diagram only shows these. Change them in List or Layout.">{bodies}</LookOnly> : bodies}
        </Box>
    </Box>;
}
