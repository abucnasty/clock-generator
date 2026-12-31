import { useId, useMemo, useState, type FocusEvent } from 'react';
import { Box, Button, ButtonBase, Link, Typography } from '@mui/material';
import { EnableControlMode, isItemQuality } from 'clock-generator/light';
import type { EnableControlOverrideConfig } from 'clock-generator/browser';
import { DRILL_TYPES, entityTypeLabel } from '@/components/entityTypes';
import { DrillSpeedField } from '@/components/fields/DrillSpeedField';
import { EnableControlModal } from '@/components/fields/EnableControlModal';
import { EntityTypeField } from '@/components/fields/EntityFields';
import { ProductivityField } from '@/controls/CraftingNumberFields';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { QualityField } from '@/controls/QualityBadge';
import { useConfigurationState } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import { speedBonusPercent } from '@/utils/drillsSection';
import { describeEnableRule } from '@/utils/enableRuleLabel';
import { MINED_NO_QUALITY } from '@/utils/minedItems';
import { formatNumberText } from '@/utils/numberText';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { useBuildEditor } from '../editorPart';
import { EntityIcon } from '../EntityIcon';
import { useFieldDraft } from '../inserters/inserterDrafts';
import { rawRecordDisplayOf } from '../model/chestFilters';
import type { EditorEntity } from '../model/entities';
import { overrideFieldId, overridesOf } from '../model/overrides';
import { hasSameFootprintParity } from '../model/prototypeParity';
import { calculatedValueOf, resolvedFieldOf } from '../model/resolved';
import { stateEdit } from '../model/statements';
import { UsedForTheClock } from '../OverrideField';
import { useEntityWords } from '../useEntityWords';
import { useTypedStep } from '../useTypedStep';
import { DrillModuleSettingsSlot } from './DrillModuleSettingsSlot';
import {
    drillRowOf,
    drillRuleCopySourcesOf,
    effectiveDrillRuleOf,
    hasDrillRuleOverride,
    MIN_DRILL_SPEED_BONUS,
    parseDrillProductivity,
    parseDrillSpeedPercent,
    unusedDrillFieldsOf,
    type DrillEntity,
} from './drillState';

function UnusedDrillCard({ field, label, onRemove, disabled }: { field: string; label: string; onRemove: () => void; disabled: boolean }) {
    return <Box data-unused-field={field} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1 }}>
        <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{label}</Typography>
            <Typography variant="caption" color="textSecondary">Not used by this drill.</Typography>
        </Box>
        <Button size="small" color="inherit" variant="outlined" disabled={disabled} sx={{ textTransform: 'none', flexShrink: 0 }} onClick={onRemove}>
            Remove
        </Button>
    </Box>;
}

/** Mining speed bonus (%) override field with `useFieldDraft`, blur-empty reset, and floor notice. */
function DrillSpeedOverrideField({ entity, calculated }: { entity: DrillEntity; calculated: number | null }) {
    const { edit } = useBuildEditor();
    const { joins, endStep } = useTypedStep('speed_bonus');
    const status_id = useId();
    const stated = entity.stated.speed_bonus;
    const is_set = stated !== undefined;
    const base_key = String(stated ?? '');
    const stillValid = useMemo(() => (by_number: ReadonlyMap<number, EditorEntity>) => {
        const current = by_number.get(entity.entity_number);
        return current?.kind === 'drill' && String(current.stated.speed_bonus ?? '') === base_key;
    }, [entity.entity_number, base_key]);
    const [draft_text, setDraftText] = useFieldDraft(`drill:speed_bonus:${entity.key}`, base_key, stillValid);
    const [typed, setTyped] = useState<{ text: string; value: number } | null>(null);

    const shown = stated ?? calculated;
    const parsed = draft_text === undefined ? null : parseDrillSpeedPercent(draft_text);
    const kept_typed = typed !== null && typed.value === shown ? typed.text : undefined;
    const shown_percent_text = draft_text ?? kept_typed ?? (shown === null ? '' : String(speedBonusPercent(shown)));
    const numeric_percent = draft_text !== undefined
        ? (parsed?.kind === 'valid' ? speedBonusPercent(parsed.value) : null)
        : (shown === null ? null : speedBonusPercent(shown));

    const handleChange = (text: string) => {
        const next = parseDrillSpeedPercent(text);
        if (next.kind === 'valid') {
            setDraftText(undefined);
            setTyped(text === String(speedBonusPercent(next.value)) ? null : { text, value: next.value });
            if (next.value !== shown) edit(stateEdit([entity.entity_number], { speed_bonus: next.value }), joins);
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
            if (is_set) edit(stateEdit([entity.entity_number], { speed_bonus: undefined }), joins);
        }
        endStep();
    };

    const handleReset = () => {
        setTyped(null);
        setDraftText(undefined);
        edit(stateEdit([entity.entity_number], { speed_bonus: undefined }));
        endStep();
    };

    const calc_text = calculated === null ? null : `${formatNumberText(speedBonusPercent(calculated))}%`;
    const below_floor = stated !== undefined && stated < MIN_DRILL_SPEED_BONUS;

    return <Box id={overrideFieldId('speed_bonus')} data-override={is_set ? '' : undefined} onBlur={handleBlur}
        sx={{ minWidth: 0, ...(is_set && {
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
            '& .MuiInputLabel-root': { color: 'info.main' },
        }) }}>
        <DrillSpeedField
            value={shown}
            described_by={is_set ? status_id : undefined}
            problem={parsed?.kind === 'invalid' ? parsed.message : undefined}
            draft={{ text: shown_percent_text, value: numeric_percent, onChange: handleChange }}
            onValueChange={next => {
                if (next === null) return;
                setDraftText(undefined);
                if (next !== shown) edit(stateEdit([entity.entity_number], { speed_bonus: next }), joins);
            }}
        />
        {is_set && <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, alignItems: 'baseline', mt: 0.25 }}>
            <Typography id={status_id} variant="caption" sx={{ color: 'info.main', fontWeight: 700 }}>
                Override{calc_text !== null && <Box component="span" sx={VISUALLY_HIDDEN}>, calculated {calc_text}</Box>}
            </Typography>
            <Link component="button" type="button" variant="caption" sx={{ fontWeight: 700, color: 'info.main', textDecorationColor: 'currentcolor' }} onClick={handleReset}>
                {calc_text === null ? 'Reset' : `Reset to ${calc_text}`}
            </Link>
        </Box>}
        {below_floor && <Typography data-floored-speed="" variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.25 }}>
            Counts as -80% (minimum mining speed bonus).
        </Typography>}
    </Box>;
}

