import type { PictureLayer, PictureSurface } from '@/utils/layoutTools';
import type { Editor } from '../editorPart';
import { piecesOf } from '../model/entities';
import { allQuestionsOf, groundPickupNotesOf, questionEntityNumber } from './questionState';

const INK = '#090d14';
const NOTE_BLUE = '#5cb3ff';
const WARN_AMBER = '#ffd84d';

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, width, height, radius);
    else ctx.rect(x, y, width, height);
}

/** Draws a dashed blue rounded frame and circular `i` badge for a ground-pickup inserter, distinct from teal selection */
function paintGroundMark({ ctx, boxOf, scale }: PictureSurface, rect: PictureSurface['scene']['items'][number]['rect']) {
    const { x, y, width, height } = boxOf(rect, -1);
    const radius = Math.max(2, scale * 0.1);
    // dark backing then dashed blue frame, inset so teal outer selection stays clear beside it
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 4;
    drawRoundedRect(ctx, x, y, width, height, radius);
    ctx.stroke();
    ctx.strokeStyle = NOTE_BLUE;
    ctx.lineWidth = 2.2;
    drawRoundedRect(ctx, x, y, width, height, radius);
    ctx.stroke();
    ctx.setLineDash([]);

    const size = Math.max(14, Math.min(22, scale * 0.6));
    const cx = x + width + 1, cy = y - 1;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.48, 0, Math.PI * 2);
    ctx.fillStyle = NOTE_BLUE;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.font = `bold ${Math.round(size * 0.68)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('i', cx, cy + 0.5);
}

/** Draws a yellow rounded frame and circular `?` or triangular `!` badge for a blocking question or problem */
function paintIssueMark({ ctx, boxOf, scale }: PictureSurface, rect: PictureSurface['scene']['items'][number]['rect'], badge: '?' | '!' | null) {
    const { x, y, width, height } = boxOf(rect, 0);
    const radius = Math.max(2, scale * 0.1);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 4.5;
    drawRoundedRect(ctx, x, y, width, height, radius);
    ctx.stroke();
    ctx.strokeStyle = WARN_AMBER;
    ctx.lineWidth = 2.5;
    drawRoundedRect(ctx, x, y, width, height, radius);
    ctx.stroke();
    if (badge === null) return;

    const size = Math.max(14, Math.min(24, scale * 0.65));
    const cx = x + width - size * 0.05, cy = y + size * 0.05;
    ctx.beginPath();
    if (badge === '!') {
        ctx.moveTo(cx, cy - size * 0.5);
        ctx.lineTo(cx + size * 0.54, cy + size * 0.45);
        ctx.lineTo(cx - size * 0.54, cy + size * 0.45);
        ctx.closePath();
    } else {
        ctx.arc(cx, cy, size * 0.48, 0, Math.PI * 2);
    }
    ctx.lineJoin = 'round';
    ctx.fillStyle = WARN_AMBER;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineJoin = 'miter';
    ctx.fillStyle = INK;
    ctx.font = `bold ${Math.round(size * 0.68)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badge, cx, cy + (badge === '!' ? size * 0.12 : 0.5));
}

/** Always-on picture layer marking ground-pickup inserters (blue dashed + `i`) and blocking questions/problems (amber + `?`/`!`) */
export function questionsLayerOf(editor: Editor): PictureLayer | null {
    const { facts, entities, entityOf, scene } = editor;
    const ground_keys = new Set(groundPickupNotesOf(facts.notes, entityOf).map(({ entity }) => entity.key));

    const question_frames = new Set<string>();
    const question_badges = new Set<string>();
    for (const question of allQuestionsOf(facts, entityOf)) {
        if (!question.blocks) continue;
        const entity = entityOf(questionEntityNumber(question));
        if (entity === null) continue;
        question_badges.add(entity.key);
        for (const piece of piecesOf(entities, entity)) {
            const tile = entityOf(piece);
            if (tile !== null) question_frames.add(tile.key);
        }
    }

    const problem_frames = new Set<string>();
    const problem_badges = new Set<string>();
    const addProblemEntity = (entity_number: number) => {
        const entity = entityOf(entity_number);
        if (entity === null) return;
        if (!question_badges.has(entity.key)) problem_badges.add(entity.key);
        for (const piece of piecesOf(entities, entity)) {
            const tile = entityOf(piece);
            if (tile !== null && !question_frames.has(tile.key)) problem_frames.add(tile.key);
        }
    };
    for (const { entity_number } of facts.blockers.requester_blockers) addProblemEntity(entity_number);
    for (const { entity_number } of facts.blockers.silo_blockers) addProblemEntity(entity_number);
    for (const { entity_number } of facts.blockers.paste_causes) addProblemEntity(entity_number);
    for (const { entity_number } of facts.blockers.stated_contradictions) addProblemEntity(entity_number);
    for (const note of facts.notes) {
        if (note.code === 'machine:no-recipe' || note.code === 'furnace:no-product') addProblemEntity(note.entity_number);
    }

    if (ground_keys.size === 0 && question_frames.size === 0 && problem_frames.size === 0) return null;

    return {
        key: 'questions',
        paint(surface) {
            for (const key of question_frames) {
                const item = scene.by_key.get(key);
                if (item !== undefined) paintIssueMark(surface, item.rect, question_badges.has(key) ? '?' : null);
            }
            for (const key of problem_frames) {
                const item = scene.by_key.get(key);
                if (item !== undefined) paintIssueMark(surface, item.rect, problem_badges.has(key) ? '!' : null);
            }
            for (const key of ground_keys) {
                const item = scene.by_key.get(key);
                if (item !== undefined) paintGroundMark(surface, item.rect);
            }
        },
    };
}
