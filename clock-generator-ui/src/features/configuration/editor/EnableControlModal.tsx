import { EditingDialog } from '@/controls/AppDialog';
import { NumberField } from '@/controls/NumberField';
import type { ItemRef } from 'clock-generator/light';
import Add from '@mui/icons-material/Add';
import Close from '@mui/icons-material/Close';
import ContentCopy from '@mui/icons-material/ContentCopy';
import Delete from '@mui/icons-material/Delete';
import Fullscreen from '@mui/icons-material/Fullscreen';
import FullscreenExit from '@mui/icons-material/FullscreenExit';
import WarningAmber from '@mui/icons-material/WarningAmber';
import {
    Box,
    Button,
    DialogContent,
    DialogTitle,
    FormControl,
    FormControlLabel,
    FormLabel,
    IconButton,
    Radio,
    RadioGroup,
    Tooltip,
    Typography,
} from '@mui/material';
import { OptionWithNote, SelectField } from '@/controls/SelectField';
import { EnableControlMode, TargetType, entityLabel as labelOf } from 'clock-generator/light';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EnableControlOverride, RuleSet } from '@/utils/configForm/formData';
import { useGameNames } from '@/hooks/useGameNames';
import { useAnnounce } from '@/hooks/useMessages';
import {
    buildEnableControlOverride,
    draftWindowsOf,
    EMPTY_WINDOW,
    enableControlDraftChanged,
    enableControlDraftOf,
    enableControlOverrideChanged,
    wholeTicksOf,
    type DraftWindow,
    type EnableControlDraft,
} from '@/utils/enableControlDraft';
import { BUTTON_NAMES, removeRangeName, windowFieldName } from '@/utils/a11yLabels';
import { describeEnableRule, ENABLE_MODE_LABELS } from '@/utils/enableRuleLabel';
import {
    blockedSummaryOf,
    modeFieldId,
    REPEAT_LABEL,
    ruleFieldId,
    ruleWindowCycleOf,
    ruleProblemsOf,
    ruleWarningsOf,
    type RuleProblem,
} from '@/utils/ruleProblems';
import { blueprintNoteOf, windowCycleLineOf, RULE_COPY, ruleSentenceOf } from '@/utils/ruleSentence';
import { entityKey, plannedWindowsOf, ticksText } from '@/utils/ruleTiming';
import { DiscardChangesDialog } from '@/components/DiscardChangesDialog';
import { RuleSetEditor } from '@/components/RuleSetEditor';
import { createDefaultRuleSet } from '@/components/ruleSetUtils';
import { FullscreenProvider } from '@/components/FullscreenContext';
import { LatchConfigEditor } from '@/components/LatchConfigEditor';
import { QuickTemplateSelect } from '@/components/QuickTemplateSelect';
import { RuleWindowCycleStrip } from '@/components/RuleWindowCycleStrip';
import { useRuleTiming } from '@/components/RuleTimingContext';

export interface CopyFromOption {
    label: string;
    override: EnableControlOverride;
}

type SourceSinkType = typeof TargetType[keyof typeof TargetType];

interface EnableControlModalProps {
    open: boolean;
    onClose: () => void;
    entity_type: 'inserter' | 'drill';
    /** The entity's id, by which the clock on Results keys its wake windows */
    entity_id: number;
    entity_label: string;
    current_override?: EnableControlOverride;
    /** A mixed bulk selection can apply its initial Auto draft to every selected row. */
    apply_unchanged?: boolean;
    onSave: (override: EnableControlOverride | undefined) => void;
    source_type?: SourceSinkType;
    sink_type?: SourceSinkType;
    available_items?: ItemRef[];
    /** The inserter's stack size, for the latched template's amount */
    stack_size?: number;
    /** The items the inserter moves, which a template's item picker starts on */
    moved_items?: ItemRef[];
    /** Other entities with configured overrides that can be copied from */
    copy_from_options?: CopyFromOption[];
}

