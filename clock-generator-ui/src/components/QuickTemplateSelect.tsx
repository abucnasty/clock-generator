import { NumberField } from '@/controls/NumberField';
import { Box, Button, Typography } from '@mui/material';
import { OptionWithNote, SelectField } from '@/controls/SelectField';
import type { TargetType } from 'clock-generator/light';
import { sameItem, type ItemRef } from "clock-generator/light";
import { useEffect, useRef, useState } from 'react';
import type { RuleSet } from '@/utils/configForm/formData';
import { BUTTON_NAMES, SELECT_NAMES } from '../utils/a11yLabels';
import { wholeTicksOf } from '../utils/enableControlDraft';
import { PROBLEM_TEXT } from '../utils/ruleProblems';
import {
    defaultAmount,
    isDefaultRuleSet,
    replacedCount,
    templateRule,
    templatesFor,
    type RuleTemplate,
} from '../utils/ruleTemplates';
import { ItemPickerField } from '@/controls/ItemPickerField';

type EndType = typeof TargetType[keyof typeof TargetType];

/** The template step's words */
const STEP_COPY = {
    heading: (name: string) => `Template: ${name}`,
    item: 'Item',
    amount: 'Switch on at (items)',
    amountProblem: 'Enter a whole number, 1 or more.',
    replaces: (count: number, latch: boolean) =>
        `This replaces your ${count} ${count === 1 ? 'condition' : 'conditions'}${latch ? ' and your release conditions' : ''}.`,
} as const;

interface QuickTemplateSelectProps {
    source_type: EndType;
    sink_type: EndType;
    /** The items the inserter moves, the first of which the item picker starts on */
    moved_items: ItemRef[];
    /** The items of the inserter's two ends, which the item picker offers */
    available_items: ItemRef[];
    stack_size?: number;
    /** The rule set and latch a template would replace */
    rule_set: RuleSet;
    latch_enabled: boolean;
    /** The prefix of the form's field ids */
    id_prefix: string;
    /** Called on Replace, with the template's rule, its name and whether it replaced a rule of the player's */
    onApply: (ruleSet: RuleSet, release: RuleSet | undefined, templateName: string, replaced: boolean) => void;
}

/**
 * The templates that fit the inserter's two ends. Choosing one opens a step under the list that asks for what the
 * template needs and says what it replaces; nothing changes until Replace conditions.
 */
export function QuickTemplateSelect({
    source_type,
    sink_type,
    moved_items,
    available_items,
    stack_size,
    rule_set,
    latch_enabled,
    id_prefix,
    onApply,
}: QuickTemplateSelectProps) {
    const templates = templatesFor(source_type, sink_type);
    const [chosen, setChosen] = useState<RuleTemplate | null>(null);
    const [item, setItem] = useState<ItemRef | null>(null);
    const [amount, setAmount] = useState('');
    const [tried, setTried] = useState(false);
    // the Select's handle, whose focus() focuses the list button
    const select_ref = useRef<HTMLInputElement>(null);
    const replace_ref = useRef<HTMLButtonElement>(null);
    // where the focus goes after the render that shows (or hides) the step
    const focus_after_render = useRef<'step' | 'select' | null>(null);

    const item_id = `${id_prefix}-template-item`;
    const amount_id = `${id_prefix}-template-amount`;
    const heading_id = `${id_prefix}-template-heading`;

    const amount_number = wholeTicksOf(amount);
    const item_problem = chosen?.needs_item && !item ? PROBLEM_TEXT.pickItem : undefined;
    const amount_problem = chosen?.needs_amount && (amount_number === null || amount_number < 1) ? STEP_COPY.amountProblem : undefined;

    useEffect(() => {
        const target = focus_after_render.current;
        if (target === null) return;
        focus_after_render.current = null;
        if (target === 'select') {
            select_ref.current?.focus();
        } else if (chosen) {
            const first = chosen.needs_item ? item_id : chosen.needs_amount ? amount_id : null;
            if (first) document.getElementById(first)?.focus();
            else replace_ref.current?.focus();
        }
    });

    if (templates.length === 0) return null;

    const choose = (id: string) => {
        const template = templates.find((t) => t.id === id);
        if (!template) return;
        setChosen(template);
        setItem(moved_items.find((moved) => available_items.some(available => sameItem(available, moved))) ?? null);
        setAmount(`${defaultAmount(stack_size)}`);
        setTried(false);
        focus_after_render.current = 'step';
    };

    const cancel = () => {
        setChosen(null);
        focus_after_render.current = 'select';
    };

    // nothing of the player's is lost: the rule is the untouched default and has no latch
    const untouched = isDefaultRuleSet(rule_set) && !latch_enabled;

    const replace = () => {
        if (!chosen) return;
        if (item_problem || amount_problem) {
            setTried(true);
            document.getElementById(item_problem ? item_id : amount_id)?.focus();
            return;
        }
        const rule = templateRule(chosen.id, { item, amount: amount_number ?? 0 });
        setChosen(null);
        onApply(rule.rule_set, rule.release, chosen.name, !untouched);
    };


    return (
        <Box sx={{ mb: 2 }}>
            <SelectField label="Quick templates" input_aria_label={SELECT_NAMES.quickTemplates} input_ref={select_ref} fullWidth
                placeholder="Select a template to apply..." options={templates.map(template => template.id)} onChange={choose}
                renderOption={id => { const template = templates.find(t => t.id === id)!; return <OptionWithNote label={template.name} note={template.description} />; }} />

            {chosen && (
                <Box
                    role="group"
                    aria-labelledby={heading_id}
                    data-template-step=""
                    sx={{ mt: 1.5, p: 1.5, border: 1, borderColor: 'divider', borderRadius: 1 }}
                >
                    <Typography id={heading_id} variant="subtitle2" component="h3">
                        {STEP_COPY.heading(chosen.name)}
                    </Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                        {chosen.description}
                    </Typography>
                    <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                        {chosen.needs_item && (
                            <ItemPickerField
                                value={item}
                                options={[...new Set(available_items.map(available => available.name))]}
                                onChange={(value) => setItem(value)}
                                label={STEP_COPY.item}
                                input_aria_label={STEP_COPY.item}
                                input_id={item_id}
                                sx={{ width: { xs: '100%', sm: 300 } }}
                                error_text={tried ? item_problem : undefined}
                            />
                        )}
                        {chosen.needs_amount && (
                            <NumberField
                                id={amount_id}
                                label={STEP_COPY.amount}
                                size="small"
                                draft={{ text: amount, onChange: setAmount }}
                                error={tried && amount_problem !== undefined}
                                helper_text={tried ? amount_problem : undefined}
                                sx={{ width: 180 }}
                                min={1} inputMode="numeric"
                            />
                        )}
                    </Box>
                    {!untouched && (
                        <Typography variant="body2" sx={{ mt: 1.5 }}>
                            {STEP_COPY.replaces(replacedCount(rule_set), latch_enabled)}
                        </Typography>
                    )}
                    <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end', mt: 1.5 }}>
                        <Button onClick={cancel} color="inherit">Cancel</Button>
                        <Button ref={replace_ref} onClick={replace} variant="contained" color="secondary">
                            {untouched ? BUTTON_NAMES.useTemplate : BUTTON_NAMES.replaceConditions}
                        </Button>
                    </Box>
                </Box>
            )}
        </Box>
    );
}
