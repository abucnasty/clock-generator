import { useId, useMemo, useState, type FocusEvent } from 'react';
import { Box, Button, Link, Typography } from '@mui/material';
import { isItemRef, type LaneEnd, type LaneSharing } from 'clock-generator/light';
import { LaneEndField, LaneSharingField } from '@/components/LaneFactFields';
import { StackSizeField } from '@/components/StackSizeField';
import { GameName } from '@/controls/GameName';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { NumberField } from '@/controls/NumberField';
import { useConfigurationState } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import type { BeltFormData } from '@/utils/configForm/formData';
import { formLaneFactsOf, LANE_FACT_COPY, type FormLaneFact } from '@/utils/laneFacts';
import { formatNumberText } from '@/utils/numberText';
import { useBuildEditor } from '../editorPart';
import { useFieldDraft } from '../inserters/inserterDrafts';
import type { CalculatedBelt, LaneNumber, StatedBelt, StatedLane } from '../model/belts';
import type { EditorEntity } from '../model/entities';
import { revealQuestion } from '../questions/revealBus';
import { useTypedStep } from '../useTypedStep';
import {
    beltConflictFor,
    beltFieldEdit,
    beltRowOf,
    calculatedStackSizeOf,
    formatBeltRate,
    parseBeltRate,
    parseBeltStackSize,
    rawItemDisplay,
    unusedBeltFlagsOf,
    unusedLaneReason,
    type BeltEntity,
    type LaneUnusedFlags,
} from './beltState';
import { BeltConflictBanner, BeltOverrideFooter, HeldByTiles, UnusedBeltCard } from './BeltTileLinks';

/** Stack size override field with `useFieldDraft`, committing strictly on Enter or blur. */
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
    const [draft_text, setDraftText] = useFieldDraft(`belt:stack:${belt.line}:${lane}`, base_key, stillValid);
    const [problem, setProblem] = useState<string | null>(null);

    const shown = stated ?? calculated;
    const shown_text = draft_text ?? (shown === null ? '' : String(shown));
    const numeric_value = draft_text !== undefined
        ? (() => {
            const parsed = parseBeltStackSize(draft_text);
            return parsed.kind === 'valid' ? parsed.value : null;
        })()
        : shown;

    const commit = () => {
        if (draft_text === undefined) { endStep(); return; }
        const parsed = parseBeltStackSize(draft_text);
        if (parsed.kind === 'empty') {
            setProblem(null);
            setDraftText(undefined);
            if (is_set) edit(beltFieldEdit(belt, entity.entity_number, 'stack_size', lane, undefined), joins);
            endStep();
            return;
        }
        if (parsed.kind === 'invalid') {
            setProblem(parsed.message);
            return;
        }
        setProblem(null);
        setDraftText(undefined);
        if (parsed.value !== stated) {
            edit(beltFieldEdit(belt, entity.entity_number, 'stack_size', lane, parsed.value), joins);
        }
        endStep();
    };

    const handleBlur = (event: FocusEvent<HTMLElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        commit();
    };

    const calc_text = calculated === null ? null : String(calculated);
    const conflict = beltConflictFor(facts, belt, 'stack_size', lane);

    return <Box sx={{ display: 'grid', gap: 0.5, minWidth: 0, ...(is_set && !unused && {
        '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
        '& .MuiInputLabel-root': { color: 'info.main' },
    }) }} data-override={is_set && !unused ? '' : undefined} onBlur={handleBlur}>
        <StackSizeField
            input_aria_label={`Stack size, ${owner_name}`}
            value={numeric_value}
            min={1}
            max={4}
            shrink_label
            disabled={disabled}
            described_by={is_set && !unused ? status_id : undefined}
            problem={problem}
            onEnter={commit}
            draft={{
                text: shown_text,
                value: numeric_value,
                onChange: text => { setProblem(null); setDraftText(text); },
            }}
        />
        {values.length > 1 && <BeltConflictBanner field="stack_size" values={values} question={conflict} />}
        {is_set && !unused && <>
            <BeltOverrideFooter
                status_id={status_id}
                calc_text={calc_text}
                onReset={() => {
                    setProblem(null);
                    setDraftText(undefined);
                    edit(beltFieldEdit(belt, entity.entity_number, 'stack_size', lane, undefined));
                    endStep();
                }}
            />
            <HeldByTiles tiles={values[0].tiles} />
        </>}
        {unused && <UnusedBeltCard
            field={`lane-${lane}-stack_size`}
            label={`Stack size: ${stated ?? 'stated'}`}
            reason="Not used by this build."
            tiles={values[0]?.tiles}
            disabled={disabled}
            onRemove={() => {
                setProblem(null);
                setDraftText(undefined);
                edit(beltFieldEdit(belt, entity.entity_number, 'stack_size', lane, undefined));
            }}
        />}
    </Box>;
}

