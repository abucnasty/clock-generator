import { Box, InputAdornment } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import type { ReactNode, Ref } from 'react';
import type { ChestType } from 'clock-generator/light';
import {
    isBufferChest,
    isContainerChest,
    isInfinityChest,
    CHEST_TYPES,
    CHEST_TYPE_LABELS,
    chestTypeIcon,
    type ChestFormData,
} from '@/utils/configForm/formData';
import { SELECT_NAMES } from '@/utils/a11yLabels';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { ChestFilterSlotSelector } from './ChestFilterSlotSelector';
import { ContainerChestFields } from './ContainerChestFields';
import { HelpButton } from '@/controls/HelpButton';
import { InfinityChestSettings } from './InfinityChestSettings';
import { NumberField } from '@/controls/NumberField';
import { SelectField } from '@/controls/SelectField';

/** Controlled type fields shared by the list and diagram editors. Draft ownership stays with the caller. */
export function EntityTypeField<T extends string>({ label, value, options, nameOf, iconOf = value => value, icons = true,
    onChange, input_aria_label = label, read_only = false, described_by, first = false, input_ref, sx,
}: {
    label: string; value: T; options: readonly { value: T }[]; nameOf: (value: T) => string;
    iconOf?: (value: T) => string; icons?: boolean; onChange: (value: T) => void;
    input_ref?: Ref<HTMLInputElement>; input_aria_label?: string; read_only?: boolean; described_by?: string; first?: boolean; sx?: SxProps<Theme>;
}) {
    const display = (value: T) => icons ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        <FactorioIcon name={iconOf(value)} size={20} alt="" />
        <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{nameOf(value)}</Box>
    </Box> : nameOf(value);
    return <SelectField label={label} value={value} options={options.map(option => option.value)} render={display} onChange={onChange}
        input_aria_label={input_aria_label} described_by={described_by} read_only={read_only} first={first} input_ref={input_ref} sx={sx} />;
}

export function ChestFields({ chest, item_names, onChange, onSwitchType, dialog = false, storage_help, container_details = true }: {
    chest: ChestFormData; item_names: string[]; onChange: (update: Partial<ChestFormData>) => void;
    onSwitchType: (type: ChestType) => void; dialog?: boolean; storage_help?: ReactNode; container_details?: boolean;
}) {
    return <>
        <EntityTypeField label={dialog ? 'Chest Type' : 'Type'} value={chest.type}
            options={CHEST_TYPE_OPTIONS} first={!dialog}
            nameOf={type => CHEST_TYPE_LABELS[type]} iconOf={chestTypeIcon} icons={dialog}
            input_aria_label={SELECT_NAMES.chestType} onChange={onSwitchType} sx={dialog ? { width: '100%' } : { minWidth: 0, flex: '1 1 160px' }} />
        {isBufferChest(chest) && <Box sx={dialog ? { display: 'flex', flexWrap: 'wrap', gap: 2 } : { display: 'contents' }}>
            <ChestFilterSlotSelector filters={[{ item_name: chest.item_filter, quantity: 1 }]} item_names={item_names}
                onFilterChange={(_, filter) => onChange({ item_filter: filter.item_name })} onRemoveFilter={() => onChange({ item_filter: null })}
                max_slots={1} can_add_more={false} show_quantity={false} />
            <NumberField label="Storage Size" value={chest.storage_size} size="small" min={1} whole
                onValueChange={value => onChange({ storage_size: value ?? 1 })}
                sx={dialog ? { width: 130, maxWidth: '100%', flexShrink: 0 } : { minWidth: 0, flex: '1 1 140px' }}
                adornment={storage_help ? <InputAdornment position="end" sx={{ mr: 0 }}>
                    <HelpButton label="About storage size">{storage_help}</HelpButton>
                </InputAdornment> : undefined} />
        </Box>}
        {isInfinityChest(chest) && <Box sx={dialog ? { display: 'contents' } : { minWidth: 0, flex: '2 1 160px' }}><InfinityChestSettings chest={chest} onChange={enabled => onChange({ remove_unfiltered_items: enabled })}>
            <ChestFilterSlotSelector filters={chest.item_filter.map(filter => ({ item_name: filter.item_name, quantity: filter.request_count }))}
                item_names={item_names} max_slots={10} quantity_label="Stock to maintain" can_add_more
                onFilterChange={(index, filter) => {
                    const filters = [...chest.item_filter];
                    filters[index] = { item_name: filter.item_name, request_count: filter.quantity };
                    onChange({ item_filter: filters });
                }}
                onRemoveFilter={index => onChange({ item_filter: chest.item_filter.filter((_, i) => i !== index) })} />
        </InfinityChestSettings></Box>}
        {container_details && isContainerChest(chest) && <ContainerChestFields chest={chest} item_names={item_names} onChange={onChange} dialog={dialog} />}
    </>;
}

const CHEST_TYPE_OPTIONS = CHEST_TYPES.map(value => ({ value }));
