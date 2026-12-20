import { useInserterRule } from './useInserterRule';
import { useKeyedSnapshot } from '@/hooks/useConfigSnapshot';
import { sameItem } from 'clock-generator/light';
import { ArrowDownward, ArrowUpward } from '@mui/icons-material';
import {
    Box,
    Button,
    Checkbox,
    IconButton,
    Tooltip,
    Typography,
} from '@mui/material';
import type { Theme } from '@mui/material/styles';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { InserterIcon } from '@/components/InserterIcon';
import { EntitySettings } from '@/components/EntitySettings';
import { effectiveInserterStackSize, inserterTimingLabels } from '@/utils/inserterMetadata';
import { useMemo, useState, useCallback, useEffect, useRef, memo, type MouseEvent } from 'react';
import type { BeltFormData, ChestFormData, DrillFormData, InserterFormData, MachineFormData } from '@/utils/configForm/formData';
import { useEntityRows } from '@/hooks/useEntityRows';
import { themeTokens } from '@/theme/runtimeTokens';
import { PanelSection } from '@/components/Panel';
import { EnableControlFormContent, type CopyFromOption } from '@/components/EnableControlModal';
import { enableControlOverrideChanged } from '@/utils/enableControlDraft';
import type { RecipeLookup } from '@/worker/types';
import { useGameNames } from '@/hooks/useGameNames';
import { SortableList } from '@/components/SortableList';
import { AddButton } from '@/components/AddRow';
import { EntityRow, EntityRowActions } from '@/components/EntityRow';
import { entityLabel, settingsSlotId } from '@/utils/entityLabel';
import { inferInserterItems, itemsAround } from '@/utils/inferInserterItems';
import { InserterEditor, type InserterEditorProps } from './InserterEditor';
import { entityOptionsOf } from '@/utils/inserterOptions';
import { BulkEditBar } from './BulkEditBar';
import { itemsUnion, pruneSelection, rangeSelect } from '@/utils/bulkEdit';
import { sourceItemsOf } from '@/utils/inferInserterItems';
import { selectRowName } from '@/utils/a11yLabels';
import { describeBulkEdit, type BulkEditKind } from '@/utils/undoSnapshot';
import { usesAutomaticFilters } from '@/utils/inserterFilters';
import { describeEnableRule } from '@/utils/enableRuleLabel';

interface InsertersFormProps {
    focus_request?: { id: number; filters: boolean; pickup?: boolean } | null;
    onFocusHandled?: () => void;
    /** The ids of the inserters the engine's refusal names: their rows carry an outline for as long as it stands */
    refused_ids?: ReadonlySet<number>;
    inserters: InserterFormData[];
    machines: MachineFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    /** The drills: a container holds what the ones that drop into it mine */
    drills?: readonly DrillFormData[];
    item_names: string[];
    getRecipeInfo: RecipeLookup;
    onAdd: () => void;
    onUpdate: (index: number, updates: Partial<InserterFormData>) => void;
    onRemove: (index: number) => void;
    onReorder: (fromIndex: number, toIndex: number) => void;
    onDuplicate: (index: number) => void;
    onBulkUpdate: (uuids: string[], updates: Partial<InserterFormData>, message: string) => void;
}

type RuleCopySource = CopyFromOption & { uuid: string };

