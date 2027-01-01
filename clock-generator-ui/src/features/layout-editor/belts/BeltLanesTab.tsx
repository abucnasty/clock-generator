import { useId, useMemo } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { ActionLink } from '@/controls/ActionLink';
import { isItemRef, type LaneEnd, type LaneSharing } from 'clock-generator/light';
import { LaneEndField, LaneRateField, LaneSharingField } from '@/components/LaneFactFields';
import { StackSizeField } from '@/components/StackSizeField';
import { GameName } from '@/controls/GameName';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { useConfigurationState } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import type { BeltFormData } from '@/utils/configForm/formData';
import { LANE_FACT_COPY, type FormLaneFact } from '@/utils/laneFacts';
import { useBuildEditor } from '../editorPart';
import { useFieldDraftState } from '../inserters/inserterDrafts';
import type { LaneNumber, StatedBelt, StatedLane } from '../model/belts';
import type { EditorEntity } from '../model/entities';
import { calculatedValueOf, resolvedFieldOf } from '../model/resolved';
import { beltKeyOf, beltTraceRouteOf } from '../pictureLayers/beltRoute';
import { setTracedLane, useTracedLane, type TracedLane } from '../pictureLayers/laneTrace';
import { revealQuestion } from '../questions/revealBus';
import { useTypedStep } from '../useTypedStep';
import {
    beltConflictFor,
    beltFieldEdit,
    beltNoRowReason,
    beltOverrideFieldId,
    beltRowOf,
    formatBeltRate,
    parseBeltStackSize,
    rawItemDisplay,
    unusedBeltFlagsOf,
    unusedLaneReason,
    type BeltEntity,
    type LaneUnusedFlags,
} from './beltState';
import { BeltClearLink, BeltConflictBanner, BeltOverrideFooter, HeldByTiles, UnusedBeltCard } from './BeltTileLinks';
import { useBeltLaneFacts } from './useBeltLaneFacts';

/** Stack size override field with draft text and validation error kept across tab switches. */
function LaneStackSizeField({
    entity,
    belt,
    lane,
    owner_name,
    calculated,
    unused,
}: {
    entity: BeltEntity;
    belt: StatedBelt;
    lane: LaneNumber;
    owner_name: string;
    calculated: number | null;
    unused: boolean;
}) {
    const { edit, facts, view } = useBuildEditor();
    const { joins, endStep } = useTypedStep(`belt-stack-${lane}`);
    const status_id = useId();
    const disabled = view === 'diagram';
    const values = belt.lanes[lane - 1].stated.stack_size ?? [];
    const is_set = values.length === 1;
    const stated = is_set ? values[0].value : undefined;
    const base_key = JSON.stringify(values.map(entry => entry.value));
    const stillValid = useMemo(() => (by_number: ReadonlyMap<number, EditorEntity>, beltOf?: (candidate: EditorEntity) => StatedBelt | null) => {
        const current = by_number.get(entity.entity_number);
        if (current?.kind !== 'belt') return false;
        if (beltOf === undefined) return true;
        const current_belt = beltOf(current);
        return JSON.stringify((current_belt?.lanes[lane - 1].stated.stack_size ?? []).map(entry => entry.value)) === base_key;
    }, [entity.entity_number, lane, base_key]);
    const [draft, setDraft] = useFieldDraftState(`belt:stack:${belt.line}:${lane}`, base_key, stillValid);

    const shown = stated ?? calculated;
    const shown_text = draft !== null ? draft.text : (shown === null ? '' : String(shown));
    const numeric_value = draft !== null
        ? (() => {
            const parsed = parseBeltStackSize(draft.text);
            return parsed.kind === 'valid' ? parsed.value : null;
        })()
        : shown;

    const commit = () => {
        if (draft === null) { endStep(); return; }
        const parsed = parseBeltStackSize(draft.text);
        if (parsed.kind === 'empty') {
            setDraft(null);
            if (is_set) edit(beltFieldEdit(entity.entity_number, 'stack_size', lane, undefined), joins);
            endStep();
            return;
        }
        if (parsed.kind === 'invalid') {
            setDraft({ text: draft.text, error: parsed.message });
            return;
        }
        setDraft(null);
        if (parsed.value !== stated) {
            edit(beltFieldEdit(entity.entity_number, 'stack_size', lane, parsed.value), joins);
        }
        endStep();
    };

    const calc_text = calculated === null ? null : String(calculated);
    const conflict = beltConflictFor(facts, belt, 'stack_size', lane);

    if (unused) {
        return <Box id={beltOverrideFieldId('stack_size', lane)} sx={{ minWidth: 0 }}>
            <UnusedBeltCard
                field={`lane-${lane}-stack_size`}
                label={`Stack size: ${stated ?? 'set'}`}
                reason="Not used by this build."
                tiles={values[0]?.tiles}
                selected_tile={entity.entity_number}
                disabled={disabled}
                onRemove={() => {
                    setDraft(null);
                    edit(beltFieldEdit(entity.entity_number, 'stack_size', lane, undefined), joins);
                    endStep();
                }}
            />
        </Box>;
    }

    return <Box id={beltOverrideFieldId('stack_size', lane)} sx={{ display: 'grid', gap: 0.5, minWidth: 0, ...(is_set && {
        '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
        '& .MuiInputLabel-root': { color: 'info.main' },
    }) }} data-override={is_set ? '' : undefined}>
        <StackSizeField
            input_aria_label={`Stack size, ${owner_name}`}
            value={numeric_value}
            min={1}
            max={4}
            shrink_label
            disabled={disabled}
            described_by={is_set ? status_id : undefined}
            problem={draft?.error ?? null}
            onEnter={commit}
            draft={{
                text: shown_text,
                value: numeric_value,
                onChange: text => setDraft({ text, error: null }),
                onBlur: commit,
            }}
        />
        {values.length > 1 && <BeltConflictBanner field="stack_size" values={values} question={conflict} />}
        {is_set && <>
            <BeltOverrideFooter
                status_id={status_id}
                calc_text={calc_text}
                onReset={() => {
                    setDraft(null);
                    edit(beltFieldEdit(entity.entity_number, 'stack_size', lane, undefined), joins);
                    endStep();
                }}
            />
            <HeldByTiles tiles={values[0].tiles} selected_tile={entity.entity_number} />
        </>}
    </Box>;
}

