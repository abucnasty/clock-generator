import { TextField, Typography } from '@mui/material';
import { useState } from 'react';
import { rateText, type SetpointRate } from 'clock-generator/light';
import { ratePrecisionProblem } from '../utils/ratePrecision';
import { ELEMENT_IDS } from '../utils/firstProblem';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import { formatNumberInput, readRate } from '../utils/numberText';

/** The draft stays in the field. The form holds its parsed value or its existing incomplete value, zero. */
export function SetpointRateField({ value, copies, onChange, onCommit, capacity_problem, fluid = false, id = ELEMENT_IDS.targetRate }: {
    value: SetpointRate;
    /** The Copies the rate is checked at for the exact precision; none where the form checks the rate where it is used */
    copies?: number;
    onChange: (value: SetpointRate) => void; capacity_problem: string | null;
    fluid?: boolean;
    /** The rate once it is committed (Enter, or leaving the field), for a form that asks the engine only then */
    onCommit?: (value: SetpointRate) => void;
    /** The field's element id: the Setpoint panel's by default, another for a second field on the page */
    id?: string;
}) {
    const [draft, setDraft] = useState<{ text: string; key: string; committed: boolean } | null>(null);
    const current = draft?.key === rateText(value) ? draft : null;
    const text = current?.text ?? (typeof value === 'number' ? formatNumberInput(value) : rateText(value));
    const parsed = readRate(text);
    let problem = (!current || current.committed) && 'error' in parsed ? parsed.error : null;
    problem = (copies === undefined ? null : ratePrecisionProblem(value, copies)) ?? problem ?? capacity_problem;
    const update = (next: string, commit: boolean) => {
        const result = readRate(next);
        const rate = 'value' in result ? result.value : 0;
        setDraft({ key: rateText(rate), text: commit && typeof rate !== 'number' ? rateText(rate) : next, committed: commit });
        onChange(rate);
        if (commit) onCommit?.(rate);
    };
    const label = fluid ? 'Fluid per Second' : 'Items per Second';
    const problem_id = `${id}-problem`;
    const example = 'e.g. 2, 2.5 or 16/7';
    return <>
        <TextField id={id} label={label} size="small" value={text} required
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
        {problem && <Typography id={problem_id} variant="caption" color="error.main" sx={{ gridColumn: '1 / -1', order: 1 }}>
            {problem}
        </Typography>}
    </>;
}
