import { Box, Button, Typography } from '@mui/material';
import { isItemRef, OUTPUT_END_ANSWERS, type ItemRef, type LayoutEdit, type OutputEndAnswer, type RecipeRef } from 'clock-generator/light';
import { ConfirmationChoiceField, LaneRateField, LaneSharingField } from '@/components/LaneFactFields';
import { GameName } from '@/controls/GameName';
import { ItemPickerField, ItemPickerSuggestions } from '@/controls/ItemPickerField';
import { useGameNames } from '@/hooks/useGameNames';
import {
    ANOTHER_ITEM, FOUND_IN_BLUEPRINT, laneFeedConflictText, laneFeedName, NOTHING, OUTPUT_END_ANSWER_TEXT,
    outsideFeedText, PICK_AN_ITEM, POSSIBLE_ITEMS, questionText, SHARING_ANSWER_TEXT, SUGGESTED_FUEL,
} from '@/utils/blueprintPaste';
import { MINED_NO_QUALITY } from '@/utils/minedItems';
import { useBuildEditor } from '../editorPart';
import { LookOnly } from '../LookOnly';
import { answerEdit } from '../model/facts';
import { stateEdit } from '../model/statements';
import { ProblemLinkedText } from './EntityLink';
import { beltConflictHeading, conflictValueText } from './formatConflict';
import { questionEntityNumber, type QuestionEntry } from './questionState';

const OUTPUT_END_OPTIONS: readonly { value: OutputEndAnswer; label: string }[] = OUTPUT_END_ANSWERS.map(value => ({ value, label: OUTPUT_END_ANSWER_TEXT[value] }));

type QuestionMarkState = 'open' | 'default' | 'outside' | 'conflict';

const STATE_TEXT: Record<QuestionMarkState, { mark: string; text: string }> = {
    open: { mark: '○', text: 'Open' },
    default: { mark: '◇', text: 'Default' },
    outside: { mark: '◇', text: 'Outside section' },
    conflict: { mark: '!', text: 'Conflict' },
};

const STATE_COLOUR: Partial<Record<QuestionMarkState, string>> = { conflict: 'error.main', open: 'warning.main' };

/** The state of a value: its mark beside its word, both shown, the mark hidden from the screen reader */
function StateMark({ state }: { state: QuestionMarkState }) {
    const { mark, text } = STATE_TEXT[state];
    return <Box component="span" data-state={state} sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', minWidth: 92, color: STATE_COLOUR[state] ?? 'text.secondary' }}>
        <span aria-hidden="true">{mark}</span><Typography variant="body2" component="span">{text}</Typography>
    </Box>;
}

/** The text of a value where it is a word answer, else undefined: an item is never a word */
function wordValue(value: string | number | ItemRef | null | undefined): string | undefined {
    return value === undefined || value === null || isItemRef(value) ? undefined : String(value);
}

interface QuestionCardProps {
    question: QuestionEntry;
    item_names: readonly string[];
    mined_item_names: readonly string[];
    onAnswer: (edit: LayoutEdit) => void;
}

