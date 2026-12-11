import { Box, Typography } from '@mui/material';
import { useGameNames } from '../hooks/useGameNames';
import type { InserterFormData } from '../utils/configForm/formData';
import { INSERTER_KINDS, INSERTER_TIMING_ASSUMPTION, reachChangeBlocked, REACH_FIXED_NOTE } from '../utils/inserterMetadata';
import { MACHINE_QUALITIES, qualityLabel } from '../utils/machinePrototype';
import { FactorioIcon } from './FactorioIcon';
import { QualityPip } from './QualityBadge';
import { OptionWithNote, SelectField } from './SelectField';

/** The choice that leaves the field out of the config, for the engine's Stack inserter and Legendary */
const AUTOMATIC = 'automatic';
type Quality = typeof MACHINE_QUALITIES[number];
const QUALITY_CHOICES = [AUTOMATIC, ...MACHINE_QUALITIES] as const;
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
    const fieldSx = compact ? { width: 220, maxWidth: '100%' } : { flex: '1 1 200px', minWidth: 0 };
    return <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0, ...(!compact && { width: '100%' }) }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, minWidth: 0 }}>
            <SelectField label="Type" shrink inputAriaLabel={`Type, ${label}`} options={kinds} value={current} sx={fieldSx}
                render={kindName} disabled={blocked}
                renderOption={choice => blocked(choice) ? <OptionWithNote label={kindName(choice)} note={REACH_FIXED_NOTE} /> : kindName(choice)}
                onChange={choice => { if (choice !== current) onChange({ prototype: kindOf(choice) }); }} />
            <SelectField<typeof QUALITY_CHOICES[number]> label="Quality" shrink inputAriaLabel={`Quality, ${label}`} options={QUALITY_CHOICES}
                value={value.quality ?? AUTOMATIC} sx={fieldSx}
                render={choice => choice === AUTOMATIC ? 'Automatic' : withPicture(<QualityPip quality={choice} size={16} />, qualityLabel(choice as Quality))}
                onChange={choice => {
                    if (choice !== (value.quality ?? AUTOMATIC)) onChange({ quality: choice === AUTOMATIC ? undefined : choice as Quality });
                }} />
        </Box>
        {(value.prototype === undefined || value.quality === undefined) &&
            <Typography variant="caption" color="text.secondary">{INSERTER_TIMING_ASSUMPTION}</Typography>}
    </Box>;
}
