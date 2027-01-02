import { useId, useMemo, useState, type FocusEvent } from 'react';
import { Box, Button, Checkbox, FormControlLabel, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { ActionLink } from '@/controls/ActionLink';
import { ChestType, decodedItemRef, isItemQuality } from 'clock-generator/light';
import { ChestFilterSlotSelector } from '@/components/fields/ChestFilterSlotSelector';
import { ContainerFilterGrid } from '@/components/fields/ContainerFilterGrid';
import { EntityTypeField } from '@/components/fields/EntityFields';
import { InfinityChestSettings } from '@/components/fields/InfinityChestSettings';
import { CraftingSpeedField, ProductivityField } from '@/controls/CraftingNumberFields';
import { GameName } from '@/controls/GameName';
import { NumberField } from '@/controls/NumberField';
import { QualityField } from '@/controls/QualityBadge';
import { useConfigurationState } from '@/features/configuration';
import { useGameNames, useItemStackSizes } from '@/hooks/useGameNames';
import { sharedDrillSlotsRows, sharedItemSlotsRows } from '@/utils/advisory';
import {
    isRocketSilo,
    type InfinityChestFormData,
} from '@/utils/configForm/formData';
import { chestLabel, nameInSentence } from '@/utils/entityLabel';
import { shownSlotFilter } from '@/utils/containerSlotFilters';
import { formatNumberText } from '@/utils/numberText';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { useBuildEditor } from '../editorPart';
import { EntityIcon } from '../EntityIcon';
import { useFieldDraft } from '../inserters/inserterDrafts';
import { RowEntityLink } from '../machines/MachineEntityLink';
import {
    editInfinityRow,
    editRequestRow,
    editSlotFilters,
    rawRecordDisplayOf,
} from '../model/chestFilters';
import type { EditorEntity } from '../model/entities';
import { shownChestOf } from '../model/entityShown';
import { overrideFieldId, overridesOf } from '../model/overrides';
import { calculatedValueOf, resolvedFieldOf, settledValueOf } from '../model/resolved';
import { stateEdit } from '../model/statements';
import { UsedForTheClock } from '../OverrideField';
import { useTypedStep } from '../useTypedStep';
import {
    blockingRequestDetails,
    canSwitchToInfinity,
    canSwitchToRequester,
    chestRowOf,
    containerCategoryOf,
    diffSlotFilters,
    isSlotVehicleCategory,
    nonCountedSlotFiltersOf,
    parseDecimalNumber,
    parseWholeNumber,
    prototypeSlotCountOf,
    slotContainerForGrid,
    switchableChestTypesOf,
    SWITCHABLE_VEHICLE_PROTOTYPES,
    unusedChestFieldsOf,
    type ChestEntity,
} from './containerState';
import { SiloModuleSettingsSlot } from './SiloModuleSettingsSlot';
import { StartingContentsSection } from './StartingContentsSection';

const CARD_SX = { p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1 } as const;

function UnusedCard({ field, label, onRemove, disabled }: { field: string; label: string; onRemove: () => void; disabled: boolean }) {
    return <Box data-unused-field={field} sx={{ ...CARD_SX, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{label}</Typography>
            <Typography variant="caption" color="textSecondary">Not used by this chest.</Typography>
        </Box>
        <Button size="small" color="inherit" variant="outlined" disabled={disabled} sx={{ textTransform: 'none', flexShrink: 0 }} onClick={onRemove}>
            Remove
        </Button>
    </Box>;
}

/** Prototype (editable for known chests and cars/tanks, read-only for cargo wagon, rocket silo, and unknown chests) + Quality. */
function ContainerIdentity({ entity, unknown_quality }: { entity: ChestEntity; unknown_quality: string | null }) {
    const { edit } = useBuildEditor();
    const { iconLabel } = useGameNames();
    const category = containerCategoryOf(entity.prototype);
    const quality = entity.quality !== undefined && isItemQuality(entity.quality)
        ? entity.quality
        : unknown_quality !== null ? undefined : 'normal';

    const type_options = useMemo(() => {
        if (category === 'car' || category === 'tank') {
            return SWITCHABLE_VEHICLE_PROTOTYPES.map(value => ({ value }));
        }
        if (category === 'cargo-wagon' || category === 'rocket-silo') return null;
        const list = switchableChestTypesOf(entity.prototype);
        return list === null ? null : list.map(value => ({ value }));
    }, [category, entity.prototype]);

    return <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.45fr) minmax(0, 1fr)', gap: 1.5, alignItems: 'start' }}>
        {type_options !== null ? (
            <EntityTypeField
                label="Type"
                value={entity.prototype}
                options={type_options}
                nameOf={iconLabel}
                input_aria_label="Type"
                onChange={next => edit(stateEdit([entity.entity_number], { prototype: next }))}
            />
        ) : (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600, fontSize: 14, minHeight: 40 }}>
                <EntityIcon entity={entity} size={28} itself />
                <span>{iconLabel(entity.prototype)}</span>
            </Box>
        )}
        <QualityField
            label="Quality"
            value={quality}
            placeholder={unknown_quality ?? undefined}
            input_aria_label="Quality"
            onChange={next => edit(stateEdit([entity.entity_number], { quality: next }))}
        />
    </Box>;
}

