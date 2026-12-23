import Delete from '@mui/icons-material/Delete';
import {
    Box,
    IconButton,
    ToggleButton,
    ToggleButtonGroup,
} from '@mui/material';
import { 
    MachineStatus, 
    EntityReference, 
    ComparisonOperator, 
    TargetType,
    ValueReferenceType 
} from 'clock-generator/light';
import type { Condition } from '@/utils/configForm/formData';
import { BUTTON_NAMES, GROUP_NAMES, SELECT_NAMES } from '../utils/a11yLabels';
import { STATUS_LABELS } from '../utils/ruleSentence';
import { useFullscreen } from './FullscreenContext';
import { SelectField } from '@/controls/SelectField';

const MACHINE_STATUSES = Object.keys(STATUS_LABELS) as MachineStatus[];

type SourceSinkType = typeof TargetType[keyof typeof TargetType];

interface StatusConditionRowProps {
    condition: Condition;
    onChange: (condition: Condition) => void;
    onDelete: () => void;
    source_type: SourceSinkType;
    sink_type: SourceSinkType;
    can_delete: boolean;
}

export function StatusConditionRow({
    condition,
    onChange,
    onDelete,
    source_type,
    sink_type,
    can_delete,
}: StatusConditionRowProps) {
    const is_fullscreen = useFullscreen();
    
    // Responsive sizing
    const is_not_select_width = is_fullscreen ? 100 : 80;
    const status_select_width = is_fullscreen ? 220 : 160;

    // Extract current values from the MACHINE_STATUS condition
    const current_entity = condition.left.type === ValueReferenceType.MACHINE_STATUS 
        ? condition.left.entity 
        : EntityReference.SOURCE;
    const current_status = condition.left.type === ValueReferenceType.MACHINE_STATUS 
        ? condition.left.status 
        : MachineStatus.OUTPUT_FULL;
    const is_negated = condition.operator === ComparisonOperator.NOT_EQUAL;

    const handleEntityChange = (_: React.MouseEvent<HTMLElement>, new_entity: EntityReference | null) => {
        if (new_entity && condition.left.type === ValueReferenceType.MACHINE_STATUS) {
            onChange({
                ...condition,
                left: { ...condition.left, entity: new_entity },
            });
        }
    };

    const handleNegationChange = (negated: boolean) => {
        const operator = negated ? ComparisonOperator.NOT_EQUAL : ComparisonOperator.EQUAL;
        onChange({ ...condition, operator });
    };

    const handleStatusChange = (status: MachineStatus) => {
        if (condition.left.type === ValueReferenceType.MACHINE_STATUS) {
            onChange({
                ...condition,
                left: { ...condition.left, status },
            });
        }
    };

    const entityDisabled = (entity: EntityReference) => {
        const entity_type = entity === EntityReference.SOURCE ? source_type : sink_type;
        return entity_type !== TargetType.MACHINE;
    };

    return (
        <Box
            sx={{
                display: 'flex',
                gap: 1,
                alignItems: 'center',
                flexWrap: 'wrap',
                py: 0.5,
            }}
        >
            <ToggleButtonGroup
                value={current_entity}
                exclusive
                onChange={handleEntityChange}
                size="small"
                aria-label={GROUP_NAMES.whichMachine}
            >
                <ToggleButton value={EntityReference.SOURCE} disabled={entityDisabled(EntityReference.SOURCE)}>
                    Source
                </ToggleButton>
                <ToggleButton value={EntityReference.SINK} disabled={entityDisabled(EntityReference.SINK)}>
                    Destination
                </ToggleButton>
            </ToggleButtonGroup>

            <SelectField input_aria_label={SELECT_NAMES.isOrIsNot} value={is_negated ? 'is-not' : 'is'} sx={{ minWidth: is_not_select_width }}
                options={['is', 'is-not']} render={value => value === 'is' ? 'is' : 'is not'}
                onChange={value => handleNegationChange(value === 'is-not')} />

            <SelectField input_aria_label={SELECT_NAMES.machineStatus} value={current_status} sx={{ minWidth: status_select_width }}
                options={MACHINE_STATUSES} render={status => STATUS_LABELS[status]} onChange={handleStatusChange} />

            <IconButton
                onClick={onDelete}
                disabled={!can_delete}
                size="small"
                color="error"
                aria-label={BUTTON_NAMES.removeStatusCheck}
            >
                <Delete fontSize="small" />
            </IconButton>
        </Box>
    );
}