/** Positive rate field (`supply_rate` or `secondary_setpoint`) reusing shared `LaneRateField` with draft and error kept across tab switches. */
function LaneRateSettingField({
    entity,
    belt,
    lane,
    field,
    label,
    owner_name,
    calculated,
    is_override,
    unused,
    unused_reason,
    described_note_id,
}: {
    entity: BeltEntity;
    belt: StatedBelt;
    lane: LaneNumber;
    field: 'supply_rate' | 'secondary_setpoint';
    label: string;
    owner_name: string;
    calculated: number | null;
    is_override: boolean;
    unused: boolean;
    unused_reason: string;
    described_note_id?: string;
}) {
    const { edit, facts, view } = useBuildEditor();
    const { joins, endStep } = useTypedStep(`belt-${field}-${lane}`);
    const status_id = useId();
    const disabled = view === 'diagram';
    const values = belt.lanes[lane - 1].stated[field] ?? [];
    const is_set = values.length === 1;
    const stated = is_set ? values[0].value : undefined;
    const base_key = JSON.stringify(values.map(entry => entry.value));
    const stillValid = useMemo(() => (by_number: ReadonlyMap<number, EditorEntity>, beltOf?: (candidate: EditorEntity) => StatedBelt | null) => {
        const current = by_number.get(entity.entity_number);
        if (current?.kind !== 'belt') return false;
        if (beltOf === undefined) return true;
        const current_belt = beltOf(current);
        return JSON.stringify((current_belt?.lanes[lane - 1].stated[field] ?? []).map(entry => entry.value)) === base_key;
    }, [entity.entity_number, lane, field, base_key]);
    const [draft, setDraft] = useFieldDraftState(`belt:${field}:${belt.line}:${lane}`, base_key, stillValid);

    const calc_text = calculated === null ? null : formatBeltRate(calculated);
    const conflict = beltConflictFor(facts, belt, field, lane);
    const described_by = [is_override && is_set ? status_id : null, described_note_id ?? null].filter(Boolean).join(' ') || undefined;

    if (unused) {
        return <Box id={beltOverrideFieldId(field, lane)} sx={{ minWidth: 0 }}>
            <UnusedBeltCard
                field={`lane-${lane}-${field}`}
                label={`${label}: ${stated !== undefined ? formatBeltRate(stated) : 'set'}`}
                reason={unused_reason}
                tiles={values[0]?.tiles}
                selected_tile={entity.entity_number}
                disabled={disabled}
                onRemove={() => {
                    setDraft(null);
                    edit(beltFieldEdit(entity.entity_number, field, lane, undefined), joins);
                    endStep();
                }}
            />
        </Box>;
    }

    return <Box id={beltOverrideFieldId(field, lane)} sx={{ display: 'grid', gap: 0.5, minWidth: 0, ...(is_override && is_set && {
        '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
        '& .MuiInputLabel-root': { color: 'info.main' },
    }) }} data-override={is_override && is_set ? '' : undefined}>
        <LaneRateField
            label={label}
            input_aria_label={`${label}, ${owner_name}`}
            value={stated}
            capacity={is_override ? (calculated ?? undefined) : undefined}
            placeholder={!is_override || calculated === null ? 'Not set' : undefined}
            shrink_label
            field_disabled={disabled}
            described_by={described_by}
            draft={draft}
            onDraftChange={setDraft}
            onChange={next => {
                if (next === undefined) {
                    if (is_set) edit(beltFieldEdit(entity.entity_number, field, lane, undefined), joins);
                } else if (next !== stated) {
                    edit(beltFieldEdit(entity.entity_number, field, lane, next), joins);
                }
                endStep();
            }}
        />
        {values.length > 1 && <BeltConflictBanner field={field} values={values} question={conflict} />}
        {is_set && (
            is_override ? (
                <>
                    <BeltOverrideFooter
                        status_id={status_id}
                        calc_text={calc_text}
                        onReset={() => {
                            setDraft(null);
                            edit(beltFieldEdit(entity.entity_number, field, lane, undefined), joins);
                            endStep();
                        }}
                    />
                    <HeldByTiles tiles={values[0].tiles} selected_tile={entity.entity_number} />
                </>
            ) : (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 1 }}>
                    <HeldByTiles tiles={values[0].tiles} selected_tile={entity.entity_number} />
                    <BeltClearLink disabled={disabled} onClear={() => {
                        setDraft(null);
                        edit(beltFieldEdit(entity.entity_number, field, lane, undefined), joins);
                        endStep();
                    }} />
                </Box>
            )
        )}
    </Box>;
}

