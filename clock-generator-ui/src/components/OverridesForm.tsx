import { NumberField } from '@/controls/NumberField';
import ExpandMore from '@mui/icons-material/ExpandMore';
import {
    Accordion,
    AccordionDetails,
    AccordionSummary,
    Box,
    FormControlLabel,
    Switch,
    Typography,
} from '@mui/material';
import { catalogRowOf } from 'clock-generator/light';
import { useId, type ReactNode } from 'react';
import { HelpButton } from '@/controls/HelpButton';
import { TOUCH_TARGET_PX, useTouchTargets } from '@/controls/touchTargetState';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import type { ConfigFormData } from '../utils/configForm/formData';
import { FORCE_TEXT, type TargetCounts } from '../utils/targetCounts';

/** The names of the searches that "Search for fewer wakeups" runs, read from the strategy catalog */
const SEARCH_NAMES = {
    time_study: catalogRowOf({ id: 'time_study_windows', tuning_method: 'observed' }).name,
    moved_output: catalogRowOf({ id: 'moved_output_swing', tuning_method: 'observed' }).name,
    phase_shifted: catalogRowOf({ id: 'phase_shifted_batch', tuning_method: 'observed' }).name,
    pitch: catalogRowOf({ id: 'pitch_pickups', tuning_method: 'observed' }).name,
};

/** The one height of a label row: the help button's, so a field without one still starts its box on the same line */
const LABEL_ROW_HEIGHT = 30;

interface OverrideCountFieldProps {
    id: string;
    label: string;
    /** The "?" after the label, with what it opens */
    help?: { label: string; text: string };
    value: number | undefined;
    onChange: (value: number | undefined) => void;
    /** Under the box, tied to it */
    description: string;
}

/**
 * A whole-number override in the same four parts every time, so that the fields line up where they sit side by side
 * and stack alike where they do not: the label, with its help button where there is one, then the box, then its
 * help text. Empty takes the calculated value.
 */
function OverrideCountField({ id, label, help, value, onChange, description }: OverrideCountFieldProps) {
    return (
        <Box sx={{ width: 260, maxWidth: '100%' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: LABEL_ROW_HEIGHT }}>
                <Typography component="label" htmlFor={id} variant="body2">{label}</Typography>
                {help && (
                    <HelpButton label={help.label}>
                        <Typography variant="body2">{help.text}</Typography>
                    </HelpButton>
                )}
            </Box>
            <NumberField
                id={id}
                value={value ?? null}
                whole min={0}
                onValueChange={next => onChange(next || undefined)}
                described_by={`${id}-help`}
                sx={{ width: '100%' }}
                size="small"
            />
            <Typography id={`${id}-help`} variant="caption" color="textSecondary" component="p" sx={{ mt: 0.5 }}>
                {description}
            </Typography>
        </Box>
    );
}

interface OverridesFormProps {
    imported_checks?: ConfigFormData['overrides'];
    terminal_swing_count?: number;
    /** What the target counts: for the item destroyed, the forced count is of hands brought into a machine, not of output swings */
    counts?: TargetCounts;
    search_for_fewer_wake_ups?: boolean;
    /** The start every clock is judged from; none named is the backpressure start */
    judged_start?: NonNullable<ConfigFormData['overrides']>['judged_start'];
    onUpdate: (field: 'terminal_swing_count' | 'search_for_fewer_wake_ups' | 'judged_start', value: number | boolean | NonNullable<ConfigFormData['overrides']>['judged_start'] | undefined) => void;
    /** The transfer plan of the last check, under the fields */
    plan_slot?: ReactNode;
    /** Closed on a first visit, and again when the build is replaced (Import, Paste, Reset) */
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
    /** How many of its settings the build uses (`advancedSetCount`), shown in the title */
    set_count: number;
}

