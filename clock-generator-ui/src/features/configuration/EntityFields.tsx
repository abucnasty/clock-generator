import { StackSizeField } from '@/components/StackSizeField';
import { Box, InputAdornment, Tooltip, Typography } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import type { ReactNode, Ref } from 'react';
import type { ChestType } from 'clock-generator/light';
import { GameName } from '@/components/GameName';
import {
    BELT_FORM_DEFAULT_STACK_SIZE,
    BELT_STRATEGIES,
    LANE_CONSUMPTION_TOOLTIP,
    beltStrategyUpdate,
    isBufferChest,
    isContainerChest,
    isInfinityChest,
    laneFieldUpdate,
    CHEST_TYPES,
    CHEST_TYPE_LABELS,
    chestTypeIcon,
    type BeltFormData,
    type BeltLaneFormData,
    type BeltStrategyFormValue,
    type ChestFormData,
    type MachineFormData,
} from '@/utils/configForm/formData';
import { SELECT_NAMES } from '@/utils/a11yLabels';
import { entityLabel } from '@/utils/entityLabel';
import { FactorioIcon } from '@/components/FactorioIcon';
import { ChestFilterSlotSelector } from '@/components/ChestFilterSlotSelector';
import { ContainerChestFields } from '@/components/ContainerChestFields';
import { HelpButton } from '@/components/HelpButton';
import { InfinityChestSettings } from '@/components/InfinityChestSettings';
import { ItemPickerField } from '@/components/ItemPickerField';
import { NumberField } from '@/controls/NumberField';
import { OptionWithNote, SelectField } from '@/controls/SelectField';
import { CraftingSpeedField, CraftingSpeedHint, MachinePrototypeField, MachineQualityField, ProductivityField } from '@/components/MachineFields';
import { isTakenLane, LANE_FACT_COPY, type FormLaneFacts } from '@/utils/laneFacts';
import { FlowDirectionField, LaneEndField, LaneRateField, LaneSharingField } from '@/components/LaneFactFields';

/** Controlled type fields shared by the list and diagram editors. Draft ownership stays with the caller. */
export function EntityTypeField<T extends string>({ label, value, options, nameOf, iconOf = value => value, icons = true,
    onChange, input_aria_label = label, read_only = false, described_by, first = false, input_ref, sx,
}: {
    label: string; value: T; options: readonly { value: T }[]; nameOf: (value: T) => string;
    iconOf?: (value: T) => string; icons?: boolean; onChange: (value: T) => void;
    input_ref?: Ref<HTMLInputElement>; input_aria_label?: string; read_only?: boolean; described_by?: string; first?: boolean; sx?: SxProps<Theme>;
}) {
    const display = (value: T) => icons ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <FactorioIcon name={iconOf(value)} size={20} alt="" />{nameOf(value)}
    </Box> : nameOf(value);
    return <SelectField label={label} value={value} options={options.map(option => option.value)} render={display} onChange={onChange}
        input_aria_label={input_aria_label} described_by={described_by} read_only={read_only} first={first} input_ref={input_ref} sx={sx} />;
}