/** Positive rate field (`supply_rate` or `secondary_setpoint`) with `useFieldDraft`, committing strictly on Enter or blur. */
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
    const [draft_text, setDraftText] = useFieldDraft(`belt:${field}:${belt.line}:${lane}`, base_key, stillValid);
    const [problem, setProblem] = useState<string | null>(null);

    const shown = stated ?? null;
    const shown_text = draft_text ?? (shown === null ? '' : String(shown));
    const numeric_value = draft_text !== undefined
        ? (() => {
            const parsed = parseBeltRate(draft_text);
            return parsed.kind === 'valid' ? parsed.value : null;
        })()
        : shown;

    const commit = () => {
        if (draft_text === undefined) { endStep(); return; }
        const parsed = parseBeltRate(draft_text);
        if (parsed.kind === 'empty') {
            setProblem(null);
            setDraftText(undefined);
            if (is_set) edit(beltFieldEdit(belt, entity.entity_number, field, lane, undefined), joins);
            endStep();
            return;
        }
        if (parsed.kind === 'invalid') {
            setProblem(parsed.message);
            return;
        }
        setProblem(null);
        setDraftText(undefined);
        if (parsed.value !== stated) {
            edit(beltFieldEdit(belt, entity.entity_number, field, lane, parsed.value), joins);
        }
        endStep();
    };

    const handleBlur = (event: FocusEvent<HTMLElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        commit();
    };

    const calc_text = calculated === null ? null : formatBeltRate(calculated);
    const placeholder = is_override && calculated !== null
        ? formatNumberText(calculated, { max_decimals: 2 })
        : 'Not stated';
    const conflict = beltConflictFor(facts, belt, field, lane);
    const described_by = [is_override && is_set && !unused ? status_id : null, described_note_id ?? null].filter(Boolean).join(' ') || undefined;

    return <Box sx={{ display: 'grid', gap: 0.5, minWidth: 0, ...(is_override && is_set && !unused && {
        '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
        '& .MuiInputLabel-root': { color: 'info.main' },
    }) }} data-override={is_override && is_set && !unused ? '' : undefined} onBlur={handleBlur}>
        <NumberField
            label={label}
            input_aria_label={`${label}, ${owner_name}`}
            value={numeric_value}
            min={0}
            size="small"
            shrink_label
            inputMode="text"
            disabled={disabled}
            placeholder={placeholder}
            described_by={described_by}
            problem={problem}
            onEnter={commit}
            draft={{
                text: shown_text,
                value: numeric_value,
                onChange: text => { setProblem(null); setDraftText(text); },
            }}
        />
        {values.length > 1 && <BeltConflictBanner field={field} values={values} question={conflict} />}
        {is_set && !unused && (
            is_override ? (
                <>
                    <BeltOverrideFooter
                        status_id={status_id}
                        calc_text={calc_text}
                        onReset={() => {
                            setProblem(null);
                            setDraftText(undefined);
                            edit(beltFieldEdit(belt, entity.entity_number, field, lane, undefined));
                            endStep();
                        }}
                    />
                    <HeldByTiles tiles={values[0].tiles} />
                </>
            ) : (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 1 }}>
                    <HeldByTiles tiles={values[0].tiles} />
                    <Link component="button" type="button" variant="caption" disabled={disabled} sx={{ fontWeight: 600 }}
                        onClick={() => {
                            setProblem(null);
                            setDraftText(undefined);
                            edit(beltFieldEdit(belt, entity.entity_number, field, lane, undefined));
                            endStep();
                        }}>
                        Clear
                    </Link>
                </Box>
            )
        )}
        {unused && <UnusedBeltCard
            field={`lane-${lane}-${field}`}
            label={`${label}: ${stated !== undefined ? formatBeltRate(stated) : 'stated'}`}
            reason={unused_reason}
            tiles={values[0]?.tiles}
            disabled={disabled}
            onRemove={() => {
                setProblem(null);
                setDraftText(undefined);
                edit(beltFieldEdit(belt, entity.entity_number, field, lane, undefined));
            }}
        />}
    </Box>;
}

