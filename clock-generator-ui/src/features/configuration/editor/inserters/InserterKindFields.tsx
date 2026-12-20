import { Box, Typography } from '@mui/material';
import { useGameNames } from '@/hooks/useGameNames';
import type { InserterFormData } from '@/utils/configForm/formData';
import { INSERTER_KINDS, INSERTER_TIMING_ASSUMPTION, reachChangeBlocked, REACH_FIXED_NOTE } from '@/utils/inserterMetadata';
import { FactorioIcon } from '@/components/FactorioIcon';
import { QualityField } from '@/components/QualityBadge';
import { OptionWithNote, SelectField } from '@/components/SelectField';

/** The choice that leaves the type out of the config, for the engine's Stack inserter */
const AUTOMATIC = 'automatic';
const KNOWN_KINDS = new Set<string>(INSERTER_KINDS);
const PROTOTYPE_PREFIX = 'prototype:';
const prototypeChoice = (prototype: string) => `${PROTOTYPE_PREFIX}${prototype}`;
const kindOf = (choice: string) => choice === AUTOMATIC ? undefined : choice.slice(PROTOTYPE_PREFIX.length);
const withPicture = (picture: React.ReactNode, name: string) =>
    <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>{picture}{name}</Box>;

/** An inserter's Type and Quality: Automatic leaves the field out, and a pick sends that field alone, never the hand */
export function InserterKindFields({ value, label, compact, onChange }: {
    value: Pick<InserterFormData, 'prototype' | 'quality' | 'position' | 'source' | 'sink'>;
    label: string;
    compact: boolean;
    onChange: (updates: Partial<InserterFormData>) => void;
}) {
    const { itemLabel } = useGameNames();
    // a loaded kind outside the five stays the current value until another is chosen
    const kinds = [AUTOMATIC,
        ...(value.prototype !== undefined && !KNOWN_KINDS.has(value.prototype) ? [prototypeChoice(value.prototype)] : []),
        ...INSERTER_KINDS.map(prototypeChoice)];
    const current = value.prototype === undefined ? AUTOMATIC : prototypeChoice(value.prototype);
    const blocked = (choice: string) => choice !== current && reachChangeBlocked(value, kindOf(choice));
    const kindName = (choice: string) => {
        const prototype = kindOf(choice);
        return prototype === undefined ? 'Automatic' : withPicture(<FactorioIcon name={prototype} size={16} alt="" />, itemLabel(prototype));
    };
    const field_sx = compact ? { width: 220, maxWidth: '100%' } : { flex: '1 1 200px', minWidth: 0 };
    return <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0, ...(!compact && { width: '100%' }) }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, minWidth: 0 }}>
            <SelectField label="Type" shrink input_aria_label={`Type, ${label}`} options={kinds} value={current} sx={field_sx}
                render={kindName} disabled={blocked}
                renderOption={choice => blocked(choice) ? <OptionWithNote label={kindName(choice)} note={REACH_FIXED_NOTE} /> : kindName(choice)}
                onChange={choice => { if (choice !== current) onChange({ prototype: kindOf(choice) }); }} />
            <QualityField automatic input_aria_label={`Quality, ${label}`} value={value.quality} sx={field_sx}
                onChange={quality => { if (quality !== value.quality) onChange({ quality }); }} />
        </Box>
        {(value.prototype === undefined || value.quality === undefined) &&
            <Typography variant="caption" color="text.secondary">{INSERTER_TIMING_ASSUMPTION}</Typography>}
    </Box>;
}
