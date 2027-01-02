import { Box, Button, TextField, Typography } from '@mui/material';
import { useRef, useState } from 'react';
import { rateText, type SetpointRate } from 'clock-generator/light';
import { ratePrecisionProblem } from '@/utils/ratePrecision';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { formatNumberInput, offeredRateLabel, readRate } from '@/utils/numberText';

/** What is typed in the field, while the form still has the value read from it */
export type RateDraft = { text: string; key: string; committed: boolean } | null;

/** The draft stays in the field. The form holds its parsed value or its existing incomplete value, zero. */
export function SetpointRateField({ value, copies, onChange, onCommit, capacity_problem, highest = null, onUseHighest, rate_limit_note = null, fluid = false, id = ELEMENT_IDS.targetRate, draft_state }: {
    value: SetpointRate;
    /** The Copies the rate is checked at for the exact precision; none where the form checks the rate where it is used */
    copies?: number;
    onChange: (value: SetpointRate) => void; capacity_problem: string | null;
    /** The highest rounded rate, which a button beside the capacity problem sets by `onUseHighest`; null for no button */
    highest?: number | null;
    onUseHighest?: (value: number) => void;
    /** Non-numeric status note when the real rate limit is pending or could not be checked; shown only when no error is active */
    rate_limit_note?: string | null;
    fluid?: boolean;
    /** The rate once it is committed (Enter, or leaving the field), for a form that asks the engine only then */
    onCommit?: (value: SetpointRate) => void;
    /** The field's element id: the Setpoint panel's by default, another for a second field on the page */
    id?: string;
    /** Holds the draft for a field that leaves the page while it is typed in */
    draft_state?: [RateDraft, (draft: RateDraft) => void];
}) {
    const own_draft = useState<RateDraft>(null);
    const [draft, setDraft] = draft_state ?? own_draft;
    const input_ref = useRef<HTMLInputElement>(null);
    const current = draft?.key === rateText(value) ? draft : null;
    const text = current?.text ?? (typeof value === 'number' ? formatNumberInput(value) : rateText(value));
    const parsed = readRate(text);
    let problem = (!current || current.committed) && 'error' in parsed ? parsed.error : null;
    problem = (copies === undefined ? null : ratePrecisionProblem(value, copies)) ?? problem;
    const offered = problem === null && capacity_problem !== null && onUseHighest ? highest : null;
    problem ??= capacity_problem;
    const status_note = problem === null ? rate_limit_note : null;
    const update = (next: string, commit: boolean) => {
        const result = readRate(next);
        const rate = 'value' in result ? result.value : 0;
        setDraft({ key: rateText(rate), text: commit && typeof rate !== 'number' ? rateText(rate) : next, committed: commit });
        onChange(rate);
        if (commit) onCommit?.(rate);
    };
    const takeHighest = (rate: number) => {
        // the draft of the rate before must not come back with it on Undo
        setDraft(null);
        onUseHighest?.(rate);
        // the button goes with the problem
        input_ref.current?.focus();
    };
    const label = fluid ? 'Fluid per Second' : 'Items per Second';
    const problem_id = `${id}-problem`;
    const example = 'e.g. 2, 2.5 or 16/7';
    return <>
        <TextField id={id} inputRef={input_ref} label={label} size="small" value={text} required
            error={Boolean(problem)} helperText={problem ? undefined : example} placeholder={example} sx={{ minWidth: 0 }}
            slotProps={{
                formHelperText: { sx: VISUALLY_HIDDEN },
                htmlInput: { inputMode: 'text', autoComplete: 'off', spellCheck: false, 'aria-label': label,
                    ...(problem && { 'aria-describedby': problem_id }) },
            }}
            onChange={event => update(event.target.value, false)} onBlur={() => { if (current) update(text, true); }}
            onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); update(text, true); }
            }} />
        {problem && <Box sx={{ gridColumn: '1 / -1', order: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', rowGap: 0.25, mt: 0.25 }}>
            {offered !== null && <Button size="small" sx={{ textTransform: 'none', px: 0.5, minWidth: 0 }} onClick={() => takeHighest(offered)}>
                {offeredRateLabel(offered, { product_kind: fluid ? 'fluid' : undefined })}
            </Button>}
            <Typography id={problem_id} component="p" variant="caption" color="error" sx={{ lineHeight: 1.35 }}>{problem}</Typography>
        </Box>}
        {status_note !== null && <Box sx={{ gridColumn: '1 / -1', order: 1, mt: 0.5 }}>
            <Typography role="status" component="p" variant="caption" color="textSecondary" sx={{ lineHeight: 1.35 }}>{status_note}</Typography>
        </Box>}
    </>;
}