/** Slot limit (`bar`) field for plain/logistic chests and cargo wagons, with game-data slot cap and draft persistence. */
function SlotLimitField({ entity, max_slots, label = 'Slot limit' }: { entity: ChestEntity; max_slots: number | null; label?: string }) {
    const { edit } = useBuildEditor();
    const { joins, endStep } = useTypedStep('slot_limit');
    const stated = entity.stated.slot_limit;
    const base_key = String(stated ?? '');
    const stillValid = useMemo(() => (by_number: ReadonlyMap<number, EditorEntity>) => {
        const current = by_number.get(entity.entity_number);
        return current?.kind === 'chest' && String(current.stated.slot_limit ?? '') === base_key;
    }, [entity.entity_number, base_key]);
    const [draft_text, setDraftText] = useFieldDraft(`slot-limit:${entity.key}`, base_key, stillValid);
    const [typed, setTyped] = useState<{ text: string; value: number } | null>(null);

    const parsed = draft_text === undefined ? null : parseWholeNumber(draft_text, 0, max_slots, 'a slot count');
    const kept_typed = typed !== null && typed.value === stated ? typed.text : undefined;
    const shown_text = draft_text ?? kept_typed ?? (stated === undefined ? '' : String(stated));
    const numeric_value = draft_text !== undefined
        ? (parsed?.kind === 'valid' ? parsed.value : null)
        : (stated ?? null);

    const handleChange = (text: string) => {
        const next = parseWholeNumber(text, 0, max_slots, 'a slot count');
        if (next.kind === 'valid') {
            setDraftText(undefined);
            setTyped(text === String(next.value) ? null : { text, value: next.value });
            if (next.value !== stated) edit(stateEdit([entity.entity_number], { slot_limit: next.value }), joins);
            return;
        }
        setTyped(null);
        setDraftText(text);
    };

    const handleBlur = (event: FocusEvent<HTMLElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setTyped(null);
        if (parsed?.kind === 'empty') {
            setDraftText(undefined);
            if (stated !== undefined) edit(stateEdit([entity.entity_number], { slot_limit: undefined }), joins);
        }
        endStep();
    };

    const is_wagon = entity.prototype === 'cargo-wagon';
    const over_max = max_slots !== null && stated !== undefined && stated > max_slots;
    const placeholder = max_slots !== null ? `All ${max_slots} slots` : 'Unlimited';

    return <Box onBlur={handleBlur} sx={{ display: 'grid', gap: 0.5 }}>
        <NumberField
            label={label}
            input_aria_label={label}
            value={numeric_value}
            min={0}
            max={max_slots ?? undefined}
            step={1}
            whole
            size="small"
            shrink_label
            placeholder={placeholder}
            problem={parsed?.kind === 'invalid' ? parsed.message : undefined}
            draft={{ text: shown_text, value: numeric_value, onChange: handleChange }}
        />
        {stated === 0 && !is_wagon && <Typography data-zero-slots="" variant="caption" sx={{ color: 'warning.main' }}>
            0 slots open: left out of the clock.
        </Typography>}
        {stated === 0 && is_wagon && <Typography data-zero-slots="" variant="caption" color="textSecondary">
            All slots are behind the slot limit and blocked.
        </Typography>}
        {over_max && <Typography data-over-max-slots="" variant="caption" color="textSecondary">
            {is_wagon
                ? `Counts as all ${max_slots} slots open.`
                : `Set to ${stated} slots (this chest has ${max_slots}).`}
        </Typography>}
        {stated !== undefined && <Box>
            <ActionLink variant="caption" sx={{ fontWeight: 600 }}
                onClick={() => { setDraftText(undefined); edit(stateEdit([entity.entity_number], { slot_limit: undefined })); endStep(); }}>
                {max_slots !== null ? `Use all ${max_slots} slots` : 'Remove limit'}
            </ActionLink>
        </Box>}
    </Box>;
}