/** Mining productivity (%) override field with `useFieldDraft` and blur-empty reset. */
function DrillProductivityOverrideField({ entity, calculated }: { entity: DrillEntity; calculated: number | null }) {
    const { edit } = useBuildEditor();
    const { joins, endStep } = useTypedStep('productivity');
    const status_id = useId();
    const stated = entity.stated.productivity;
    const is_set = stated !== undefined;
    const base_key = String(stated ?? '');
    const stillValid = useMemo(() => (by_number: ReadonlyMap<number, EditorEntity>) => {
        const current = by_number.get(entity.entity_number);
        return current?.kind === 'drill' && String(current.stated.productivity ?? '') === base_key;
    }, [entity.entity_number, base_key]);
    const [draft_text, setDraftText] = useFieldDraft(`drill:productivity:${entity.key}`, base_key, stillValid);
    const [typed, setTyped] = useState<{ text: string; value: number } | null>(null);

    const shown = stated ?? calculated;
    const parsed = draft_text === undefined ? null : parseDrillProductivity(draft_text);
    const kept_typed = typed !== null && typed.value === shown ? typed.text : undefined;
    const shown_text = draft_text ?? kept_typed ?? (shown === null ? '' : String(shown));
    const numeric_value = draft_text !== undefined
        ? (parsed?.kind === 'valid' ? parsed.value : null)
        : shown;

    const handleChange = (text: string) => {
        const next = parseDrillProductivity(text);
        if (next.kind === 'valid') {
            setDraftText(undefined);
            setTyped(text === String(next.value) ? null : { text, value: next.value });
            if (next.value !== shown) edit(stateEdit([entity.entity_number], { productivity: next.value }), joins);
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
            if (is_set) edit(stateEdit([entity.entity_number], { productivity: undefined }), joins);
        }
        endStep();
    };

    const handleReset = () => {
        setTyped(null);
        setDraftText(undefined);
        edit(stateEdit([entity.entity_number], { productivity: undefined }));
        endStep();
    };

    const calc_text = calculated === null ? null : `${formatNumberText(calculated)}%`;

    return <Box id={overrideFieldId('productivity')} data-override={is_set ? '' : undefined} onBlur={handleBlur}
        sx={{ minWidth: 0, ...(is_set && {
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
            '& .MuiInputLabel-root': { color: 'info.main' },
        }) }}>
        <ProductivityField
            step={10}
            value={numeric_value}
            described_by={is_set ? status_id : undefined}
            problem={parsed?.kind === 'invalid' ? parsed.message : undefined}
            draft={{ text: shown_text, value: numeric_value, onChange: handleChange }}
        />
        {is_set && <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, alignItems: 'baseline', mt: 0.25 }}>
            <Typography id={status_id} variant="caption" sx={{ color: 'info.main', fontWeight: 700 }}>
                Override{calc_text !== null && <Box component="span" sx={VISUALLY_HIDDEN}>, calculated {calc_text}</Box>}
            </Typography>
            <Link component="button" type="button" variant="caption" sx={{ fontWeight: 700, color: 'info.main', textDecorationColor: 'currentcolor' }} onClick={handleReset}>
                {calc_text === null ? 'Reset' : `Reset to ${calc_text}`}
            </Link>
        </Box>}
    </Box>;
}

