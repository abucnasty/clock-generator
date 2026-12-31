import { Box, Typography } from '@mui/material';
import { useGameNames } from '@/hooks/useGameNames';
import type { InserterFormData } from '@/utils/configForm/formData';
import { INSERTER_KINDS, INSERTER_TIMING_ASSUMPTION, reachChangeBlocked, REACH_FIXED_NOTE } from '@/utils/inserterMetadata';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { QualityField } from '@/controls/QualityBadge';
import { OptionWithNote, SelectField } from '@/controls/SelectField';

/** The choice that leaves the type out of the config, for the engine's Stack inserter */
const AUTOMATIC = 'automatic';
const KNOWN_KINDS = new Set<string>(INSERTER_KINDS);
const PROTOTYPE_PREFIX = 'prototype:';
const prototypeChoice = (prototype: string) => `${PROTOTYPE_PREFIX}${prototype}`;
const kindOf = (choice: string) => choice === AUTOMATIC ? undefined : choice.slice(PROTOTYPE_PREFIX.length);
const withPicture = (picture: React.ReactNode, name: string) =>
    <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        {picture}
        <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</Box>
    </Box>;

type InserterKindFieldsBaseProps = {
    label: string;
    compact: boolean;
    onChange: (updates: Partial<InserterFormData>) => void;
    extra_prototypes?: readonly string[];
    mixed_prototype?: boolean;
    mixed_quality?: boolean;
    mixed_placeholder?: string;
    type_aria_label?: string;
    quality_aria_label?: string;
};

type InserterKindFieldsProps = InserterKindFieldsBaseProps & (
    | {
        layout_mode?: false;
        value: Pick<InserterFormData, 'prototype' | 'quality' | 'position' | 'source' | 'sink'>;
    }
    | {
        layout_mode: true;
        value: Pick<InserterFormData, 'prototype' | 'quality'>;
    }
);

/** An inserter's Type and Quality: Automatic leaves the field out in the form; layout_mode edits concrete entity values */
export function InserterKindFields(props: InserterKindFieldsProps) {
    const {
        value,
        label,
        compact,
        onChange,
        extra_prototypes = [],
        mixed_prototype = false,
        mixed_quality = false,
        mixed_placeholder = 'Different values',
        type_aria_label,
        quality_aria_label,
    } = props;
    const layout_mode = props.layout_mode === true;
    const { itemLabel } = useGameNames();
    const extra: string[] = [];
    for (const prototype of [value.prototype, ...extra_prototypes]) {
        if (prototype !== undefined && !KNOWN_KINDS.has(prototype) && !extra.includes(prototype)) extra.push(prototype);
    }
    const kinds = layout_mode
        ? [...extra.map(prototypeChoice), ...INSERTER_KINDS.map(prototypeChoice)]
        : [AUTOMATIC, ...extra.map(prototypeChoice), ...INSERTER_KINDS.map(prototypeChoice)];
    const current = layout_mode
        ? (mixed_prototype || value.prototype === undefined ? undefined : prototypeChoice(value.prototype))
        : (value.prototype === undefined ? AUTOMATIC : prototypeChoice(value.prototype));
    const blocked = (choice: string) =>
        !props.layout_mode && choice !== current && reachChangeBlocked(props.value, kindOf(choice));
    const kindName = (choice: string) => {
        const prototype = kindOf(choice);
        return prototype === undefined ? 'Automatic' : withPicture(<FactorioIcon name={prototype} size={16} alt="" />, itemLabel(prototype));
    };
    const field_sx = layout_mode ? undefined : (compact ? { width: 220, maxWidth: '100%' } : { flex: '1 1 200px', minWidth: 0 });
    return <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0, ...(!compact && !layout_mode && { width: '100%' }) }}>
        <Box sx={layout_mode
            ? { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, alignItems: 'start' }
            : { display: 'flex', flexWrap: 'wrap', gap: 1.5, minWidth: 0 }}>
            <SelectField label="Type" shrink fullWidth={layout_mode} input_aria_label={type_aria_label ?? `Type, ${label}`}
                options={kinds} value={current} placeholder={layout_mode && mixed_prototype ? mixed_placeholder : undefined} sx={field_sx}
                render={kindName} disabled={blocked}
                renderOption={choice => blocked(choice) ? <OptionWithNote label={kindName(choice)} note={REACH_FIXED_NOTE} /> : kindName(choice)}
                onChange={choice => { if (choice !== current) onChange({ prototype: kindOf(choice) }); }} />
            {layout_mode
                ? <QualityField input_aria_label={quality_aria_label ?? `Quality, ${label}`}
                    value={mixed_quality ? undefined : value.quality}
                    placeholder={mixed_quality ? mixed_placeholder : undefined}
                    sx={{ width: '100%' }}
                    onChange={quality => { if (mixed_quality || quality !== value.quality) onChange({ quality }); }} />
                : <QualityField automatic input_aria_label={quality_aria_label ?? `Quality, ${label}`} value={value.quality} sx={field_sx}
                    onChange={quality => { if (quality !== value.quality) onChange({ quality }); }} />}
        </Box>
        {!layout_mode && (value.prototype === undefined || value.quality === undefined) &&
            <Typography variant="caption" color="textSecondary">{INSERTER_TIMING_ASSUMPTION}</Typography>}
    </Box>;
}