/** Shared free slots warning details read from `validation_issues` (no second calculation). */
function SharedSlotsWarning({ entity }: { entity: ChestEntity }) {
    const { validation_issues } = useConfigurationState();
    const { itemLabel } = useGameNames();
    if (entity.id === null) return null;
    const issue = validation_issues.find(entry =>
        (entry.advisory?.kind === 'shared-drill-slots' || entry.advisory?.kind === 'shared-item-slots')
        && entry.advisory.shared.chest_id === entity.id,
    );
    if (issue?.advisory === undefined) return null;
    const rows = issue.advisory.kind === 'shared-drill-slots'
        ? sharedDrillSlotsRows(issue.advisory.shared, itemLabel)
        : issue.advisory.kind === 'shared-item-slots'
            ? sharedItemSlotsRows(issue.advisory.shared, itemLabel)
            : [];
    if (rows.length === 0) return null;
    return <Box data-shared-slots-warning="" sx={{ ...CARD_SX, borderColor: 'warning.main', display: 'grid', gap: 0.5 }}>
        <Typography variant="subtitle2" sx={{ color: 'warning.main', fontWeight: 700 }}>{issue.text}</Typography>
        {rows.map(([heading, body]) => (
            <Typography key={heading} variant="caption" color="textSecondary">
                <strong>{heading}:</strong> {body}
            </Typography>
        ))}
    </Box>;
}

/** Rocket silo decimal override field (Productivity or Crafting speed) with `useFieldDraft` and Reset. */
function SiloOverrideNumberField({
    entity,
    name,
    calculated,
    textOf,
    strict_min,
}: {
    entity: ChestEntity;
    name: 'productivity' | 'crafting_speed';
    calculated: number | null;
    textOf: (value: number) => string;
    strict_min: boolean;
}) {
    const { edit } = useBuildEditor();
    const { joins, endStep } = useTypedStep(name);
    const status_id = useId();
    const stated = entity.stated[name];
    const is_set = stated !== undefined;
    const base_key = String(stated ?? '');
    const stillValid = useMemo(() => (by_number: ReadonlyMap<number, EditorEntity>) => {
        const current = by_number.get(entity.entity_number);
        return current?.kind === 'chest' && String(current.stated[name] ?? '') === base_key;
    }, [entity.entity_number, name, base_key]);
    const [draft_text, setDraftText] = useFieldDraft(`silo:${name}:${entity.key}`, base_key, stillValid);
    const [typed, setTyped] = useState<{ text: string; value: number } | null>(null);

    const shown = stated ?? calculated;
    const parsed = draft_text === undefined ? null : parseDecimalNumber(draft_text, 0, strict_min);
    const kept_typed = typed !== null && typed.value === shown ? typed.text : undefined;
    const shown_text = draft_text ?? kept_typed ?? (shown === null ? '' : String(shown));
    const numeric_value = draft_text !== undefined
        ? (parsed?.kind === 'valid' ? parsed.value : null)
        : shown;

    const handleChange = (text: string) => {
        const next = parseDecimalNumber(text, 0, strict_min);
        if (next.kind === 'valid') {
            setDraftText(undefined);
            setTyped(text === String(next.value) ? null : { text, value: next.value });
            if (next.value !== shown) edit(stateEdit([entity.entity_number], { [name]: next.value }), joins);
            return;
        }
        setTyped(null);
        setDraftText(text);
    };

    const handleBlur = (event: FocusEvent<HTMLElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setTyped(null);
        if (parsed?.kind === 'empty') {
            setDraftText(undefined);
            if (is_set) edit(stateEdit([entity.entity_number], { [name]: undefined }), joins);
        }
        endStep();
    };

    const handleReset = () => {
        setTyped(null);
        setDraftText(undefined);
        edit(stateEdit([entity.entity_number], { [name]: undefined }));
        endStep();
    };

    const common_props = {
        value: numeric_value,
        described_by: is_set ? status_id : undefined,
        problem: parsed?.kind === 'invalid' ? parsed.message : undefined,
        draft: { text: shown_text, value: numeric_value, onChange: handleChange },
    };

    return <Box id={overrideFieldId(name)} data-override={is_set ? '' : undefined} onBlur={handleBlur}
        sx={{ minWidth: 0, ...(is_set && {
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
            '& .MuiInputLabel-root': { color: 'info.main' },
        }) }}>
        {name === 'productivity'
            ? <ProductivityField {...common_props} />
            : <CraftingSpeedField label="Crafting speed" imported {...common_props} />}
        {is_set && <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, alignItems: 'baseline', mt: 0.25 }}>
            <Typography id={status_id} variant="caption" sx={{ color: 'info.main', fontWeight: 700 }}>
                Override{calculated !== null && <Box component="span" sx={VISUALLY_HIDDEN}>, calculated {textOf(calculated)}</Box>}
            </Typography>
            <ActionLink variant="caption" sx={{ fontWeight: 700, color: 'info.main', textDecorationColor: 'currentcolor' }} onClick={handleReset}>
                {calculated === null ? 'Reset' : `Reset to ${textOf(calculated)}`}
            </ActionLink>
        </Box>}
    </Box>;
}

