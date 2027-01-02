import { DRAWING, PLACEMENT } from '@/theme/layoutColors';
import { beaconReachIn, inserterEndsIn, type BeaconReachInBuild, type InserterEndsInBuild, type LayoutEdit } from 'clock-generator/light';
import { entityKey } from '@/utils/layoutEntityScene';
import type { SceneItem, TileRect } from '@/utils/layoutRouteScene';
import type { PictureHandle, PictureSurface, ToolPointer, ToolSession } from '@/utils/layoutTools';
import { countOf } from '@/utils/undoSnapshot';
import { tellOf } from '../drawing/newsOfEdits';
import type { Editor } from '../editorPart';
import { paintBeaconReach } from '../modules/beaconReachPaint';
import { placeOf, pointerOn } from './pointerPlace';
import { prototypeLabel } from './prototypeLabel';

/** The same in both themes, as the ground of the picture is */
export const CAN = PLACEMENT.allowed, CANNOT = PLACEMENT.blocked, NOT_KNOWN = PLACEMENT.unknown;
const END = DRAWING.endpoint, INK = PLACEMENT.ink, TEXT = DRAWING.highlight;
/** The distance between the words and what is in hand, and the edge of the view, in pixels */
const GAP = 8;

/** For the hint of each tool */
export const PICK_HINT = 'Q copies what is under the pointer.';

interface Point { x: number; y: number }

/** What is in hand at one place, as it would stand there */
export interface Carried {
    items: readonly SceneItem[];
    /** How far the items are from where they would stand, in whole tiles */
    by: Point;
    /** The edit that puts it down there. Two places on the same tiles have the same `target` */
    edit: LayoutEdit;
    target: string;
    /** The keys of the entities that it takes the place of */
    over?: readonly string[];
    /** What it is there, where that is not seen, as the entrance of an underground belt */
    words?: string;
    /** What the user is told once it is put down */
    tells?: string;
}

interface Load {
    /** Null where there is nothing to carry any more */
    at(point: Point): Carried | null;
    /** The keys of the entities that leave their place, so that no end is at them */
    leaves?: ReadonlySet<string>;
    /** Whether Shift and a click put it down and keep it in hand */
    again: boolean;
    /** Whether it stays in hand after each click, as what is placed two by two */
    stays?: boolean;
    /** What a screen reader hears once it is put down */
    done(): string;
}

export const boundsOf = (rects: readonly TileRect[]): TileRect => ({
    min_x: Math.min(...rects.map(({ min_x }) => min_x)), min_y: Math.min(...rects.map(({ min_y }) => min_y)),
    max_x: Math.max(...rects.map(({ max_x }) => max_x)), max_y: Math.max(...rects.map(({ max_y }) => max_y)),
});
const movedRect = ({ min_x, min_y, max_x, max_y }: TileRect, { x, y }: Point): TileRect => ({ min_x: min_x + x, min_y: min_y + y, max_x: max_x + x, max_y: max_y + y });

/** What a single inserter in hand would take from and drop into, as the import will read it; null for anything else */
function endsOf({ items, by }: Carried, { build, edit_data, entities }: Editor, leaves: ReadonlySet<string> | undefined): InserterEndsInBuild | null {
    const [item] = items;
    if (items.length !== 1 || item.kind !== 'inserter' || edit_data === null) return null;
    const { name, x, y, direction } = item.inserter;
    if (name === undefined || direction === null) return null;
    const without = new Set(leaves && entities.filter(({ key }) => leaves.has(key)).map(({ entity_number }) => entity_number));
    return inserterEndsIn(build, edit_data, { name, position: { x: x + by.x, y: y + by.y }, direction }, without);
}

/** What a single beacon in hand or being moved would cover and reach, by the engine's own rule; null for anything else */
function beaconReachOf({ items, by }: Carried, { build, edit_data, entities }: Editor, leaves: ReadonlySet<string> | undefined): BeaconReachInBuild | null {
    const [item] = items;
    if (items.length !== 1 || item.kind !== 'box' || item.box.kind !== 'beacon' || edit_data === null) return null;
    const { name, x, y, quality } = item.box;
    const without = new Set(leaves && entities.filter(({ key }) => leaves.has(key)).map(({ entity_number }) => entity_number));
    return beaconReachIn(build, edit_data, { name, position: { x: x + by.x, y: y + by.y }, quality }, without);
}

/** The entities at one end in words. The import cannot tell which it is where there are more. */
const namesOf = (numbers: readonly number[], { entityOf }: Editor): string => numbers.length === 0 ? 'the ground'
    : numbers.flatMap(number => entityOf(number) ?? []).map(({ label, prototype }) => label ?? prototypeLabel(prototype)).join(' or ');

