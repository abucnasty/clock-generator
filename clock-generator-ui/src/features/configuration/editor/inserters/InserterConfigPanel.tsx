import type { ItemRef } from 'clock-generator/light';
import { sameItem, entityLabel } from 'clock-generator/light';
import { effectiveInserterStackSize } from '@/utils/inserterMetadata';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import {
    Box,
    Chip,
    Tab,
    Tabs,
} from '@mui/material';
import { useId, useMemo } from 'react';
import { ruleCopySources } from '@/components/fields/useInserterRule';
import type { InserterFormData } from '@/utils/configForm/formData';
import { describeEnableRule } from '@/utils/enableRuleLabel';
import { inferInserterItems, itemsAround } from '@/utils/inferInserterItems';
import { InserterEditor } from './InserterEditor';
import { TabBody } from '@/components/TabBody';
import { tabProps } from '@/utils/tabIds';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { EnableControlFormContent, type EnableControlFormState } from '@/components/fields/EnableControlModal';
import { useConfigurationState } from '../../useConfiguration';

interface InserterConfigPanelProps {
    inserter: InserterFormData;
    draft: InserterFormData;
    config_dirty: boolean;
    rule_dirty: boolean;
    rule_revision: number;
    active_tab: number;
    reveal_problems: number;
    onChange: (updates: Partial<InserterFormData>) => void;
    onRuleChange: (state: EnableControlFormState) => void;
    onTabChange: (tab: number) => void;
}

/** The tab's text, then "•" when it holds unsaved edits; the tab's name says so in words ("Overrides, unsaved changes") */
function TabLabel({ text, unsaved }: { text: string; unsaved: boolean }) {
    if (!unsaved) return <span>{text}</span>;
    // the whole name in one hidden span: next to the visible text, Chrome would put a space before its comma
    return (
        <span>
            <span aria-hidden>
                {text}
                <Box component="span" sx={{ ml: 0.5 }}>•</Box>
            </span>
            <Box component="span" sx={VISUALLY_HIDDEN}>{text}, unsaved changes</Box>
        </span>
    );
}

/**
 * The diagram's inserter editor: a Settings tab and an Enable control override tab inside the shared entity dialog.
 * Both tabs stay mounted, so switching between them loses nothing.
 */
export function InserterConfigPanel({
    inserter,
    draft,
    config_dirty,
    rule_dirty,
    rule_revision,
    active_tab,
    reveal_problems,
    onChange,
    onRuleChange,
    onTabChange,
}: InserterConfigPanelProps) {
    const id = useId();
    const {
        config: { machines, inserters: saved_inserters, belts, chests },
        drill_configs: drills,
        item_names_composite: item_names,
        getRecipeInfo,
    } = useConfigurationState();
    // what a chest holds can depend on the edited filters, so the build is read with the draft in it
    const inserters = useMemo(() => saved_inserters.map(row => row.id === draft.id ? draft : row), [saved_inserters, draft]);
    // the tab's chip shows the saved rule, in the words of the List row's chip
    const current_override = inserter.overrides?.enable_control;
    const saved_rule = describeEnableRule(current_override);

    const crafting_machines = useCraftingMachines();
    const available_items = useMemo(
        () => itemsAround(draft, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills),
        [draft, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills],
    );

    // the items the inserter moves: its filters, else what the game would pick; a template's item picker starts on them
    const moved_items = useMemo<ItemRef[]>(() => {
        const filters = draft.filters?.filter(Boolean) ?? [];
        if (filters.length > 0 && draft.filter_mode !== 'blacklist') return filters;
        return inferInserterItems(draft, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills).filter(item => !filters.some(entry => sameItem(entry, item)));
    }, [draft, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills]);

    const copy_from_options = useMemo(
        () => ruleCopySources(inserters.filter(row => row.id !== inserter.id)),
        [inserter.id, inserters],
    );

    return (
        <Box>
            <Tabs
                value={active_tab}
                onChange={(_, v) => onTabChange(v)}
                sx={{ borderBottom: 1, borderColor: 'divider', px: 2 }}
            >
                {/* a tab with unsaved edits is marked "•" (its chip still shows the saved rule) */}
                <Tab
                    label={<TabLabel text="Settings" unsaved={config_dirty} />}
                    {...tabProps(id, '0')}
                />
                <Tab
                    label={<TabLabel text="Enable control override" unsaved={rule_dirty} />}
                    {...tabProps(id, '1')}
                    iconPosition="end"
                    icon={
                        saved_rule.quiet
                            ? undefined
                            : <Chip label={saved_rule.chip} title={saved_rule.summary} size="small" color="primary" sx={{ fontSize: '0.7rem' }} />
                    }
                />
            </Tabs>

            {/* both tabs stay mounted, so a draft on one survives a visit to the other */}
            <TabBody prefix={id} tab="0" shown={active_tab === 0} sx={{ p: 2 }}>
                <InserterEditor
                    value={draft}
                    label={entityLabel('inserter', inserter.id)}
                    layout="stacked"
                    machines={machines}
                    inserters={inserters}
                    belts={belts}
                    chests={chests}
                    drills={drills}
                    item_names={item_names}
                    getRecipeInfo={getRecipeInfo}
                    onChange={onChange}
                />
            </TabBody>
            <TabBody prefix={id} tab="1" shown={active_tab === 1} sx={{ p: 2 }}>
                <EnableControlFormContent
                    key={rule_revision}
                    entity_type="inserter"
                    entity_id={inserter.id}
                    stack_size={effectiveInserterStackSize(draft)}
                    moved_items={moved_items}
                    current_override={current_override}
                    onDraftChange={onRuleChange}
                    hide_actions
                    source_type={draft.source.type}
                    sink_type={draft.sink.type}
                    available_items={available_items}
                    copy_from_options={copy_from_options}
                    reveal_problems={reveal_problems}
                />
            </TabBody>
        </Box>
    );
}
