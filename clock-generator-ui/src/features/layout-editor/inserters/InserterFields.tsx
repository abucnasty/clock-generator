import { useId, useMemo, useRef, useState, type FocusEvent } from 'react';
import { Box, Button, ButtonBase, Link, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { countsInserterHandOverride, EnableControlMode, type ItemRef } from 'clock-generator/light';
import type { EnableControlOverrideConfig } from 'clock-generator/browser';
import { EnableControlModal } from '@/components/fields/EnableControlModal';
import { InserterKindFields } from '@/components/fields/InserterKindFields';
import { InserterStackSizeControl } from '@/components/fields/InserterStackSizeControl';
import { FilterSlotSelector } from '@/components/FilterSlotSelector';
import { SelectField } from '@/controls/SelectField';
import { useConfigurationState } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useAnnounce } from '@/hooks/useMessages';
import { commonValue, itemsUnion } from '@/utils/bulkEdit';
import { describeEnableRule } from '@/utils/enableRuleLabel';
import { inferInserterItems, itemsAround, sourceItemsOf } from '@/utils/inferInserterItems';
import { BLACKLIST_NOTE, removeFilterSlot, setFilterSlot } from '@/utils/inserterFilters';
import { effectiveInserterStackSize } from '@/utils/inserterMetadata';
import { FRONT_END_SUPPLY_LABELS } from '@/utils/pickupGeometry';
import { countOf } from '@/utils/undoSnapshot';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { useBuildEditor } from '../editorPart';
import { rowsOf, type EditorEntity } from '../model/entities';
import { overrideFieldId } from '../model/overrides';
import { calculatedValueOf, resolvedFieldOf } from '../model/resolved';
import { stateEdit } from '../model/statements';
import { useEntityWords } from '../useEntityWords';
import { useTypedStep } from '../useTypedStep';
import { useFieldDraft } from './inserterDrafts';
import {
    activeFilterModeOf,
    comparableRuleOf,
    editInserterFilters,
    effectiveMovedItemsOf,
    type effectiveRuleOf,
    frontPickupEntitiesOf,
    hasHandOverride,
    hasRuleOverride,
    inserterRowOf,
    isStatedNoFilters,
    MAX_INSERTER_FILTERS,
    parseHandSizeText,
    ruleCopySourcesOf,
    sharedValue,
    statedFiltersOf,
    unusedInserterFieldsOf,
    type FrontEndSupply,
    type InserterEntity,
    type Quality,
} from './inserterState';

const SUPPLY_OPTIONS: readonly FrontEndSupply[] = ['kept_fed', 'moving', 'drained'];
const DIFFERENT_VALUES = 'Different values';

const withCount = (label: string, count: number): string =>
    count === 1 ? label : `${label} for ${countOf(count, 'inserter', 'inserters')}`;

/** Type and quality dropdowns for one or many selected inserters, reusing the shared InserterKindFields control. */
export function InserterKindSection({ entities }: { entities: readonly InserterEntity[] }) {
    const { edit } = useBuildEditor();
    const shared_prototype = sharedValue(entities, entity => entity.prototype);
    const shared_quality = sharedValue(entities, entity => (entity.quality ?? 'normal') as Quality);
    const numbers = entities.map(entity => entity.entity_number);
    return <InserterKindFields
        layout_mode
        compact={false}
        label={entities.length === 1 ? 'Inserter' : countOf(entities.length, 'inserter', 'inserters')}
        value={{
            prototype: shared_prototype.kind === 'same' ? shared_prototype.value : undefined,
            quality: shared_quality.kind === 'same' ? shared_quality.value : undefined,
        }}
        extra_prototypes={entities.map(entity => entity.prototype)}
        mixed_prototype={shared_prototype.kind === 'mixed'}
        mixed_quality={shared_quality.kind === 'mixed'}
        mixed_placeholder={DIFFERENT_VALUES}
        type_aria_label={withCount('Type', entities.length)}
        quality_aria_label={withCount('Quality', entities.length)}
        onChange={updates => {
            if (updates.prototype !== undefined) edit(stateEdit(numbers, { prototype: updates.prototype }));
            if ('quality' in updates) edit(stateEdit(numbers, { quality: updates.quality }));
        }}
    />;
}