/** One physical lane section (`Lane 1` or `Lane 2`) with all lane fields, tile links, conflicts, and unused cards. */
function BeltLaneSection({
    entity,
    belt,
    stated_lane,
    row,
    calculated_belt,
    lane_fact,
    unused,
    item_names,
    copies,
}: {
    entity: BeltEntity;
    belt: StatedBelt;
    stated_lane: StatedLane;
    row: BeltFormData | null;
    calculated_belt: CalculatedBelt | null;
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
    const item_question = facts.questions.find(question =>
        question.kind === 'lane-item' && question.subject.entity_number === belt.line && question.subject.lane === lane);
    const item_conflict = beltConflictFor(facts, belt, 'item', lane);

    // 2. Stack size
    const calc_stack = calculatedStackSizeOf(belt, lane, facts);

    // 3. Supply rate
    const calc_supply = lane_fact?.capacity ?? null;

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
        ? calculated_belt?.lane_end?.[lane] ?? undefined
        : lane_fact?.end ?? row_lane?.lane_end?.kind;
    const end_conflict = beltConflictFor(facts, belt, 'lane_end', lane);

    // 6. Sharing
    const sharing_values = stated.sharing ?? [];
    const sharing_is_set = sharing_values.length === 1;
    const sharing_stated = sharing_is_set ? sharing_values[0].value as LaneSharing : undefined;
    const calc_sharing = sharing_is_set
        ? calculated_belt?.sharing?.[lane] ?? undefined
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
                    Found by read: <GameName id={read_item} icon_size={16} />
                </Typography>
            )}
            {is_stated_empty && (
                <Typography data-lane-empty="" variant="caption" sx={{ fontWeight: 700, color: 'text.secondary' }}>
                    Stated as empty
                </Typography>
            )}
        </Box>

        {at === null && (
            <Typography variant="caption" color="textSecondary">
                The lanes of this line are not read separately.
            </Typography>
        )}

        {/* Item */}
        <Box sx={{ display: 'grid', gap: 0.5 }}>
            {item_question !== undefined && (
                <Box data-lane-waits-answer={lane} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <Typography variant="caption" sx={{ color: 'warning.main', fontWeight: 600 }}>
                        Waits for an answer.
                    </Typography>
                    <Link component="button" type="button" variant="caption" sx={{ fontWeight: 600 }}
                        onClick={() => revealQuestion(item_question.key)}>
                        Open question
                    </Link>
                </Box>
            )}
            <ItemPickerField
                label="Item"
                input_aria_label={`Item, ${owner_name}`}
                value={is_known_stated_item ? item_stated : is_stated_empty ? null : read_item}
                placeholder={is_stated_empty
                    ? 'Stated as empty'
                    : is_unknown_stated_item
                        ? rawItemDisplay(item_stated, itemLabel)
                        : 'Not known yet'}
                options={item_names}
                read_only={disabled}
                clearable={item_is_set}
                onChange={next => edit(beltFieldEdit(belt, entity.entity_number, 'item', lane, next ?? undefined))}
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
                        onClick={() => edit(beltFieldEdit(belt, entity.entity_number, 'item', lane, null))}>
                        Mark as empty
                    </Button>
                )}
                {item_is_set && (
                    <Link component="button" type="button" variant="caption" disabled={disabled} sx={{ fontWeight: 600 }}
                        onClick={() => edit(beltFieldEdit(belt, entity.entity_number, 'item', lane, undefined))}>
                        Use automatic item
                    </Link>
                )}
                {item_is_set && !unused.item && <HeldByTiles tiles={item_values[0].tiles} />}
            </Box>
            {unused.item && <UnusedBeltCard
                field={`lane-${lane}-item`}
                label={`Item: ${rawItemDisplay(item_stated, itemLabel)}`}
                reason="Not used by this build."
                tiles={item_values[0]?.tiles}
                disabled={disabled}
                onRemove={() => edit(beltFieldEdit(belt, entity.entity_number, 'item', lane, undefined))}
            />}
        </Box>

        {/* Stack size & Supply rate */}
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.25, alignItems: 'start' }}>
            <LaneStackSizeField
                entity={entity}
                belt={belt}
                lane={lane}
                owner_name={owner_name}
                calculated={calc_stack}
                unused={unused.stack_size}
            />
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
        </Box>

        {/* Lane end */}
        <Box sx={{ display: 'grid', gap: 0.5, minWidth: 0, ...(end_is_set && !unused.lane_end && {
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
            '& .MuiInputLabel-root': { color: 'info.main' },
        }) }} data-override={end_is_set && !unused.lane_end ? '' : undefined}>
            <LaneEndField
                value={end_stated}
                engine_end={calc_end}
                owner_name={owner_name}
                described_by={end_is_set && !unused.lane_end ? end_status_id : undefined}
                field_disabled={disabled}
                onChange={next => edit(beltFieldEdit(belt, entity.entity_number, 'lane_end', lane, next))}
            />
            {end_values.length > 1 && <BeltConflictBanner field="lane_end" values={end_values} question={end_conflict} />}
            {end_is_set && !unused.lane_end && <>
                <BeltOverrideFooter
                    status_id={end_status_id}
                    calc_text={calc_end === undefined ? null : LANE_FACT_COPY.ends[calc_end]}
                    onReset={() => edit(beltFieldEdit(belt, entity.entity_number, 'lane_end', lane, undefined))}
                />
                <HeldByTiles tiles={end_values[0].tiles} />
            </>}
            {unused.lane_end && <UnusedBeltCard
                field={`lane-${lane}-lane_end`}
                label={`Lane end: ${end_stated === undefined ? 'stated' : LANE_FACT_COPY.ends[end_stated]}`}
                reason={unusedLaneReason('lane_end', stated.item, has_secondary)}
                tiles={end_values[0]?.tiles}
                disabled={disabled}
                onRemove={() => edit(beltFieldEdit(belt, entity.entity_number, 'lane_end', lane, undefined))}
            />}
        </Box>

        {/* Sharing */}
        {show_sharing && (
            <Box sx={{ display: 'grid', gap: 0.5, minWidth: 0, ...(sharing_is_set && !unused.sharing && {
                '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
                '& .MuiInputLabel-root': { color: 'info.main' },
            }) }} data-override={sharing_is_set && !unused.sharing ? '' : undefined}>
                {sharing_question !== undefined && (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                        <Typography variant="caption" sx={{ color: 'warning.main', fontWeight: 600 }}>
                            Waits for an answer.
                        </Typography>
                        <Link component="button" type="button" variant="caption" sx={{ fontWeight: 600 }}
                            onClick={() => revealQuestion(sharing_question.key)}>
                            Open question
                        </Link>
                    </Box>
                )}
                <LaneSharingField
                    value={sharing_stated}
                    engine_sharing={calc_sharing}
                    owner_name={owner_name}
                    described_by={sharing_is_set && !unused.sharing ? sharing_status_id : undefined}
                    field_disabled={disabled}
                    onChange={next => edit(beltFieldEdit(belt, entity.entity_number, 'sharing', lane, next))}
                />
                {sharing_values.length > 1 && <BeltConflictBanner field="sharing" values={sharing_values} question={sharing_conflict} />}
                {sharing_is_set && !unused.sharing && <>
                    <BeltOverrideFooter
                        status_id={sharing_status_id}
                        calc_text={calc_sharing === undefined ? null : LANE_FACT_COPY.sharings[calc_sharing]}
                        onReset={() => edit(beltFieldEdit(belt, entity.entity_number, 'sharing', lane, undefined))}
                    />
                    <HeldByTiles tiles={sharing_values[0].tiles} />
                </>}
                {unused.sharing && <UnusedBeltCard
                    field={`lane-${lane}-sharing`}
                    label={`Sharing: ${sharing_stated === undefined ? 'stated' : LANE_FACT_COPY.sharings[sharing_stated]}`}
                    reason="Not used by this build."
                    tiles={sharing_values[0]?.tiles}
                    disabled={disabled}
                    onRemove={() => edit(beltFieldEdit(belt, entity.entity_number, 'sharing', lane, undefined))}
                />}
            </Box>
        )}

        {/* Secondary setpoint (plain setting, no override badge, no calculated value) */}
        <Box sx={{ display: 'grid', gap: 0.5 }}>
            {export_question !== undefined && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    <Typography variant="caption" sx={{ color: 'warning.main', fontWeight: 600 }}>
                        Waits for an answer.
                    </Typography>
                    <Link component="button" type="button" variant="caption" sx={{ fontWeight: 600 }}
                        onClick={() => revealQuestion(export_question.key)}>
                        Open question
                    </Link>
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
            {by_product_item !== null && (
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
    const { facts } = useBuildEditor();
    const { item_names_composite, lane_facts, config } = useConfigurationState();
    const belt = facts.beltOf(entity);
    const row = beltRowOf(entity, facts);
    const calculated_belt = facts.calculatedBeltOf(entity);
    const unused = unusedBeltFlagsOf(entity, belt, facts);

    const fallback_facts = useMemo(
        () => (entity.row === null && row !== null ? formLaneFactsOf({ belts: [row], overrides: config.overrides }, null) : null),
        [entity.row, row, config.overrides],
    );
    const active_lane_facts = entity.row !== null ? lane_facts : fallback_facts;

    if (belt === null) {
        return <Box sx={{ display: 'grid', gap: 1.5, pt: 1 }}>
            <Typography role="status" variant="body2" color="textSecondary">
                {facts.read_state === 'reading' ? 'Updating…' : 'Lane details are not available yet.'}
            </Typography>
        </Box>;
    }

    return <Box sx={{ display: 'grid', gap: 1.5, pt: 1 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}
        {entity.row === null && row !== null && (
            <Typography variant="caption" color="textSecondary">
                Outside the chosen section. Values shown here are from the whole build.
            </Typography>
        )}
        {row === null && (
            <Typography variant="body2" color="textSecondary">
                No inserter or drill uses this belt in the clock.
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
                    calculated_belt={calculated_belt}
                    lane_fact={fact}
                    unused={unused.lanes[stated_lane.lane]}
                    item_names={item_names_composite}
                    copies={config.setpoint.copies}
                />
            );
        })}
    </Box>;
}