/** One open question beside the picture: clickable entity heading, state mark, and shared input controls */
export function QuestionCard({ question, item_names, mined_item_names, onAnswer }: QuestionCardProps) {
    const editor = useBuildEditor();
    const { itemLabel } = useGameNames();
    const entity_number = questionEntityNumber(question);
    const entity_present = editor.entityOf(entity_number) !== null;
    const read_only = editor.view === 'diagram';
    const has_conflict = question.kind === 'lane-item' && question.feed_conflict !== undefined;
    const state: QuestionMarkState = has_conflict
        ? 'conflict'
        : question.blocks
            ? 'open'
            : question.kind === 'circuit-recipe'
                ? 'outside'
                : 'default';

    const title = question.kind === 'circuit-recipe'
        ? `${question.label} recipe`
        : question.kind === 'belt-conflict'
            ? beltConflictHeading(question)
            : questionText(question, itemLabel);
    const subject_label = question.kind === 'circuit-recipe' ? question.label : question.subject.label;

    const controls = entity_present
        ? <QuestionControls question={question} title={title} item_names={item_names} mined_item_names={mined_item_names} onAnswer={onAnswer} />
        : null;

    return <Box role="group" tabIndex={-1} aria-label={title} data-layout-question={question.key} data-blocking={question.blocks ? 'true' : 'false'}
        sx={{
            display: 'flex', flexDirection: 'column', gap: 0.75, px: 1.5, py: 1,
            borderBottom: '1px solid var(--studio-frame)',
            borderLeft: '3px solid',
            borderLeftColor: has_conflict ? 'error.main' : question.blocks ? 'var(--studio-warning)' : 'info.main',
            bgcolor: question.blocks ? 'var(--studio-row)' : 'var(--studio-panel)',
            outline: 'none',
            '&:focus': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'var(--studio-pulse)', outlineOffset: '-2px' },
        }}>
        <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
                <ProblemLinkedText text={title} names={[{ name: subject_label, entity: { entity_number } }]} />
            </Typography>
            <StateMark state={state} />
        </Box>
        {!question.blocks && question.kind === 'circuit-recipe' && <Typography variant="caption" color="textSecondary">
            Outside the chosen section. Does not stop Generate.
        </Typography>}
        {!question.blocks && question.kind === 'output-end' && (() => {
            const word = wordValue(question.default_answer);
            const fallback = OUTPUT_END_ANSWERS.find(answer => answer === word);
            return fallback === undefined ? null : <Typography variant="caption" color="textSecondary">
                Does not stop Generate. Default in use: {OUTPUT_END_ANSWER_TEXT[fallback]}.
            </Typography>;
        })()}
        {read_only
            ? <LookOnly hint="The Diagram only shows these. Answer them in List or Layout.">{controls}</LookOnly>
            : controls}
    </Box>;
}