const MODE_DESCRIPTIONS: Record<EnableControlMode, string> = {
    [EnableControlMode.AUTO]: 'The generator decides when it is on (default).',
    [EnableControlMode.ALWAYS]: 'On all the time, with no combinator in the blueprint.',
    [EnableControlMode.CLOCKED]: 'On only during the enable windows you set.',
    [EnableControlMode.CONDITIONAL]: 'On only while your conditions are true.',
};

const MODES: EnableControlMode[] = [
    EnableControlMode.AUTO,
    EnableControlMode.ALWAYS,
    EnableControlMode.CLOCKED,
    EnableControlMode.CONDITIONAL,
];

const DRILL_NO_CONDITIONAL = "Not available for mining drills: conditions read an inserter's source, destination and hand.";
const repeatHelper = (cycle_ticks: number | null) =>
    cycle_ticks === null
        ? 'Leave empty to repeat every output cycle.'
        : `Leave empty to repeat every output cycle (${ticksText(cycle_ticks)} ticks).`;
const plannedCaption = (label: string, ranges: { start: number; end: number }[]) =>
    `In the clock on Results, ${label} is on at ${ranges.length === 1 && ranges[0].start === ranges[0].end ? 'tick' : 'ticks'} ${joinRanges(ranges)}.`;
const noPlannedCaption = (label: string) => `The clock on Results has no enable windows for ${label}.`;
const copyFromQuestion = (label: string, summary: string) => `Replace this rule with ${label}'s (${summary})?`;
const COPIED = (label: string) => `Rule copied from ${label}.`;
const templateReplaced = (name: string) => `Conditions replaced with the template ${name}.`;
const templateApplied = (name: string) => `Template ${name} applied.`;