/** One physical lane section (`Lane 1` or `Lane 2`) with all lane fields, tile links, conflicts, and unused cards. */
function BeltLaneSection({
    entity,
    belt,
    stated_lane,
    row,
    lane_fact,
    unused,
    item_names,
    copies,
}: {
    entity: BeltEntity;
    belt: StatedBelt;
    stated_lane: StatedLane;
    row: BeltFormData | null;
    lane_fact: FormLaneFact | undefined;
    unused: LaneUnusedFlags;
    item_names: readonly string[];
    copies: number;
}) {
    const { edit, facts, view } = useBuildEditor();
    const { itemLabel } = useGameNames();
    const end_status_id = useId();
    const sharing_status_id = useId();
    const byproduct_note_id = useId();
    const disabled = view === 'diagram';

    const { lane, at, stated } = stated_lane;
    const owner_name = entity.id === null ? `tile #${entity.entity_number}, lane ${lane}` : `Belt ${entity.id}, lane ${lane}`;
    const row_lane = at !== null && row !== null ? row.lanes[at] : null;

    // 1. Item (3 states: found by read, stated item, stated as empty)
    const item_values = stated.item ?? [];
    const item_is_set = item_values.length === 1;
    const item_stated = item_is_set ? item_values[0].value : undefined;
    const is_stated_empty = item_is_set && item_stated === null;
    const is_known_stated_item = item_is_set && item_stated !== null && isItemRef(item_stated);
    const is_unknown_stated_item = item_is_set && item_stated !== null && !isItemRef(item_stated);
    const read_item = row_lane?.ingredient ?? null;
    const is_empty_lane = is_stated_empty || (!item_is_set && row_lane !== null && read_item === null);
    const item_question = facts.questions.find(question =>
        question.kind === 'lane-item' && question.subject.entity_number === belt.line && question.subject.lane === lane);
    const item_conflict = beltConflictFor(facts, belt, 'item', lane);

    // 2. Stack size (stated and just-cleared take calculated from read.stated via resolvedFieldOf; row already carries open edits)
    const stack_values = stated.stack_size ?? [];
    const stack_is_set = stack_values.length === 1;
    const calc_stack = calculatedValueOf(resolvedFieldOf(entity, facts, 'stack_size', lane)) ?? (stack_is_set ? null : row_lane?.stack_size ?? null);

    // 3. Supply rate (stated takes calculated from read.stated via resolvedFieldOf; unstated shows capacity on non-empty lanes)
    const supply_values = stated.supply_rate ?? [];
    const supply_is_set = supply_values.length === 1;
    const show_supply_rate = !is_empty_lane || supply_values.length > 0 || unused.supply_rate;
    const calc_supply = supply_is_set
        ? calculatedValueOf(resolvedFieldOf(entity, facts, 'supply_rate', lane))
        : is_empty_lane ? null : lane_fact?.capacity ?? null;

    // 4. Secondary setpoint
    const secondary_values = stated.secondary_setpoint ?? [];
    const has_secondary = secondary_values.length > 0;
    const export_question = facts.questions.find(question =>
        question.kind === 'lane-export' && question.subject.entity_number === belt.line && question.subject.lane === lane);
    const by_product_item = lane_fact?.by_product === true ? (is_known_stated_item ? item_stated : read_item) : null;

    // 5. Lane end
    const end_values = stated.lane_end ?? [];
    const end_is_set = end_values.length === 1;
    const end_stated = end_is_set ? end_values[0].value as LaneEnd['kind'] : undefined;
    const calc_end = end_is_set
        ? calculatedValueOf(resolvedFieldOf(entity, facts, 'lane_end', lane)) ?? undefined
        : lane_fact?.end ?? row_lane?.lane_end?.kind;
    const end_conflict = beltConflictFor(facts, belt, 'lane_end', lane);

    // 6. Sharing
    const sharing_values = stated.sharing ?? [];
    const sharing_is_set = sharing_values.length === 1;
    const sharing_stated = sharing_is_set ? sharing_values[0].value as LaneSharing : undefined;
    const calc_sharing = sharing_is_set
        ? calculatedValueOf(resolvedFieldOf(entity, facts, 'sharing', lane)) ?? undefined
        : copies > 1 ? (lane_fact?.sharing ?? row_lane?.sharing) : undefined;
    const sharing_conflict = beltConflictFor(facts, belt, 'sharing', lane);
    const sharing_question = facts.questions.find(question =>
        question.kind === 'lane-sharing' && question.subject.entity_number === belt.line);
    const show_sharing = sharing_values.length > 0 || copies > 1 || lane_fact?.drop_spacing === true || sharing_question !== undefined || unused.sharing;

    return <Box component="section" aria-label={`Lane ${lane}`} data-belt-lane={lane} sx={{
        borderTop: '1px solid var(--studio-frame)', pt: 1.5, display: 'grid', gap: 1.25,
    }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>Lane {lane}</Typography>
            {!item_is_set && read_item !== null && (
                <Typography variant="caption" color="textSecondary" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
                    Automatic: <GameName id={read_item} icon_size={16} />
                </Typography>
            )}
            {is_stated_empty && (
                <Typography data-lane-empty="" variant="caption" sx={{ fontWeight: 700, color: 'text.secondary' }}>
                    Set to empty
                </Typography>
            )}
        </Box>

        {row !== null && at === null && (
            <Typography variant="caption" color="textSecondary">
                The lanes of this line are not read separately.
            </Typography>
        )}

        {/* Item */}
        <Box sx={{ display: 'grid', gap: 0.5 }}>
            {unused.item ? (
                <UnusedBeltCard
                    field={`lane-${lane}-item`}
                    label={`Item: ${rawItemDisplay(item_stated, itemLabel)}`}
                    reason="Not used by this build."
                    tiles={item_values[0]?.tiles}
                    selected_tile={entity.entity_number}
                    disabled={disabled}
                    onRemove={() => edit(beltFieldEdit(entity.entity_number, 'item', lane, undefined))}
                />
            ) : (
                <>
                    {item_question !== undefined && (
                        <Box data-lane-waits-answer={lane} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                            <Typography variant="caption" sx={{ color: 'warning.main', fontWeight: 600 }}>
                                Waits for an answer.
                            </Typography>
                            <ActionLink variant="caption" sx={{ fontWeight: 600 }}
                                onClick={() => revealQuestion(item_question.key)}>
                                Open question
                            </ActionLink>
                        </Box>
                    )}
                    <ItemPickerField
                        label="Item"
                        input_aria_label={`Item, ${owner_name}`}
                        value={is_known_stated_item ? item_stated : is_stated_empty ? null : read_item}
                        placeholder={is_stated_empty
                            ? 'Set to empty'
                            : is_unknown_stated_item
                                ? rawItemDisplay(item_stated, itemLabel)
                                : 'Not known yet'}
                        options={item_names}
                        read_only={disabled}
                        clearable={item_is_set}
                        onChange={next => edit(beltFieldEdit(entity.entity_number, 'item', lane, next ?? undefined))}
                    />
                    {is_unknown_stated_item && (
                        <Typography data-unknown-lane-item="" variant="caption" color="textSecondary">
                            Stored item ({rawItemDisplay(item_stated, itemLabel)}) is not recognized.
                        </Typography>
                    )}
                    {item_values.length > 1 && <BeltConflictBanner field="item" values={item_values} question={item_conflict} />}
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                        {!is_stated_empty && (
                            <Button size="small" color="inherit" variant="outlined" disabled={disabled}
                                aria-label={`Mark as empty, ${owner_name}`}
                                sx={{ textTransform: 'none' }}
                                onClick={() => edit(beltFieldEdit(entity.entity_number, 'item', lane, null))}>
                                Mark as empty
                            </Button>
                        )}
                        {item_is_set && (
                            <ActionLink variant="caption" disabled={disabled} sx={{ fontWeight: 600 }}
                                onClick={() => edit(beltFieldEdit(entity.entity_number, 'item', lane, undefined))}>
                                Use automatic item
                            </ActionLink>
                        )}
                        {item_is_set && <HeldByTiles tiles={item_values[0].tiles} selected_tile={entity.entity_number} />}
                    </Box>
                </>
            )}
        </Box>

        {/* Stack size & Supply rate */}
        <Box sx={{ display: 'grid', gridTemplateColumns: show_supply_rate ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)', gap: 1.25, alignItems: 'start' }}>
            <LaneStackSizeField
                entity={entity}
                belt={belt}
                lane={lane}
                owner_name={owner_name}
                calculated={calc_stack}
                unused={unused.stack_size}
            />
            {show_supply_rate && (
                <LaneRateSettingField
                    entity={entity}
                    belt={belt}
                    lane={lane}
                    field="supply_rate"
                    label={LANE_FACT_COPY.supplyRate}
                    owner_name={owner_name}
                    calculated={calc_supply}
                    is_override
                    unused={unused.supply_rate}
                    unused_reason={unusedLaneReason('supply_rate', stated.item, has_secondary)}
                />
            )}
        </Box>

        {/* Lane end */}
        <Box id={beltOverrideFieldId('lane_end', lane)} sx={{ display: 'grid', gap: 0.5, minWidth: 0, ...(end_is_set && !unused.lane_end && {
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
            '& .MuiInputLabel-root': { color: 'info.main' },
        }) }} data-override={end_is_set && !unused.lane_end ? '' : undefined}>
            {unused.lane_end ? (
                <UnusedBeltCard
                    field={`lane-${lane}-lane_end`}
                    label={`Lane end: ${end_stated === undefined ? 'set' : LANE_FACT_COPY.ends[end_stated]}`}
                    reason={unusedLaneReason('lane_end', stated.item, has_secondary)}
                    tiles={end_values[0]?.tiles}
                    selected_tile={entity.entity_number}
                    disabled={disabled}
                    onRemove={() => edit(beltFieldEdit(entity.entity_number, 'lane_end', lane, undefined))}
                />
            ) : (
                <>
                    <LaneEndField
                        value={end_stated}
                        engine_end={calc_end}
                        owner_name={owner_name}
                        described_by={end_is_set ? end_status_id : undefined}
                        field_disabled={disabled}
                        onChange={next => edit(beltFieldEdit(entity.entity_number, 'lane_end', lane, next))}
                    />
                    {end_values.length > 1 && <BeltConflictBanner field="lane_end" values={end_values} question={end_conflict} />}
                    {end_is_set && <>
                        <BeltOverrideFooter
                            status_id={end_status_id}
                            calc_text={calc_end === undefined ? null : LANE_FACT_COPY.ends[calc_end]}
                            onReset={() => edit(beltFieldEdit(entity.entity_number, 'lane_end', lane, undefined))}
                        />
                        <HeldByTiles tiles={end_values[0].tiles} selected_tile={entity.entity_number} />
                    </>}
                </>
            )}
        </Box>

        {/* Sharing */}
        {show_sharing && (
            <Box id={beltOverrideFieldId('sharing', lane)} sx={{ display: 'grid', gap: 0.5, minWidth: 0, ...(sharing_is_set && !unused.sharing && {
                '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
                '& .MuiInputLabel-root': { color: 'info.main' },
            }) }} data-override={sharing_is_set && !unused.sharing ? '' : undefined}>
                {unused.sharing ? (
                    <UnusedBeltCard
                        field={`lane-${lane}-sharing`}
                        label={`Sharing: ${sharing_stated === undefined ? 'set' : LANE_FACT_COPY.sharings[sharing_stated]}`}
                        reason="Not used by this build."
                        tiles={sharing_values[0]?.tiles}
                        selected_tile={entity.entity_number}
                        disabled={disabled}
                        onRemove={() => edit(beltFieldEdit(entity.entity_number, 'sharing', lane, undefined))}
                    />
                ) : (
                    <>
                        {sharing_question !== undefined && (
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                                <Typography variant="caption" sx={{ color: 'warning.main', fontWeight: 600 }}>
                                    Waits for an answer.
                                </Typography>
                                <ActionLink variant="caption" sx={{ fontWeight: 600 }}
                                    onClick={() => revealQuestion(sharing_question.key)}>
                                    Open question
                                </ActionLink>
                            </Box>
                        )}
                        <LaneSharingField
                            value={sharing_stated}
                            engine_sharing={calc_sharing}
                            owner_name={owner_name}
                            described_by={sharing_is_set ? sharing_status_id : undefined}
                            field_disabled={disabled}
                            onChange={next => edit(beltFieldEdit(entity.entity_number, 'sharing', lane, next))}
                        />
                        {sharing_values.length > 1 && <BeltConflictBanner field="sharing" values={sharing_values} question={sharing_conflict} />}
                        {sharing_is_set && <>
                            <BeltOverrideFooter
                                status_id={sharing_status_id}
                                calc_text={calc_sharing === undefined ? null : LANE_FACT_COPY.sharings[calc_sharing]}
                                onReset={() => edit(beltFieldEdit(entity.entity_number, 'sharing', lane, undefined))}
                            />
                            <HeldByTiles tiles={sharing_values[0].tiles} selected_tile={entity.entity_number} />
                        </>}
                    </>
                )}
            </Box>
        )}

        {/* Secondary setpoint (plain setting, no override badge, no calculated value) */}
        <Box sx={{ display: 'grid', gap: 0.5 }}>
            {export_question !== undefined && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <Typography variant="caption" sx={{ color: 'warning.main', fontWeight: 600 }}>
                        Waits for an answer.
                    </Typography>
                    <ActionLink variant="caption" sx={{ fontWeight: 600 }}
                        onClick={() => revealQuestion(export_question.key)}>
                        Open question
                    </ActionLink>
                </Box>
            )}
            <LaneRateSettingField
                entity={entity}
                belt={belt}
                lane={lane}
                field="secondary_setpoint"
                label="Secondary setpoint /s"
                owner_name={owner_name}
                calculated={null}
                is_override={false}
                unused={unused.secondary_setpoint}
                unused_reason={unusedLaneReason('secondary_setpoint', stated.item, has_secondary)}
                described_note_id={by_product_item === null ? undefined : byproduct_note_id}
            />
            {by_product_item !== null && !unused.secondary_setpoint && (
                <Typography id={byproduct_note_id} variant="caption" color="textSecondary">
                    {`Secondary setpoint has no effect here: ${itemLabel(by_product_item)} is a by-product.`}
                </Typography>
            )}
        </Box>
    </Box>;
}

/** Lanes tab for a selected belt: physical Lane 1 and Lane 2 settings, tile ownership, conflicts, and unused cards. */
export function BeltLanesTab({ entity }: { entity: EditorEntity }) {
    return entity.kind === 'belt' ? <BeltLanesBody entity={entity} /> : null;
}

function BeltLanesBody({ entity }: { entity: BeltEntity }) {
    const { entities, facts, scene, layers_on, belt_rates } = useBuildEditor();
    const { item_names_composite, config } = useConfigurationState();
    const belt = facts.beltOf(entity);
    const row = beltRowOf(entity, facts);
    const unused = unusedBeltFlagsOf(entity, belt, facts);
    const active_lane_facts = useBeltLaneFacts(entity, row);
    const row_status = beltNoRowReason(entity, belt, row, facts);
    const has_scene = scene !== undefined;
    const belt_key = has_scene ? beltKeyOf(scene, entity) : null;
    const traced_lane = useTracedLane(belt_key);
    const trace = useMemo(
        () => has_scene ? beltTraceRouteOf(scene, entities, entity, traced_lane, facts) : null,
        [has_scene, scene, entities, entity, traced_lane, facts],
    );
    const show_lane_rates = layers_on?.has('lane-rates') === true;
    const per_copy_suffix = config.setpoint.copies !== 1 ? ' per copy' : '';
    const lane_rate = show_lane_rates && belt !== null ? (belt_rates?.get(belt.line) ?? { kind: 'unknown' as const }) : null;
    const lane_rate_text = lane_rate === null ? ''
        : lane_rate.kind === 'combined' ? ` · ${formatBeltRate(lane_rate.total)}${per_copy_suffix} at target across both lanes`
            : lane_rate.kind === 'lanes' && traced_lane !== null
                ? ` · ${(traced_lane === 1 ? lane_rate.lane1 : lane_rate.lane2) === null ? '—' : `${formatBeltRate((traced_lane === 1 ? lane_rate.lane1 : lane_rate.lane2)!)}${per_copy_suffix} at target`}`
                : lane_rate.kind === 'unknown' ? ' · — at target' : '';

    const follow_choices: readonly [TracedLane, string][] = [[null, 'Whole belt'], [1, 'Lane 1'], [2, 'Lane 2']];

    if (belt === null) {
        return <Box sx={{ display: 'grid', gap: 1.5, pt: 1 }}>
            <Typography role="status" variant="body2" color="textSecondary">
                {facts.read_state === 'reading' ? 'Updating…' : 'Lane details are not available yet.'}
            </Typography>
        </Box>;
    }

    return <Box sx={{ display: 'grid', gap: 1.5, pt: 1 }}>
        {trace !== null && (
            <Box sx={{ display: 'grid', gap: 0.5 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                    <Typography variant="caption" sx={{ fontWeight: 700, color: 'text.secondary' }}>Follow</Typography>
                    <Box role="group" aria-label="Follow belt lane" sx={{ display: 'inline-flex', gap: 0.5 }}>
                        {follow_choices.map(([choice, label]) => {
                            const active = traced_lane === choice;
                            return (
                                <Button
                                    key={label}
                                    size="small"
                                    variant={active ? 'contained' : 'outlined'}
                                    color={active ? 'primary' : 'inherit'}
                                    aria-pressed={active}
                                    onClick={() => setTracedLane(belt_key, choice)}
                                    sx={{ minWidth: 0, px: 1, py: 0.25, fontSize: 12.5, textTransform: 'none' }}
                                >
                                    {label}
                                </Button>
                            );
                        })}
                    </Box>
                </Box>
                <Typography variant="caption" color="textSecondary">
                    {trace.inserter_count} {trace.inserter_count === 1 ? 'inserter' : 'inserters'} · {trace.machine_count} {trace.machine_count === 1 ? 'machine' : 'machines'}{lane_rate_text}
                    {traced_lane !== null && trace.uncertain_count > 0 ? ' · Dashed outlines show uncertain pickups.' : ''}
                    {traced_lane !== null && trace.stopped_at_side_feed ? ' · Stopped at side feed.' : ''}
                </Typography>
            </Box>
        )}
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        {row_status !== null && (
            <Typography variant={row === null ? 'body2' : 'caption'} color="textSecondary">
                {row_status}
            </Typography>
        )}
        {belt.lanes.map(stated_lane => {
            const fact = row !== null && stated_lane.at !== null
                ? active_lane_facts?.of(row.id, (stated_lane.at + 1) as 1 | 2)
                : undefined;
            return (
                <BeltLaneSection
                    key={stated_lane.lane}
                    entity={entity}
                    belt={belt}
                    stated_lane={stated_lane}
                    row={row}
                    lane_fact={fact}
                    unused={unused.lanes[stated_lane.lane]}
                    item_names={item_names_composite}
                    copies={config.setpoint.copies}
                />
            );
        })}
    </Box>;
}
