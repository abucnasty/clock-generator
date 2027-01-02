import { DRAWING } from '@/theme/layoutColors';
import type { PictureLayer, PictureSurface } from '@/utils/layoutTools';
import type { Editor } from '../editorPart';
import { blockingCountsText } from '../model/buildState';
import { piecesOf } from '../model/entities';
import { groundPickupNotesOf } from './questionState';

const INK = DRAWING.markerInk;
const NOTE_BLUE = DRAWING.note;
const WARN_AMBER = DRAWING.caution;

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

/** Draws a yellow rounded frame under selection outlines for an entity with blocking questions or problems */
function paintIssueFrame({ ctx, boxOf, scale }: PictureSurface, rect: PictureSurface['scene']['items'][number]['rect']) {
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
}

function measurePillWidth(ctx: CanvasRenderingContext2D, text: string, font_size: number, min_width: number): number {
    const measured = typeof ctx.measureText === 'function' ? ctx.measureText(text).width : text.length * font_size * 0.65;
    return Math.max(min_width, measured + font_size * 0.9);
}

/** Draws an amber top-right badge preserving the exact count of blocking questions and problems on an entity */
function paintIssueBadge(
    { ctx, boxOf, scale }: PictureSurface,
    rect: PictureSurface['scene']['items'][number]['rect'],
    questions: number,
    problems: number,
) {
    const total = questions + problems;
    if (total === 0) return;
    const { x, y, width } = boxOf(rect, 0);
    const size = Math.max(15, Math.min(24, scale * 0.65));
    const cx = x + width - size * 0.05, cy = y + size * 0.05;
    const font_size = Math.round(size * 0.68);

    if (total === 1) {
        const glyph = questions === 1 ? '?' : '!';
        ctx.beginPath();
        if (glyph === '!') {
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
        ctx.font = `bold ${font_size}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(glyph, cx, cy + (glyph === '!' ? size * 0.12 : 0.5));
        return;
    }

    const label = questions > 0 && problems > 0
        ? `?${questions} !${problems}`
        : questions > 0
            ? `?${questions}`
            : `!${problems}`;
    ctx.font = `bold ${font_size}px sans-serif`;
    const pill_h = size;
    const pill_w = measurePillWidth(ctx, label, font_size, size * 1.25);
    const left = cx - pill_w * 0.5;
    const top = cy - pill_h * 0.5;
    drawRoundedRect(ctx, left, top, pill_w, pill_h, pill_h * 0.5);
    ctx.fillStyle = WARN_AMBER;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + 0.5);
}

/** Draws a top-left amber pill on the picture for blocking items not tied to a single entity on canvas */
function paintUnassignedPill({ ctx }: PictureSurface, unassigned_problems: number, unassigned_questions: number, entity_total: number) {
    if (unassigned_problems + unassigned_questions <= 0) return;
    const prefix = unassigned_problems > 0 ? '! ' : '? ';
    const text = `${prefix}${blockingCountsText(unassigned_problems, unassigned_questions, { other: entity_total > 0 })}`;
    const font_size = 12;
    ctx.font = `bold ${font_size}px sans-serif`;
    const pill_h = 24;
    const pill_w = measurePillWidth(ctx, text, font_size, 72);
    const left = 12, top = 12;
    drawRoundedRect(ctx, left, top, pill_w, pill_h, pill_h * 0.5);
    ctx.fillStyle = WARN_AMBER;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + pill_w * 0.5, top + pill_h * 0.5 + 0.5);
}

/** Draws a top-left muted pill on the picture while a newer read is awaited (no stale count) */
function paintUpdatingPill({ ctx }: PictureSurface) {
    const text = 'Updating…';
    const font_size = 12;
    ctx.font = `bold ${font_size}px sans-serif`;
    const pill_h = 24;
    const pill_w = measurePillWidth(ctx, text, font_size, 76);
    const left = 12, top = 12;
    drawRoundedRect(ctx, left, top, pill_w, pill_h, pill_h * 0.5);
    ctx.fillStyle = DRAWING.markerText;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + pill_w * 0.5, top + pill_h * 0.5 + 0.5);
}

/** Always-on picture layer marking ground-pickup inserters (blue dashed + `i`) and blocking questions/problems (amber + counted badges) */
export function questionsLayerOf(editor: Editor): PictureLayer | null {
    const { facts, build_state, entities, entityOf, scene } = editor;
    const ground_keys = new Set(groundPickupNotesOf(facts.notes, entityOf).map(({ entity }) => entity.key));

    if (build_state?.kind === 'reading') {
        return {
            key: 'questions',
            paint(surface) {
                for (const key of ground_keys) {
                    const item = scene.by_key.get(key);
                    if (item !== undefined) paintGroundMark(surface, item.rect);
                }
            },
            paintOver(surface) {
                paintUpdatingPill(surface);
            },
        };
    }

    const issue_frames = new Set<string>();
    const entity_counts = new Map<string, { questions: number; problems: number }>();
    let entity_total = 0;
    let unassigned_problems = 0;
    let unassigned_questions = 0;
    const blocking = build_state?.kind === 'problems' ? build_state.problems : [];

    for (const item of blocking) {
        const entity = item.entity_number === null ? null : entityOf(item.entity_number);
        if (entity === null || !scene.by_key.has(entity.key)) {
            if (item.kind === 'question') unassigned_questions++;
            else unassigned_problems++;
            continue;
        }
        entity_total++;
        const counts = entity_counts.get(entity.key) ?? { questions: 0, problems: 0 };
        if (item.kind === 'question') counts.questions++;
        else counts.problems++;
        entity_counts.set(entity.key, counts);
        for (const piece of piecesOf(entities, entity)) {
            const tile = entityOf(piece);
            if (tile !== null) issue_frames.add(tile.key);
        }
    }

    if (ground_keys.size === 0 && issue_frames.size === 0 && unassigned_problems === 0 && unassigned_questions === 0) return null;

    return {
        key: 'questions',
        paint(surface) {
            for (const key of issue_frames) {
                const item = scene.by_key.get(key);
                if (item !== undefined) paintIssueFrame(surface, item.rect);
            }
            for (const key of ground_keys) {
                const item = scene.by_key.get(key);
                if (item !== undefined) paintGroundMark(surface, item.rect);
            }
        },
        paintOver(surface) {
            for (const [key, counts] of entity_counts) {
                const item = scene.by_key.get(key);
                if (item !== undefined) paintIssueBadge(surface, item.rect, counts.questions, counts.problems);
            }
            paintUnassignedPill(surface, unassigned_problems, unassigned_questions, entity_total);
        },
    };
}
