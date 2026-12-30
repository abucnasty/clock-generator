import type { LayoutEdit } from 'clock-generator/light';
import { inserterEndsOf } from '@/utils/layoutEntityArt';
import type { SceneItem, TileRect } from '@/utils/layoutRouteScene';
import type { PictureHandle, PictureSurface, ToolSession } from '@/utils/layoutTools';
import type { Editor } from '../editorPart';
import { prototypeLabel } from './prototypeLabel';

/** The same in both themes, as the ground of the picture is */
const CAN = '#37b26c', CANNOT = '#e5534b', NOT_KNOWN = '#b9b9c9', END = '#f6dbb0', INK = '#14181d', TEXT = '#f2f8fa';
/** The distance between the words and what is in hand, and the edge of the view, in pixels */
const GAP = 8;

interface Point { x: number; y: number }

/** What is in hand at one place, as it would stand there */
export interface Carried {
    items: readonly SceneItem[];
    /** How far the items are from where they would stand, in whole tiles */
    by: Point;
    /** The edit that puts it down there. Two places on the same tiles have the same `target` */
    edit: LayoutEdit;
    target: string;
    /** What it is there, where that is not seen, as the entrance of an underground belt */
    words?: string;
}

interface Load {
    /** Null where there is nothing to carry any more */
    at(point: Point): Carried | null;
    /** The keys of the entities that leave their place, so that no end is at them */
    leaves?: ReadonlySet<string>;
    /** Whether Shift and a click put it down and keep it in hand */
    again: boolean;
    /** What a screen reader hears once it is put down */
    done: string;
}

export const boundsOf = (rects: readonly TileRect[]): TileRect => ({
    min_x: Math.min(...rects.map(({ min_x }) => min_x)), min_y: Math.min(...rects.map(({ min_y }) => min_y)),
    max_x: Math.max(...rects.map(({ max_x }) => max_x)), max_y: Math.max(...rects.map(({ max_y }) => max_y)),
});
const movedRect = ({ min_x, min_y, max_x, max_y }: TileRect, { x, y }: Point): TileRect => ({ min_x: min_x + x, min_y: min_y + y, max_x: max_x + x, max_y: max_y + y });

/** What a single inserter in hand would take from and drop into; null for anything else */
function endsOf({ items, by }: Carried, picture: PictureHandle, editor: Editor, leaves: ReadonlySet<string> | undefined): { words: string; at: SceneItem[] } | null {
    const [item] = items;
    const ends = items.length === 1 && item.kind === 'inserter' ? inserterEndsOf(item.inserter) : null;
    if (ends === null) return null;
    const [from, to] = [ends.pickup, ends.drop].map(({ x, y }) => {
        const found = picture.itemAt({ x: x + by.x, y: y + by.y });
        return found === null || leaves?.has(found.key) ? null : found;
    });
    const nameOf = (found: SceneItem | null) => {
        const entity = found === null ? undefined : editor.entities.find(({ key }) => key === found.key);
        return entity === undefined ? 'the ground' : entity.label ?? prototypeLabel(entity.entity.name);
    };
    return { words: `From ${nameOf(from)} to ${nameOf(to)}`, at: [from, to].filter(found => found !== null) };
}

/** Words on a plate under a box, or over it where the view ends */
function paintWords({ ctx, width, height }: PictureSurface, words: string, box: { x: number; y: number; width: number; height: number }) {
    ctx.font = '600 14px "Titillium Web", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const wide = ctx.measureText(words).width + 16, high = 24;
    const within = (value: number, most: number) => Math.max(GAP, Math.min(value, most - GAP));
    const x = within(box.x + box.width / 2 - wide / 2, width - wide);
    const under = box.y + box.height + GAP;
    const y = within(under + high + GAP <= height ? under : box.y - GAP - high, height - high);
    ctx.fillStyle = INK;
    ctx.fillRect(x, y, wide, high);
    ctx.strokeStyle = TEXT;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, wide - 1, high - 1);
    ctx.fillStyle = TEXT;
    ctx.fillText(words, x + wide / 2, y + high / 2 + 1);
}

