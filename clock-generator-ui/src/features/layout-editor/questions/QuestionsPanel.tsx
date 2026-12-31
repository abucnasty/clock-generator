import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent } from 'react';
import { Box, Button, Chip, Typography } from '@mui/material';
import { ActionLink } from '@/controls/ActionLink';
import type { ItemRef, LayoutEdit } from 'clock-generator/light';
import { useConfigurationActions, useConfigurationState } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import { useAnnounce } from '@/hooks/useMessages';
import { NOTES_HEADING, PLEASE_CHECK, questionText } from '@/utils/blueprintPaste';
import { mentionsIn } from '@/utils/entityMentions';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { countOf } from '@/utils/undoSnapshot';
import { useBuildEditor } from '../editorPart';
import { EntityLinkButton, LinkedText } from './EntityLink';
import { beltConflictHeading } from './formatConflict';
import { QuestionCard } from './QuestionCard';
import {
    allQuestionsOf, collectIssues, partitionQuestions, snapshotQuestions,
    type GroundPickupItem, type IssueItem, type QuestionEntry,
} from './questionState';
import { clearPendingReveal, getPendingReveal, subscribeRevealQuestion, type RevealRequest } from './revealBus';

const QUESTIONS_PAGE = 5;
const PROBLEMS_PAGE = 5;
const GROUND_PAGE = 5;
const NOTES_PAGE = 50;

const GROUND_ACTION: Record<GroundPickupItem['end'], string> = {
    pickup: 'picks up from the ground',
    drop: 'drops onto the ground',
    both: 'picks up from and drops onto the ground',
};

function questionAnnouncementTitle(question: QuestionEntry, itemLabel: (item: ItemRef) => string): string {
    if (question.kind === 'circuit-recipe') return `${question.label} recipe`;
    if (question.kind === 'belt-conflict') return beltConflictHeading(question);
    return questionText(question, itemLabel);
}

/** Tracks the open and pending questions across edits and reads without showing an answered question as open */
function useOpenQuestions() {
    const { facts, entityOf } = useBuildEditor();
    const all_questions = useMemo(() => allQuestionsOf(facts, entityOf), [facts, entityOf]);
    // snapshot of stated values captured each time a current read arrives
    const [snapshot, setSnapshot] = useState<{ facts_questions: typeof facts.questions; missing: readonly number[]; map: ReadonlyMap<string, string> } | null>(null);
    let active_snapshot = snapshot;
    if (
        facts.read_state === 'current'
        && (snapshot === null || snapshot.facts_questions !== facts.questions || snapshot.missing !== facts.blockers.missing_circuit_recipes)
    ) {
        active_snapshot = {
            facts_questions: facts.questions,
            missing: facts.blockers.missing_circuit_recipes,
            map: snapshotQuestions(all_questions, entityOf, facts.beltOf),
        };
        setSnapshot(active_snapshot);
    }
    const read_snapshot = useMemo(() => active_snapshot?.map ?? new Map<string, string>(), [active_snapshot]);
    return useMemo(() => partitionQuestions(all_questions, facts, entityOf, read_snapshot), [all_questions, facts, entityOf, read_snapshot]);
}

function IssueRow({ item, onGoTarget }: { item: IssueItem; onGoTarget: (target: NonNullable<IssueItem['target']>) => void }) {
    const { entityOf } = useBuildEditor();
    const matches = useMemo(
        () => mentionsIn(item.text, item.mentions, item.extra_mention),
        [item.text, item.extra_mention, item.mentions],
    );
    const has_mentions = matches.some(
        ({ entity }) => entityOf('entity_number' in entity ? entity.entity_number : entity.line) !== null,
    );
    const has_target_link = !has_mentions && item.target !== null && item.target.kind.startsWith('target-');
    const border_colour = item.severity === 'error' ? 'error.main' : item.severity === 'warning' ? 'var(--studio-warning)' : 'info.main';
    return <Box component="li" data-layout-issue={item.key} sx={{
        display: 'flex', alignItems: 'baseline', gap: 0.75, flexWrap: 'wrap',
        px: 1.5, py: 0.75, borderBottom: '1px solid var(--studio-frame)', borderLeft: '3px solid', borderLeftColor: border_colour,
    }}>
        <Typography variant="body2" component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>
            {has_target_link && item.target !== null
                ? <ActionLink variant="inherit" color="inherit" sx={{ textAlign: 'left' }} onClick={() => onGoTarget(item.target!)}>{item.text}</ActionLink>
                : <LinkedText text={item.text} matches={matches} />}
        </Typography>
        {item.please_check && <Chip size="small" label={PLEASE_CHECK} color="warning" variant="outlined" />}
    </Box>;
}