export function MachineSettingsFields({ machine, onChange, onPatch, dialog = false, nutrients = false }: {
    machine: MachineFormData; onChange: (field: 'crafting_speed' | 'productivity' | 'energy_consumption_bonus', value: number) => void;
    /** Sets several fields at once (the machine and its source); undefined removes a field */
    onPatch: (patch: Partial<MachineFormData>) => void; dialog?: boolean;
    /** The machine burns nutrients (a biochamber), so its energy consumption counts */
    nutrients?: boolean;
}) {
    const field_sx = dialog ? { flex: 1 } : { minWidth: 0, width: '100%' };
    const ownerName = (name: string) => dialog ? name : `${name}, ${entityLabel('machine', machine.id)}`;
    return <Box sx={dialog ? { display: 'flex', flexWrap: 'wrap', gap: 2 } : {
        display: 'grid', gap: 1, gridTemplateColumns: `repeat(${nutrients ? 3 : 2}, minmax(0, 1fr))`,
        '@container machine-row (max-width: 520px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
        '@container machine-row (max-width: 360px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
    }}>
        <Box sx={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', gap: dialog ? 2 : 1, minWidth: 0, width: dialog ? '100%' : undefined }}>
            <MachinePrototypeField machine={machine} onPatch={onPatch} input_aria_label={ownerName(SELECT_NAMES.machinePrototype)}
                sx={{ flex: '2 1 220px', minWidth: 0 }} />
            <MachineQualityField machine={machine} onPatch={onPatch} input_aria_label={ownerName(SELECT_NAMES.machineQuality)}
                sx={{ flex: '1 1 150px', minWidth: 0 }} />
        </Box>
        <ProductivityField value={machine.productivity} onValueChange={value => onChange('productivity', value ?? 0)}
            defaultValue={0} sx={field_sx} />
        <CraftingSpeedField value={machine.crafting_speed} onValueChange={value => onChange('crafting_speed', value ?? 1)}
            defaultValue={1} sx={field_sx} />
        {!dialog && nutrients && <NumberField label="Energy Consumption (%)" value={machine.energy_consumption_bonus ?? 0}
            onValueChange={value => onChange('energy_consumption_bonus', value ?? 0)} min={-80} step={1} defaultValue={0} sx={field_sx} size="small" />}
        <CraftingSpeedHint machine={machine} sx={{ gridColumn: '1 / -1', width: dialog ? '100%' : undefined, minWidth: 0 }} />
    </Box>;
}

export function BeltStrategyField({ belt, onChange, dialog = false }: {
    belt: BeltFormData; onChange: (update: Partial<BeltFormData>) => void; dialog?: boolean;
}) {
    // the field shows the chosen strategy as the list does: with what it does under it in the dialog, on hover in a row
    const shown = (value: BeltStrategyFormValue) => {
        const strategy = BELT_STRATEGIES.find(strategy => strategy.value === value) ?? { label: value, description: '' };
        return dialog ? <OptionWithNote label={strategy.label} note={strategy.description} />
            : <Tooltip title={strategy.description} placement="right" describeChild><span>{strategy.label}</span></Tooltip>;
    };
    return <SelectField label="Strategy" fullWidth value={belt.strategy ?? 'normal'} options={BELT_STRATEGIES.map(strategy => strategy.value)}
        render={shown} onChange={value => onChange(beltStrategyUpdate(belt, value))}
        input_aria_label={dialog ? SELECT_NAMES.beltStrategy : `${SELECT_NAMES.beltStrategy}, ${entityLabel('belt', belt.id)}`}
        sx={dialog ? { '& .MuiSelect-select': { whiteSpace: 'normal', overflowWrap: 'anywhere' } } : undefined} />;
}

export function BeltLaneFields({ belt, item_names, read_only, onChange, dialog = false, facts = null, copies = 1 }: {
    belt: BeltFormData; item_names: string[]; read_only: boolean; onChange: (update: Partial<BeltFormData>) => void; dialog?: boolean;
    /** The lanes as the engine reads them: a lane's role says which facts it has, and a fact it does not state shows the engine's in grey */
    facts?: FormLaneFacts | null;
    /** The copies of the build: the sharing of a lane is asked where there is more than one */
    copies?: number;
}) {
    const updateLane = <K extends keyof BeltLaneFormData>(index: number, field: K, value: BeltLaneFormData[K] | undefined) => {
        const lanes = [...belt.lanes] as BeltFormData['lanes'];
        lanes[index] = laneFieldUpdate(lanes[index], field, value);
        onChange({ lanes });
    };
    const fact_sx = { flex: '1 1 140px', minWidth: 'min(140px, 100%)' };
    return <Box sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', mb: dialog ? 2 : 1.5 }}>
            <FlowDirectionField value={belt.flow_direction} owner_name={entityLabel('belt', belt.id)} sx={{ flex: '1 1 240px', minWidth: 'min(240px, 100%)' }}
                onChange={flow_direction => onChange({ flow_direction })} />
        </Box>
        {belt.lanes.map((lane, index) => {
            const fact = facts?.of(belt.id, index + 1 as 1 | 2);
            // the engine's values in grey only where it gave the roles; a stated value is shown whatever the engine can tell
            const engine = fact?.role !== undefined ? fact : undefined;
            const owner = `${entityLabel('belt', belt.id)}, lane ${index + 1}`;
            // an inserter takes from it, or it states an end; never beside a consumption rate, which makes the end infinite
            const end_shown = lane.consumption_per_second === undefined && (isTakenLane(fact) || lane.lane_end !== undefined);
            const supply_shown = isTakenLane(fact) || lane.supply_rate !== undefined;
            // never an empty field: where the engine cannot give the lane's facts, only a stated sharing shows
            const sharing_shown = (copies > 1 && engine !== undefined) || lane.sharing !== undefined;
            return <Box key={index} sx={dialog
                ? { display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'center', mb: 2 }
                : { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 1, alignItems: 'start', mb: 1, minWidth: 0 }}>
                <Box sx={dialog ? { display: 'contents' } : { display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'flex-start', minWidth: 0 }}>
                <Typography variant="body2" sx={{ width: dialog ? 56 : 60, flexShrink: 0, pt: dialog ? 0 : 1 }}>Lane {index + 1}:</Typography>
                {read_only ? <Typography variant="body2" sx={{ overflowWrap: 'anywhere', pt: dialog ? 0 : 1, flex: '1 1 100%' }}>{lane.ingredient ? <>Ingredient: <GameName id={lane.ingredient} icon_size={16} /></> : 'No item'}. Stack size: {lane.stack_size} (read-only).</Typography> : <>
                    {dialog && <ItemPickerField value={lane.ingredient} options={item_names} label="Ingredient" input_aria_label={`Ingredient, ${owner}`}
                        onChange={value => updateLane(index, 'ingredient', value)} sx={{ flex: '1 1 200px', minWidth: 'min(200px, 100%)' }} />}
                    <StackSizeField value={lane.stack_size} min={1}
                        onValueChange={value => updateLane(index, 'stack_size', value ?? BELT_FORM_DEFAULT_STACK_SIZE)}
                        sx={{ width: dialog ? 110 : 100, maxWidth: '100%', flexShrink: 0 }} />
                </>}
                {end_shown && <LaneEndField value={lane.lane_end?.kind} engine_end={lane.lane_end === undefined ? engine?.end : undefined} owner_name={owner}
                    onChange={kind => updateLane(index, 'lane_end', kind === undefined ? undefined : { kind })} sx={fact_sx} />}
                {supply_shown && <LaneRateField value={lane.supply_rate} capacity={engine?.capacity} input_aria_label={`${LANE_FACT_COPY.supplyRate}, ${owner}`}
                    onChange={rate => updateLane(index, 'supply_rate', rate)} sx={fact_sx} />}
                {sharing_shown && <LaneSharingField value={lane.sharing} engine_sharing={lane.sharing === undefined ? engine?.sharing : undefined} owner_name={owner}
                    onChange={sharing => updateLane(index, 'sharing', sharing)} sx={fact_sx} />}
                {belt.strategy === 'export' && <Tooltip title={LANE_CONSUMPTION_TOOLTIP} describeChild><Box sx={{ flexShrink: 0 }}>
                    <LaneRateField label="Consumed /s" value={lane.consumption_per_second}
                        onChange={value => updateLane(index, 'consumption_per_second', value)} sx={{ width: 120 }} />
                </Box></Tooltip>}
                </Box>
            </Box>;
        })}
    </Box>;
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