function RocketSiloSection({ entity, unknown_recipe_quality }: { entity: ChestEntity; unknown_recipe_quality: string | null }) {
    const { edit, facts, view } = useBuildEditor();
    const disabled = view === 'diagram';
    const row = chestRowOf(entity, facts);
    const silo_row = row !== null && isRocketSilo(row) ? row : null;
    const calc_productivity = calculatedValueOf(resolvedFieldOf(entity, facts, 'productivity'));
    const calc_speed = calculatedValueOf(resolvedFieldOf(entity, facts, 'crafting_speed'));
    const unused = unusedChestFieldsOf(entity, facts);
    const blocker = facts.blockers.silo_blockers.find(entry => entry.entity_number === entity.entity_number);

    const recipe_quality = entity.stated.recipe_quality !== undefined
        ? entity.stated.recipe_quality
        : unknown_recipe_quality !== null ? undefined : 'normal';
    const remove_cargo_mode = entity.stated.remove_cargo === undefined ? 'auto' : entity.stated.remove_cargo ? 'yes' : 'no';
    const effective_remove_cargo = settledValueOf(
        resolvedFieldOf(entity, facts, 'remove_cargo'),
        silo_row !== null ? Boolean(silo_row.remove_cargo) : false,
    ) === true;
    const show_clock_values = row !== null || overridesOf(entity).length > 0;

    return <>
        <QualityField
            label="Recipe quality"
            value={recipe_quality}
            placeholder={unknown_recipe_quality ?? undefined}
            input_aria_label="Recipe quality"
            onChange={next => edit(stateEdit([entity.entity_number], { recipe_quality: next === 'normal' ? undefined : next }))}
        />

        <Box sx={{ display: 'grid', gap: 0.5 }}>
            <FormControlLabel
                sx={{ m: 0 }}
                label="Automatic requests from space platforms"
                control={<Checkbox size="small" checked={entity.stated.use_transitional_requests === true} disabled={disabled}
                    onChange={(_, checked) => edit(stateEdit([entity.entity_number], { use_transitional_requests: checked ? true : undefined }))} />}
            />
            {blocker !== undefined && <Box data-silo-blocker="" sx={{ ...CARD_SX, borderColor: 'error.main', display: 'grid', gap: 0.5 }}>
                <Typography variant="caption" sx={{ color: 'error.light', fontWeight: 600 }}>
                    Uncheck &ldquo;Automatic requests from space platforms&rdquo; above so inserters and drills can load cargo.
                </Typography>
                {(blocker.inserters.length > 0 || blocker.drills.length > 0) && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, alignItems: 'center' }}>
                    <Typography variant="caption" color="textSecondary">Blocked loaders:</Typography>
                    {blocker.inserters.map(id => <RowEntityLink key={`ins:${id}`} target={{ type: 'inserter', id }} fallback={`Inserter ${id}`} />)}
                    {blocker.drills.map(id => <RowEntityLink key={`drill:${id}`} target={{ type: 'drill', id }} fallback={`Drill ${id}`} />)}
                </Box>}
            </Box>}
        </Box>

        <Box sx={{ display: 'grid', gap: 0.5 }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>Rocket cargo</Typography>
            <ToggleButtonGroup
                size="small"
                exclusive
                disabled={disabled}
                value={remove_cargo_mode}
                aria-label="Cargo removal"
                onChange={(_, next: 'auto' | 'yes' | 'no' | null) => {
                    if (next === null) return;
                    edit(stateEdit([entity.entity_number], { remove_cargo: next === 'auto' ? undefined : next === 'yes' }));
                }}>
                <ToggleButton value="auto" sx={{ py: 0.25, px: 1, fontSize: 12.5, textTransform: 'none' }}>Automatic</ToggleButton>
                <ToggleButton value="yes" sx={{ py: 0.25, px: 1, fontSize: 12.5, textTransform: 'none' }}>Remove continuously</ToggleButton>
                <ToggleButton value="no" sx={{ py: 0.25, px: 1, fontSize: 12.5, textTransform: 'none' }}>Keep in silo</ToggleButton>
            </ToggleButtonGroup>
            <Typography variant="caption" color="textSecondary">
                {remove_cargo_mode === 'auto'
                    ? effective_remove_cargo
                        ? 'Automatic: cargo is taken out continuously (end of line). No launch is modelled.'
                        : 'Automatic: cargo stays in the silo.'
                    : remove_cargo_mode === 'yes'
                        ? 'The silo never fills up, so the clock is for the production alone. No launch is modelled.'
                        : 'Cargo stays in the silo even at the end of a line.'}
            </Typography>
            {unused.remove_cargo && <UnusedCard field="remove_cargo" label="Cargo removal" disabled={disabled}
                onRemove={() => edit(stateEdit([entity.entity_number], { remove_cargo: undefined }))} />}
        </Box>

        <Typography variant="caption" color="textSecondary">
            Items go into the rocket up to the weight it lifts. The silo cannot take rocket part ingredients at the quality of the recipe. No rocket is built, so productivity changes nothing yet.
        </Typography>

        <StartingContentsSection entity={entity} by_slot={false} max_slots={null} unused={unused.contents} />

        {show_clock_values && <UsedForTheClock>
            <SiloOverrideNumberField entity={entity} name="productivity" calculated={calc_productivity}
                textOf={value => `${formatNumberText(value)}%`} strict_min={false} />
            <SiloOverrideNumberField entity={entity} name="crafting_speed" calculated={calc_speed}
                textOf={value => `${formatNumberText(value)}×`} strict_min />
        </UsedForTheClock>}
        {unused.crafting_speed && <UnusedCard field="crafting_speed" label={`Crafting speed: ${formatNumberText(entity.stated.crafting_speed!)}×`} disabled={disabled}
            onRemove={() => edit(stateEdit([entity.entity_number], { crafting_speed: undefined }))} />}
        {unused.productivity && <UnusedCard field="productivity" label={`Productivity: ${formatNumberText(entity.stated.productivity!)}%`} disabled={disabled}
            onRemove={() => edit(stateEdit([entity.entity_number], { productivity: undefined }))} />}

        <SiloModuleSettingsSlot entity={entity} />
    </>;
}

