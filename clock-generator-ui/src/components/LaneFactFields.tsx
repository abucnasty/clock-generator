import { Box, Button, Chip, FormControlLabel, Radio, RadioGroup, Typography, type SxProps, type Theme } from '@mui/material';
import { useId, useState, type FocusEvent, type ReactNode } from 'react';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import { rateDecimal, type LaneEnd, type LaneSharing } from 'clock-generator/light';
import { FLOW_DIRECTIONS, LANE_FACT_COPY, type FlowDirectionValue } from '../utils/laneFacts';
import { formatNumberText, readRate } from '../utils/numberText';
import { NumberField } from '@/controls/NumberField';
import { SelectField } from '@/controls/SelectField';

/** The value of the list that stands for a fact the config does not state */
const NOT_STATED = 'not-stated';

/**
 * A dropdown of a fact the config may state. A fact it does not state shows the engine's value in grey (`defaultText`)
 * and writes nothing; choosing a value writes it, and "not stated" takes it away again. `unknown` is a stated value that
 * cannot be chosen: it shows with its note until another value is chosen.
 */
function FactSelect<T extends string>({ label, input_aria_label, value, options, default_text, onChange, unknown, described_by, field_disabled, sx }: {
    label: string;
    input_aria_label: string;
    value: T | undefined;
    options: readonly { value: T; label: string }[];
    /** The engine's value of a fact the config does not state; none where the engine cannot tell */
    default_text?: string;
    onChange: (value: T | undefined) => void;
    /** The stated value that cannot be chosen, with what it shows and the sentence under it */
    unknown?: { value: T; text: string; note: string };
    described_by?: string;
    field_disabled?: boolean;
    sx?: SxProps<Theme>;
}) {
    const is_unknown = unknown !== undefined && value === unknown.value;
    const first = is_unknown ? unknown.value : NOT_STATED;
    const labelOf = (it: string) => is_unknown && it === first ? unknown.text : options.find(option => option.value === it)?.label ?? it;
    // an end the Sidecar could not tell is outlined in the warning colour until the user sets one
    const warned = is_unknown ? { '& .MuiOutlinedInput-notchedOutline, &:hover .MuiOutlinedInput-notchedOutline': { borderColor: 'warning.main', borderWidth: 2 },
        '& .MuiInputLabel-root': { color: 'warning.main' } } : {};
    return <SelectField<T | typeof NOT_STATED> label={label} shrink value={value ?? NOT_STATED} input_aria_label={input_aria_label}
        described_by={described_by} field_disabled={field_disabled}
        sx={[warned, ...(Array.isArray(sx) ? sx : [sx])]} options={[first, ...options.map(option => option.value)]}
        disabled={option => is_unknown && option === first}
        helper_text={is_unknown ? unknown.note : undefined} helper_text_sx={{ mx: 0, color: 'warning.main' }}
        onChange={selected => onChange(selected === NOT_STATED ? undefined : selected as T)}
        render={selected => selected === NOT_STATED
            // the engine's value in grey, said as not stated; with none (a fact the engine has no default for), "Not stated" itself
            ? <Typography variant="body2" component="span" color="textSecondary">
                {default_text === undefined ? LANE_FACT_COPY.notStated
                    : <>{default_text}<Box component="span" sx={VISUALLY_HIDDEN}>, {LANE_FACT_COPY.notStated.toLowerCase()}</Box></>}
            </Typography>
            : labelOf(selected)}
        renderOption={selected => selected === NOT_STATED
            ? <>{LANE_FACT_COPY.notStated}{default_text && <Typography variant="body2" component="span" color="textSecondary">&nbsp;({default_text})</Typography>}</>
            : labelOf(selected)} />;
}

const END_OPTIONS = (['dead_end', 'infinite'] as const).map(value => ({ value, label: LANE_FACT_COPY.ends[value] }));
const SHARING_OPTIONS = (['shared', 'per_copy'] as const).map(value => ({ value, label: LANE_FACT_COPY.sharings[value] }));

