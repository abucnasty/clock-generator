import type { ItemRef } from "clock-generator/light";
import Delete from '@mui/icons-material/Delete';
import { Box, IconButton } from '@mui/material';
import type { TargetType } from 'clock-generator/browser';
import { ComparisonOperator, ValueReferenceType } from 'clock-generator/light';
import type { Condition, ValueReference } from '@/utils/configForm/formData';
import { BUTTON_NAMES, SELECT_NAMES } from '../utils/a11yLabels';
import { itemFieldId, itemFieldName, type RuleProblem } from '../utils/ruleProblems';
import { StatusConditionRow } from './StatusConditionRow';
import { SelectField } from '@/controls/SelectField';
import { ValueReferenceSelector } from './ValueReferenceSelector';

const ALL_OPERATORS: { value: ComparisonOperator; label: string }[] = [
    { value: ComparisonOperator.GREATER_THAN, label: '>' },
    { value: ComparisonOperator.LESS_THAN, label: '<' },
    { value: ComparisonOperator.GREATER_THAN_OR_EQUAL, label: '≥' },
    { value: ComparisonOperator.LESS_THAN_OR_EQUAL, label: '≤' },
    { value: ComparisonOperator.EQUAL, label: '=' },
    { value: ComparisonOperator.NOT_EQUAL, label: '≠' },
];

type SourceSinkType = typeof TargetType[keyof typeof TargetType];

interface ConditionRowProps {
    condition: Condition;
    onChange: (condition: Condition) => void;
    onDelete: () => void;
    available_items: ItemRef[];
    source_type: SourceSinkType;
    sink_type: SourceSinkType;
    can_delete: boolean;
    /** The condition's place in the rule, "rule.0.1", which its fields' ids are made from */
    path: string;
    id_prefix: string;
    /** The form's problems by field id */
    problems: ReadonlyMap<string, RuleProblem>;
}

export function ConditionRow({
    condition,
    onChange,
    onDelete,
    available_items,
    source_type,
    sink_type,
    can_delete,
    path,
    id_prefix,
    problems,
}: ConditionRowProps) {
    const left_id = itemFieldId(id_prefix, path, 'left');
    const right_id = itemFieldId(id_prefix, path, 'right');
    // Use specialized row for MACHINE_STATUS enum conditions
    if (condition.left.type === ValueReferenceType.MACHINE_STATUS) {
        return (
            <StatusConditionRow
                condition={condition}
                onChange={onChange}
                onDelete={onDelete}
                source_type={source_type}
                sink_type={sink_type}
                can_delete={can_delete}
            />
        );
    }

    const handleLeftChange = (left: ValueReference) => {
        // If switching to MACHINE_STATUS, set operator to == and right to CONSTANT 1
        if (left.type === ValueReferenceType.MACHINE_STATUS) {
            onChange({ 
                left, 
                operator: ComparisonOperator.EQUAL,
                right: { type: ValueReferenceType.CONSTANT, value: 1 }
            });
        } else {
            onChange({ ...condition, left });
        }
    };

    const handleOperatorChange = (operator: ComparisonOperator) => {
        onChange({ ...condition, operator });
    };

    const handleRightChange = (right: ValueReference) => {
        onChange({ ...condition, right });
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
            <ValueReferenceSelector
                value={condition.left}
                onChange={handleLeftChange}
                available_items={available_items}
                source_type={source_type}
                sink_type={sink_type}
                compact
                item_field_id={left_id}
                item_error={problems.get(left_id)?.text}
                item_aria_label={itemFieldName(path, 'left')}
            />

            <SelectField input_aria_label={SELECT_NAMES.comparisonOperator} value={condition.operator} sx={{ minWidth: 60 }}
                options={ALL_OPERATORS.map(op => op.value)} render={value => ALL_OPERATORS.find(op => op.value === value)?.label}
                onChange={handleOperatorChange} />

            <ValueReferenceSelector
                value={condition.right}
                onChange={handleRightChange}
                available_items={available_items}
                source_type={source_type}
                sink_type={sink_type}
                compact
                item_field_id={right_id}
                item_error={problems.get(right_id)?.text}
                item_aria_label={itemFieldName(path, 'right')}
            />

            <IconButton
                onClick={onDelete}
                disabled={!can_delete}
                size="small"
                color="error"
                aria-label={BUTTON_NAMES.removeCondition}
            >
                <Delete fontSize="small" />
            </IconButton>
        </Box>
    );
}