/** Filter slots and allow/block list mode for one or many selected inserters. */
export function InserterFiltersField({ entities }: { entities: readonly InserterEntity[] }) {
    const { edit, entities: all_entities, facts } = useBuildEditor();
    const { item_names_composite, getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const announce = useAnnounce();
    const first_slot = useRef<HTMLButtonElement>(null);
    const is_single = entities.length === 1;
    const single = entities[0];
    const numbers = entities.map(entity => entity.entity_number);

    const circuit_entities = entities.filter(entity => facts.circuit_filters.has(entity.entity_number));
    const has_circuit = circuit_entities.length > 0;
    const circuit_answered_entities = circuit_entities.filter(entity => facts.circuit_filters.get(entity.entity_number) === true);

    const shared_filters = sharedValue(entities, statedFiltersOf);
    const shared_mode = sharedValue(entities, activeFilterModeOf);
    const any_explicit = entities.some(entity => (entity.stated.filters?.length ?? 0) > 0);
    const all_explicit = entities.every(entity => (entity.stated.filters?.length ?? 0) > 0);
    const items_mixed = shared_filters.kind === 'mixed';
    const modes_mixed = shared_mode.kind === 'mixed';
    const is_stated_empty = !items_mixed && entities.every(isStatedNoFilters);
    const shown_filters: ItemRef[] | undefined = items_mixed
        ? []
        : shared_filters.value === undefined
            ? undefined
            : [...shared_filters.value];

    // Infer source items and automatic filters only for a single inserter with a read row so large selections stay fast.
    const single_row = is_single ? inserterRowOf(single, facts) : null;
    const read_rows = useMemo(
        () => !is_single || single_row === null ? null : (single.row !== null ? rowsOf(all_entities) : facts.whole_rows),
        [is_single, single_row, single.row, all_entities, facts.whole_rows],
    );
    const inferred = useMemo(() => {
        if (!is_single || single_row === null || read_rows === null) return [];
        return inferInserterItems(single_row, read_rows.machines, read_rows.belts, read_rows.chests, getRecipeInfo, read_rows.inserters, crafting_machines, read_rows.drills);
    }, [is_single, single_row, read_rows, getRecipeInfo, crafting_machines]);
    const priority = useMemo(() => {
        if (!is_single || single_row === null || read_rows === null) return undefined;
        const ids = sourceItemsOf(single_row.source, read_rows.machines, read_rows.belts, read_rows.chests, getRecipeInfo, read_rows.inserters, read_rows.drills);
        return ids.length > 0 ? { label: 'From source', ids } : undefined;
    }, [is_single, single_row, read_rows, getRecipeInfo]);

    const unused_mode_entities = entities.filter(entity => unusedInserterFieldsOf(entity, facts).filter_mode);

    const applyFilterItems = (next: readonly ItemRef[] | undefined) => {
        edit(editInserterFilters(entities, facts, next));
    };

    const current_mode: 'whitelist' | 'blacklist' | null = shared_mode.kind === 'same' ? shared_mode.value : null;
    const displayed_inferred = items_mixed || is_stated_empty ? [] : inferred;

    return <Box sx={{ display: 'grid', gap: 0.75 }}>
        <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>Filters</Typography>
        {items_mixed && <Typography variant="caption" color="textSecondary" data-mixed-filters="">
            {DIFFERENT_VALUES} across {countOf(entities.length, 'inserter', 'inserters')}. Choose an item to set filters for all of them.
        </Typography>}
        <FilterSlotSelector
            first_ref={first_slot}
            filters={shown_filters}
            inferred_filters={displayed_inferred}
            item_names={item_names_composite}
            priority={priority}
            max_slots={MAX_INSERTER_FILTERS}
            group_aria_label={withCount('Inserter filter slots', entities.length)}
            hide_empty_hint
            onFilterChange={(slot, item) => {
                const base = items_mixed || is_stated_empty ? [] : shown_filters;
                const result = setFilterSlot(base, displayed_inferred.slice(0, MAX_INSERTER_FILTERS), slot, item);
                applyFilterItems(result.filters);
            }}
            onRemoveFilter={slot => {
                const base = items_mixed || is_stated_empty ? [] : shown_filters;
                const result = removeFilterSlot(base, displayed_inferred.slice(0, MAX_INSERTER_FILTERS), slot);
                applyFilterItems(result.filters);
            }}
        />
        {is_stated_empty && <Typography variant="caption" color="textSecondary">No filter (set by hand)</Typography>}
        {!items_mixed && shown_filters === undefined && <Typography variant="caption" color="textSecondary">
            {is_single
                ? inferred.length > 0 ? 'Automatic filters · From source and destination' : 'Automatic · No items inferred'
                : 'Automatic filters'}
        </Typography>}
        {has_circuit && <Typography variant="caption" color="textSecondary" data-circuit-filters="">
            {is_single
                ? "A circuit sets this inserter's filters."
                : circuit_entities.length === entities.length
                    ? `A circuit sets filters on all ${countOf(entities.length, 'inserter', 'inserters')}.`
                    : `A circuit sets filters on ${circuit_entities.length} of ${entities.length} inserters.`}
        </Typography>}
        {(all_explicit || any_explicit || circuit_answered_entities.length > 0) && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 0.25 }}>
            {all_explicit && <ToggleButtonGroup
                size="small"
                exclusive
                value={current_mode}
                aria-label={withCount('Filter mode', entities.length)}
                onChange={(_, mode: 'whitelist' | 'blacklist' | null) => {
                    if (mode === null) return;
                    edit(stateEdit(numbers, { filter_mode: mode === 'blacklist' ? 'blacklist' : undefined }));
                }}>
                <ToggleButton value="whitelist" sx={{ py: 0.25, px: 1, fontSize: 12.5, textTransform: 'none' }}>Allow list</ToggleButton>
                <ToggleButton value="blacklist" sx={{ py: 0.25, px: 1, fontSize: 12.5, textTransform: 'none' }}>Block list</ToggleButton>
            </ToggleButtonGroup>}
            {all_explicit && modes_mixed && <Typography variant="caption" color="textSecondary" data-mixed-filter-mode="">
                {DIFFERENT_VALUES}: Allow list and Block list. Choose one to set all.
            </Typography>}
            {any_explicit && <Button size="small" color="inherit" sx={{ textTransform: 'none' }} onClick={() => {
                first_slot.current?.focus();
                applyFilterItems(undefined);
                announce(has_circuit
                    ? (is_single ? 'Filters cleared.' : `Filters cleared for ${countOf(entities.length, 'inserter', 'inserters')}.`)
                    : (is_single ? 'Filters follow source and destination again.' : `Automatic filters set for ${countOf(entities.length, 'inserter', 'inserters')}.`));
            }}>
                {has_circuit
                    ? (is_single ? 'Clear filters' : `Clear filters for ${entities.length}`)
                    : (is_single ? 'Use automatic filters' : `Use automatic filters for ${entities.length}`)}
            </Button>}
            {circuit_answered_entities.length > 0 && <Button size="small" color="inherit" sx={{ textTransform: 'none' }} onClick={() => {
                first_slot.current?.focus();
                edit(stateEdit(circuit_answered_entities.map(entity => entity.entity_number), { filters: undefined }));
                announce(circuit_answered_entities.length === 1
                    ? 'Blueprint filters restored.'
                    : `Blueprint filters restored for ${countOf(circuit_answered_entities.length, 'inserter', 'inserters')}.`);
            }}>
                {is_single ? 'Use blueprint filters' : `Use blueprint filters for ${circuit_answered_entities.length}`}
            </Button>}
        </Box>}
        {current_mode === 'blacklist' && <Typography variant="caption" color="textSecondary">{BLACKLIST_NOTE}</Typography>}
        {unused_mode_entities.length > 0 && <Box data-unused-field="filter_mode" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
            <Typography variant="caption" color="textSecondary">
                {is_single
                    ? 'Filter mode: Not used by this inserter.'
                    : `Filter mode: Not used by ${countOf(unused_mode_entities.length, 'inserter', 'inserters')}.`}
            </Typography>
            <Button size="small" color="inherit" variant="outlined" sx={{ textTransform: 'none', py: 0, minHeight: 24 }}
                onClick={() => edit(stateEdit(unused_mode_entities.map(e => e.entity_number), { filter_mode: undefined }))}>
                Remove
            </Button>
        </Box>}
    </Box>;
}