/** Words on a plate under a box, or over it where the view ends */
export function paintWords({ ctx, width, height }: PictureSurface, words: string, box: { x: number; y: number; width: number; height: number }) {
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

/** Darkens entities that go from their place */
export function coverItems({ ctx, scene, boxOf }: PictureSurface, keys: Iterable<string>) {
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = INK;
    for (const key of keys) {
        const item = scene.by_key.get(key);
        if (item === undefined) continue;
        const { x, y, width, height } = boxOf(item.rect);
        ctx.fillRect(x, y, width, height);
    }
    ctx.globalAlpha = 1;
}

export function outlineRects({ ctx, boxOf }: PictureSurface, rects: readonly TileRect[], colour: string, width: number) {
    ctx.beginPath();
    for (const rect of rects) {
        const at = boxOf(rect);
        ctx.rect(at.x, at.y, at.width, at.height);
    }
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.stroke();
}

/**
 * The use of a tool while something is in hand: it follows the pointer, the picture shows whether it can stand there and
 * why not, and a click makes the edit. The answer is that of the edit itself, tried without being made.
 */
export function carry(editor: () => Editor, picture: PictureHandle, load: Load): ToolSession {
    let last: Pick<ToolPointer, 'by' | 'x' | 'y'> | null = null;
    /** Where it is in hand now. What is taken by a key is seen at once, before the pointer moves. */
    const pointNow = () => last === null ? pointerOn(picture) ?? null : placeOf(picture, last);
    let tried: { build: unknown; data: unknown; carried: Carried; reason: string | null; tile?: Point; known: boolean; ends: InserterEndsInBuild | null; beacon_reach: BeaconReachInBuild | null } | null = null;
    let ended = false;
    const see = () => {
        const now = editor();
        const at = pointNow();
        const carried = at === null ? null : load.at(at);
        if (carried === null) return null;
        if (tried?.build === now.build && tried.data === now.edit_data && tried.carried.target === carried.target) return tried;
        const outcome = now.tryEdit(carried.edit);
        tried = {
            build: now.build,
            data: now.edit_data,
            carried,
            known: outcome !== null,
            ends: endsOf(carried, now, load.leaves),
            beacon_reach: beaconReachOf(carried, now, load.leaves),
            reason: outcome?.kind === 'refused' ? outcome.reason : null,
            ...(outcome?.kind === 'refused' && outcome.tile && { tile: outcome.tile }),
        };
        return tried;
    };
    const wordsOf = ({ carried, reason, known, ends, beacon_reach }: NonNullable<typeof tried>) => {
        if (!known) return 'The game data is still loading.';
        if (reason !== null) return reason;
        if (carried.words !== undefined) return carried.words;
        if (ends !== null) return `From ${namesOf(ends.from, editor())} to ${namesOf(ends.to, editor())}`;
        if (beacon_reach !== null) return beacon_reach.reaches.length === 0 ? 'Reaches no machine' : `Reaches ${countOf(beacon_reach.reaches.length, 'machine', 'machines')}`;
        return null;
    };
    return {
        pointer({ phase, x, y, shift, by }) {
            last = { by, x, y };
            if (phase !== 'up') {
                picture.redraw();
                const seen = by === 'keys' && phase === 'hover' ? see() : null;
                if (seen !== null) picture.say(`${Math.floor(x)}, ${Math.floor(y)}: ${wordsOf(seen) ?? 'free'}`);
                return true;
            }
            const at = pointNow();
            const carried = at === null ? null : load.at(at);
            const done = load.done();
            const outcome = carried === null ? null : editor().edit(carried.edit);
            if (outcome?.kind !== 'edited') return;
            if (carried?.tells !== undefined) tellOf(outcome, [carried.tells]);
            if (load.stays || (load.again && shift)) {
                // the picture has the new build only after this event
                queueMicrotask(() => { if (!ended) picture.redraw(); });
            } else {
                editor().takeTool(null);
                if (outcome.placed.length > 0) editor().select(outcome.placed);
            }
            picture.say(done);
        },
        cancel() {
            // the picture also cancels a tool that it puts down itself, which must not take the next one away
            queueMicrotask(() => { if (!ended) editor().takeTool(null); });
            return true;
        },
        paint(surface) {
            const { ctx, scene, boxOf } = surface;
            coverItems(surface, load.leaves ?? []);
            const seen = see();
            if (seen === null) return;
            const { carried, reason, tile, known, ends, beacon_reach } = seen;
            const { items, by, over = [] } = carried;
            coverItems(surface, over);
            if (beacon_reach !== null) {
                const reached_rects = beacon_reach.reaches.flatMap(number => scene.by_key.get(entityKey(number))?.rect ?? []);
                paintBeaconReach(surface, beacon_reach.rect, reached_rects);
            }
            ctx.globalAlpha = 0.75;
            surface.drawItems(items, by, true);
            ctx.globalAlpha = 1;
            const rects = items.map(({ rect }) => movedRect(rect, by));
            outlineRects(surface, (ends === null ? [] : [...ends.from, ...ends.to]).flatMap(number => scene.by_key.get(entityKey(number))?.rect ?? []), END, 2);
            outlineRects(surface, rects, !known ? NOT_KNOWN : reason === null ? CAN : CANNOT, 3);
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
