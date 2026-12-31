import { useId, useMemo, useRef, useState, type FocusEvent } from 'react';
import { Box, Button, ButtonBase, Link, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { countsInserterHandOverride, decodedItemRef, EnableControlMode, type ItemRef } from 'clock-generator/light';
import type { EnableControlOverrideConfig } from 'clock-generator/browser';
import { EnableControlModal } from '@/components/fields/EnableControlModal';
import { InserterKindFields } from '@/components/fields/InserterKindFields';
import { InserterStackSizeControl } from '@/components/fields/InserterStackSizeControl';
import { FilterSlotSelector } from '@/components/FilterSlotSelector';
import { GameName } from '@/controls/GameName';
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
import { touchHeight } from '../narrow';
import { rowsOf, type EditorEntity } from '../model/entities';
import {
    editInserterFilterRows,
    inserterFilterRowsOf,
    MAX_INSERTER_FILTERS,
    singleCircuitFilterViewOf,
    type IgnoredInserterFilterRow,
    type InserterFilterOp,
    type InserterFilterView,
} from '../model/inserterFilters';
import { overrideFieldId } from '../model/overrides';
import { calculatedValueOf, resolvedFieldOf } from '../model/resolved';
import { stateEdit } from '../model/statements';
import { useEntityWords } from '../useEntityWords';
import { useTypedStep } from '../useTypedStep';
import { useFieldDraft } from './inserterDrafts';
import {
    activeFilterModeOf,
    comparableRuleOf,
    effectiveMovedItemsOf,
    type effectiveRuleOf,
    filterItemOccurrence,
    frontPickupEntitiesOf,
    hasHandOverride,
    hasRuleOverride,
    ignoredInserterFilterDetails,
    inserterRowOf,
    isStatedNoFilters,
    parseHandSizeText,
    ruleCopySourcesOf,
    sharedFilters,
    sharedValue,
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
    const { build, edit, entities: all_entities, facts, view } = useBuildEditor();
    const { item_names_composite, getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const announce = useAnnounce();
    const first_slot = useRef<HTMLButtonElement>(null);
    const is_single = entities.length === 1;
    const single = entities[0];
    const disabled = view === 'diagram';
    const numbers = entities.map(entity => entity.entity_number);
    const targets = entities.map(entity => ({ entity_number: entity.entity_number, label: entity.label }));

    const circuit_entities = entities.filter(entity => facts.circuit_filters.has(entity.entity_number));
    const has_circuit = circuit_entities.length > 0;
    const circuit_answered_entities = circuit_entities.filter(entity => facts.circuit_filters.get(entity.entity_number) === true);

    const filter_rows_by_number = useMemo(
        () => new Map(entities.map(entity => [entity.entity_number, inserterFilterRowsOf(build, entity.entity_number)])),
        [build, entities],
    );
    const isAnsweredCircuit = (entity: InserterEntity): boolean =>
        facts.circuit_filters.get(entity.entity_number) === true;
    const hasAnyRow = (entity: InserterEntity): boolean => {
        if (isAnsweredCircuit(entity)) return (entity.stated.filters?.length ?? 0) > 0;
        const rows = filter_rows_by_number.get(entity.entity_number)!;
        return rows.counted.length > 0 || rows.blocking.length > 0 || rows.ignored.length > 0;
    };
    const isClearable = (entity: InserterEntity): boolean =>
        facts.circuit_filters.has(entity.entity_number)
            ? !isAnsweredCircuit(entity) || (entity.stated.filters?.length ?? 0) > 0
            : hasAnyRow(entity);
    const single_is_circuit = is_single && facts.circuit_filters.has(single.entity_number);
    const single_circuit_answered = is_single && facts.circuit_filters.get(single.entity_number) === true;
    const single_rows = filter_rows_by_number.get(single.entity_number)!;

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

    const shared_filters = sharedFilters(entities);
    const shared_mode = sharedValue(entities, entity => activeFilterModeOf(entity, hasAnyRow(entity)));
    const all_have_mode = entities.every(hasAnyRow);
    const items_mixed = shared_filters.kind === 'mixed';
    const modes_mixed = shared_mode.kind === 'mixed';
    const current_mode: 'whitelist' | 'blacklist' | null = shared_mode.kind === 'same' ? shared_mode.value : null;

    const applyFilterOp = (op: InserterFilterOp) => {
        edit(editInserterFilterRows(targets, facts.circuit_filters, op));
    };

    // Two separate paths: a single circuit-set inserter gets its own described state from the model;
    // ordinary inserters and multi-selections keep their existing row-by-place view.
    const circuit_view = useMemo(
        () => single_is_circuit ? singleCircuitFilterViewOf(build, targets[0], inferred) : null,
        // eslint-disable-next-line react-hooks/exhaustive-deps -- targets[0] is derived from single
        [single_is_circuit, build, single.entity_number, single.label, inferred],
    );

    const ordinary_entities = entities.filter(entity => !facts.circuit_filters.has(entity.entity_number));
    const single_blocking = is_single && !single_circuit_answered ? single_rows.blocking : [];
    const single_ignored = is_single && !single_circuit_answered ? single_rows.ignored : [];
    const blocking_inserter_count = entities.filter(entity =>
        facts.circuit_filters.get(entity.entity_number) !== true
        && (filter_rows_by_number.get(entity.entity_number)?.blocking.length ?? 0) > 0,
    ).length;
    const ignored_inserter_count = entities.filter(entity =>
        facts.circuit_filters.get(entity.entity_number) !== true
        && (filter_rows_by_number.get(entity.entity_number)?.ignored.length ?? 0) > 0,
    ).length;

    const is_stated_empty = circuit_view !== null
        ? circuit_view.circuit_has_answer && (circuit_view.filters?.length ?? 0) === 0
        : !items_mixed && entities.every(isStatedNoFilters);

    const ordinaryView = (): InserterFilterView => {
        const shown_filters: ItemRef[] | undefined = items_mixed
            ? []
            : shared_filters.value === undefined
                ? undefined
                : [...shared_filters.value];
        const shown_counted_count = items_mixed ? 0 : (shown_filters?.length ?? 0);
        const min_ordinary_slots = ordinary_entities.length > 0
            ? Math.min(...ordinary_entities.map(entity => {
                const rows = filter_rows_by_number.get(entity.entity_number)!;
                return MAX_INSERTER_FILTERS - rows.blocking.length - rows.ignored.length;
            }))
            : MAX_INSERTER_FILTERS;
        const max_slots = ordinary_entities.length > 0
            ? Math.max(shown_counted_count, Math.max(0, min_ordinary_slots))
            : MAX_INSERTER_FILTERS;
        const single_is_blacklist = is_single
            && single.stated.filter_mode === 'blacklist'
            && single_rows.counted.length === 0;
        const inferred_filters = items_mixed || is_stated_empty || single_is_blacklist ? [] : inferred;
        return {
            filters: shown_filters,
            inferred_filters,
            max_slots,
            can_clear: entities.some(isClearable),
            can_restore_blueprint: circuit_answered_entities.length > 0,
            circuit_has_answer: false,
            onSet: (slot, item) => {
                if (items_mixed) return editInserterFilterRows(targets, facts.circuit_filters, { kind: 'replace_counted', items: [item] });
                if (is_single) {
                    if (single_rows.counted.length > 0) {
                        const existing = single_rows.counted[slot];
                        return editInserterFilterRows(targets, facts.circuit_filters, existing !== undefined
                            ? { kind: 'replace', place: existing.place, item }
                            : { kind: 'add', item });
                    }
                    if (single_is_blacklist) return editInserterFilterRows(targets, facts.circuit_filters, { kind: 'add', item });
                    const result = setFilterSlot(undefined, inferred_filters, slot, item);
                    return editInserterFilterRows(targets, facts.circuit_filters, { kind: 'replace_counted', items: result.filters ?? [] });
                }
                if (shown_filters !== undefined && shown_filters.length > 0) {
                    return editInserterFilterRows(targets, facts.circuit_filters, slot < shown_filters.length
                        ? { kind: 'replace_item', item: shown_filters[slot], occurrence: filterItemOccurrence(shown_filters, slot), next: item }
                        : { kind: 'add', item });
                }
                return editInserterFilterRows(targets, facts.circuit_filters, { kind: 'add', item });
            },
            onRemove: slot => {
                if (items_mixed) return null;
                if (is_single) {
                    if (single_rows.counted.length > 0) {
                        const existing = single_rows.counted[slot];
                        return existing !== undefined
                            ? editInserterFilterRows(targets, facts.circuit_filters, { kind: 'remove', place: existing.place })
                            : null;
                    }
                    if (single_is_blacklist) return null;
                    const result = removeFilterSlot(undefined, inferred_filters, slot);
                    if (!result.filters?.length) return null;
                    return editInserterFilterRows(targets, facts.circuit_filters, { kind: 'replace_counted', items: result.filters });
                }
                if (shown_filters !== undefined && slot < shown_filters.length) {
                    return editInserterFilterRows(targets, facts.circuit_filters, { kind: 'remove_item', item: shown_filters[slot], occurrence: filterItemOccurrence(shown_filters, slot) });
                }
                return null;
            },
            onClear: () => editInserterFilterRows(targets, facts.circuit_filters, { kind: 'clear_all' }),
        };
    };

    const filter_view = circuit_view ?? ordinaryView();
    const shown_counted_count = items_mixed ? 0 : (filter_view.filters?.length ?? 0);
    const unused_mode_entities = entities.filter(entity => unusedInserterFieldsOf(entity, facts, hasAnyRow(entity)).filter_mode);
    const only_ignored_single = is_single && !single_is_circuit && single_rows.counted.length === 0 && single_rows.blocking.length === 0 && single_rows.ignored.length > 0;
    const only_blocking_single = is_single && !single_is_circuit && single_rows.counted.length === 0 && single_rows.blocking.length > 0;
    const all_slots_ignored = circuit_view === null && ordinary_entities.length > 0 && shown_counted_count === 0 && filter_view.max_slots === 0;

    const renderRowEntry = (entry: IgnoredInserterFilterRow) => {
        const { detail, reason } = ignoredInserterFilterDetails(entry);
        const decoded = decodedItemRef(entry.item, entry.quality);
        return <Box key={entry.place} data-ignored-inserter-filter={String(entry.place)} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
            <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {decoded !== undefined
                        ? <GameName id={decoded} icon_size={16} with_quality_pip />
                        : (entry.item ?? 'Empty filter')}{' '}
                    ({detail})
                </Typography>
                <Typography variant="caption" color="textSecondary">{reason}</Typography>
            </Box>
            {!single_is_circuit && <Button size="small" color="inherit" variant="outlined" disabled={disabled} sx={{ textTransform: 'none', flexShrink: 0, minHeight: touchHeight() }}
                onClick={() => applyFilterOp({ kind: 'remove', place: entry.place })}>
                Remove
            </Button>}
        </Box>;
    };

    return <Box sx={{ display: 'grid', gap: 0.75 }}>
        <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>Filters</Typography>
        {items_mixed && <Typography variant="caption" color="textSecondary" data-mixed-filters="">
            {DIFFERENT_VALUES} across {countOf(entities.length, 'inserter', 'inserters')}. Choose an item to set filters for all of them.
        </Typography>}
        {!all_slots_ignored ? <FilterSlotSelector
            first_ref={first_slot}
            filters={filter_view.filters}
            inferred_filters={filter_view.inferred_filters}
            item_names={item_names_composite}
            priority={priority}
            max_slots={filter_view.max_slots}
            group_aria_label={withCount('Inserter filter slots', entities.length)}
            hide_empty_hint
            onFilterChange={(slot, item) => {
                const action = filter_view.onSet(slot, item);
                if (action !== null) edit(action);
            }}
            onRemoveFilter={slot => {
                const action = filter_view.onRemove(slot);
                if (action !== null) edit(action);
            }}
        /> : <Typography variant="caption" color="textSecondary" data-all-slots-ignored="">
            All {MAX_INSERTER_FILTERS} filter slots are used{is_single ? ' by kept rows. Remove one below to add a filter.' : ' on at least one selected inserter. Remove a row to add a filter.'}
        </Typography>}
        {is_stated_empty && <Typography variant="caption" color="textSecondary">No filter (set by hand)</Typography>}
        {!items_mixed && filter_view.filters === undefined && <Typography variant="caption" color="textSecondary">
            {only_blocking_single
                ? single_blocking.length === 1
                    ? 'Stops the clock until the filter row below is removed or replaced.'
                    : 'Stops the clock until the filter rows below are removed or replaced.'
                : only_ignored_single
                    ? 'Automatic filters for the clock (only empty rows remain).'
                    : is_single
                        ? inferred.length > 0 ? 'Automatic filters · From source and destination' : 'Automatic · No items inferred'
                        : 'Automatic filters'}
        </Typography>}
        {is_single && single_blocking.length > 0 && <Box data-blocking-inserter-filters="" sx={{ p: 1, border: '1px solid', borderColor: 'error.main', borderRadius: 1, display: 'grid', gap: 0.75 }}>
            <Typography variant="caption" sx={{ color: 'error.light', fontWeight: 600 }}>
                {single_is_circuit
                    ? 'Blueprint filter rows stop the clock (set filters above to replace them):'
                    : 'Stops the clock (remove or replace to solve):'}
            </Typography>
            {single_blocking.map(renderRowEntry)}
        </Box>}
        {is_single && single_ignored.length > 0 && <Box data-ignored-inserter-filters="" sx={{ p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1, display: 'grid', gap: 0.75 }}>
            <Typography variant="caption" color="textSecondary" sx={{ fontWeight: 600 }}>
                {single_is_circuit
                    ? 'Blueprint filter rows that do not count:'
                    : 'Not counted for the clock (kept untouched):'}
            </Typography>
            {single_ignored.map(renderRowEntry)}
        </Box>}
        {!is_single && blocking_inserter_count > 0 && <Typography variant="caption" sx={{ color: 'error.light', fontWeight: 600 }} data-blocking-inserter-filters="">
            {blocking_inserter_count === 1
                ? '1 inserter has filter rows that stop the clock. Remove or replace them to solve.'
                : `${blocking_inserter_count} inserters have filter rows that stop the clock. Remove or replace them to solve.`}
        </Typography>}
        {!is_single && ignored_inserter_count > 0 && <Typography variant="caption" color="textSecondary" data-ignored-inserter-filters="">
            {ignored_inserter_count === 1
                ? '1 inserter has empty filter rows that do not count.'
                : `${ignored_inserter_count} inserters have empty filter rows that do not count.`}
        </Typography>}
        {has_circuit && <Typography variant="caption" color="textSecondary" data-circuit-filters="">
            {is_single
                ? "A circuit sets this inserter's filters."
                : circuit_entities.length === entities.length
                    ? `A circuit sets filters on all ${countOf(entities.length, 'inserter', 'inserters')}.`
                    : `A circuit sets filters on ${circuit_entities.length} of ${entities.length} inserters.`}
        </Typography>}
        {(all_have_mode || filter_view.can_clear || filter_view.can_restore_blueprint) && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 0.25 }}>
            {all_have_mode && <ToggleButtonGroup
                size="small"
                exclusive
                value={current_mode}
                aria-label={withCount('Filter mode', entities.length)}
                onChange={(_, mode: 'whitelist' | 'blacklist' | null) => {
                    if (mode === null) return;
                    edit(stateEdit(numbers, { filter_mode: mode === 'blacklist' ? 'blacklist' : undefined }));
                }}>
                <ToggleButton value="whitelist" sx={{ py: 0.25, px: 1, fontSize: 12.5, textTransform: 'none', minHeight: touchHeight() }}>Allow list</ToggleButton>
                <ToggleButton value="blacklist" sx={{ py: 0.25, px: 1, fontSize: 12.5, textTransform: 'none', minHeight: touchHeight() }}>Block list</ToggleButton>
            </ToggleButtonGroup>}
            {all_have_mode && modes_mixed && <Typography variant="caption" color="textSecondary" data-mixed-filter-mode="">
                {DIFFERENT_VALUES}: Allow list and Block list. Choose one to set all.
            </Typography>}
            {filter_view.can_clear && <Button size="small" color="inherit" sx={{ textTransform: 'none', minHeight: touchHeight() }} onClick={() => {
                first_slot.current?.focus();
                const action = filter_view.onClear();
                if (action !== null) edit(action);
                announce(has_circuit
                    ? (is_single ? 'Filters cleared.' : `Filters cleared for ${countOf(entities.length, 'inserter', 'inserters')}.`)
                    : (is_single ? 'Filters follow source and destination again.' : `Automatic filters set for ${countOf(entities.length, 'inserter', 'inserters')}.`));
            }}>
                {has_circuit
                    ? (is_single ? 'Clear filters' : `Clear filters for ${entities.length}`)
                    : (is_single ? 'Use automatic filters' : `Use automatic filters for ${entities.length}`)}
            </Button>}
            {filter_view.can_restore_blueprint && <Button size="small" color="inherit" sx={{ textTransform: 'none', minHeight: touchHeight() }} onClick={() => {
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
            <Button size="small" color="inherit" variant="outlined" sx={{ textTransform: 'none', py: 0, minHeight: touchHeight(24) }}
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
                shrink_label: true,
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
            <Button size="small" color="inherit" variant="outlined" sx={{ textTransform: 'none', minHeight: touchHeight() }}
                onClick={() => edit(stateEdit(unused_entities.map(e => e.entity_number), { front_end_supply: undefined }))}>
                Remove
            </Button>
        </Box>}
    </Box>;
}