/** Hand size override field (under Used for the clock) for one or many selected inserters, reusing InserterStackSizeControl. */
export function InserterHandSizeField({ entities }: { entities: readonly InserterEntity[] }) {
    const { edit, facts } = useBuildEditor();
    const { joins, endStep } = useTypedStep('override_stack_size');
    const status_id = useId();
    const is_single = entities.length === 1;
    const numbers = entities.map(entity => entity.entity_number);

    const draft_key = is_single ? `hand:${entities[0].key}` : `hand:many:${[...numbers].sort((a, b) => a - b).join(',')}`;
    const base_key = entities.map(entity => `${entity.entity_number}:${entity.stated.override_stack_size ?? ''}`).join('|');
    const stillValid = useMemo(() => {
        const entries = base_key.split('|').map(pair => {
            const [num, value] = pair.split(':');
            return [Number(num), value] as const;
        });
        return (by_number: ReadonlyMap<number, EditorEntity>) => entries.every(([num, value]) => {
            const current = by_number.get(num);
            return current?.kind === 'inserter' && String(current.stated.override_stack_size ?? '') === value;
        });
    }, [base_key]);
    const [draft_text, setDraftText] = useFieldDraft(draft_key, base_key, stillValid);

    const overridden = entities.filter(hasHandOverride);
    const is_set = overridden.length > 0;
    const resolved_hands = entities.map(entity => resolvedFieldOf(entity, facts, 'override_stack_size'));
    const calculated_values = resolved_hands.map(resolved => calculatedValueOf(resolved));
    const shared_calc = sharedValue(entities, (_, index) => calculated_values[index]);
    const calculated = shared_calc.kind === 'same' ? shared_calc.value : null;

    const shown_values = entities.map((entity, index) => {
        const stated = entity.stated.override_stack_size;
        return countsInserterHandOverride(stated) ? stated : resolved_hands[index].value;
    });
    const shared_shown = sharedValue(entities, (_, index) => shown_values[index]);
    const common_shown = shared_shown.kind === 'same' ? shared_shown.value : null;
    const is_mixed = shared_shown.kind === 'mixed';

    const capped = entities.flatMap((entity, index) => {
        const stated = entity.stated.override_stack_size;
        const actual = resolved_hands[index].value;
        return countsInserterHandOverride(stated) && actual !== null && actual < stated ? [actual] : [];
    });
    const capped_values = [...new Set(capped)].sort((a, b) => a - b);

    const parsed = draft_text === undefined ? null : parseHandSizeText(draft_text);
    const shown_text = draft_text ?? (common_shown === null ? '' : String(common_shown));
    const numeric_value = draft_text !== undefined
        ? (parsed?.kind === 'valid' ? parsed.value : null)
        : common_shown;

    const handleTextChange = (text: string) => {
        const next = parseHandSizeText(text);
        if (next.kind === 'valid') {
            setDraftText(undefined);
            if (is_mixed || next.value !== common_shown) {
                edit(stateEdit(numbers, { override_stack_size: next.value }), joins);
            }
            return;
        }
        setDraftText(text);
    };

    const handleBlur = (event: FocusEvent<HTMLElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        // Leaving an emptied field returns it to the calculated value in one Undo step; non-empty unfinished text stays.
        if (parsed?.kind === 'empty') {
            setDraftText(undefined);
            if (is_set) {
                edit(stateEdit(overridden.map(entity => entity.entity_number), { override_stack_size: undefined }), joins);
            }
        }
        endStep();
    };

    const handleReset = () => {
        setDraftText(undefined);
        edit(stateEdit(overridden.map(entity => entity.entity_number), { override_stack_size: undefined }));
        endStep();
    };

    const reset_label = calculated !== null
        ? `Reset to ${calculated}`
        : is_single ? 'Reset' : `Reset ${countOf(overridden.length, 'override', 'overrides')}`;

    const capped_note = capped.length === 0
        ? null
        : is_single || (capped.length === entities.length && capped_values.length === 1)
            ? `Counts as ${capped_values[0]} (capped by inserter capacity).`
            : `Counts as ${capped_values.join(', ')} on ${countOf(capped.length, 'inserter', 'inserters')}.`;

    return <Box id={overrideFieldId('override_stack_size')} data-override={is_set ? '' : undefined}
        onBlur={handleBlur}
        sx={{ minWidth: 0, ...(is_set && {
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
            '& .MuiInputLabel-root': { color: 'info.main' },
        }) }}>
        <InserterStackSizeControl
            label={is_single ? 'Inserter' : countOf(entities.length, 'inserter', 'inserters')}
            value={{ prototype: entities[0].prototype, stack_size: entities[0].stated.override_stack_size }}
            override_mode={{
                label: 'Hand size',
                shrink_label: is_mixed || draft_text !== undefined,
                placeholder: is_mixed ? DIFFERENT_VALUES : common_shown === null ? 'Unavailable' : undefined,
                input_aria_label: withCount('Hand size', entities.length),
                described_by: is_set ? status_id : undefined,
                problem: parsed?.kind === 'invalid' ? parsed.message : undefined,
                draft: {
                    text: shown_text,
                    value: numeric_value,
                    onChange: handleTextChange,
                },
            }}
        />
        {is_set && <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, alignItems: 'baseline', mt: 0.25 }}>
            <Typography id={status_id} variant="caption" sx={{ color: 'info.main', fontWeight: 700 }}>
                {is_single || overridden.length === entities.length ? 'Override' : `${countOf(overridden.length, 'override', 'overrides')}`}
                {calculated !== null && <Box component="span" sx={VISUALLY_HIDDEN}>, calculated {calculated}</Box>}
            </Typography>
            <Link component="button" type="button" variant="caption" sx={{ fontWeight: 700, color: 'info.main', textDecorationColor: 'currentcolor' }} onClick={handleReset}>
                {reset_label}
            </Link>
        </Box>}
        {capped_note !== null && <Typography data-capped-hand-size="" variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.25 }}>
            {capped_note}
        </Typography>}
    </Box>;
}