const InserterRow = memo(function InserterRow({ focus_request, refused, value, index, onUpdate, onRemove, rule_copy_sources, count, onDuplicate, onReorder, selecting, checked, onSelect, ...editor }: Omit<InserterEditorProps, 'layout' | 'label' | 'onChange' | 'rowActions'> & {
    focus_request?: InsertersFormProps['focus_request'];
    refused: boolean;
    index: number;
    count: number;
    onDuplicate: (index: number) => void;
    onReorder: InsertersFormProps['onReorder'];
    selecting: boolean;
    checked: boolean;
    onSelect: (uuid: string, event: MouseEvent<HTMLButtonElement>) => void;
    onUpdate: InsertersFormProps['onUpdate'];
    onRemove: (index: number) => void;
    rule_copy_sources: RuleCopySource[];
}) {
    const onChange = useCallback((updates: Partial<InserterFormData>) => onUpdate(index, updates), [index, onUpdate]);
    const rule = useInserterRule(value.overrides?.enable_control);
    const rule_copy_options = useMemo(() => rule_copy_sources.filter(source => source.uuid !== value._uuid), [rule_copy_sources, value._uuid]);
    const label = entityLabel('inserter', value.id);
    const crafting_machines = useCraftingMachines();
    const details_request = useMemo(() => focus_request?.pickup ? { tab: 'General' } : undefined, [focus_request]);
    const selected_row = selecting && checked;
    const named_filters = value.filters?.filter(Boolean) ?? [];
    const filter_items = usesAutomaticFilters(value.filters) || value.filter_mode === 'blacklist'
        ? inferInserterItems(value, editor.machines, editor.belts, editor.chests, editor.getRecipeInfo, editor.inserters, crafting_machines, editor.drills).filter(item => !named_filters.some(entry => sameItem(entry, item)))
        : named_filters;
    return <EntityRow kind="inserter" row={value} label={label} icon={<InserterIcon value={value} size={28} />} data-selected={selected_row ? 'true' : undefined} data-refused={refused ? 'true' : undefined}
        // its editor lays out its own lines, and the closed details after them take no room
        sx={[refused && {
            // the red of the alert that names it; in forced colors the system text colour, drawn double so it still stands out.
            // `&&&&` out-weighs the light theme's own 1px row outline (theme.ts), which would otherwise draw over it
            '&&&&': {
                outline: (theme: Theme) => `2px solid ${theme.palette.error.main}`,
                outlineOffset: 0,
                '@media (forced-colors: active)': { outline: '3px double CanvasText' },
            },
        }, selected_row && {
            bgcolor: (theme: Theme) => themeTokens(theme).hover.row,
            boxShadow: (theme: Theme) => `inset 0 0 0 1px ${themeTokens(theme).control.border}, inset 4px 0 0 ${themeTokens(theme).text.secondary}`,
        }]}>
        {drag_handle =>
            <InserterEditor {...editor} value={value} label={label} layout="workbench" onChange={onChange}
                route_summary={<Typography variant="caption" sx={{ display: 'block', lineHeight: 1.35, fontSize: 12.5 }}>
                    Stack {Number.isFinite(effectiveInserterStackSize(value)) ? effectiveInserterStackSize(value) : 'unavailable'} · {describeEnableRule(value.overrides?.enable_control).chip}
                </Typography>}
                identity={<>
                    {selecting && <Checkbox checked={checked} onClick={event => onSelect(value._uuid, event)}
                        slotProps={{ input: { 'aria-label': selectRowName(label) } }} sx={{ p: 0.5 }} />}
                    {drag_handle}
                    <Box sx={{ display: 'flex', flexDirection: 'column', ml: 0.25 }}>
                        <Tooltip title="Move up"><span><IconButton size="small" disabled={index === 0} aria-label={`Move ${label} up`} onClick={() => onReorder(index, index - 1)} sx={{ p: 0.375 }}><ArrowUpward sx={{ fontSize: 18 }} /></IconButton></span></Tooltip>
                        <Tooltip title="Move down"><span><IconButton size="small" disabled={index === count - 1} aria-label={`Move ${label} down`} onClick={() => onReorder(index, index + 1)} sx={{ p: 0.375 }}><ArrowDownward sx={{ fontSize: 18 }} /></IconButton></span></Tooltip>
                    </Box>
                </>}
                route_actions={<EntityRowActions kind="inserter" id={value.id} label={label} index={index} count={count} onDuplicate={onDuplicate} onDelete={onRemove} />}
                rowSettings={fields => <EntitySettings action_container_id={settingsSlotId('inserter', value.id)} label={label} request={details_request}
                tabs={[{ label: 'Enable control override', content:
                    <EnableControlFormContent key={rule.revision} onDraftChange={rule.setRule} entity_type="inserter" entity_id={value.id}
                        current_override={value.overrides?.enable_control} source_type={value.source.type} sink_type={value.sink.type}
                        available_items={itemsAround(value, editor.machines, editor.belts, editor.chests, editor.getRecipeInfo, editor.inserters, crafting_machines, editor.drills)}
                        moved_items={filter_items} stack_size={effectiveInserterStackSize(value)} copy_from_options={rule_copy_options}
                        onCancel={() => rule.reset(value.overrides?.enable_control)}
                        onSave={override => {
                            if (enableControlOverrideChanged(override, value.overrides?.enable_control)) onChange({ overrides: { enable_control: override } });
                            rule.reset(override);
                        }} />
                }]}
                summary={null}>
                {fields}
            </EntitySettings>} />}
    </EntityRow>;
});