/**
 * The use of a tool while something is in hand: it follows the pointer, the picture shows whether it can stand there and
 * why not, and a click makes the edit. The answer is that of the edit itself, tried without being made.
 */
export function carry(editor: () => Editor, picture: PictureHandle, load: Load): ToolSession {
    let point: Point | null = null;
    let tried: { build: unknown; data: unknown; carried: Carried; reason: string | null; tile?: Point; known: boolean } | null = null;
    let ended = false;
    const see = () => {
        const now = editor();
        const carried = point === null ? null : load.at(point);
        if (carried === null) return null;
        if (tried?.build === now.build && tried.data === now.edit_data && tried.carried.target === carried.target) return tried;
        const outcome = now.tryEdit(carried.edit);
        tried = { build: now.build, data: now.edit_data, carried, known: outcome !== null, reason: outcome?.kind === 'refused' ? outcome.reason : null, ...(outcome?.kind === 'refused' && outcome.tile && { tile: outcome.tile }) };
        return tried;
    };
    const wordsOf = ({ carried, reason, known }: NonNullable<typeof tried>) => {
        if (!known) return 'The game data is still loading.';
        return reason ?? carried.words ?? endsOf(carried, picture, editor(), load.leaves)?.words ?? null;
    };
    return {
        pointer({ phase, x, y, shift, by }) {
            point = phase === 'leave' ? null : { x, y };
            if (phase !== 'up') {
                picture.redraw();
                const seen = by === 'keys' && phase === 'hover' ? see() : null;
                if (seen !== null) picture.say(`${Math.floor(x)}, ${Math.floor(y)}: ${wordsOf(seen) ?? 'free'}`);
                return true;
            }
            const carried = load.at({ x, y });
            const outcome = carried === null ? null : editor().edit(carried.edit);
            if (outcome?.kind !== 'edited') return;
            if (load.again && shift) {
                // the picture has the new build only after this event
                queueMicrotask(() => { if (!ended) picture.redraw(); });
            } else {
                editor().takeTool(null);
                if (outcome.placed.length > 0) editor().select(outcome.placed);
            }
            picture.say(load.done);
        },
        cancel() {
            // the picture also cancels a tool that it puts down itself, which must not take the next one away
            queueMicrotask(() => { if (!ended) editor().takeTool(null); });
            return true;
        },
        paint(surface) {
            const { ctx, scene, boxOf } = surface;
            for (const key of load.leaves ?? []) {
                const item = scene.by_key.get(key);
                if (item !== undefined) {
                    const { x, y, width, height } = boxOf(item.rect);
                    ctx.globalAlpha = 0.6;
                    ctx.fillStyle = INK;
                    ctx.fillRect(x, y, width, height);
                }
            }
            ctx.globalAlpha = 1;
            const seen = see();
            if (seen === null) return;
            const { carried, reason, tile, known } = seen;
            const { items, by } = carried;
            ctx.globalAlpha = 0.75;
            surface.drawItems(items, by, true);
            ctx.globalAlpha = 1;
            const outline = (rects: readonly TileRect[], colour: string, width: number) => {
                ctx.beginPath();
                for (const rect of rects) {
                    const at = boxOf(rect);
                    ctx.rect(at.x, at.y, at.width, at.height);
                }
                ctx.strokeStyle = colour;
                ctx.lineWidth = width;
                ctx.stroke();
            };
            const rects = items.map(({ rect }) => movedRect(rect, by));
            outline((endsOf(carried, picture, editor(), load.leaves)?.at ?? []).map(({ rect }) => rect), END, 2);
            outline(rects, !known ? NOT_KNOWN : reason === null ? CAN : CANNOT, 3);
            if (tile !== undefined) {
                const at = boxOf({ min_x: tile.x, min_y: tile.y, max_x: tile.x + 1, max_y: tile.y + 1 });
                ctx.globalAlpha = 0.5;
                ctx.fillStyle = CANNOT;
                ctx.fillRect(at.x, at.y, at.width, at.height);
                ctx.globalAlpha = 1;
            }
            const words = wordsOf(seen);
            if (words !== null) paintWords(surface, words, boxOf(boundsOf(rects)));
        },
        end() { ended = true; },
    };
}
