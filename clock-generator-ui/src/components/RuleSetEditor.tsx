import type { ItemRef } from "clock-generator/light";
import Add from '@mui/icons-material/Add';
import AddCircleOutline from '@mui/icons-material/AddCircleOutlineOutlined';
import { Box, Button, Paper, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { 
    RuleOperator, 
    TargetType 
} from 'clock-generator/light';
import type { Condition, RuleSet } from '@/utils/configForm/formData';
import { GROUP_NAMES, removeGroupName } from '../utils/a11yLabels';
import type { RuleProblem } from '../utils/ruleProblems';
import { ConditionRow } from './ConditionRow';
import { 
    isCondition, 
    createDefaultCondition, 
    createDefaultStatusCondition, 
    createDefaultRuleSet 
} from './ruleSetUtils';

type SourceSinkType = typeof TargetType[keyof typeof TargetType];

interface RuleSetEditorProps {
    rule_set: RuleSet;
    onChange: (ruleSet: RuleSet) => void;
    available_items: ItemRef[];
    source_type: SourceSinkType;
    sink_type: SourceSinkType;
    depth?: number;
    label?: string;
    /** The set's place in the rule: "rule" or "release" at the top, then the index of each group ("rule.2") */
    path: string;
    id_prefix: string;
    /** The form's problems by field id */
    problems: ReadonlyMap<string, RuleProblem>;
}

export function RuleSetEditor({
    rule_set,
    onChange,
    available_items,
    source_type,
    sink_type,
    depth = 0,
    label,
    path,
    id_prefix,
    problems,
}: RuleSetEditorProps) {
    const handleOperatorChange = (_: React.MouseEvent<HTMLElement>, new_operator: RuleOperator | null) => {
        if (new_operator) {
            onChange({ ...rule_set, operator: new_operator });
        }
    };

    const handleRuleChange = (index: number, rule: Condition | RuleSet) => {
        const new_rules = [...rule_set.rules];
        new_rules[index] = rule;
        onChange({ ...rule_set, rules: new_rules });
    };

    const handleDeleteRule = (index: number) => {
        if (rule_set.rules.length > 1) {
            const new_rules = rule_set.rules.filter((_, i) => i !== index);
            onChange({ ...rule_set, rules: new_rules });
        }
    };

    const handleAddCondition = () => {
        onChange({ ...rule_set, rules: [...rule_set.rules, createDefaultCondition()] });
    };

    const handleAddStatusCondition = () => {
        onChange({ ...rule_set, rules: [...rule_set.rules, createDefaultStatusCondition()] });
    };

    const handleAddGroup = () => {
        onChange({ ...rule_set, rules: [...rule_set.rules, createDefaultRuleSet()] });
    };

    const border_color = depth % 2 === 0 ? 'primary.main' : 'secondary.main';
    const can_add_status_condition = source_type === TargetType.MACHINE || sink_type === TargetType.MACHINE;

    return (
        <Paper
            variant="outlined"
            sx={{
                p: 1.5,
                borderLeft: 3,
                borderLeftColor: border_color,
                bgcolor: "background.paper",
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 1 }}>
                {label && (
                    <Typography variant="subtitle2" color="textSecondary">
                        {label}
                    </Typography>
                )}
                <ToggleButtonGroup
                    value={rule_set.operator}
                    exclusive
                    onChange={handleOperatorChange}
                    size="small"
                    aria-label={GROUP_NAMES.joinConditions}
                    sx={{ '& .MuiToggleButton-root': { minWidth: 44 } }}
                >
                    <ToggleButton value={RuleOperator.AND}>AND</ToggleButton>
                    <ToggleButton value={RuleOperator.OR}>OR</ToggleButton>
                </ToggleButtonGroup>
                <Typography variant="caption" color="textSecondary">
                    {rule_set.operator === RuleOperator.AND ? 'All conditions must be true' : 'Any condition can be true'}
                </Typography>
            </Box>

            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                {rule_set.rules.map((rule, index) => (
                    <Box key={index}>
                        {isCondition(rule) ? (
                            <ConditionRow
                                condition={rule}
                                onChange={(c) => handleRuleChange(index, c)}
                                onDelete={() => handleDeleteRule(index)}
                                available_items={available_items}
                                source_type={source_type}
                                sink_type={sink_type}
                                can_delete={rule_set.rules.length > 1}
                                path={`${path}.${index}`}
                                id_prefix={id_prefix}
                                problems={problems}
                            />
                        ) : (
                            <Box sx={{ position: 'relative' }}>
                                <RuleSetEditor
                                    rule_set={rule}
                                    onChange={(r) => handleRuleChange(index, r)}
                                    available_items={available_items}
                                    source_type={source_type}
                                    sink_type={sink_type}
                                    depth={depth + 1}
                                    path={`${path}.${index}`}
                                    id_prefix={id_prefix}
                                    problems={problems}
                                />
                                {rule_set.rules.length > 1 && (
                                    <Button
                                        size="small"
                                        color="error"
                                        onClick={() => handleDeleteRule(index)}
                                        aria-label={removeGroupName(index + 1)}
                                        sx={{ position: 'absolute', top: 4, right: 4 }}
                                    >
                                        Remove group
                                    </Button>
                                )}
                            </Box>
                        )}
                    </Box>
                ))}
            </Box>

            <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
                <Button
                    size="small"
                    color="inherit" startIcon={<Add />}
                    onClick={handleAddCondition}
                >
                    Add condition
                </Button>
                {can_add_status_condition && (
                    <Button
                        size="small"
                        color="inherit" startIcon={<Add />}
                        onClick={handleAddStatusCondition}
                    >
                        Add status condition
                    </Button>
                )}
                <Button
                    size="small"
                    color="inherit" startIcon={<AddCircleOutline />}
                    onClick={handleAddGroup}
                    variant="outlined"
                >
                    Add group
                </Button>
            </Box>
        </Paper>
    );
}