function InsertersFormComponent({
    focus_request,
    onFocusHandled,
    refused_ids,
    inserters,
    machines,
    belts,
    chests,
    drills,
    item_names,
    getRecipeInfo,
    onAdd,
    onUpdate,
    onRemove,
    onReorder,
    onDuplicate,
    onBulkUpdate,
}: InsertersFormProps) {
    const { itemLabel, recipeLabel } = useGameNames();
    const typeText = (row: InserterFormData) => `Type: ${row.prototype === undefined ? 'Automatic' : 'Explicit'} ${inserterTimingLabels(row, itemLabel).type}`;
    const qualityText = (row: InserterFormData) => `Quality: ${row.quality === undefined ? 'Automatic' : 'Explicit'} ${inserterTimingLabels(row, itemLabel).quality}`;
    const common_type = inserters.length > 0 && inserters.every(row => row.prototype === inserters[0].prototype);
    const common_quality = inserters.length > 0 && inserters.every(row => row.quality === inserters[0].quality);
    const common_metadata = inserters.length === 0 ? [] : [common_type ? typeText(inserters[0]) : null, common_quality ? qualityText(inserters[0]) : null].filter(Boolean);
    const missing_types = inserters.filter(row => row.prototype === undefined).length;
    const missing_qualities = inserters.filter(row => row.quality === undefined).length;
    const automatic_stacks = inserters.filter(row => row.stack_size === undefined).length;
    const automatic_filters = inserters.filter(row => usesAutomaticFilters(row.filters)).length;
    const automatic_rules = inserters.filter(row => row.overrides?.enable_control === undefined).length;

    const options = useMemo(() => entityOptionsOf(machines, belts, chests, recipeLabel, { inserters, getRecipeInfo, drills }), [machines, belts, chests, recipeLabel, inserters, getRecipeInfo, drills]);

    const { cardRef, add: addRow, duplicate, remove } = useEntityRows(inserters, {
        labelOf: row => entityLabel('inserter', row.id), onRemove, onDuplicate,
        duplicateRefusal: (row, label) => row.sink.drop === undefined ? null
            : `${label} cannot be duplicated: its imported drop position belongs to one inserter. Edit and reopen the configuration file to supply another position.`,
    });
    const [selecting, setSelecting] = useState(false);
    const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
    const selected = pruneSelection(selection, inserters.map(row => row._uuid));
    if (selected !== selection) setSelection(selected);
    const anchor = useRef<string | null>(null);
    const select_ref = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!focus_request) return;
        const frame = requestAnimationFrame(() => {
            const row = document.getElementById(`entity-inserter-${focus_request.id}`);
            const control = row?.querySelector<HTMLElement>(focus_request.pickup ? '[data-pickup-type] [role="combobox"]'
                : focus_request.filters ? 'button[aria-haspopup="dialog"]' : '[role="combobox"]');
            control?.focus();
            row?.scrollIntoView({ block: 'center' });
            onFocusHandled?.();
        });
        return () => cancelAnimationFrame(frame);
    }, [focus_request, onFocusHandled]);
    const selected_rows = useMemo(() => inserters.filter(row => selected.has(row._uuid)), [inserters, selected]);
    const crafting_machines = useCraftingMachines();
    const priority_ids = useMemo(() => itemsUnion(selected_rows.map(row => sourceItemsOf(row.source, machines, belts, chests, getRecipeInfo, inserters, drills))), [selected_rows, machines, belts, chests, getRecipeInfo, inserters, drills]);
    const bulk_items = useMemo(() => itemsUnion(selected_rows.map(row => itemsAround(row, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills))), [selected_rows, machines, belts, chests, getRecipeInfo, inserters, crafting_machines, drills]);
    const item_keys = useMemo(() => inserters.map(row => row._uuid), [inserters]);
    const row_order = useRef(item_keys);
    useEffect(() => { row_order.current = item_keys; }, [item_keys]);
    const selectRow = useCallback((uuid: string, event: MouseEvent<HTMLButtonElement>) => {
        setSelection(current => {
            if (event.shiftKey) return rangeSelect(row_order.current, anchor.current, uuid, current);
            const next = new Set(current);
            if (next.has(uuid)) next.delete(uuid); else next.add(uuid);
            return next;
        });
        if (!event.shiftKey) anchor.current = uuid;
    }, []);
    const returnSelectionFocus = useCallback(() => { select_ref.current?.focus(); }, []);
    const clearSelection = () => { returnSelectionFocus(); setSelection(new Set()); anchor.current = null; };
    const finishBulkEdit = () => { clearSelection(); setSelecting(false); };
    const apply = (updates: Partial<InserterFormData>, kind: BulkEditKind) => {
        if (selected_rows.length === 0) return;
        const detail = kind === 'stack' ? updates.stack_size ?? 'Automatic'
            : kind === 'rule' ? describeEnableRule(updates.overrides?.enable_control).chip.replace(/^Enable: /, '') : undefined;
        onBulkUpdate(selected_rows.map(row => row._uuid), updates, describeBulkEdit(kind, selected_rows.map(row => row.id), detail));
    };
    const add = () => addRow(onAdd);
    // Appending a route must not replace every row's action props or copy-from options.
    const copyable: RuleCopySource[] = inserters.flatMap(row => {
        const override = row.overrides?.enable_control;
        return override && override.mode !== 'AUTO' ? [{ uuid: row._uuid, label: entityLabel('inserter', row.id), override }] : [];
    });
    const rule_copy_sources = useKeyedSnapshot(JSON.stringify(copyable), copyable);

    return (
        <PanelSection
            ref={cardRef}
            level={3}
            title={`Inserters (${inserters.length})`}
            help={{ label: 'About inserters', content: <>
                <Typography variant="body2" sx={{ mb: 1 }}>
                    Edit each inserter's source, item filters and destination in one row. Drag the handle or use Move up and Move down to rearrange inserters.
                    Automatic filters follow the source and destination; clearing the last explicit filter returns to Automatic.
                    Open Entity details to edit an inserter's stack size and enable rule, or use Bulk edit for several inserters.
                </Typography>
                {common_metadata.length > 0 && <Typography variant="body2" sx={{ mb: 1 }}>All {inserters.length} inserters: {common_metadata.join(' · ')}.</Typography>}
                {(missing_types > 0 || missing_qualities > 0) && <Typography variant="body2" sx={{ mb: 1 }}>
                    Timing defaults: {missing_types} missing type → Stack inserter; {missing_qualities} missing quality → Legendary.
                </Typography>}
                {automatic_stacks > 0 && <Typography variant="body2" sx={{ mb: 1 }}>Automatic stack capacity uses all capacity research ({automatic_stacks} of {inserters.length} inserters). Explicit values stay set by hand.</Typography>}
                {(automatic_filters === inserters.length || automatic_rules === inserters.length) && inserters.length > 0 && <Typography variant="body2">
                    {automatic_filters === inserters.length && 'All filters: Automatic, from source and destination. '}
                    {automatic_rules === inserters.length && 'All enable rules: Auto.'}
                </Typography>}
            </> }}
            actions={(
                <>
                    <Button ref={select_ref} aria-pressed={selecting} color="inherit" variant={selecting ? 'outlined' : 'text'} size="small" sx={{ bgcolor: selecting ? 'action.selected' : undefined }}
                        onClick={() => { if (selecting) finishBulkEdit(); else setSelecting(true); }}>Bulk edit</Button>
                    <AddButton id="add-inserter" label="Add Inserter" onClick={add} />
                </>
            )}
        >

            {selecting && <BulkEditBar selected={selected_rows} total={inserters.length} priority_ids={priority_ids} available_items={bulk_items} item_names={item_names}
                onSelectAll={() => setSelection(new Set(inserters.map(row => row._uuid)))} onClear={clearSelection} onDone={finishBulkEdit} onReturnFocus={returnSelectionFocus} onApply={apply} />}
            <SortableList item_keys={item_keys} onReorder={onReorder}>
            {inserters.map((inserter, index) => (
                <InserterRow key={inserter._uuid} refused={refused_ids?.has(inserter.id) ?? false} focus_request={focus_request?.id === inserter.id ? focus_request : null} value={inserter} index={index} inserters={inserters} machines={machines} belts={belts} chests={chests} drills={drills} item_names={item_names} getRecipeInfo={getRecipeInfo} options={options} onUpdate={onUpdate} onRemove={remove} rule_copy_sources={rule_copy_sources}
                    count={inserters.length} onDuplicate={duplicate} onReorder={onReorder}
                    selecting={selecting} checked={selected.has(inserter._uuid)} onSelect={selectRow} />
            ))}
            </SortableList>

            {inserters.length > 0 && <AddButton label="Add Inserter" fullWidth onClick={add} />}

            {inserters.length === 0 && (
                <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center', py: 2 }}>
                    No inserters configured. Add at least one inserter to move items.
                </Typography>
            )}


        </PanelSection>
    );
}

export const InsertersForm = memo(InsertersFormComponent);