function QuestionControls({ question, title, item_names, mined_item_names, onAnswer }: {
    question: QuestionEntry;
    title: string;
    item_names: readonly string[];
    mined_item_names: readonly string[];
    onAnswer: (edit: LayoutEdit) => void;
}) {
    const editor = useBuildEditor();
    const { itemLabel } = useGameNames();

    if (question.kind === 'circuit-recipe') {
        const entity = editor.entityOf(question.entity_number);
        const value = entity?.kind === 'machine' ? entity.stated.recipe ?? null : null;
        const suggested = question.blueprint_recipe !== undefined && question.options.includes(question.blueprint_recipe.name)
            ? [question.blueprint_recipe]
            : [];
        const answerRecipe = (recipe: RecipeRef) => onAnswer(stateEdit([question.entity_number], { recipe }));
        const prompt = !question.blocks
            ? null
            : editor.facts.chosen !== null
                ? 'The circuit sets this machine’s recipe in game, and its answer can affect the chosen section. Choose a fixed recipe for the clock.'
                : 'The circuit sets this machine’s recipe in game. Choose a fixed recipe for the clock.';
        return <Box sx={{ display: 'flex', flexDirection: 'column', gap: suggested.length > 0 ? 1 : 0.5 }}>
            {prompt !== null && <Typography variant="caption" color="textSecondary">{prompt}</Typography>}
            {suggested.length > 0 && <ItemPickerSuggestions labelled recipe options={suggested} value={value} onChange={answerRecipe} />}
            <ItemPickerField kind="recipe" label={title} input_aria_label={title} options={question.options}
                priority={suggested.length > 0 ? { label: FOUND_IN_BLUEPRINT, items: suggested } : undefined}
                value={value} sx={{ width: '100%', maxWidth: 320 }}
                onChange={recipe => { if (recipe !== null) answerRecipe(recipe); }} />
        </Box>;
    }

    if (question.kind === 'belt-conflict') {
        return <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center' }}>
            {question.values.map((entry, index) => {
                const label = conflictValueText(question.field, entry.value, itemLabel);
                return <Button key={index} size="small" variant="outlined" color="inherit" sx={{ textTransform: 'none' }}
                    onClick={() => onAnswer(answerEdit(question, entry.value))}>
                    {label}
                </Button>;
            })}
            <Button size="small" variant="text" color="inherit" sx={{ textTransform: 'none' }}
                onClick={() => onAnswer(answerEdit(question, undefined))}>
                Clear
            </Button>
        </Box>;
    }

    if (question.kind === 'lane-sharing') {
        return <LaneSharingField value={undefined} owner_name={title} confirmation={SHARING_ANSWER_TEXT}
            onChange={answer => { if (answer !== undefined) onAnswer(answerEdit(question, answer)); }} />;
    }

    if (question.kind === 'output-end') {
        const default_word = wordValue(question.default_answer);
        const fallback = OUTPUT_END_ANSWERS.find(answer => answer === default_word);
        return <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, alignItems: 'flex-start' }}>
            <ConfirmationChoiceField value={fallback} options={OUTPUT_END_OPTIONS} owner_name={title}
                default_state={fallback === undefined ? undefined : { value: fallback, active: true }}
                onChange={answer => onAnswer(answerEdit(question, answer))} />
            {fallback !== undefined && <Button size="small" variant="text" color="inherit" sx={{ textTransform: 'none', px: 0.75 }}
                onClick={() => onAnswer(answerEdit(question, fallback))}>
                Keep default
            </Button>}
        </Box>;
    }

    if (question.kind === 'lane-export') {
        return <LaneRateField label="Items a second" mode="positive" sx={{ width: 170, maxWidth: '100%' }} input_aria_label={title}
            value={undefined} onChange={value => { if (value !== undefined) onAnswer(answerEdit(question, value)); }} />;
    }

    // drill-ore or lane-item
    const candidates = question.candidates.filter(isItemRef);
    const drill = question.kind === 'drill-ore';
    const outside = outsideFeedText(question);
    const conflict = question.kind === 'lane-item' ? question.feed_conflict : undefined;
    const entity = editor.entityOf(question.subject.entity_number);
    const stated_item = !drill && entity !== null
        ? editor.facts.beltOf(entity)?.lanes[(question.subject.lane ?? 1) - 1].stated.item?.[0]?.value
        : undefined;
    const conflict_number = conflict?.source === 'inserter' ? (editor.entityOf(conflict.entity_number)?.id ?? conflict.entity_number) : conflict?.entity_number;
    const said_conflict = conflict && conflict_number !== undefined ? { ...conflict, entity_number: conflict_number } : undefined;

    return <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        {outside !== undefined && <Typography variant="body2" sx={{ flexBasis: '100%' }}>{outside}</Typography>}
        <ItemPickerSuggestions labelled options={candidates} value={null}
            conflict={conflict && isItemRef(stated_item) ? stated_item : null}
            onChange={item => onAnswer(answerEdit(question, item))}
            nothing={drill ? undefined : { label: NOTHING, selected: false, conflict: conflict !== undefined && stated_item === null, onChoose: () => onAnswer(answerEdit(question, null)) }} />
        {question.suggested_fuel !== undefined && <Typography variant="caption" color="textSecondary" sx={{ flexBasis: '100%' }}>
            {SUGGESTED_FUEL} · <GameName id={question.suggested_fuel} icon_size={16} />
        </Typography>}
        <ItemPickerField label={outside === undefined && candidates.length > 0 ? ANOTHER_ITEM : PICK_AN_ITEM} input_aria_label={title} value={null}
            sx={{ width: candidates.length > 0 ? 220 : 280, maxWidth: '100%' }}
            priority={{ label: question.reason === 'fuel' ? POSSIBLE_ITEMS : FOUND_IN_BLUEPRINT, items: candidates }}
            options={[...new Set([...candidates.map(item => item.name), ...(drill ? mined_item_names : item_names)])]} clearable={false}
            no_quality={drill ? MINED_NO_QUALITY : undefined}
            onChange={item => { if (item !== null) onAnswer(answerEdit(question, item)); }} />
        {conflict && said_conflict && <Typography role="alert" variant="body2" color="error" sx={{ flexBasis: '100%' }}>
            {conflict.both_reach
                ? laneFeedConflictText(said_conflict, itemLabel)
                : <ProblemLinkedText text={laneFeedConflictText(said_conflict, itemLabel)} names={[{ name: laneFeedName(said_conflict), entity: { entity_number: conflict.entity_number } }]} />}
        </Typography>}
    </Box>;
}