function joinRanges(ranges: { start: number; end: number }[]): string {
    const parts = ranges.map((r) => (r.start === r.end ? `${r.start}` : `${r.start}–${r.end}`));
    return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

// ---- Exported standalone form (no Dialog wrapper) ----

/** What the rule form would save, whether that differs from what it was opened with, and what stops it saving */
export interface EnableControlFormState {
    /** Available once the form mounts. A saved override alone loses the text of Clocked fields. */
    draft?: EnableControlDraft;
    override: EnableControlOverride | undefined;
    changed: boolean;
    /** In reading order; a host's Save refuses while there is one and focuses the first one's field */
    problems: RuleProblem[];
}

interface EnableControlFormContentProps {
    entity_type: 'inserter' | 'drill';
    /** The entity's id, by which the clock on Results keys its wake windows */
    entity_id: number;
    current_override?: EnableControlOverride;
    /** Not called when `hideActions` is set, as there is no Save button then */
    onSave?: (override: EnableControlOverride | undefined) => void;
    onCancel?: () => void;
    /** Told what the form would save, as it changes; pass a stable function (a state setter) */
    onDraftChange?: (state: EnableControlFormState) => void;
    /** Hides Clear rule, Cancel and Save, for a host with a Save of its own */
    hide_actions?: boolean;
    is_fullscreen?: boolean;
    source_type?: SourceSinkType;
    sink_type?: SourceSinkType;
    available_items?: ItemRef[];
    /** The inserter's stack size, for the latched template's amount */
    stack_size?: number;
    /** The items the inserter moves, which a template's item picker starts on */
    moved_items?: ItemRef[];
    copy_from_options?: CopyFromOption[];
    /** A host with its own Save raises this when that Save is refused, so that every problem shows */
    reveal_problems?: number;
}

export function EnableControlFormContent({
    entity_type,
    entity_id,
    current_override,
    onSave,
    onCancel,
    onDraftChange,
    hide_actions = false,
    is_fullscreen = false,
    source_type = TargetType.MACHINE,
    sink_type = TargetType.MACHINE,
    available_items = [],
    stack_size,
    moved_items = [],
    copy_from_options = [],
    reveal_problems = 0,
}: EnableControlFormContentProps) {
    const id_prefix = useId();
    const timing = useRuleTiming();
    const { itemLabel } = useGameNames();
    const announce = useAnnounce();
    const entity_name = labelOf(entity_type, entity_id);
    const planned = plannedWindowsOf(timing, entityKey(entity_type, entity_id));

    // Initialize state from currentOverride, once: what the form was opened with. A rule that is not Clocked starts its
    // Clocked fields from the clock's wake windows for this entity, when Results are for this build
    const [initial] = useState(() =>
        enableControlDraftOf(current_override, planned && timing.window_cycle_ticks !== null ? { ranges: planned, window_cycle_ticks: timing.window_cycle_ticks } : null),
    );

    const [mode, setMode] = useState<EnableControlMode>(initial.mode);
    const [ranges, setRanges] = useState<DraftWindow[]>(initial.ranges);
    const [window_cycle_duration, setWindowCycleDuration] = useState<string>(initial.window_cycle_duration);
    const [rule_set, setRuleSet] = useState<RuleSet>(initial.rule_set);
    const [latch_enabled, setLatchEnabled] = useState<boolean>(initial.latch_enabled);
    const [release_condition, setReleaseCondition] = useState<RuleSet | undefined>(initial.release_condition);
    // whether Save was pressed while there were problems: the summary shows beside it until they are fixed
    const [save_refused, setSaveRefused] = useState(false);
    // the rule a "Copy from" choice would copy, while its confirm step is open
    const [copy_candidate, setCopyCandidate] = useState<CopyFromOption | null>(null);
    // the element to focus after the next render: a new field, a heading, a select
    const focus_after_render = useRef<string | null>(null);
    const copy_select_ref = useRef<HTMLInputElement>(null);

    // the rule the form would save, and whether it differs from the one it was opened with
    const draft = useMemo(
        () => ({ mode, ranges, window_cycle_duration, rule_set, latch_enabled, release_condition }),
        [mode, ranges, window_cycle_duration, rule_set, latch_enabled, release_condition],
    );
    const override = useMemo(() => buildEnableControlOverride(draft), [draft]);
    const changed = useMemo(() => enableControlDraftChanged(draft, initial), [draft, initial]);
    const problems = useMemo(() => ruleProblemsOf(draft, { entity_type, timing, id_prefix }), [draft, entity_type, timing, id_prefix]);
    const problem_map = useMemo(() => new Map(problems.map((p) => [p.field_id, p])), [problems]);
    const warnings = useMemo(() => ruleWarningsOf(draft, timing), [draft, timing]);

    // A field's problem shows once the field has lost focus, or after a refused Save, not while it is still untouched
    // (a new empty window, a new condition). Save refuses and focuses the first problem whether it shows or not.
    const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
    const touchAll = (ids: readonly string[]) =>
        setTouched((previous) => (ids.every((id) => previous.has(id)) ? previous : new Set([...previous, ...ids])));
    // the host's refused Save (the Diagram dialog's) asks for every problem to show: adjusted while rendering, as React
    // recommends for state that follows a prop
    const [reveal_seen, setRevealSeen] = useState(reveal_problems);
    if (reveal_problems !== reveal_seen) {
        setRevealSeen(reveal_problems);
        touchAll(problems.map((p) => p.field_id));
    }
    const mode_id = modeFieldId(id_prefix, EnableControlMode.CONDITIONAL);
    const shown_problems = useMemo(
        // the drill's problem is the stored rule's, not a field's: it always shows
        () => new Map(problems.filter((p) => p.field_id === mode_id || touched.has(p.field_id)).map((p) => [p.field_id, p])),
        [problems, touched, mode_id],
    );

    // the rule in words: a wake window with a problem is left out, and the sentence says so; one with nothing typed in it
    // is just not there yet
    const sentence = useMemo(() => {
        if (mode !== EnableControlMode.CLOCKED || override?.mode !== EnableControlMode.CLOCKED) {
            return ruleSentenceOf(override, { itemLabel, cycle_ticks: timing.cycle_ticks });
        }
        const withProblem = (i: number) => problem_map.has(ruleFieldId(id_prefix, 'start', i)) || problem_map.has(ruleFieldId(id_prefix, 'end', i));
        const blank = (window: DraftWindow) => window.start.trim() === '' && window.end.trim() === '';
        const valid = ranges
            .filter((_, i) => !withProblem(i))
            .map((window) => ({ start: wholeTicksOf(window.start)!, end: wholeTicksOf(window.end)! }));
        return ruleSentenceOf({ ...override, ranges: valid }, {
            itemLabel,
            cycle_ticks: timing.cycle_ticks,
            invalid_windows: ranges.flatMap((window, i) => (withProblem(i) && !blank(window) ? [i + 1] : [])),
        });
    }, [mode, override, ranges, problem_map, id_prefix, itemLabel, timing.cycle_ticks]);

    // a layout effect, so that the host knows of a change before it handles the next key (an Esc right after a click)
    useLayoutEffect(() => {
        onDraftChange?.({ draft, override, changed, problems });
    }, [draft, override, changed, problems, onDraftChange]);

    useEffect(() => {
        const target = focus_after_render.current;
        if (target === null) return;
        focus_after_render.current = null;
        if (target === 'copy-select') copy_select_ref.current?.focus();
        else document.getElementById(target)?.focus();
    });

    const conditions_heading_id = `${id_prefix}-conditions`;
    const sentence_id = `${id_prefix}-sentence`;
    const legend_id = `${id_prefix}-legend`;
    const copy_question_id = `${id_prefix}-copy-question`;
    const copy_replace_id = `${id_prefix}-copy-replace`;

    const handleAddRange = () => {
        focus_after_render.current = ruleFieldId(id_prefix, 'start', ranges.length);
        setRanges([...ranges, { ...EMPTY_WINDOW }]);
    };

    const handleRemoveRange = (index: number) => {
        if (ranges.length > 1) {
            // the focus goes to the window before, or to the one that takes this one's place
            focus_after_render.current = ruleFieldId(id_prefix, 'start', Math.max(0, index - 1));
            setRanges(ranges.filter((_, i) => i !== index));
        }
    };

    const handleUpdateRange = (index: number, field: 'start' | 'end', value: string) => {
        setRanges(ranges.map((range, i) => (i === index ? { ...range, [field]: value } : range)));
    };

    const handleUseClockWindows = () => {
        if (!planned || timing.window_cycle_ticks === null) return;
        setRanges(draftWindowsOf(planned));
        setWindowCycleDuration(`${timing.window_cycle_ticks}`);
    };

    const handleSave = () => {
        if (problems.length > 0) {
            setSaveRefused(true);
            touchAll(problems.map((p) => p.field_id));
            document.getElementById(problems[0].field_id)?.focus();
            announce(blockedSummaryOf(problems));
            return;
        }
        onSave?.(override);
    };

    const handleApplyTemplate = (template_rule_set: RuleSet, template_release: RuleSet | undefined, template_name: string, replaced: boolean) => {
        setRuleSet(template_rule_set);
        if (template_release) {
            setLatchEnabled(true);
            setReleaseCondition(template_release);
        } else {
            setLatchEnabled(false);
            setReleaseCondition(undefined);
        }
        focus_after_render.current = conditions_heading_id;
        announce(replaced ? templateReplaced(template_name) : templateApplied(template_name));
    };

    const applyCopy = (option: CopyFromOption) => {
        const copied = option.override;
        setMode(copied.mode);
        if (copied.mode === EnableControlMode.CLOCKED) {
            setRanges(copied.ranges.length > 0 ? draftWindowsOf(copied.ranges) : [{ ...EMPTY_WINDOW }]);
            setWindowCycleDuration(copied.window_cycle_ticks?.toString() || '');
        } else if (copied.mode === EnableControlMode.CONDITIONAL) {
            setRuleSet(copied.rule_set || createDefaultRuleSet());
            setLatchEnabled(!!copied.latch);
            setReleaseCondition(copied.latch?.release);
        }
        announce(COPIED(option.label));
    };

    // a rule of the player's own is replaced only after they confirm; Auto has nothing to lose
    const handleCopyFrom = (option: CopyFromOption) => {
        if (mode === EnableControlMode.AUTO) {
            applyCopy(option);
        } else {
            focus_after_render.current = copy_replace_id;
            setCopyCandidate(option);
        }
    };

    const handleClear = () => {
        onSave?.(undefined);
    };

    const has_override = current_override && current_override.mode !== EnableControlMode.AUTO;
    // a drill can't run a Conditional rule (the engine needs an inserter for it); a stored one stays pickable, with its
    // problem, so that the player sees what it is
    const conditional_off = entity_type === 'drill' && current_override?.mode !== EnableControlMode.CONDITIONAL;
    const mode_problems: Partial<Record<EnableControlMode, RuleProblem>> = { [EnableControlMode.CONDITIONAL]: shown_problems.get(mode_id) };

    const rule_window_cycle = mode === EnableControlMode.CLOCKED ? ruleWindowCycleOf(draft, timing) : null;
    const reference = planned && rule_window_cycle === timing.window_cycle_ticks ? planned : null;
    const strip_windows = override?.mode === EnableControlMode.CLOCKED
        ? ranges
            .map((window, i) => ({ window, i }))
            .filter(({ i }) => !problem_map.has(ruleFieldId(id_prefix, 'start', i)) && !problem_map.has(ruleFieldId(id_prefix, 'end', i)))
            .map(({ window }) => ({ start: wholeTicksOf(window.start)!, end: wholeTicksOf(window.end)! }))
        : [];
    const repeat_problem = shown_problems.get(ruleFieldId(id_prefix, 'repeat'));

    return (
        <FullscreenProvider value={is_fullscreen}>
            {/* a field that loses focus shows its problem from then on (focusout bubbles to here) */}
            <Box onBlur={(e) => { if (e.target.id) touchAll([e.target.id]); }}>
                {/* Copy From dropdown */}
                {copy_from_options.length > 0 && (
                    <Box sx={{ mb: 3 }}>
                        <SelectField label={`Copy from another ${entity_type}`} input_ref={copy_select_ref} placeholder="Select a rule to copy..."
                            start_adornment={<ContentCopy sx={{ mr: 1, color: 'action.active' }} fontSize="small" />} sx={{ minWidth: 250, maxWidth: '100%' }}
                            options={copy_from_options.map((_, index) => `${index}`)} onChange={index => handleCopyFrom(copy_from_options[Number(index)])}
                            renderOption={index => { const option = copy_from_options[Number(index)]; return <OptionWithNote label={option.label}
                                note={<>{ENABLE_MODE_LABELS[option.override.mode]}{option.override.mode === EnableControlMode.CONDITIONAL && option.override.latch && ' (latched)'}</>} />; }} />
                        {copy_candidate && (
                            <Box
                                role="group"
                                aria-labelledby={copy_question_id}
                                data-copy-step=""
                                sx={{ mt: 1.5, p: 1.5, border: 1, borderColor: 'divider', borderRadius: 1 }}
                            >
                                <Typography id={copy_question_id} variant="body2">
                                    {copyFromQuestion(copy_candidate.label, describeEnableRule(copy_candidate.override).summary)}
                                </Typography>
                                <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end', mt: 1.5 }}>
                                    <Button
                                        color="inherit"
                                        onClick={() => {
                                            focus_after_render.current = 'copy-select';
                                            setCopyCandidate(null);
                                        }}
                                    >
                                        Cancel
                                    </Button>
                                    <Button
                                        id={copy_replace_id}
                                        variant="contained"
                                        color="secondary"
                                        onClick={() => {
                                            applyCopy(copy_candidate);
                                            setCopyCandidate(null);
                                            focus_after_render.current = sentence_id;
                                        }}
                                    >
                                        {BUTTON_NAMES.replaceRule}
                                    </Button>
                                </Box>
                            </Box>
                        )}
                    </Box>
                )}

                <FormControl component="fieldset" fullWidth>
                    <FormLabel component="legend" id={legend_id} sx={{ mb: 1 }}>
                        {RULE_COPY.legend(entity_type)}
                    </FormLabel>
                    <RadioGroup
                        aria-labelledby={legend_id}
                        value={mode}
                        onChange={(e) => setMode(e.target.value as EnableControlMode)}
                    >
                        {MODES.map((m) => {
                            const off = m === EnableControlMode.CONDITIONAL && conditional_off;
                            const problem = mode_problems[m];
                            const caption_id = `${id_prefix}-mode-${m}-caption`;
                            return (
                                <FormControlLabel
                                    key={m}
                                    value={m}
                                    disabled={off}
                                    control={
                                        <Radio
                                            id={modeFieldId(id_prefix, m)}
                                            slotProps={{ input: { 'aria-describedby': caption_id } }}
                                        />
                                    }
                                    label={
                                        <Box>
                                            <Typography variant="body1">{ENABLE_MODE_LABELS[m]}</Typography>
                                            <Typography
                                                id={caption_id}
                                                variant="caption"
                                                color={problem ? 'error' : 'text.secondary'}
                                                sx={{ display: 'block' }}
                                            >
                                                {problem ? problem.text : off ? DRILL_NO_CONDITIONAL : MODE_DESCRIPTIONS[m]}
                                            </Typography>
                                        </Box>
                                    }
                                    sx={{ mb: 1, alignItems: 'flex-start' }}
                                />
                            );
                        })}
                    </RadioGroup>
                </FormControl>

                {/* the rule in words, and what of it reaches the blueprint: plain text, read when reached */}
                <Box sx={{ mt: 2 }} data-rule-preview="">
                    <Typography variant="caption" color="text.secondary" component="div">{RULE_COPY.sentenceLabel}</Typography>
                    <Typography variant="body1" id={sentence_id} tabIndex={-1} data-rule-sentence="" sx={{ outline: 'none' }}>
                        {sentence}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>{RULE_COPY.blueprintLabel}</Typography>
                    <Typography variant="body2" color="text.secondary" data-rule-blueprint="">
                        {blueprintNoteOf(mode, entity_type)}
                    </Typography>
                </Box>

                {/* CLOCKED mode fields */}
                {mode === EnableControlMode.CLOCKED && (
                    <Box sx={{ mt: 3, pl: { xs: 0, sm: 4 } }}>
                        <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
                            Enable windows
                        </Typography>
                        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }} data-rule-period="">
                            {windowCycleLineOf(timing)}
                        </Typography>

                        {ranges.map((range, index) => {
                            const n = index + 1;
                            const start_id = ruleFieldId(id_prefix, 'start', index);
                            const end_id = ruleFieldId(id_prefix, 'end', index);
                            const start_problem = shown_problems.get(start_id);
                            const end_problem = shown_problems.get(end_id);
                            // narrower fields at phone width, and the End field keeps its remove button beside it
                            const field_sx = { width: { xs: 104, sm: 130 } };
                            return (
                                <Box key={index} sx={{ display: 'flex', gap: { xs: 1, sm: 1.5 }, alignItems: 'flex-start', flexWrap: 'wrap', mb: 1.5 }}>
                                    <NumberField
                                        id={start_id}
                                        label="Start tick"
                                        draft={{ text: range.start, onChange: text => handleUpdateRange(index, 'start', text) }}
                                        size="small"
                                        sx={field_sx}
                                        error={start_problem !== undefined}
                                        helper_text={start_problem?.text}
                                        min={0} inputMode="numeric" input_aria_label={windowFieldName('start', n)}
                                    />
                                    <Typography variant="body2" color="text.secondary" sx={{ pt: 1 }}>to</Typography>
                                    <Box sx={{ display: 'flex', gap: { xs: 0.5, sm: 1.5 }, alignItems: 'flex-start' }}>
                                        <NumberField
                                            id={end_id}
                                            label="End tick"
                                            draft={{ text: range.end, onChange: text => handleUpdateRange(index, 'end', text) }}
                                            size="small"
                                            sx={field_sx}
                                            error={end_problem !== undefined}
                                            helper_text={end_problem?.text}
                                            min={0} inputMode="numeric" input_aria_label={windowFieldName('end', n)}
                                        />
                                        <IconButton
                                            onClick={() => handleRemoveRange(index)}
                                            disabled={ranges.length <= 1}
                                            size="small"
                                            color="error"
                                            aria-label={removeRangeName(n)}
                                            sx={{ mt: 0.5 }}
                                        >
                                            <Delete fontSize="small" />
                                        </IconButton>
                                    </Box>
                                </Box>
                            );
                        })}

                        <Button color="inherit" startIcon={<Add />} onClick={handleAddRange} size="small">
                            Add enable window
                        </Button>

                        {planned ? (
                            <Box sx={{ mt: 2 }}>
                                <Button variant="outlined" color="inherit" size="small" onClick={handleUseClockWindows}>
                                    {BUTTON_NAMES.useClockWindows}
                                </Button>
                                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }} data-rule-planned="">
                                    {plannedCaption(entity_name, planned)}
                                </Typography>
                            </Box>
                        ) : timing.from === 'results' && timing.window_cycle_ticks !== null && Number.isInteger(timing.window_cycle_ticks) ? (
                            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }} data-rule-planned="">
                                {noPlannedCaption(entity_name)}
                            </Typography>
                        ) : null}

                        {rule_window_cycle !== null && (
                            <RuleWindowCycleStrip window_cycle_ticks={rule_window_cycle} windows={strip_windows} reference={reference} />
                        )}

                        <Box sx={{ mt: 3 }}>
                            <NumberField
                                id={ruleFieldId(id_prefix, 'repeat')}
                                label={REPEAT_LABEL}
                                draft={{ text: window_cycle_duration, onChange: setWindowCycleDuration }}
                                size="small"
                                sx={{ width: 240, maxWidth: '100%' }}
                                error={repeat_problem !== undefined}
                                helper_text={repeat_problem?.text ?? repeatHelper(timing.cycle_ticks)}
                                min={1} inputMode="numeric"
                            />
                            {warnings.map((warning) => (
                                <Box key={warning} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', mt: 1 }} data-rule-warning="">
                                    <WarningAmber fontSize="small" sx={{ color: 'warning.main' }} aria-hidden />
                                    <Typography variant="body2" color="warning.main">{warning}</Typography>
                                </Box>
                            ))}
                        </Box>
                    </Box>
                )}

                {/* CONDITIONAL mode fields */}
                {mode === EnableControlMode.CONDITIONAL && (
                    <Box sx={{ mt: 3, pl: { xs: 0, sm: 2 } }}>
                        {/* the templates read an inserter's ends; a drill's stored Conditional rule gets none */}
                        {entity_type === 'inserter' && <QuickTemplateSelect
                            source_type={source_type}
                            sink_type={sink_type}
                            moved_items={moved_items}
                            available_items={available_items}
                            stack_size={stack_size}
                            rule_set={rule_set}
                            latch_enabled={latch_enabled}
                            id_prefix={id_prefix}
                            onApply={handleApplyTemplate}
                        />}

                        <Typography
                            variant="subtitle2"
                            component="h3"
                            id={conditions_heading_id}
                            tabIndex={-1}
                            sx={{ mb: 2, outline: 'none' }}
                        >
                            Conditions
                        </Typography>

                        <RuleSetEditor
                            rule_set={rule_set}
                            onChange={setRuleSet}
                            available_items={available_items}
                            source_type={source_type}
                            sink_type={sink_type}
                            path="rule"
                            id_prefix={id_prefix}
                            problems={shown_problems}
                        />

                        <LatchConfigEditor
                            enabled={latch_enabled}
                            release_condition={release_condition}
                            onToggle={setLatchEnabled}
                            onReleaseChange={setReleaseCondition}
                            available_items={available_items}
                            source_type={source_type}
                            sink_type={sink_type}
                            entity_type={entity_type}
                            id_prefix={id_prefix}
                            problems={shown_problems}
                        />
                    </Box>
                )}

                {/* Action buttons */}
                {!hide_actions && (
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 1, pt: 3, mt: 1 }}>
                        <Box>
                            {has_override && (
                                <Button onClick={handleClear} color="error">
                                    Clear rule
                                </Button>
                            )}
                        </Box>
                        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            {save_refused && problems.length > 0 && (
                                <Typography variant="body2" color="error" data-rule-blocked="">
                                    {blockedSummaryOf(problems)}
                                </Typography>
                            )}
                            {onCancel && <Button onClick={onCancel} color="inherit">Cancel</Button>}
                            <Button onClick={handleSave} variant="contained" color="secondary">
                                Save
                            </Button>
                        </Box>
                    </Box>
                )}
            </Box>
        </FullscreenProvider>
    );
}