export function OverridesForm({
    imported_checks,
    terminal_swing_count,
    counts = 'made',
    search_for_fewer_wake_ups,
    judged_start,
    onUpdate,
    plan_slot,
    expanded,
    onExpandedChange,
    set_count,
}: OverridesFormProps) {
    const summary_id = useId();
    const force_id = useId();
    const search_id = useId();
    const start_id = useId();
    const force = FORCE_TEXT[counts];
    const touch = useTouchTargets();
    return (
        <Accordion disableGutters sx={{ '& .MuiAccordionSummary-root, & .MuiAccordionSummary-root.Mui-expanded': { minHeight: touch ? { xs: TOUCH_TARGET_PX, md: 34 } : 34 },
                '& .MuiAccordionSummary-content, & .MuiAccordionSummary-content.Mui-expanded': { my: 0.5 }, '& .MuiAccordionDetails-root': { p: 1.5 } }}
            expanded={expanded}
            onChange={(_, open) => onExpandedChange(open)}
            slotProps={{ heading: { component: 'h2' }, region: { 'aria-labelledby': summary_id } }}
        >
            <AccordionSummary id={summary_id} expandIcon={<ExpandMore />}>
                <Typography variant="subtitle1" component="span" sx={{ fontWeight: 700 }}>
                    Advanced
                    {/* it folds after Import, Paste and Reset: says that a build sets some all the same */}
                    {set_count > 0 && (
                        <Typography component="span" variant="body2" color="textSecondary" sx={{ ml: 1 }}>
                            {/* read "Advanced, 1 set": a comma for the pause, the dot for the eye */}
                            <Box component="span" sx={VISUALLY_HIDDEN}>, </Box>
                            <span aria-hidden="true">· </span>
                            {set_count} set
                        </Typography>
                    )}
                </Typography>
            </AccordionSummary>
            <AccordionDetails>
                {(imported_checks?.check_start_dependence !== undefined || imported_checks?.kick_start_items !== undefined) && <Typography variant="body2" sx={{ mb: 1 }}>
                    Imported model settings (read-only):
                    {imported_checks.check_start_dependence !== undefined && ` other-start checks ${imported_checks.check_start_dependence ? 'requested' : 'not requested'}.`}
                    {imported_checks.kick_start_items !== undefined && ` Kick start ${imported_checks.kick_start_items} items per self-feeding machine.`}
                </Typography>}
                <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>
                    These options allow you to manually override calculated values.
                    Leave empty to use automatic calculation.
                    <br />
                    
                </Typography>
                
                <Box sx={{ display: 'flex', gap: 1.25, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                    <OverrideCountField
                        id={force_id}
                        label={force.label}
                        help={{ label: force.helpLabel, text: force.help.join(' ') }}
                        value={terminal_swing_count}
                        onChange={value => onUpdate('terminal_swing_count', value)}
                        description={force.field}
                    />
                    <Box>
                        <Box sx={{ display: 'flex', alignItems: 'center' }}>
                            <FormControlLabel
                                control={<Switch id={search_id} checked={search_for_fewer_wake_ups ?? false} color="primary"
                                    slotProps={{ input: { role: 'switch', 'aria-describedby': `${search_id}-help` } }}
                                    onChange={e => onUpdate('search_for_fewer_wake_ups', e.target.checked ? true : undefined)} />}
                                label="Search for fewer wakeups"
                                sx={{ mr: 0 }}
                            />
                            <HelpButton label="About Search for fewer wakeups">
                                <Typography variant="body2">
                                    Runs the four searches for every build: {SEARCH_NAMES.time_study}, {SEARCH_NAMES.moved_output}, {SEARCH_NAMES.phase_shifted} and {SEARCH_NAMES.pitch}.
                                    It also tries one group's clock on every repeated group where the build supports it.
                                    They take most of the time of a generation, so by default they only run when no clock made without a search is stable, except that {SEARCH_NAMES.time_study} and {SEARCH_NAMES.phase_shifted} also run on a short clock that still has wakeups.
                                    Where one is, a search can still find a stable clock with fewer wakeups: turn this on to look for it.
                                </Typography>
                            </HelpButton>
                        </Box>
                        <Typography id={`${search_id}-help`} variant="caption" color="textSecondary" component="p">
                            Search even when a clock already holds the rate; generation takes longer.
                        </Typography>
                    </Box>
                    <Box>
                        <FormControlLabel
                            control={<Switch id={start_id} checked={judged_start === 'cold'} color="primary"
                                slotProps={{ input: { role: 'switch', 'aria-describedby': `${start_id}-help` } }}
                                onChange={e => onUpdate('judged_start', e.target.checked ? 'cold' : undefined)} />}
                            label="Judge from the cold start"
                            sx={{ mr: 0 }}
                        />
                        <Typography id={`${start_id}-help`} variant="caption" color="textSecondary" component="p">
                            Off: the backpressure start. On: the cold start, with empty machines.
                        </Typography>
                    </Box>
                </Box>
                {plan_slot && <Box sx={{ mt: 2 }}>{plan_slot}</Box>}
                <Typography variant="caption" color="textSecondary" sx={{ mb: 1 }}>
                    {force.note}
                </Typography>
            </AccordionDetails>
        </Accordion>
    );
}
