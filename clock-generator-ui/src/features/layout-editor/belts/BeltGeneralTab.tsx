import { useId, useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { setBeltLine } from 'clock-generator/light';
import { entityTypeLabel } from '@/components/entityTypes';
import { FlowDirectionField } from '@/components/LaneFactFields';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { OptionWithNote, SelectField } from '@/controls/SelectField';
import { useGameNames } from '@/hooks/useGameNames';
import { useConfigurationState } from '@/features/configuration';
import { FLOW_DIRECTIONS, type FlowDirectionValue } from '@/utils/laneFacts';
import { countOf } from '@/utils/undoSnapshot';
import { useBuildEditor } from '../editorPart';
import { canUseCommand } from '../narrow';
import { flipLoaderTypeEdit } from '../model/belts';
import type { EditorEntity } from '../model/entities';
import { calculatedValueOf, resolvedFieldOf } from '../model/resolved';
import { stateEdit } from '../model/statements';
import { Facts } from '../tables/cells';
import {
    beltConflictFor,
    beltFieldEdit,
    beltNoRowReason,
    beltOverrideFieldId,
    beltPieceKindOf,
    beltRoleOf,
    beltRowOf,
    beltStrategyLabelOf,
    beltTierOptionsOf,
    lineTierOf,
    unusedBeltFlagsOf,
    type BeltEntity,
} from './beltState';
import { BeltConflictBanner, BeltOverrideFooter, HeldByTiles, UnusedBeltCard } from './BeltTileLinks';
import { useBeltLaneFacts } from './useBeltLaneFacts';

const OUTPUT_END_OPTIONS = ['not-stated', 'drain', 'shut'] as const;
type OutputEndChoice = (typeof OUTPUT_END_OPTIONS)[number];
const OUTPUT_END_LABELS: Record<OutputEndChoice, string> = {
    'not-stated': 'Drain (calculated)',
    drain: 'Drain',
    shut: 'Shut',
};

const LOADER_TYPE_OPTIONS = ['input', 'output'] as const;
type LoaderTypeChoice = (typeof LOADER_TYPE_OPTIONS)[number];
const LOADER_TYPE_LABELS: Record<LoaderTypeChoice, string> = {
    input: 'Input (belt into machine)',
    output: 'Output (machine onto belt)',
};

const flowLabelOf = (value: number | null | undefined): string | undefined => {
    if (value === null || value === undefined) return undefined;
    return FLOW_DIRECTIONS.find(direction => direction.value === value)?.label ?? String(value);
};

/** General settings tab for a selected belt, underground belt, splitter, or loader. */
export function BeltGeneralTab({ entity }: { entity: EditorEntity }) {
    return entity.kind === 'belt' ? <BeltGeneralBody entity={entity} /> : null;
}

function BeltGeneralBody({ entity }: { entity: BeltEntity }) {
    const { build, edit, edit_data, entities, facts, view, narrow } = useBuildEditor();
    const { config } = useConfigurationState();
    const { iconLabel, itemLabel } = useGameNames();
    const flow_status_id = useId();
    const output_status_id = useId();
    const disabled = view === 'diagram';

    const belt = facts.beltOf(entity);
    const row = beltRowOf(entity, facts);
    const unused = unusedBeltFlagsOf(entity, belt, facts);
    const piece_kind = beltPieceKindOf(entity.prototype);
    const row_status = beltNoRowReason(entity, belt, row, facts);

    const active_lane_facts = useBeltLaneFacts(entity, row);
    const role_label = beltRoleOf(row, active_lane_facts, config.setpoint.copies);
    const strategy_label = beltStrategyLabelOf(row);

    const current_tier = useMemo(
        () => lineTierOf(entity, facts.beltOf(entity), entities, edit_data),
        [entity, facts, entities, edit_data],
    );
    const line_tiles = useMemo(
        () => belt?.tiles ?? [entity.entity_number],
        [belt?.tiles, entity.entity_number],
    );
    const tier_options = useMemo(
        () => beltTierOptionsOf(
            entity,
            current_tier,
            entities,
            edit_data,
            wanted => edit_data === null ? null : wanted(build, edit_data),
            itemLabel,
            line_tiles,
        ),
        [entity, current_tier, entities, edit_data, build, itemLabel, line_tiles],
    );
    const disabled_tiers = tier_options.filter(option => option.disabled_reason !== null);
    const tier_values = useMemo(() => tier_options.map(option => option.value), [tier_options]);
    const can_change_tier = tier_options.some(option => option.value !== current_tier && option.disabled_reason === null);

    const flow_values = belt?.flow_direction ?? [];
    const flow_conflict = beltConflictFor(facts, belt, 'flow_direction');
    const flow_is_set = flow_values.length === 1;
    const flow_value = flow_is_set ? flow_values[0].value as FlowDirectionValue : undefined;
    const flow_resolved = resolvedFieldOf(entity, facts, 'flow_direction');
    const flow_calc = flow_is_set
        ? calculatedValueOf(flow_resolved)
        : row?.flow_direction ?? null;
    const flow_calc_label = flowLabelOf(flow_calc);
    const output_end_calc = calculatedValueOf(resolvedFieldOf(entity, facts, 'output_end'));

    const is_unpaired_entrance = piece_kind === 'underground' && facts.unpaired_output_entrances.has(entity.entity_number);
    const output_end_stated = entity.stated.output_end;
    const show_output_end = is_unpaired_entrance || output_end_stated !== undefined;

    const loader_type = entity.stated.belt_type ?? (entity.placed.type === 'output' ? 'output' : 'input');
    const underground_end = entity.placed.type === 'output' ? 'Output' : 'Input';

    const splitter_facts: [string, string][] = piece_kind === 'splitter' ? [
        ...(entity.placed.input_priority && entity.placed.input_priority !== 'none'
            ? [['Input priority', entity.placed.input_priority === 'left' ? 'Left' : 'Right'] as [string, string]]
            : []),
        ...(entity.placed.output_priority && entity.placed.output_priority !== 'none'
            ? [['Output priority', entity.placed.output_priority === 'left' ? 'Left' : 'Right'] as [string, string]]
            : []),
    ] : [];

    const tile_count = belt ? belt.tiles.length : 1;

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}

        <Facts facts={[
            ['Belt number', entity.id === null ? 'No clock row' : `Belt ${entity.id}`],
            ['Selected piece', `${iconLabel(entity.prototype)} (tile #${entity.entity_number})`],
            ['Line length', countOf(tile_count, 'tile', 'tiles')],
            ['Role', role_label ?? '—'],
            ['Strategy', strategy_label],
            ...(piece_kind === 'underground' ? [['Underground end', underground_end] as [string, string]] : []),
            ...splitter_facts,
        ]} />

        {piece_kind === 'underground' && canUseCommand('reverse-belt', narrow) && (
            <Typography variant="caption" color="textSecondary">
                To turn the whole line around, use Reverse belt.
            </Typography>
        )}

        <Box sx={{ display: 'grid', gap: 0.5 }}>
            {can_change_tier || current_tier !== null ? (
                <SelectField<string>
                    label="Line tier"
                    input_aria_label="Line tier"
                    value={current_tier ?? undefined}
                    placeholder={current_tier === null ? entityTypeLabel(entity.prototype, itemLabel) : undefined}
                    options={tier_values}
                    disabled={value => tier_options.find(option => option.value === value)?.disabled_reason !== null}
                    field_disabled={disabled || edit_data === null}
                    render={value => {
                        const option = tier_options.find(entry => entry.value === value);
                        return <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
                            <FactorioIcon name={value} size={20} alt="" />
                            <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {option?.label ?? entityTypeLabel(value, itemLabel)}
                            </Box>
                        </Box>;
                    }}
                    renderOption={value => {
                        const option = tier_options.find(entry => entry.value === value);
                        const label = <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                            <FactorioIcon name={value} size={20} alt="" />
                            <span>{option?.label ?? entityTypeLabel(value, itemLabel)}</span>
                        </Box>;
                        return option?.disabled_reason
                            ? <OptionWithNote label={label} note={option.disabled_reason} />
                            : label;
                    }}
                    onChange={next => {
                        if (next === current_tier) return;
                        edit(setBeltLine(entity.entity_number, { name: next }));
                    }}
                />
            ) : (
                <Typography data-fixed-belt-tier="" variant="body2">
                    <strong>Line tier:</strong> {iconLabel(entity.prototype)}
                </Typography>
            )}
            {disabled_tiers.length > 0 && (
                <Box data-disabled-tier-reasons="" sx={{ display: 'grid', gap: 0.25 }}>
                    {disabled_tiers.map(option => (
                        <Typography key={option.value} variant="caption" color="textSecondary">
                            {option.label}: {option.disabled_reason}
                        </Typography>
                    ))}
                </Box>
            )}
        </Box>

        {piece_kind === 'loader' && (
            <SelectField<LoaderTypeChoice>
                label="Direction"
                input_aria_label="Direction"
                value={loader_type}
                options={LOADER_TYPE_OPTIONS}
                field_disabled={disabled}
                render={value => LOADER_TYPE_LABELS[value]}
                onChange={next => {
                    if (next !== loader_type) edit(flipLoaderTypeEdit(entity.entity_number, next));
                }}
            />
        )}

        <Box id={beltOverrideFieldId('flow_direction')} sx={{ display: 'grid', gap: 0.5, minWidth: 0, ...(flow_is_set && !unused.flow_direction && {
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
            '& .MuiInputLabel-root': { color: 'info.main' },
        }) }} data-override={flow_is_set && !unused.flow_direction ? '' : undefined}>
            {unused.flow_direction ? (
                <UnusedBeltCard
                    field="flow_direction"
                    label={`Flow direction: ${flowLabelOf(flow_value) ?? 'stated'}`}
                    reason="Not used by this build."
                    tiles={flow_values[0]?.tiles}
                    selected_tile={entity.entity_number}
                    disabled={disabled}
                    onRemove={() => edit(beltFieldEdit(entity.entity_number, 'flow_direction', null, undefined))}
                />
            ) : (
                <>
                    <FlowDirectionField
                        value={flow_value}
                        default_text={flow_calc_label}
                        owner_name={entity.id === null ? `tile #${entity.entity_number}` : `Belt ${entity.id}`}
                        described_by={flow_is_set ? flow_status_id : undefined}
                        field_disabled={disabled}
                        onChange={next => edit(beltFieldEdit(entity.entity_number, 'flow_direction', null, next))}
                    />
                    {flow_values.length > 1 && (
                        <BeltConflictBanner field="flow_direction" values={flow_values} question={flow_conflict} />
                    )}
                    {flow_is_set && (
                        <>
                            <BeltOverrideFooter
                                status_id={flow_status_id}
                                calc_text={flow_calc_label ?? null}
                                onReset={() => edit(beltFieldEdit(entity.entity_number, 'flow_direction', null, undefined))}
                            />
                            <HeldByTiles tiles={flow_values[0].tiles} selected_tile={entity.entity_number} />
                        </>
                    )}
                </>
            )}
        </Box>

        {show_output_end && (
            <Box id={beltOverrideFieldId('output_end')} sx={{ display: 'grid', gap: 0.5, minWidth: 0, ...(output_end_stated !== undefined && !unused.output_end && {
                '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
                '& .MuiInputLabel-root': { color: 'info.main' },
            }) }} data-override={output_end_stated !== undefined && !unused.output_end ? '' : undefined}>
                {unused.output_end ? (
                    <UnusedBeltCard
                        field="output_end"
                        label={`Output end: ${OUTPUT_END_LABELS[output_end_stated ?? 'not-stated']}`}
                        reason="Not used by this build."
                        disabled={disabled}
                        onRemove={() => edit(stateEdit([entity.entity_number], { output_end: undefined }))}
                    />
                ) : (
                    <>
                        <SelectField<OutputEndChoice>
                            label="Output end"
                            input_aria_label="Output end"
                            value={output_end_stated ?? 'not-stated'}
                            options={OUTPUT_END_OPTIONS}
                            described_by={output_end_stated !== undefined ? output_status_id : undefined}
                            field_disabled={disabled}
                            render={value => OUTPUT_END_LABELS[value]}
                            onChange={next => edit(stateEdit([entity.entity_number], { output_end: next === 'not-stated' ? undefined : next }))}
                        />
                        {output_end_stated !== undefined && (
                            <BeltOverrideFooter
                                status_id={output_status_id}
                                calc_text={output_end_calc == null ? null : OUTPUT_END_LABELS[output_end_calc]}
                                onReset={() => edit(stateEdit([entity.entity_number], { output_end: undefined }))}
                            />
                        )}
                    </>
                )}
            </Box>
        )}

        {row_status !== null && (
            <Typography variant={row === null ? 'body2' : 'caption'} color="textSecondary">
                {row_status}
            </Typography>
        )}
    </Box>;
}