// ---- Modal wrapper (used by InsertersForm, DrillsForm etc.) ----

function EnableControlModalContent({
    onClose,
    entity_type,
    entity_id,
    entity_label,
    current_override,
    apply_unchanged = false,
    onSave,
    source_type,
    sink_type,
    available_items,
    stack_size,
    moved_items,
    copy_from_options,
}: Omit<EnableControlModalProps, 'open'>) {
    const [is_fullscreen, setIsFullscreen] = useState(false);
    const [form_state, setFormState] = useState<EnableControlFormState | null>(null);
    const [confirm_open, setConfirmOpen] = useState(false);

    // Esc and the X ask first when the rule was changed; Cancel is an explicit discard. A Save that changes nothing
    // closes like Cancel. A mixed bulk selection explicitly applies its initial Auto draft through applyUnchanged.
    const requestClose = () => {
        if (form_state?.changed) {
            setConfirmOpen(true);
        } else {
            onClose();
        }
    };

    return (
        <>
            <EditingDialog
                open
                // a click outside does nothing, so a half-built rule is not lost to a stray click
                onClose={(_event, reason) => {
                    if (reason === 'backdropClick') return;
                    requestClose();
                }}
                maxWidth={is_fullscreen ? false : 'md'}
                fullWidth
                fullScreen={is_fullscreen}
                // named by the heading and the entity, not by the title bar with its buttons: "Enable control override Inserter 1"
                aria-labelledby="enable-control-title enable-control-entity"
            >
                <DialogTitle component="div" id="enable-control-bar" sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Box>
                        <Typography variant="h6" component="h2" id="enable-control-title">Enable control override</Typography>
                        <Typography variant="body2" color="text.secondary" id="enable-control-entity">{entity_label}</Typography>
                    </Box>
                    <Box sx={{ display: 'flex', flexShrink: 0 }}>
                        <Tooltip title={is_fullscreen ? BUTTON_NAMES.exitFullscreen : BUTTON_NAMES.fullscreen}>
                            <IconButton
                                onClick={() => setIsFullscreen(!is_fullscreen)}
                                aria-label={is_fullscreen ? BUTTON_NAMES.exitFullscreen : BUTTON_NAMES.fullscreen}
                            >
                                {is_fullscreen ? <FullscreenExit /> : <Fullscreen />}
                            </IconButton>
                        </Tooltip>
                        <IconButton onClick={requestClose} edge="end" aria-label={BUTTON_NAMES.close}>
                            <Close />
                        </IconButton>
                    </Box>
                </DialogTitle>
                <DialogContent dividers>
                    <EnableControlFormContent
                        entity_type={entity_type}
                        entity_id={entity_id}
                        current_override={current_override}
                        onSave={(override) => {
                            if (apply_unchanged || enableControlOverrideChanged(override, current_override)) onSave(override);
                            onClose();
                        }}
                        onCancel={onClose}
                        onDraftChange={setFormState}
                        is_fullscreen={is_fullscreen}
                        source_type={source_type}
                        sink_type={sink_type}
                        available_items={available_items}
                        stack_size={stack_size}
                        moved_items={moved_items}
                        copy_from_options={copy_from_options}
                    />
                </DialogContent>
            </EditingDialog>
            <DiscardChangesDialog
                open={confirm_open}
                title={`Discard changes to ${entity_label}'s rule?`}
                onKeepEditing={() => setConfirmOpen(false)}
                onDiscard={() => {
                    setConfirmOpen(false);
                    onClose();
                }}
            />
        </>
    );
}

export function EnableControlModal({ open, ...props }: EnableControlModalProps) {
    if (!open) return null;
    return <EnableControlModalContent {...props} />;
}