/** Mounted only while the rule modal is open so large multi-selections pay zero cost during ordinary renders. */
function InserterRuleDialog({ entities, shared_rule, is_mixed, onClose }: {
    entities: readonly InserterEntity[];
    shared_rule: ReturnType<typeof effectiveRuleOf>;
    is_mixed: boolean;
    onClose: () => void;
}) {
    const { edit, entities: all_entities } = useBuildEditor();
    const { getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const { titleOf } = useEntityWords();
    const is_single = entities.length === 1;
    const single = entities[0];
    const numbers = entities.map(entity => entity.entity_number);
    const exclude = useMemo(() => new Set(numbers), [numbers]);

    const read_rows = useMemo(() => rowsOf(all_entities), [all_entities]);
    const active_rows = useMemo(() => entities.flatMap(entity => entity.row === null ? [] : [entity.row]), [entities]);
    const available_items = useMemo(
        () => itemsUnion(active_rows.map(row => itemsAround(row, read_rows.machines, read_rows.belts, read_rows.chests, getRecipeInfo, read_rows.inserters, crafting_machines, read_rows.drills))),
        [active_rows, read_rows, getRecipeInfo, crafting_machines],
    );
    const moved_items = useMemo(
        () => itemsUnion(entities.map(entity => {
            const inferred = entity.row === null ? [] : inferInserterItems(entity.row, read_rows.machines, read_rows.belts, read_rows.chests, getRecipeInfo, read_rows.inserters, crafting_machines, read_rows.drills);
            return effectiveMovedItemsOf(entity.stated.filters, entity.stated.filter_mode, inferred);
        })),
        [entities, read_rows, getRecipeInfo, crafting_machines],
    );
    const copy_from_options = useMemo(
        () => ruleCopySourcesOf(all_entities, exclude, titleOf),
        [all_entities, exclude, titleOf],
    );

    const source_type = commonValue(active_rows, row => row.source.type) ?? undefined;
    const sink_type = commonValue(active_rows, row => row.sink.type) ?? undefined;
    const stack_size = commonValue(active_rows, effectiveInserterStackSize) ?? undefined;

    return <EnableControlModal
        open
        onClose={onClose}
        entity_type="inserter"
        entity_id={is_single ? single.id ?? 0 : 0}
        entity_label={is_single ? titleOf(single) : countOf(entities.length, 'inserter', 'inserters')}
        current_override={is_mixed ? undefined : shared_rule}
        apply_unchanged={is_mixed}
        source_type={source_type}
        sink_type={sink_type}
        stack_size={stack_size}
        available_items={available_items}
        moved_items={moved_items}
        copy_from_options={copy_from_options}
        onSave={next => {
            const normalized = next?.mode === EnableControlMode.AUTO ? undefined : (next as EnableControlOverrideConfig | undefined);
            edit(stateEdit(numbers, { enable_control: normalized }));
        }}
    />;
}

/** Enabled override field (under Used for the clock) reading "Auto" when unset, opening EnableControlModal to edit or copy. */
export function InserterEnabledField({ entities }: { entities: readonly InserterEntity[] }) {
    const { edit, facts, view } = useBuildEditor();
    const [open, setOpen] = useState(false);
    const status_id = useId();
    const is_single = entities.length === 1;

    const shared_rule = sharedValue(entities, comparableRuleOf);
    const overridden = entities.filter(hasRuleOverride);
    const is_set = overridden.length > 0;
    const all_calculated_auto = is_set && overridden.every(entity => resolvedFieldOf(entity, facts, 'enable_control').calculated.kind === 'calculated');
    const reset_label = all_calculated_auto
        ? 'Reset to Auto'
        : is_single ? 'Reset' : `Reset ${countOf(overridden.length, 'override', 'overrides')}`;
    const is_mixed = shared_rule.kind === 'mixed';
    const display_text = is_mixed ? DIFFERENT_VALUES : describeEnableRule(shared_rule.value).summary;
    const unused_rule_entities = entities.filter(entity => unusedInserterFieldsOf(entity, facts).enable_control);

    const handleReset = () => {
        edit(stateEdit(overridden.map(entity => entity.entity_number), { enable_control: undefined }));
    };

    const button_aria_label = `${withCount('Enabled', entities.length)}: ${display_text}`;

    return <Box id={overrideFieldId('enable_control')} data-override={is_set ? '' : undefined} sx={{ minWidth: 0 }}>
        <ButtonBase
            type="button"
            disabled={view === 'diagram'}
            aria-label={button_aria_label}
            aria-describedby={is_set ? status_id : undefined}
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
            sx={{
                display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'center',
                width: '100%', minHeight: 40, px: 1.5, py: 0.5, borderRadius: 1, textAlign: 'left',
                border: is_set ? '2px solid' : '1px solid',
                borderColor: is_set ? 'info.main' : 'action.disabled',
                bgcolor: 'transparent',
                '&:hover': { borderColor: is_set ? 'info.main' : 'text.primary' },
                '&.Mui-focusVisible': { outline: '2px solid var(--studio-pulse)', outlineOffset: 1 },
            }}>
            <Typography component="span" variant="caption" sx={{ lineHeight: 1.1, color: is_set ? 'info.main' : 'text.secondary' }}>
                Enabled
            </Typography>
            <Typography component="span" variant="body2" noWrap sx={{ width: '100%', fontWeight: is_set ? 600 : 400, color: is_mixed ? 'text.secondary' : 'text.primary' }}>
                {display_text}
            </Typography>
        </ButtonBase>
        {is_set && <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, alignItems: 'baseline', mt: 0.25 }}>
            <Typography id={status_id} variant="caption" sx={{ color: 'info.main', fontWeight: 700 }}>
                {is_single || overridden.length === entities.length ? 'Override' : `${countOf(overridden.length, 'override', 'overrides')}`}
                {all_calculated_auto && <Box component="span" sx={VISUALLY_HIDDEN}>, calculated Auto</Box>}
            </Typography>
            <Link component="button" type="button" variant="caption" sx={{ fontWeight: 700, color: 'info.main', textDecorationColor: 'currentcolor' }} onClick={handleReset}>
                {reset_label}
            </Link>
        </Box>}
        {unused_rule_entities.length > 0 && <Typography data-unused-field="enable_control" variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.25 }}>
            {is_single ? 'Not used by this inserter.' : `Not used by ${countOf(unused_rule_entities.length, 'inserter', 'inserters')}.`}
        </Typography>}
        {open && view !== 'diagram' && <InserterRuleDialog
            entities={entities}
            shared_rule={shared_rule.kind === 'same' ? shared_rule.value : undefined}
            is_mixed={is_mixed}
            onClose={() => setOpen(false)}
        />}
    </Box>;
}

