import { Box } from '@mui/material';
import { useBuildEditor } from '../editorPart';
import { piecesOf, type EditorEntity } from '../model/entities';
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