/** A lane's end: Dead end or Infinite, or not stated with the engine's end in grey; a pasted Unknown until one is chosen */
export function LaneEndField({ value, engine_end, owner_name, onChange, described_by, field_disabled, sx }: {
    value: LaneEnd['kind'] | undefined;
    /** The end the engine reads for the lane when it states none */
    engine_end: LaneEnd['kind'] | undefined;
    /** "Belt 1, lane 2": whose field it is, for its name */
    owner_name: string;
    onChange: (value: LaneEnd['kind'] | undefined) => void;
    described_by?: string;
    field_disabled?: boolean;
    sx?: SxProps<Theme>;
}) {
    return <FactSelect<LaneEnd['kind']> label={LANE_FACT_COPY.laneEnd} input_aria_label={`${LANE_FACT_COPY.laneEnd}, ${owner_name}`} value={value}
        options={END_OPTIONS} default_text={engine_end === undefined ? undefined : LANE_FACT_COPY.ends[engine_end]} onChange={onChange}
        described_by={described_by} field_disabled={field_disabled}
        unknown={{ value: 'unknown', text: LANE_FACT_COPY.unknownChoice, note: LANE_FACT_COPY.unknownNote }} sx={sx} />;
}

/** Shared radio confirmation group for import questions with a fixed set of named choices. */
export function ConfirmationChoiceField<T extends string>({ value, options, owner_name, onChange, description, default_state, onReset }: {
    value: T | undefined;
    options: readonly { value: T; label: string }[];
    owner_name: string;
    onChange: (value: T) => void;
    /** What the choices mean, read out with the group */
    description?: ReactNode;
    /** The import's default: marked Default while it applies (`active`, nothing answered), else it can be restored */
    default_state?: { value: T; active: boolean };
    /** Takes the answer away so the default applies again; offered while another answer is chosen */
    onReset?: () => void;
}) {
    const id = useId();
    const described_by = description === undefined ? undefined : `${id}-description`;
    const resettable = default_state !== undefined && !default_state.active && onReset !== undefined;
    const group = <RadioGroup row aria-label={owner_name} aria-describedby={described_by} value={value ?? ''}
        onChange={(_, answer) => onChange(answer as T)}>
        {options.map(({ value: option, label }) => <FormControlLabel key={option} value={option} control={<Radio size="small" />}
            label={default_state?.active && default_state.value === option
                ? <Box component="span" sx={{ display: 'inline-flex', gap: 0.75, alignItems: 'center' }}>{label}<Chip size="small" variant="outlined" label="Default" /></Box>
                : label} />)}
    </RadioGroup>;
    if (description === undefined && !resettable) return group;
    return <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
        {group}
        {resettable && <Button size="small" onClick={onReset}>Use default</Button>}
        {description !== undefined && <Typography id={described_by} variant="caption" color="textSecondary" sx={{ flexBasis: '100%' }}>{description}</Typography>}
    </Box>;
}

/** Whether the copies share the lane: Shared or Per copy, or not stated with the engine's default in grey */
export function LaneSharingField({ value, engine_sharing, owner_name, onChange, described_by, field_disabled, sx, confirmation }: {
    value: LaneSharing | undefined;
    engine_sharing?: LaneSharing;
    owner_name: string;
    onChange: (value: LaneSharing | undefined) => void;
    described_by?: string;
    field_disabled?: boolean;
    sx?: SxProps<Theme>;
    /** Paste confirms a stated answer and leaves the question text outside the controls. */
    confirmation?: Record<LaneSharing, string>;
}) {
    if (confirmation) {
        return <ConfirmationChoiceField value={value} owner_name={owner_name}
            options={SHARING_OPTIONS.map(({ value }) => ({ value, label: confirmation[value] }))} onChange={onChange} />;
    }
    return <FactSelect<LaneSharing> label={LANE_FACT_COPY.sharing} input_aria_label={`${LANE_FACT_COPY.sharing}, ${owner_name}`} value={value}
        options={SHARING_OPTIONS} default_text={engine_sharing === undefined ? undefined : LANE_FACT_COPY.sharings[engine_sharing]} onChange={onChange}
        described_by={described_by} field_disabled={field_disabled} sx={sx} />;
}

/**
 * Supply or consumption in items per second. Save the decimal on Enter or when leaving the field. With `onDraftChange`, the
 * owner keeps the entry and its problem (`draft`), so an entry that is not passed on survives the field being unmounted.
 */