/** Mounted only while the rule modal is open. */
function DrillRuleDialog({ entity, onClose }: { entity: DrillEntity; onClose: () => void }) {
    const { edit, entities, facts } = useBuildEditor();
    const { titleOf } = useEntityWords();
    const row = drillRowOf(entity, facts);
    const mined = entity.stated.ore ?? row?.mined_item_name ?? null;
    const copy_from_options = useMemo(
        () => drillRuleCopySourcesOf(entities, entity.entity_number, titleOf),
        [entities, entity.entity_number, titleOf],
    );

    return <EnableControlModal
        open
        onClose={onClose}
        entity_type="drill"
        entity_id={row?.id ?? entity.id ?? 0}
        entity_label={titleOf(entity)}
        current_override={effectiveDrillRuleOf(entity)}
        sink_type={row?.target.type}
        available_items={mined === null ? [] : [mined]}
        copy_from_options={copy_from_options}
        onSave={next => {
            const normalized = next?.mode === EnableControlMode.AUTO ? undefined : (next as EnableControlOverrideConfig | undefined);
            edit(stateEdit([entity.entity_number], { enable_control: normalized }));
        }}
    />;
}

/** Enabled override field for a mining drill, reading "Auto" when unset and opening EnableControlModal. */
function DrillEnabledOverrideField({ entity, unused }: { entity: DrillEntity; unused: boolean }) {
    const { edit, facts, view } = useBuildEditor();
    const [open, setOpen] = useState(false);
    const status_id = useId();
    const rule = effectiveDrillRuleOf(entity);
    const is_set = hasDrillRuleOverride(entity);
    const has_calculated_auto = resolvedFieldOf(entity, facts, 'enable_control').calculated.kind === 'calculated';
    const display_text = describeEnableRule(rule).summary;

    return <Box id={overrideFieldId('enable_control')} data-override={is_set ? '' : undefined} sx={{ minWidth: 0 }}>
        <ButtonBase
            type="button"
            disabled={view === 'diagram'}
            aria-label={`Enabled: ${display_text}`}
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
            <Typography component="span" variant="body2" noWrap sx={{ width: '100%', fontWeight: is_set ? 600 : 400 }}>
                {display_text}
            </Typography>
        </ButtonBase>
        {is_set && <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, alignItems: 'baseline', mt: 0.25 }}>
            <Typography id={status_id} variant="caption" sx={{ color: 'info.main', fontWeight: 700 }}>
                Override{has_calculated_auto && <Box component="span" sx={VISUALLY_HIDDEN}>, calculated Auto</Box>}
            </Typography>
            <Link component="button" type="button" variant="caption" sx={{ fontWeight: 700, color: 'info.main', textDecorationColor: 'currentcolor' }}
                onClick={() => edit(stateEdit([entity.entity_number], { enable_control: undefined }))}>
                {has_calculated_auto ? 'Reset to Auto' : 'Reset'}
            </Link>
        </Box>}
        {unused && <Typography data-unused-field="enable_control" variant="caption" color="textSecondary" sx={{ display: 'block', mt: 0.25 }}>
            Not used by this drill.
        </Typography>}
        {open && view !== 'diagram' && <DrillRuleDialog entity={entity} onClose={() => setOpen(false)} />}
    </Box>;
}

/** General settings tab for a mining drill: type, quality, mined resource, and clock overrides. */
export function DrillGeneralTab({ entity }: { entity: EditorEntity }) {
    return entity.kind === 'drill' ? <DrillGeneralBody entity={entity} /> : null;
}