/** Questions, problems, ground-pickup notes and warnings beside the picture */
function QuestionsBody({ empty_text }: { empty_text: string | null }) {
    const editor = useBuildEditor();
    const { config, validation_issues, item_names_composite, mined_item_names } = useConfigurationState();
    const { goToTarget } = useConfigurationActions();
    const { itemLabel } = useGameNames();
    const announce = useAnnounce();

    const { open: open_questions, pending: pending_questions } = useOpenQuestions();
    const { problems, ground_notes, unused_notes, notes_and_warnings } = useMemo(() => collectIssues({
        entities: editor.entities,
        entityOf: editor.entityOf,
        facts: editor.facts,
        validation_issues,
        setpoint: config.setpoint,
        itemLabel,
    }), [editor.entities, editor.entityOf, editor.facts, validation_issues, config.setpoint, itemLabel]);

    // Announce newly arrived open questions politely to screen readers
    const seen_keys = useRef<ReadonlySet<string> | null>(null);
    useEffect(() => {
        const current_keys = new Set(open_questions.map(question => question.key));
        if (seen_keys.current === null) {
            seen_keys.current = current_keys;
            return;
        }
        const arrived = open_questions.filter(question => !seen_keys.current!.has(question.key));
        seen_keys.current = current_keys;
        if (arrived.length === 0) return;
        const first = questionAnnouncementTitle(arrived[0], itemLabel);
        announce(arrived.length === 1 ? `New question: ${first}` : `${arrived.length} new questions, first: ${first}`);
    }, [open_questions, itemLabel, announce]);

    const [questions_limit, setQuestionsLimit] = useState(QUESTIONS_PAGE);
    const [reveal, setReveal] = useState<RevealRequest | null>(() => getPendingReveal());
    const scrolled_seq = useRef<number | null>(null);
    useEffect(() => subscribeRevealQuestion(request => setReveal(request)), []);
    const [problems_limit, setProblemsLimit] = useState(PROBLEMS_PAGE);
    const [ground_limit, setGroundLimit] = useState(GROUND_PAGE);
    const [notes_open, setNotesOpen] = useState(false);
    const [notes_limit, setNotesLimit] = useState(NOTES_PAGE);

    const revealed_index = reveal === null ? -1 : open_questions.findIndex(question => question.key === reveal.key);
    if (revealed_index >= questions_limit) setQuestionsLimit(revealed_index + 1);
    const effective_questions_limit = revealed_index >= 0 ? Math.max(questions_limit, revealed_index + 1) : questions_limit;
    useEffect(() => {
        if (reveal === null) return;
        if (revealed_index < 0) {
            if (editor.facts.read_state === 'current') clearPendingReveal(reveal.seq);
            return;
        }
        if (scrolled_seq.current === reveal.seq) return;
        const el = [...document.querySelectorAll<HTMLElement>('[data-layout-question]')].find(node => node.getAttribute('data-layout-question') === reveal.key);
        if (el !== undefined) {
            scrolled_seq.current = reveal.seq;
            el.focus({ preventScroll: true });
            el.scrollIntoView({ block: 'center' });
            clearPendingReveal(reveal.seq);
        }
    }, [reveal, revealed_index, editor.facts.read_state]);

    const updating = editor.facts.read_state === 'reading' && pending_questions.length > 0;
    const total_notes = unused_notes.length + notes_and_warnings.length;
    const has_anything = open_questions.length > 0 || updating || problems.length > 0 || ground_notes.length > 0 || total_notes > 0;
    const focused_in_panel = useRef(false);
    const onPanelFocus = () => { focused_in_panel.current = true; };
    const onPanelBlur = (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) focused_in_panel.current = false;
    };
    useLayoutEffect(() => {
        if (has_anything || empty_text !== null || !focused_in_panel.current) return;
        focused_in_panel.current = false;
        const active = document.activeElement;
        if (active === null || active === document.body || !active.isConnected) {
            document.querySelector<HTMLElement>('[data-route-diagram]')?.focus({ preventScroll: true });
        }
    }, [has_anything, empty_text]);

    if (!has_anything && empty_text === null) return null;

    const handleAnswer = (edit: LayoutEdit) => {
        editor.edit(edit);
    };

    const blocking_questions = open_questions.filter(question => question.blocks);
    const visible_questions = open_questions.slice(0, effective_questions_limit);
    const visible_problems = problems.slice(0, problems_limit);
    const visible_ground = ground_notes.slice(0, ground_limit);
    const visible_notes = notes_open ? notes_and_warnings.slice(0, notes_limit) : [];

    return <Box id={ELEMENT_IDS.layoutIssues} component="section" tabIndex={-1} aria-label="Questions, problems and notes" data-layout-issues=""
        onFocus={onPanelFocus} onBlur={onPanelBlur}
        sx={{
            ...(has_anything && { borderBottom: '1px solid var(--studio-frame)', bgcolor: 'var(--studio-panel)' }),
            outline: 'none', '&:focus': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'var(--studio-pulse)', outlineOffset: '-2px' },
        }}>
        {!has_anything && <Box sx={{ p: 2 }}>
            <Typography variant="body2" color="textSecondary">{empty_text}</Typography>
        </Box>}

        {has_anything && <>
        {updating && <Box role="status" data-layout-updating="" sx={{ px: 1.5, py: 0.75, borderBottom: '1px solid var(--studio-frame)', bgcolor: 'var(--studio-bar)' }}>
            <Typography variant="body2" color="textSecondary">Updating…</Typography>
        </Box>}

        {open_questions.length > 0 && <Box component="section" aria-label="Open questions">
            <Box sx={{ px: 1.5, py: 0.75, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-frame)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>
                    {blocking_questions.length > 0
                        ? `${countOf(blocking_questions.length, 'question', 'questions')} before Generate`
                        : countOf(open_questions.length, 'optional question', 'optional questions')}
                </Typography>
                {blocking_questions.length > 0 && blocking_questions.length < open_questions.length && (
                    <Typography variant="caption" color="textSecondary">+{open_questions.length - blocking_questions.length} optional</Typography>
                )}
            </Box>
            {visible_questions.map(question => <QuestionCard key={question.key} question={question}
                item_names={item_names_composite} mined_item_names={mined_item_names} onAnswer={handleAnswer} />)}
            {open_questions.length > visible_questions.length && <Box sx={{ px: 1.5, py: 0.5, borderBottom: '1px solid var(--studio-frame)' }}>
                <Button size="small" color="inherit" sx={{ textTransform: 'none' }} onClick={() => setQuestionsLimit(limit => Math.max(limit, effective_questions_limit) + QUESTIONS_PAGE)}>
                    Show {Math.min(QUESTIONS_PAGE, open_questions.length - visible_questions.length)} more ({open_questions.length - visible_questions.length} left)
                </Button>
            </Box>}
        </Box>}

        {problems.length > 0 && <Box component="section" aria-label="Problems">
            <Box sx={{ px: 1.5, py: 0.75, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-frame)' }}>
                <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>
                    {countOf(problems.length, 'problem', 'problems')} stopping a clock
                </Typography>
            </Box>
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {visible_problems.map(item => <IssueRow key={item.key} item={item} onGoTarget={goToTarget} />)}
            </Box>
            {problems.length > visible_problems.length && <Box sx={{ px: 1.5, py: 0.5, borderBottom: '1px solid var(--studio-frame)' }}>
                <Button size="small" color="inherit" sx={{ textTransform: 'none' }} onClick={() => setProblemsLimit(limit => limit + PROBLEMS_PAGE)}>
                    Show {Math.min(PROBLEMS_PAGE, problems.length - visible_problems.length)} more
                </Button>
            </Box>}
        </Box>}

        {ground_notes.length > 0 && <Box component="section" aria-label="Ground inserter notes" data-ground-notes="">
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {visible_ground.map(item => {
                    const label = item.entity.label ?? `Inserter ${item.entity_number}`;
                    return <Box key={item.entity_number} component="li" data-ground-note={item.entity_number}
                        sx={{ px: 1.5, py: 0.75, borderBottom: '1px solid var(--studio-frame)', borderLeft: '3px solid', borderLeftColor: 'info.main' }}>
                        <Typography variant="body2">
                            <EntityLinkButton entity_number={item.entity_number} label={label} /> {GROUND_ACTION[item.end]}. Left out of the clock.
                        </Typography>
                    </Box>;
                })}
            </Box>
            {ground_notes.length > visible_ground.length && <Box sx={{ px: 1.5, py: 0.5, borderBottom: '1px solid var(--studio-frame)' }}>
                <Button size="small" color="inherit" sx={{ textTransform: 'none' }} onClick={() => setGroundLimit(limit => limit + GROUND_PAGE)}>
                    Show {Math.min(GROUND_PAGE, ground_notes.length - visible_ground.length)} more
                </Button>
            </Box>}
        </Box>}

        {unused_notes.length > 0 && <Box component="section" aria-label="Unused statements">
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {unused_notes.map(item => <IssueRow key={item.key} item={item} onGoTarget={goToTarget} />)}
            </Box>
        </Box>}

        {notes_and_warnings.length > 0 && <Box component="section" aria-label={NOTES_HEADING}>
            <Box sx={{ px: 1.5, py: 0.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, bgcolor: 'var(--studio-bar)', borderBottom: notes_open ? '1px solid var(--studio-frame)' : 'none' }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {NOTES_HEADING} and warnings: {notes_and_warnings.length}
                </Typography>
                <Button size="small" color="inherit" aria-expanded={notes_open} sx={{ textTransform: 'none' }} onClick={() => setNotesOpen(open => !open)}>
                    {notes_open ? 'Hide notes' : `Show ${countOf(notes_and_warnings.length, 'note', 'notes')}`}
                </Button>
            </Box>
            {notes_open && <>
                <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                    {visible_notes.map(item => <IssueRow key={item.key} item={item} onGoTarget={goToTarget} />)}
                </Box>
                {notes_and_warnings.length > visible_notes.length && <Box sx={{ px: 1.5, py: 0.5 }}>
                    <Button size="small" color="inherit" sx={{ textTransform: 'none' }} onClick={() => setNotesLimit(limit => limit + NOTES_PAGE)}>
                        Show {Math.min(NOTES_PAGE, notes_and_warnings.length - visible_notes.length)} more
                    </Button>
                </Box>}
            </>}
        </Box>}
        </>}
    </Box>;
}

/** Shown above the Register in Layout and Diagram; renders nothing when there is nothing to show */
export function NoticesPanel() {
    return <QuestionsBody empty_text={null} />;
}

/** The Issues tab of the List view */
export function IssuesTable() {
    return <QuestionsBody empty_text="No open questions, problems or notes." />;
}

/** Open count suffix for the List view's Issues tab */
export function IssuesBadge() {
    const editor = useBuildEditor();
    const { config, validation_issues } = useConfigurationState();
    const { itemLabel } = useGameNames();
    const { open } = useOpenQuestions();
    const { problems } = useMemo(() => collectIssues({
        entities: editor.entities,
        entityOf: editor.entityOf,
        facts: editor.facts,
        validation_issues,
        setpoint: config.setpoint,
        itemLabel,
    }), [editor.entities, editor.entityOf, editor.facts, validation_issues, config.setpoint, itemLabel]);
    const count = open.length + problems.length;
    return count > 0 ? <> ({count})</> : null;
}