export function LaneRateField({ value, capacity, label = LANE_FACT_COPY.supplyRate, input_aria_label, described_by, onChange, mode = 'optional', field_disabled, placeholder, shrink_label, sx, draft: kept, onDraftChange, shouldDropDraftOnBlur }: {
    value: number | undefined;
    capacity?: number;
    label?: string;
    input_aria_label?: string;
    /** The id of a text that is read with the field */
    described_by?: string;
    onChange: (value: number | undefined) => void;
    /** A confirmation question requires a positive answer. Optional rates can be cleared. */
    mode?: 'optional' | 'positive';
    field_disabled?: boolean;
    placeholder?: string;
    shrink_label?: boolean;
    sx?: SxProps<Theme>;
    /** The entry the owner keeps, with its problem once the user left the field; null for none */
    draft?: { text: string; error: string | null } | null;
    /** Each change of the kept entry; null once it is saved or taken back */
    onDraftChange?: (draft: { text: string; error: string | null } | null) => void;
    /** When leaving the field for this control (e.g. its own Reset or Clear), discard the draft instead of committing it */
    shouldDropDraftOnBlur?: (event: FocusEvent<HTMLInputElement>) => boolean;
}) {
    const [local, setLocal] = useState<{ text: string; previous: number | undefined; committed: boolean } | null>(null);
    const controlled = onDraftChange !== undefined;
    const current = controlled ? (kept ? { text: kept.text, previous: value, committed: kept.error !== null } : null)
        : local?.previous === value ? local : null;
    const parsed = current && (current.text.trim() || mode === 'positive') ? readRate(current.text) : null;
    const problem = parsed && 'error' in parsed ? parsed.error : null;
    const rate = parsed && 'value' in parsed ? rateDecimal(parsed.value) : null;
    const setDraft = (next: { text: string; previous: number | undefined; committed: boolean } | null) => {
        if (!controlled) { setLocal(next); return; }
        if (next === null) onDraftChange(null);
        else {
            const read = next.text.trim() || mode === 'positive' ? readRate(next.text) : null;
            onDraftChange({ text: next.text, error: next.committed && read && 'error' in read ? read.error : null });
        }
    };
    const save = (next: number | null) => {
        setDraft(null);
        if (next !== null && next > 0) onChange(next);
        else if (mode === 'optional') onChange(undefined);
    };
    return <NumberField label={label} input_aria_label={input_aria_label} described_by={described_by} value={value ?? null} min={0} size="small"
        disabled={field_disabled}
        shrink_label={shrink_label ?? label === LANE_FACT_COPY.supplyRate}
        placeholder={placeholder ?? (capacity === undefined ? undefined : formatNumberText(capacity, { max_decimals: 2 }))}
        problem={current?.committed ? (controlled ? kept?.error ?? problem : problem) : null} inputMode="text"
        draft={{
            // Keep the numerator in the draft while the user is still entering the fraction.
            text: current?.text,
            value: current ? rate : undefined,
            onChange: text => setDraft({ text, previous: value, committed: false }),
            onBlur: event => {
                if (!current) return;
                if (shouldDropDraftOnBlur?.(event)) {
                    setDraft(null);
                    return;
                }
                if (problem) setDraft({ ...current, committed: true });
                else save(rate);
            },
        }}
        onValueCommitted={save} sx={sx} />;
}

const FLOW_OPTIONS = FLOW_DIRECTIONS.map(direction => ({ value: String(direction.value), label: direction.label }));

/** The way the items on the belt move along the copies, or not stated */
export function FlowDirectionField({ value, default_text, owner_name, onChange, described_by, field_disabled, sx }: {
    value: FlowDirectionValue | undefined;
    default_text?: string;
    owner_name: string;
    onChange: (value: FlowDirectionValue | undefined) => void;
    described_by?: string;
    field_disabled?: boolean;
    sx?: SxProps<Theme>;
}) {
    return <FactSelect<string> label={LANE_FACT_COPY.flowDirection} input_aria_label={`${LANE_FACT_COPY.flowDirection}, ${owner_name}`}
        value={value === undefined ? undefined : String(value)} options={FLOW_OPTIONS} default_text={default_text}
        described_by={described_by} field_disabled={field_disabled}
        onChange={it => onChange(it === undefined ? undefined : Number(it) as FlowDirectionValue)} sx={sx} />;
}
