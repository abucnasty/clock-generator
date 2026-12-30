import { Box, Link, Typography } from '@mui/material';
import { useState, type ReactNode } from 'react';
import { useLookOnly } from '@/controls/lookOnly';
import { useEditor } from './editorPart';
import type { EditorEntity } from './model/entities';
import { overrideEdit, overrideFieldId, overrideValueOf, type OverrideName } from './model/overrides';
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
    children: (input: { value: Value | null; onValueChange: (value: Value | null) => void }) => ReactNode;
}

/**
 * A value under "Used for the clock". The field shows the calculated value until the user sets another one, which is then an
 * override: marked, counted in the head of the settings, and taken back with Reset.
 */
export function OverrideField<Value extends number | string>({ entity, name, calculated, textOf, accepts = () => true, children }: OverrideFieldProps<Value>) {
    const { build, edit } = useEditor();
    const look_only = useLookOnly();
    const { joins, endStep } = useTypedStep(name);
    const set = overrideValueOf(build, entity, name) as Value | undefined;
    // what is in the field and is no value yet, as after it was cleared to type another
    const [draft, setDraft] = useState<{ value: Value | null } | null>(null);
    const write = (value: Value | undefined) => edit(overrideEdit(entity.entity_number, name, value), joins);
    // a step of its own, also right after typing: Undo gives the typed value back
    const reset = () => {
        setDraft(null);
        edit(overrideEdit(entity.entity_number, name, undefined));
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
                onValueChange: value => {
                    if (value === null || !accepts(value)) { setDraft({ value }); return; }
                    setDraft(null);
                    if (value !== shown) write(value);
                },
            })}
            {is_set && <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, alignItems: 'baseline', mt: 0.25 }}>
                <Typography variant="caption" sx={{ color: 'info.main', fontWeight: 700 }}>Override</Typography>
                {!look_only && <Link component="button" type="button" variant="caption" sx={{ fontWeight: 700, color: 'info.main', textDecorationColor: 'currentcolor' }} onClick={reset}>
                    {calculated === null ? 'Reset' : `Reset to ${textOf(calculated)}`}
                </Link>}
            </Box>}
        </Box>
    );
}

/** The part of a tab with the values that the clock generator calculates. Each field in it is an `OverrideField`. */
export function UsedForTheClock({ children }: { children: ReactNode }) {
    const look_only = useLookOnly();
    return <Box component="section" aria-label="Used for the clock" sx={{ borderTop: '1px solid var(--studio-frame)', pt: 1.5, mt: 1.5 }}>
        <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700, mb: 1.5 }}>Used for the clock</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, alignItems: 'start' }}>{children}</Box>
        {!look_only && <Typography variant="body2" sx={{ mt: 1.5 }}>Changing a field under <b>Used for the clock</b> overrides its default. The layout stays the same.</Typography>}
    </Box>;
}