/** General settings tab for a chest, logistic chest, infinity chest, car, tank, cargo wagon, or rocket silo. */
export function ContainerGeneralTab({ entity }: { entity: EditorEntity }) {
    return entity.kind === 'chest' ? <ChestGeneralBody entity={entity} /> : null;
}

function sourceNameOf(source_entity: EditorEntity | undefined, itemLabel: (item: string) => string): string {
    if (source_entity === undefined) return 'its source';
    if (source_entity.kind === 'chest' && source_entity.id !== null) {
        return source_entity.prototype === 'infinity-chest'
            ? `Infinity chest ${source_entity.id}`
            : chestLabel({ id: source_entity.id, type: source_entity.prototype });
    }
    return source_entity.label ?? `the ${nameInSentence(itemLabel(source_entity.prototype))}`;
}

function ChestGeneralBody({ entity }: { entity: ChestEntity }) {
    const { build, edit, edit_data, entities, facts, view } = useBuildEditor();
    const { item_names_composite } = useConfigurationState();
    const { itemLabel } = useGameNames();
    const stack_sizes = useItemStackSizes();
    const disabled = view === 'diagram';
    const category = containerCategoryOf(entity.prototype);
    const max_slots = prototypeSlotCountOf(entity.prototype, entity.quality, edit_data);
    const unused = unusedChestFieldsOf(entity, facts);
    const is_unsupplied = facts.unsupplied_chests.has(entity.entity_number);
    const unsourced_chest = facts.unsourced_chest_of?.get(entity.entity_number)
        ?? facts.blockers.unsourced_chests.find(entry => entry.entity_number === entity.entity_number);
    const is_loader_fed = facts.loader_fed_chests.has(entity.entity_number);
    const is_circuit_requests = facts.circuit_requests.has(entity.entity_number);
    const known_items = useMemo(() => {
        const names = Object.keys(stack_sizes);
        return names.length > 0 ? new Set(names) : undefined;
    }, [stack_sizes]);
    const shown = useMemo(
        () => shownChestOf(entity, build, facts, known_items, edit_data),
        [entity, build, facts, known_items, edit_data],
    );

    const raw_display = useMemo(
        () => rawRecordDisplayOf(build, entity.entity_number),
        [build, entity.entity_number],
    );
    const request_rows = category === 'requester' ? shown.requests : null;
    const infinity_rows = category === 'infinity' ? shown.infinity : null;
    const slot_filter_rows = isSlotVehicleCategory(category) ? shown.slot_filters : null;

    const inferred_buffer_item = shown.buffer_item_filter;
    const grid_chest = useMemo(
        () => slot_filter_rows !== null ? slotContainerForGrid(entity, slot_filter_rows.counted) : null,
        [entity, slot_filter_rows],
    );
    const non_counted_filters = useMemo(
        () => isSlotVehicleCategory(category) ? nonCountedSlotFiltersOf(entity, max_slots) : { outside: [], behind_limit: [] },
        [category, entity, max_slots],
    );

    const infinity_form_chest = useMemo((): InfinityChestFormData => ({
        id: entity.id ?? 0,
        _uuid: entity.key,
        type: ChestType.INFINITY_CHEST,
        item_filter: (infinity_rows?.rows ?? []).map(({ item, count }) => ({ item_name: item, request_count: count })),
        remove_unfiltered_items: infinity_rows?.remove_unfiltered_items === true,
    }), [entity.id, entity.key, infinity_rows]);

    const requests = entity.stated.requests ?? [];
    const non_normal_inferred = inferred_buffer_item !== null && inferred_buffer_item.quality !== 'normal';
    const can_requester = canSwitchToRequester(entity.prototype);
    const can_infinity = canSwitchToInfinity(entity.prototype);
    const has_at_most_rows = infinity_rows?.rows.some(entry => entry.mode === 'at-most') === true;
    const source_name = unsourced_chest?.source_entity === undefined
        ? 'its source'
        : sourceNameOf(entities.find(entry => entry.entity_number === unsourced_chest.source_entity), itemLabel);
    const unsupplied_text = unsourced_chest?.reason === 'closed-slots'
        ? 'Inserters take from it, but all of its slots are closed so nothing can enter it. Open at least one slot, or remove the inserter that empties it.'
        : unsourced_chest?.reason === 'slots-reject'
            ? 'Inserters take from it, and its open slots accept nothing that is brought. Open a slot or change its slot filters, or remove the inserter that empties it.'
            : unsourced_chest?.reason === 'unsimulated-belt-item'
                ? `Inserters take from it, and an inserter takes an item from ${source_name} that the clock generator does not simulate there. Use an infinity chest that supplies its item.`
                : unsourced_chest?.reason === 'unsimulated-drill-item'
                    ? `Inserters take from it, and ${source_name} produces an item that the clock generator does not simulate there. Use an infinity chest that supplies its item.`
                    : unsourced_chest?.reason === 'unsimulated-source'
                        ? `Inserters take from it, and ${source_name} is not simulated. Use an infinity chest that supplies its item.`
                        : unsourced_chest?.reason === 'unknown-source'
                            ? 'Inserters take from it, and the inserter that should fill it takes from a place where the clock generator knows no source. Use an infinity chest that supplies its item.'
                            : category === 'infinity' && unsourced_chest?.kind === 'nothing'
                                ? unsourced_chest.reason === 'at-most' || has_at_most_rows
                                    ? 'Inserters take from it, but its "at most" filter supplies nothing. Clear the "at most" filter and add the item again with a count above 0, or remove the inserter that empties it. If something fills it, use an ordinary chest in its place.'
                                    : 'Inserters take from it, but its settings supply nothing. Set a count above 0 for the item it shall supply, or remove the inserter that empties it. If something fills it, use an ordinary chest in its place.'
                                : is_loader_fed
                                    ? (can_infinity
                                        ? 'A loader fills this chest, which is not modelled as a supply in the clock. Replace the loader with an incoming inserter, drill, or recycler, or change Type to an infinity chest with stock above 0.'
                                        : 'A loader fills this chest, which is not modelled as a supply in the clock. Replace the loader with an incoming inserter, drill, or recycler.')
                                    : category === 'requester'
                                        ? 'Inserters take from it, and it has no active requested item or incoming supply. Add a requested item, or add an incoming inserter, drill, or recycler.'
                                        : category === 'infinity'
                                            ? 'Inserters take from it, and nothing puts items in. Set an item with a count above 0, or feed it from a belt pickup.'
                                            : category === 'rocket-silo'
                                                ? 'Inserters take from it, and nothing puts items in. Add an incoming inserter or drill to supply it.'
                                                : can_requester && !non_normal_inferred
                                                    ? 'Inserters take from it, and nothing puts items in. Add an incoming inserter, drill, or recycler, or change Type to a requester chest and add a requested item.'
                                                    : can_requester && non_normal_inferred
                                                        ? 'Inserters take from it, and nothing puts items in. A requester chest can only supply normal-quality items in this clock. Add an incoming inserter, drill, or recycler, or change Type to an infinity chest with stock above 0.'
                                                        : 'Inserters take from it, and nothing puts items in. Add an incoming inserter, drill, or recycler to supply it.';

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}

        {is_unsupplied && <Box data-unsupplied-chest="" sx={{ ...CARD_SX, borderColor: 'warning.main', display: 'grid', gap: 0.75 }}>
            <Typography variant="caption" color="textSecondary">
                {unsupplied_text}
            </Typography>
        </Box>}

        <ContainerIdentity entity={entity} unknown_quality={raw_display.unknown_quality} />

        {category === 'plain' && <>
            <SlotLimitField entity={entity} max_slots={max_slots} />
            <Box sx={{ display: 'grid', gap: 0.25 }}>
                <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>Item</Typography>
                <Typography variant="body2" color={inferred_buffer_item === null ? 'textSecondary' : 'textPrimary'}>
                    {inferred_buffer_item !== null
                        ? <GameName id={inferred_buffer_item} icon_size={18} with_quality_pip />
                        : 'Follows from connected inserters, drills, or recyclers.'}
                </Typography>
            </Box>
        </>}

        {category === 'requester' && request_rows !== null && <>
            <Box sx={{ display: 'grid', gap: 0.75 }}>
                <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>Requested items</Typography>
                {is_circuit_requests ? (
                    <Typography variant="caption" color="textSecondary" data-circuit-requests="">
                        A circuit sets this chest&apos;s requests. Clear the circuit wire in Factorio to configure fixed requests.
                    </Typography>
                ) : <>
                    <ChestFilterSlotSelector
                        group_aria_label="Requested items"
                        filters={request_rows.counted.map(({ item }) => ({ item_name: item, quantity: 1 }))}
                        item_names={item_names_composite}
                        max_slots={20}
                        can_add_more
                        show_quantity={false}
                        no_quality="Requester chests only supply normal-quality items in this clock."
                        onFilterChange={(slot, filter) => {
                            if (filter.item_name === null) return;
                            const existing = request_rows.counted[slot];
                            edit(editRequestRow(
                                entity.entity_number,
                                existing !== undefined
                                    ? { kind: 'replace', place: existing.place, item: filter.item_name }
                                    : { kind: 'add', item: filter.item_name },
                            ));
                        }}
                        onRemoveFilter={slot => {
                            const existing = request_rows.counted[slot];
                            if (existing !== undefined) edit(editRequestRow(entity.entity_number, { kind: 'remove', place: existing.place }));
                        }}
                    />
                    <Typography variant="caption" color="textSecondary">
                        {request_rows.counted.length === 0 && request_rows.blocking.length === 0
                            ? 'No active requested items. With incoming inserters, this chest acts as a finite buffer.'
                            : 'Active requested items are treated as always available.'}
                    </Typography>
                    {request_rows.blocking.length > 0 && <Box data-blocking-requests="" sx={{ ...CARD_SX, borderColor: 'error.main', display: 'grid', gap: 0.75 }}>
                        <Typography variant="caption" sx={{ color: 'error.light', fontWeight: 600 }}>
                            Blocking requests stop the clock:
                        </Typography>
                        {request_rows.blocking.map(entry => {
                            const { detail, reason } = blockingRequestDetails(entry);
                            const key = `${entry.place.section}:${entry.place.row}`;
                            const decoded = decodedItemRef(entry.item, entry.quality);
                            return <Box key={key} data-blocking-request={key} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                                <Box sx={{ minWidth: 0 }}>
                                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                        {decoded !== undefined
                                            ? <GameName id={decoded} icon_size={16} with_quality_pip />
                                            : (entry.item ?? 'Empty filter')}{' '}
                                        ({detail})
                                    </Typography>
                                    <Typography variant="caption" color="textSecondary">{reason}</Typography>
                                </Box>
                                <Button size="small" color="inherit" variant="outlined" disabled={disabled} sx={{ textTransform: 'none', flexShrink: 0 }}
                                    onClick={() => edit(editRequestRow(entity.entity_number, { kind: 'remove', place: entry.place }))}>
                                    Remove
                                </Button>
                            </Box>;
                        })}
                    </Box>}
                    {request_rows.has_ignored && <Typography data-ignored-requests="" variant="caption" color="textSecondary">
                        Inactive sections or zero-count requests from the blueprint are not counted and stay untouched.
                    </Typography>}
                </>}
            </Box>
            {request_rows.counted.length === 0 && request_rows.blocking.length === 0 && !unused.slot_limit && <SlotLimitField entity={entity} max_slots={max_slots} />}
        </>}

        {category === 'infinity' && infinity_rows !== null && <Box sx={{ display: 'grid', gap: 0.75 }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>Infinity filters</Typography>
            <InfinityChestSettings
                chest={infinity_form_chest}
                onChange={enabled => edit(editInfinityRow(entity.entity_number, { kind: 'set_remove_unfiltered', value: enabled }))}>
                <ChestFilterSlotSelector
                    group_aria_label="Infinity chest filters"
                    filters={infinity_rows.rows.map(({ item, count }) => ({ item_name: item, quantity: count }))}
                    item_names={item_names_composite}
                    max_slots={10}
                    quantity_label="Stock to maintain"
                    can_add_more
                    onFilterChange={(slot, filter) => {
                        if (filter.item_name === null) return;
                        const existing = infinity_rows.rows[slot];
                        edit(editInfinityRow(
                            entity.entity_number,
                            existing !== undefined
                                ? { kind: 'replace', row: existing.row, item: filter.item_name, count: filter.quantity }
                                : { kind: 'add', item: filter.item_name, count: filter.quantity },
                        ));
                    }}
                    onRemoveFilter={slot => {
                        const existing = infinity_rows.rows[slot];
                        if (existing !== undefined) edit(editInfinityRow(entity.entity_number, { kind: 'remove', row: existing.row }));
                    }}
                />
            </InfinityChestSettings>
            <Typography variant="caption" color="textSecondary">
                Stock above 0 (&ldquo;at least&rdquo; or &ldquo;exactly&rdquo;) supplies that item; 0 or &ldquo;at most&rdquo; supplies nothing. With removal off and no filters, a belt pickup uses it as a 48-slot buffer.
            </Typography>
            {has_at_most_rows && <Typography data-at-most-infinity="" variant="caption" color="textSecondary">
                Mode &ldquo;at most&rdquo; supplies nothing (editing its count keeps &ldquo;at most&rdquo;):{' '}
                {infinity_rows.rows.filter(entry => entry.mode === 'at-most').map(entry => `${itemLabel(entry.item)}: at most ${entry.count}`).join('; ')}.
                {' '}Clear that filter and add the item again with a count above 0 to supply it.
            </Typography>}
            {infinity_rows.ignored.length > 0 && <Typography data-ignored-infinity="" variant="caption" color="textSecondary">
                Not counted and kept untouched:{' '}
                {infinity_rows.ignored.map(entry => `${entry.item ?? 'Empty filter'} (${entry.quality}, ×${entry.count})`).join('; ')}.
            </Typography>}
        </Box>}

        {isSlotVehicleCategory(category) && grid_chest !== null && slot_filter_rows !== null && <>
            {category === 'cargo-wagon' && <SlotLimitField entity={entity} max_slots={max_slots} label="Slot limit (red bar)" />}
            <SharedSlotsWarning entity={entity} />
            <ContainerFilterGrid
                chest={grid_chest}
                item_names={item_names_composite}
                slot_count={max_slots ?? undefined}
                slot_limit={category === 'cargo-wagon' ? entity.stated.slot_limit : undefined}
                onChange={next => {
                    const patch = diffSlotFilters(slot_filter_rows.counted, next);
                    if (patch.set.length > 0 || patch.remove.length > 0) edit(editSlotFilters(entity.entity_number, patch));
                }}
            />
            {slot_filter_rows.ignored.length > 0 && <Typography data-inexact-slot-filters="" variant="caption" color="textSecondary">
                Not counted and kept untouched:{' '}
                {slot_filter_rows.ignored.map(entry => `slot ${entry.slot}: ${entry.item ?? 'Empty'} (${entry.comparator !== '=' ? `${entry.comparator} ` : ''}${entry.quality})`).join('; ')}.
            </Typography>}
            {non_counted_filters.behind_limit.length > 0 && <Box data-behind-limit-filters="" sx={{ ...CARD_SX, display: 'grid', gap: 0.5 }}>
                <Typography variant="caption" color="textSecondary">
                    {non_counted_filters.behind_limit.length} filtered {non_counted_filters.behind_limit.length === 1 ? 'slot is' : 'slots are'} behind the slot limit and not counted:
                </Typography>
                {non_counted_filters.behind_limit.map(filter => (
                    <Box key={filter.slot} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                        <Typography variant="caption">
                            Slot {filter.slot}: <GameName id={shownSlotFilter({ slot: filter.slot, item: filter.item })} icon_size={16} />
                        </Typography>
                        <Button size="small" color="inherit" disabled={disabled} sx={{ textTransform: 'none', py: 0 }}
                            onClick={() => edit(editSlotFilters(entity.entity_number, { remove: [filter.slot] }))}>
                            Remove
                        </Button>
                    </Box>
                ))}
            </Box>}
            <StartingContentsSection entity={entity} by_slot max_slots={max_slots} unused={unused.contents} />
        </>}

        {category === 'rocket-silo' && <RocketSiloSection entity={entity} unknown_recipe_quality={raw_display.unknown_recipe_quality} />}

        {unused.slot_limit && <UnusedCard field="slot_limit" label={`Slot limit: ${entity.stated.slot_limit}`} disabled={disabled}
            onRemove={() => edit(stateEdit([entity.entity_number], { slot_limit: undefined }))} />}
        {unused.requests && <UnusedCard field="requests" label={requests.length > 0 ? `Requested items (${requests.length})` : 'Requested items'} disabled={disabled}
            onRemove={() => edit(stateEdit([entity.entity_number], { requests: undefined }))} />}
        {unused.infinity && <UnusedCard field="infinity" label="Infinity filters" disabled={disabled}
            onRemove={() => edit(stateEdit([entity.entity_number], { infinity: undefined }))} />}
    </Box>;
}
