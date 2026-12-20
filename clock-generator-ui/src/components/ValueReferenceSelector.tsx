import type { ItemRef } from 'clock-generator/light';
import { NumberField } from '@/controls/NumberField';
import {
    Box,
    ToggleButton,
    ToggleButtonGroup,
} from '@mui/material';
import { ValueReferenceType, EntityReference, TargetType } from 'clock-generator/light';
import type { ValueReference } from '@/utils/configForm/formData';
import { SelectField } from '@/controls/SelectField';
import { GROUP_NAMES, SELECT_NAMES } from '../utils/a11yLabels';
import { useFullscreen } from './FullscreenContext';
import { ItemPickerField } from '@/controls/ItemPickerField';

const VALUE_TYPES = [
    { value: ValueReferenceType.CONSTANT, label: 'Constant' },
    { value: ValueReferenceType.INVENTORY_ITEM, label: 'Inventory item' },
    { value: ValueReferenceType.AUTOMATED_INSERTION_LIMIT, label: 'Insertion limit' },
    { value: ValueReferenceType.OUTPUT_BLOCK, label: 'Output block' },
    { value: ValueReferenceType.CRAFTING_PROGRESS, label: 'Crafting progress %' },
    { value: ValueReferenceType.BONUS_PROGRESS, label: 'Bonus progress %' },
    { value: ValueReferenceType.HAND_QUANTITY, label: 'Items in hand' },
    { value: ValueReferenceType.INSERTER_STACK_SIZE, label: 'Stack size' },
] as const;

type SourceSinkType = typeof TargetType[keyof typeof TargetType];

interface ValueReferenceSelectorProps {
    value: ValueReference;
    onChange: (value: ValueReference) => void;
    available_items: ItemRef[];
    source_type: SourceSinkType;
    sink_type: SourceSinkType;
    compact?: boolean;
    /** The element id of the item picker, which a problem with it points at */
    item_field_id?: string;
    /** The item picker's accessible name, which says which condition it belongs to: "Item, condition 2" */
    item_aria_label?: string;
    /** The problem with the item picker, shown under it */
    item_error?: string;
}

function getDefaultValueReference(type: ValueReference['type']): ValueReference {
    switch (type) {
        case ValueReferenceType.CONSTANT:
            return { type: ValueReferenceType.CONSTANT, value: 0 };
        case ValueReferenceType.INVENTORY_ITEM:
            return { type: ValueReferenceType.INVENTORY_ITEM, entity: EntityReference.SINK, item_name: null };
        case ValueReferenceType.AUTOMATED_INSERTION_LIMIT:
            return { type: ValueReferenceType.AUTOMATED_INSERTION_LIMIT, entity: EntityReference.SINK, item_name: null };
        case ValueReferenceType.OUTPUT_BLOCK:
            return { type: ValueReferenceType.OUTPUT_BLOCK, entity: EntityReference.SOURCE };
        case ValueReferenceType.CRAFTING_PROGRESS:
            return { type: ValueReferenceType.CRAFTING_PROGRESS, entity: EntityReference.SINK };
        case ValueReferenceType.BONUS_PROGRESS:
            return { type: ValueReferenceType.BONUS_PROGRESS, entity: EntityReference.SINK };
        case ValueReferenceType.HAND_QUANTITY:
            return { type: ValueReferenceType.HAND_QUANTITY };
        case ValueReferenceType.INSERTER_STACK_SIZE:
            return { type: ValueReferenceType.INSERTER_STACK_SIZE };
        default:
            // MACHINE_STATUS is handled by StatusConditionRow
            return { type: ValueReferenceType.CONSTANT, value: 0 };
    }
}

function needsEntity(type: ValueReference['type']): boolean {
    const types_needing_entity: readonly ValueReference['type'][] = [
        ValueReferenceType.INVENTORY_ITEM,
        ValueReferenceType.AUTOMATED_INSERTION_LIMIT,
        ValueReferenceType.OUTPUT_BLOCK,
        ValueReferenceType.CRAFTING_PROGRESS,
        ValueReferenceType.BONUS_PROGRESS
    ];
    return types_needing_entity.includes(type);
}

function needsItemName(type: ValueReference['type']): boolean {
    const types_needing_item: readonly ValueReference['type'][] = [
        ValueReferenceType.INVENTORY_ITEM,
        ValueReferenceType.AUTOMATED_INSERTION_LIMIT
    ];
    return types_needing_item.includes(type);
}

