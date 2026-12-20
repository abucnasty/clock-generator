import type { ItemRef } from "clock-generator/light";
import { sameItem } from "clock-generator/light";
import { effectiveInserterStackSize } from '../utils/inserterMetadata';
import { useCraftingMachines } from '../hooks/useCraftingMachines';
import {
    Box,
    Chip,
    Tab,
    Tabs,
    Typography,
} from '@mui/material';
import { EnableControlMode } from 'clock-generator/light';
import { useId, useLayoutEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { useAnnounce } from '../hooks/useMessages';
import { useInserterRule } from '../hooks/useInserterRule';
import { enableControlOverrideChanged } from '../utils/enableControlDraft';
import { blockedSummaryOf } from '../utils/ruleProblems';
import type {
    BeltFormData,
    ChestFormData,
    DrillFormData,
    InserterFormData,
    MachineFormData,
} from '../hooks/useConfigForm';
import type { RecipeLookup } from '../worker/types';
import { describeEnableRule } from '../utils/enableRuleLabel';
import { entityLabel } from '../utils/entityLabel';
import { inferInserterItems, itemsAround } from '../utils/inferInserterItems';
import { InserterEditor } from './InserterEditor';
import { DraftFooter } from './DraftFooter';
import { changedFields } from '../utils/inserterDraft';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import { EnableControlFormContent, type CopyFromOption } from './EnableControlModal';

// ---- Panel props ----

interface InserterConfigPanelProps {
    inserter: InserterFormData;
    entity_index: number;
    machines: MachineFormData[];
    inserters: InserterFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    /** The drills: a container holds what the ones that drop into it mine */
    drills?: readonly DrillFormData[];
    item_names: string[];
    getRecipeInfo: RecipeLookup;
    /** Called once, on Save, with the changed fields */
    onUpdate: (index: number, updates: Partial<InserterFormData>) => void;
    /** Closes the dialog the panel is in: after Save, and on Cancel */
    onClose: () => void;
    /** Cancel asks the parent to discard a dirty draft. */
    onCancel?: () => void;
    /** Told whether either tab has unsaved changes; pass a stable function (a state setter) */
    onDirtyChange?: (dirty: boolean) => void;
    /** The draft as it changes, for the dialog's title icon */
    onDraftChange?: (draft: InserterFormData) => void;
}

// ---- Tab label with the unsaved mark ----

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

// ---- Exported panel ----

/**
 * The diagram's inserter editor: a Config tab and an Overrides (rule) tab that make one form. Both edit a draft, which
 * reaches the config only on Save; Cancel drops it. Both tabs stay mounted, so switching between them loses nothing.
 */
export function InserterConfigPanel({
    inserter,
    entity_index,
    machines,
    inserters,
    belts,
    chests,
    drills,
    item_names,
    getRecipeInfo,
    onUpdate,
    onClose,
    onCancel,
    onDirtyChange,
    onDraftChange,
}: InserterConfigPanelProps) {
    const id = useId();
    const [active_tab, setActiveTab] = useState(0);
    // Buffer only intentional edits. Other settings follow the current row until Save.
    const [pending, setPending] = useState<Partial<InserterFormData>>({});
    const draft = useMemo(() => ({ ...inserter, ...pending }), [inserter, pending]);
    const announce = useAnnounce();
    // whether Save was pressed while the rule had problems: the bar says why until they are fixed
    const [save_refused, setSaveRefused] = useState(false);
    // raised on each refused Save, so that the rule form shows every problem
    const [reveal_problems, setRevealProblems] = useState(0);
    // the tab's chip shows the saved rule, in the words of the List row's chip
    const current_override = inserter.overrides?.enable_control;
    const saved_rule = describeEnableRule(current_override);
    const { rule, setRule, dirty: rule_dirty, revision } = useInserterRule(current_override);

    const crafting_machines = useCraftingMachines();
    const available_items = useMemo(() => itemsAround(draft, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills), [draft, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills]);

    // the items the inserter moves: its filters, else what the game would pick; a template's item picker starts on them
    const moved_items = useMemo<ItemRef[]>(() => {
        const filters = draft.filters?.filter(Boolean) ?? [];
        if (filters.length > 0 && draft.filter_mode !== 'blacklist') return filters;
        return inferInserterItems(draft, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills).filter(item => !filters.some(entry => sameItem(entry, item)));
    }, [draft, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills]);

    const copy_from_options = useMemo<CopyFromOption[]>(() => {
        return inserters
            .filter(ins =>
                ins.id !== inserter.id &&
                ins.overrides?.enable_control?.mode &&
                ins.overrides.enable_control.mode !== EnableControlMode.AUTO,
            )
            .map(ins => ({
                label: entityLabel('inserter', ins.id),
                override: ins.overrides!.enable_control!,
            }));
    }, [inserter.id, inserters]);

    const changed_fields = changedFields(pending, inserter);
    const changed_count = Object.keys(changed_fields).length;
    if (changed_count !== Object.keys(pending).length) setPending(changed_fields);
    const config_dirty = changed_count > 0;
    const dirty = rule_dirty || config_dirty;

    useLayoutEffect(() => { onDraftChange?.(draft); }, [draft, onDraftChange]);

    // a layout effect, like the rule form's, so that an Esc right after an edit already asks
    useLayoutEffect(() => {
        onDirtyChange?.(dirty);
        return () => onDirtyChange?.(false);
    }, [dirty, onDirtyChange]);

    const handleDraftUpdate = (updates: Partial<InserterFormData>) => {
        setPending(previous => ({ ...previous, ...updates }));
    };

    // one update with what changed; the overrides only when the rule did, so an untouched rule (a forced ALWAYS
    // included) stays as it is
    const handleSave = () => {
        // a rule with problems is not saved: the Enable control override tab shows, its first problem takes the focus, and the bar
        // and the polite region say why
        if (rule.problems.length > 0) {
            flushSync(() => {
                setActiveTab(1);
                setSaveRefused(true);
                setRevealProblems((n) => n + 1);
            });
            document.getElementById(rule.problems[0].field_id)?.focus();
            announce(blockedSummaryOf(rule.problems));
            return;
        }
        // A change in the text alone (00 for 0) must not replace a captured rule.
        if (enableControlOverrideChanged(rule.override, current_override)) {
            onUpdate(entity_index, { ...changed_fields, overrides: { enable_control: rule.override } });
        } else if (config_dirty) onUpdate(entity_index, changed_fields);
        onClose();
    };

    return (
        <Box>
            <Tabs
                value={active_tab}
                onChange={(_, v) => setActiveTab(v)}
                sx={{ borderBottom: 1, borderColor: 'divider', px: 2 }}
            >
                {/* a tab with unsaved edits is marked "•" (its chip still shows the saved rule) */}
                <Tab
                    label={<TabLabel text="Settings" unsaved={config_dirty} />}
                    id={`${id}-tab-0`}
                    aria-controls={`${id}-tabpanel-0`}
                />
                <Tab
                    label={<TabLabel text="Enable control override" unsaved={rule_dirty} />}
                    id={`${id}-tab-1`}
                    aria-controls={`${id}-tabpanel-1`}
                    iconPosition="end"
                    icon={
                        saved_rule.quiet
                            ? undefined
                            : <Chip label={saved_rule.chip} title={saved_rule.summary} size="small" color="primary" sx={{ fontSize: '0.7rem' }} />
                    }
                />
            </Tabs>

            {/* both tabs stay mounted, so a draft on one survives a visit to the other */}
            <Box role="tabpanel" id={`${id}-tabpanel-0`} aria-labelledby={`${id}-tab-0`} hidden={active_tab !== 0} sx={{ p: 2 }}>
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
                    onChange={handleDraftUpdate}
                />
            </Box>
            <Box role="tabpanel" id={`${id}-tabpanel-1`} aria-labelledby={`${id}-tab-1`} hidden={active_tab !== 1} sx={{ p: 2 }}>
                <EnableControlFormContent
                    key={revision}
                    entity_type="inserter"
                    entity_id={inserter.id}
                    stack_size={effectiveInserterStackSize(draft)}
                    moved_items={moved_items}
                    current_override={current_override}
                    onDraftChange={setRule}
                    hide_actions
                    source_type={draft.source.type}
                    sink_type={draft.sink.type}
                    available_items={available_items}
                    copy_from_options={copy_from_options}
                    reveal_problems={reveal_problems}
                />
            </Box>

            <DraftFooter dirty={dirty} onCancel={onCancel ?? onClose} onSave={handleSave}>
                {save_refused && rule.problems.length > 0 && (
                    <Typography variant="body2" color="error" sx={{ mr: 1 }} data-rule-blocked="">
                        {blockedSummaryOf(rule.problems)}
                    </Typography>
                )}
            </DraftFooter>
        </Box>
    );
}