function DrillGeneralBody({ entity }: { entity: DrillEntity }) {
    const { build, edit, edit_data, facts, view } = useBuildEditor();
    const { mined_item_names } = useConfigurationState();
    const { itemLabel } = useGameNames();
    const calc_speed_bonus = calculatedValueOf(resolvedFieldOf(entity, facts, 'speed_bonus'));
    const calc_productivity = calculatedValueOf(resolvedFieldOf(entity, facts, 'productivity'));
    const disabled = view === 'diagram';
    const row = drillRowOf(entity, facts);
    const unused = unusedDrillFieldsOf(entity, facts);
    const raw_display = useMemo(() => rawRecordDisplayOf(build, entity.entity_number), [build, entity.entity_number]);

    const drill_options = useMemo(() => {
        const matching = DRILL_TYPES.filter(option => hasSameFootprintParity(entity.prototype, option.value, edit_data));
        return matching.some(option => option.value === entity.prototype)
            ? matching
            : [{ value: entity.prototype, label: entityTypeLabel(entity.prototype, itemLabel) }, ...matching];
    }, [entity.prototype, edit_data, itemLabel]);
    const can_change_type = drill_options.length > 1;

    const shown_ore = entity.stated.ore ?? row?.mined_item_name ?? null;
    const quality = entity.quality !== undefined && isItemQuality(entity.quality)
        ? entity.quality
        : raw_display.unknown_quality !== null ? undefined : 'normal';
    const show_clock_values = row !== null || overridesOf(entity).length > 0;

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}

        <Box sx={{ display: 'grid', gap: 0.5 }}>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.55fr) minmax(0, 1fr)', gap: 1.5, alignItems: 'start' }}>
                {can_change_type ? (
                    <EntityTypeField
                        label="Drill type"
                        value={entity.prototype}
                        options={drill_options}
                        nameOf={value => entityTypeLabel(value, itemLabel)}
                        input_aria_label="Drill type"
                        onChange={next => edit(stateEdit([entity.entity_number], { prototype: next }))}
                    />
                ) : (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600, fontSize: 14, minHeight: 40 }}>
                        <EntityIcon entity={entity} size={28} itself />
                        <span>{entityTypeLabel(entity.prototype, itemLabel)}</span>
                    </Box>
                )}
                <QualityField
                    label="Quality"
                    value={quality}
                    placeholder={raw_display.unknown_quality ?? undefined}
                    input_aria_label="Quality"
                    onChange={next => edit(stateEdit([entity.entity_number], { quality: next }))}
                />
            </Box>
            {!can_change_type && <Typography data-fixed-drill-type="" variant="caption" color="textSecondary">
                To use a drill of another size, delete this one and place a new one.
            </Typography>}
        </Box>

        <Box sx={{ display: 'grid', gap: 0.5 }}>
            <ItemPickerField
                label="Mined resource"
                input_aria_label="Mined resource"
                value={shown_ore}
                placeholder={raw_display.unknown_ore !== null ? `${raw_display.unknown_ore.name} (${raw_display.unknown_ore.quality})` : undefined}
                options={mined_item_names}
                no_quality={MINED_NO_QUALITY}
                clearable={entity.stated.ore !== undefined || raw_display.unknown_ore !== null}
                onChange={next => edit(stateEdit([entity.entity_number], { ore: next ?? undefined }))}
            />
            {raw_display.unknown_ore !== null && <Typography data-unknown-ore="" variant="caption" color="textSecondary">
                Stored resource ({raw_display.unknown_ore.name}, {raw_display.unknown_ore.quality}) is not recognized.
            </Typography>}
            {entity.stated.ore === undefined && raw_display.unknown_ore === null ? (
                <Typography variant="caption" color="textSecondary">
                    {row?.mined_item_name ? 'Automatic · From what this drill feeds' : 'Not stated · Choose an ore or connect a target'}
                </Typography>
            ) : (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <Typography variant="caption" color="textSecondary">Stated by hand</Typography>
                    <Link component="button" type="button" variant="caption" sx={{ fontWeight: 600 }}
                        onClick={() => edit(stateEdit([entity.entity_number], { ore: undefined }))}>
                        Use automatic ore
                    </Link>
                </Box>
            )}
            {unused.ore && <UnusedDrillCard field="ore" label={`Mined resource: ${itemLabel(entity.stated.ore!)}`} disabled={disabled}
                onRemove={() => edit(stateEdit([entity.entity_number], { ore: undefined }))} />}
        </Box>

        {show_clock_values && <UsedForTheClock>
            <DrillSpeedOverrideField entity={entity} calculated={calc_speed_bonus} />
            <DrillProductivityOverrideField entity={entity} calculated={calc_productivity} />
            <DrillEnabledOverrideField entity={entity} unused={unused.enable_control} />
        </UsedForTheClock>}

        {unused.speed_bonus && <UnusedDrillCard field="speed_bonus" label={`Mining speed bonus: ${formatNumberText(speedBonusPercent(entity.stated.speed_bonus!))}%`} disabled={disabled}
            onRemove={() => edit(stateEdit([entity.entity_number], { speed_bonus: undefined }))} />}
        {unused.productivity && <UnusedDrillCard field="productivity" label={`Productivity: ${formatNumberText(entity.stated.productivity!)}%`} disabled={disabled}
            onRemove={() => edit(stateEdit([entity.entity_number], { productivity: undefined }))} />}

        <DrillModuleSettingsSlot entity={entity} />
    </Box>;
}