/** Front-end supply control in Connections: applies only to front-straight-end belt pickups and surfaces unused saved values. */
export function InserterFrontEndSupplyField({ entities }: { entities: readonly InserterEntity[] }) {
    const { edit, facts } = useBuildEditor();
    const is_single = entities.length === 1;
    const front_entities = frontPickupEntitiesOf(entities, facts);
    const unused_entities = entities.filter(entity => unusedInserterFieldsOf(entity, facts).front_end_supply);

    if (front_entities.length === 0 && unused_entities.length === 0) return null;

    const front_numbers = front_entities.map(entity => entity.entity_number);
    const shared_supply = front_entities.length > 0
        ? sharedValue(front_entities, entity => {
            const row = inserterRowOf(entity, facts);
            return entity.stated.front_end_supply ?? (row?.source.type === 'belt' ? row.source.front_end_supply : undefined);
        })
        : null;
    const any_stated_front = front_entities.some(entity => entity.stated.front_end_supply !== undefined);
    const partial_count = !is_single && front_entities.length > 0 && front_entities.length < entities.length;
    const field_aria_label = is_single
        ? 'Front-end supply'
        : partial_count
            ? `Front-end supply for ${front_entities.length} of ${entities.length} inserters`
            : withCount('Front-end supply', front_entities.length);

    return <Box sx={{ display: 'grid', gap: 1 }}>
        {front_entities.length > 0 && <Box sx={{ display: 'grid', gap: 0.5 }}>
            <SelectField
                label="Front-end supply"
                shrink
                fullWidth
                value={shared_supply?.kind === 'same' ? shared_supply.value : undefined}
                placeholder={shared_supply?.kind === 'mixed' ? DIFFERENT_VALUES : 'Not set'}
                input_aria_label={field_aria_label}
                helper_text={partial_count ? `Applies to ${front_entities.length} of ${entities.length} selected inserters (front pickups only).` : undefined}
                options={SUPPLY_OPTIONS}
                render={value => FRONT_END_SUPPLY_LABELS[value]}
                onChange={value => edit(stateEdit(front_numbers, { front_end_supply: value }))}
            />
            {any_stated_front && <Box>
                <Link component="button" type="button" variant="caption" sx={{ fontWeight: 600 }}
                    onClick={() => edit(stateEdit(front_numbers, { front_end_supply: undefined }))}>
                    {is_single ? 'Clear stated supply' : `Clear stated supply for ${countOf(front_entities.length, 'inserter', 'inserters')}`}
                </Link>
            </Box>}
        </Box>}
        {unused_entities.length > 0 && <Box data-unused-field="front_end_supply" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
            <Typography variant="body2" color="textSecondary">
                {is_single
                    ? `Front-end supply (${FRONT_END_SUPPLY_LABELS[unused_entities[0].stated.front_end_supply!]}): Not used by this inserter.`
                    : `Front-end supply: Not used by ${countOf(unused_entities.length, 'inserter', 'inserters')}.`}
            </Typography>
            <Button size="small" color="inherit" variant="outlined" sx={{ textTransform: 'none' }}
                onClick={() => edit(stateEdit(unused_entities.map(e => e.entity_number), { front_end_supply: undefined }))}>
                Remove
            </Button>
        </Box>}
    </Box>;
}
