import { Box, Typography } from '@mui/material';
import { ActionLink } from '@/controls/ActionLink';
import { useId, useState, type ReactNode } from 'react';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { useBuildEditor } from './editorPart';
import type { EditorEntity } from './model/entities';
import { overrideFieldId, overrideValueOf, type OverrideName } from './model/overrides';
import { stateEdit } from './model/statements';
import { useTypedStep } from './useTypedStep';

interface OverrideFieldProps<Value extends number | string> {
    entity: EditorEntity;
    name: OverrideName;
    /** The value without the override; null while it is not known */
    calculated: Value | null;
    /** How Reset names the calculated value */
    textOf: (value: Value) => string;
    /** Whether the build can hold the value; what is typed on the way to one that it can stays in the field */
    accepts?: (value: Value) => boolean;
    /** The field itself, which is one of the shared controls */
    children: (input: { value: Value | null; onValueChange: (value: Value | null) => void; described_by?: string }) => ReactNode;
}

/**
 * A value under "Used for the clock". The field shows the calculated value until the user sets another one, which is then an
 * override: marked, counted in the head of the settings, and taken back with Reset.
 */
export function OverrideField<Value extends number | string>({ entity, name, calculated, textOf, accepts = () => true, children }: OverrideFieldProps<Value>) {
    const { edit } = useBuildEditor();
    const { joins, endStep } = useTypedStep(name);
    const status_id = useId();
    const set = overrideValueOf(entity, name) as Value | undefined;
    // what is in the field and is no value yet, as after it was cleared to type another
    const [draft, setDraft] = useState<{ value: Value | null } | null>(null);
    const write = (value: Value | undefined) => edit(stateEdit([entity.entity_number], { [name]: value }), joins);
    // a step of its own, also right after typing: Undo gives the typed value back
    const reset = () => {
        setDraft(null);
        edit(stateEdit([entity.entity_number], { [name]: undefined }));
        endStep();
    };
    const is_set = set !== undefined;
    const shown = set ?? calculated;
    return (
        <Box id={overrideFieldId(name)} data-override={is_set ? '' : undefined}
            onBlur={event => {
                if (event.currentTarget.contains(event.relatedTarget)) return;
                // a field that was left empty has the calculated value again
                if (draft?.value === null && is_set) write(undefined);
                setDraft(null);
                endStep();
            }}
            sx={{ minWidth: 0, ...(is_set && {
                '& .MuiOutlinedInput-notchedOutline': { borderColor: 'info.main', borderWidth: 2 },
                '& .MuiInputLabel-root': { color: 'info.main' },
            }) }}>
            {children({
                value: draft === null ? shown : draft.value,
                described_by: is_set ? status_id : undefined,
                onValueChange: value => {
                    if (value === null || !accepts(value)) { setDraft({ value }); return; }
                    setDraft(null);
                    if (value !== shown) write(value);
                },
            })}
            {is_set && <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, alignItems: 'baseline', mt: 0.25 }}>
                <Typography id={status_id} variant="caption" sx={{ color: 'info.main', fontWeight: 700 }}>
                    Override{calculated !== null && <Box component="span" sx={VISUALLY_HIDDEN}>, calculated {textOf(calculated)}</Box>}
                </Typography>
                <ActionLink variant="caption" sx={{ fontWeight: 700, color: 'info.main', textDecorationColor: 'currentcolor' }} onClick={reset}>
                    {calculated === null ? 'Reset' : `Reset to ${textOf(calculated)}`}
                </ActionLink>
            </Box>}
        </Box>
    );
}

/** The part of a tab with the values that the clock generator calculates. Each field in it is an `OverrideField`. */
export function UsedForTheClock({ children }: { children: ReactNode }) {
    return <Box component="section" aria-label="Used for the clock" sx={{ borderTop: '1px solid var(--studio-frame)', pt: 1.5, mt: 1.5 }}>
        <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700, mb: 1.5 }}>Used for the clock</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, alignItems: 'start' }}>{children}</Box>
        <Typography variant="body2" sx={{ mt: 1.5 }}>Changing a field under <b>Used for the clock</b> overrides its default. The layout stays the same.</Typography>
    </Box>;
}
