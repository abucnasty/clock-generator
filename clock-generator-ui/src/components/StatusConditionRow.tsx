import { Delete } from '@mui/icons-material';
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
import type { Condition } from '../hooks/useConfigForm';
import { BUTTON_NAMES, GROUP_NAMES, SELECT_NAMES } from '../utils/a11yLabels';
import { STATUS_LABELS } from '../utils/ruleSentence';
import { useFullscreen } from './FullscreenContext';
import { SelectField } from './SelectField';

const MACHINE_STATUSES = Object.keys(STATUS_LABELS) as MachineStatus[];

type SourceSinkType = typeof TargetType[keyof typeof TargetType];

interface StatusConditionRowProps {
    condition: Condition;
    onChange: (condition: Condition) => void;
    onDelete: () => void;
    sourceType: SourceSinkType;
    sinkType: SourceSinkType;
    canDelete: boolean;
}

export function StatusConditionRow({
    condition,
    onChange,
    onDelete,
    sourceType,
    sinkType,
    canDelete,
}: StatusConditionRowProps) {
    const isFullscreen = useFullscreen();
    
    // Responsive sizing
    const isNotSelectWidth = isFullscreen ? 100 : 80;
    const statusSelectWidth = isFullscreen ? 220 : 160;

    // Extract current values from the MACHINE_STATUS condition
    const currentEntity = condition.left.type === ValueReferenceType.MACHINE_STATUS 
        ? condition.left.entity 
        : EntityReference.SOURCE;
    const currentStatus = condition.left.type === ValueReferenceType.MACHINE_STATUS 
        ? condition.left.status 
        : MachineStatus.OUTPUT_FULL;
    const isNegated = condition.operator === ComparisonOperator.NOT_EQUAL;

    const handleEntityChange = (_: React.MouseEvent<HTMLElement>, newEntity: EntityReference | null) => {
        if (newEntity && condition.left.type === ValueReferenceType.MACHINE_STATUS) {
            onChange({
                ...condition,
                left: { ...condition.left, entity: newEntity },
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
        const entityType = entity === EntityReference.SOURCE ? sourceType : sinkType;
        return entityType !== TargetType.MACHINE;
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
                value={currentEntity}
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

            <SelectField inputAriaLabel={SELECT_NAMES.isOrIsNot} value={isNegated ? 'is-not' : 'is'} sx={{ minWidth: isNotSelectWidth }}
                options={['is', 'is-not']} render={value => value === 'is' ? 'is' : 'is not'}
                onChange={value => handleNegationChange(value === 'is-not')} />

            <SelectField inputAriaLabel={SELECT_NAMES.machineStatus} value={currentStatus} sx={{ minWidth: statusSelectWidth }}
                options={MACHINE_STATUSES} render={status => STATUS_LABELS[status]} onChange={handleStatusChange} />

            <IconButton
                onClick={onDelete}
                disabled={!canDelete}
                size="small"
                color="error"
                aria-label={BUTTON_NAMES.removeStatusCheck}
            >
                <Delete fontSize="small" />
            </IconButton>
        </Box>
    );
}
