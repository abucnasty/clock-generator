import { Box, Link, Typography } from '@mui/material';
import { useConfigurationActions } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import { questionText } from '@/utils/blueprintPaste';
import { useBuildEditor } from '../editorPart';
import { piecesOf, type EditorEntity } from '../model/entities';
import { beltConflictHeading } from './formatConflict';
import { allQuestionsOf, groundPickupNotesOf, questionEntityNumber } from './questionState';

const MARK_BADGE = {
    display: 'inline-grid', placeItems: 'center', width: 18, height: 18, borderRadius: '50%',
    fontSize: 12, fontWeight: 700, flexShrink: 0, lineHeight: 1,
} as const;

const GROUND_LABEL = {
    pickup: 'Left out: picks up from the ground',
    drop: 'Left out: drops onto the ground',
    both: 'Left out: picks up from and drops onto the ground',
} as const;

/** Compact status mark at the end of a register row and settings head for ground pickups and open questions */
export function QuestionMark({ entity }: { entity: EditorEntity }) {
    const { facts, entities, entityOf } = useBuildEditor();
    const ground = groundPickupNotesOf(facts.notes, entityOf).find(item => item.entity_number === entity.entity_number);
    if (ground !== undefined) {
        return <Box component="span" role="img" aria-label={GROUND_LABEL[ground.end]} title={GROUND_LABEL[ground.end]}
            data-ground-mark={entity.entity_number}
            sx={{ ...MARK_BADGE, bgcolor: 'info.main', color: 'info.contrastText' }}>i</Box>;
    }
    const piece_set = new Set(piecesOf(entities, entity));
    const own_questions = allQuestionsOf(facts, entityOf).filter(question => piece_set.has(questionEntityNumber(question)));
    const blocking = own_questions.some(question => question.blocks);
    if (blocking) {
        return <Box component="span" role="img" aria-label="Open question" title="Open question"
            data-question-mark={entity.entity_number}
            sx={{ ...MARK_BADGE, bgcolor: 'var(--studio-warning)', color: '#090d14' }}>?</Box>;
    }
    if (own_questions.length > 0) {
        return <Box component="span" role="img" aria-label="Default in use" title="Optional question (default in use)"
            data-default-mark={entity.entity_number}
            sx={{ ...MARK_BADGE, border: '1px solid', borderColor: 'info.main', color: 'info.main', fontSize: 11 }}>◇</Box>;
    }
    return null;
}

/** Open questions about this entity in words, with a link to answer them in the questions panel */
export function EntityOpenQuestions({ entity }: { entity: EditorEntity }) {
    const { facts, entities, entityOf } = useBuildEditor();
    const { goToTarget } = useConfigurationActions();
    const { itemLabel } = useGameNames();
    const piece_set = new Set(piecesOf(entities, entity));
    const own_questions = allQuestionsOf(facts, entityOf).filter(question => piece_set.has(questionEntityNumber(question)));
    if (own_questions.length === 0) return null;
    const goToQuestion = (key: string) => {
        goToTarget({ kind: 'layout-issues', entity_number: entity.entity_number });
        queueMicrotask(() => {
            [...document.querySelectorAll('[data-layout-question]')].find(el => el.getAttribute('data-layout-question') === key)?.scrollIntoView({ block: 'center' });
        });
    };
    return <Box role="region" aria-label="Open questions" sx={{ display: 'grid', gap: 0.75, pt: 1.5 }}>
        {own_questions.map(question => {
            const title = question.kind === 'circuit-recipe'
                ? `${question.label} recipe`
                : question.kind === 'belt-conflict'
                    ? beltConflictHeading(question)
                    : questionText(question, itemLabel);
            const prefix = question.blocks ? 'Open question: ' : 'Optional question (default in use): ';
            return <Typography key={question.key} variant="body2" sx={{ pl: 1, borderLeft: '3px solid', borderLeftColor: question.blocks ? 'var(--studio-warning)' : 'info.main' }}>
                {prefix}{title}{' '}
                <Link component="button" type="button" variant="inherit" color="inherit" sx={{ verticalAlign: 'baseline', fontWeight: 600 }}
                    onClick={() => goToQuestion(question.key)}>
                    Go to question
                </Link>
            </Typography>;
        })}
    </Box>;
}