function isValidForEntityType(type: ValueReference['type'], entity_type: SourceSinkType): boolean {
    if (entity_type === TargetType.MACHINE) return true;
    const machine_only_types: ValueReference['type'][] = [
        ValueReferenceType.CRAFTING_PROGRESS,
        ValueReferenceType.BONUS_PROGRESS,
        ValueReferenceType.AUTOMATED_INSERTION_LIMIT,
        ValueReferenceType.OUTPUT_BLOCK
    ];
    return !machine_only_types.includes(type);
}

export function ValueReferenceSelector({
    value,
    onChange,
    available_items,
    source_type,
    sink_type,
    compact = false,
    item_field_id,
    item_error,
    item_aria_label,
}: ValueReferenceSelectorProps) {
    const is_fullscreen = useFullscreen();
    
    // Responsive sizing based on fullscreen mode
    const type_select_width = is_fullscreen ? 200 : (compact ? 120 : 160);
    const item_selector_width = is_fullscreen ? 300 : 180;
    const constant_field_width = is_fullscreen ? 150 : 100;

    const handleTypeChange = (new_type: ValueReference['type']) => {
        onChange(getDefaultValueReference(new_type));
    };

    const handleEntityChange = (_: React.MouseEvent<HTMLElement>, new_entity: EntityReference | null) => {
        if (new_entity && 'entity' in value) {
            onChange({ ...value, entity: new_entity } as ValueReference);
        }
    };

    const filtered_types = VALUE_TYPES.filter(vt => {
        if (!needsEntity(vt.value)) return true;
        return isValidForEntityType(vt.value, source_type) || isValidForEntityType(vt.value, sink_type);
    });

    const entityDisabled = (entity: EntityReference) => {
        const entity_type = entity === EntityReference.SOURCE ? source_type : sink_type;
        return !isValidForEntityType(value.type, entity_type);
    };

    return (
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            <SelectField label="Type" input_aria_label={SELECT_NAMES.valueType} value={value.type} sx={{ minWidth: type_select_width }}
                options={filtered_types.map(vt => vt.value)} render={type => VALUE_TYPES.find(vt => vt.value === type)?.label ?? type} onChange={handleTypeChange} />

            {needsEntity(value.type) && 'entity' in value && (
                <ToggleButtonGroup
                    value={value.entity}
                    exclusive
                    onChange={handleEntityChange}
                    size="small"
                    aria-label={GROUP_NAMES.whichEnd}
                    sx={{ '& .MuiToggleButton-root': { minWidth: 44 } }}
                >
                    <ToggleButton value={EntityReference.SOURCE} disabled={entityDisabled(EntityReference.SOURCE)}>
                        Source
                    </ToggleButton>
                    <ToggleButton value={EntityReference.SINK} disabled={entityDisabled(EntityReference.SINK)}>
                        Destination
                    </ToggleButton>
                </ToggleButtonGroup>
            )}

            {value.type === ValueReferenceType.CONSTANT && (
                <NumberField
                    value={value.value}
                    onValueChange={next => { if (next !== null) onChange({ ...value, value: next }); }}
                    onValueCommitted={next => { if (next === null) onChange({ ...value, value: 0 }); }}
                    size="small"
                    sx={{ width: constant_field_width }}
                    label="Value"
                    input_aria_label={SELECT_NAMES.constantValue}
                />
            )}

            {needsItemName(value.type) && 'item_name' in value && (
                <ItemPickerField
                    value={value.item_name ?? null}
                    options={[...new Set(available_items.map(item => item.name))]}
                    onChange={(new_value) => onChange({ ...value, item_name: new_value } as ValueReference)}
                    label="Item"
                    sx={{ width: value.item_name ? 80 : item_selector_width, flexShrink: 0 }}
                    icon_only
                    input_id={item_field_id}
                    error_text={item_error}
                    input_aria_label={item_aria_label ?? 'Item'}
                />
            )}

            {value.type === ValueReferenceType.HAND_QUANTITY && (
                <ItemPickerField
                    value={value.item_name ?? null}
                    options={[...new Set(available_items.map(item => item.name))]}
                    onChange={(new_value) => onChange({ ...value, item_name: new_value || undefined })}
                    label="Item (optional)"
                    sx={{ width: value.item_name ? 80 : item_selector_width, flexShrink: 0 }}
                    icon_only
                    input_aria_label="Item (optional)"
                />
            )}
        </Box>
    );
}
