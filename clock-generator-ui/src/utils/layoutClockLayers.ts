import type { SelectorEntityType, EntitySelection } from './entitySelector';
import { combinatorColour, COMBINATOR_INK } from './combinatorColours';
import type { BuildPicture } from './layoutBuildPicture';
import { BADGE_FILL, LAYOUT_GROUND, LAYOUT_MARKS } from './layoutColours';
import type { LayoutCombinator } from './layoutCombinators';
import type { SceneItem } from './layoutRouteScene';
import { selectTool } from './layoutSelectTool';
import type { PictureLayer, PictureSurface, PictureTool } from './layoutTools';

/** What a clock shows on the picture of the build that it was made for. Rows are called as the clock calls them: "inserter:5", "drill:2" */

const OUTLINE = '#ffa600', RIM = '#e4e4e4';
/** Below so many pixels a tile a number does not fit: only what is on has a mark */
const NUMBERS_FROM = 12;

const itemsOf = ({ scene }: PictureSurface, { keys }: BuildPicture, row: string): SceneItem[] => (keys.get(row) ?? []).flatMap(key => scene.by_key.get(key) ?? []);
const middleOf = ({ at }: PictureSurface, { rect }: SceneItem) => at({ x: (rect.min_x + rect.max_x) / 2, y: (rect.min_y + rect.max_y) / 2 });

interface Badge { left: number; top: number; width: number; height: number }
const fontOf = (scale: number, part: number) => Math.max(8.5, Math.min(18, scale * part));

/** Where the number of an inserter or a drill stands: in the middle of an inserter, at the upper left of a drill. Without a text it is a mark that is no larger than it must be to be seen */
function badgeOf(surface: PictureSurface, item: SceneItem, text: string): Badge {
    if (text === '' && item.kind === 'inserter') {
        const { x, y } = middleOf(surface, item), size = Math.max(surface.scale, 6);
        return { left: x - size / 2, top: y - size / 2, width: size, height: size };
    }
    if (item.kind === 'inserter') {
        // no wider than its tile, so that the inserter in the next tile keeps its own
        const wide = Math.max(1.25, text.length * 0.6 + 0.2), font = Math.min(fontOf(surface.scale, 0.42), surface.scale / wide);
        const width = font * wide, height = font * 1.3;
        const { x, y } = middleOf(surface, item);
        return { left: x - width / 2, top: y - height / 2, width, height };
    }
    const font = fontOf(surface.scale, 0.42), box = surface.boxOf(item.rect);
    const width = Math.max(font * 1.25, text.length * font * 0.6 + font * 0.5), height = font * 1.3;
    return { left: box.x + 1, top: box.y + 1, width, height };
}

function paintBadge({ ctx }: PictureSurface, { left, top, width, height }: Badge, text: string, { fill, ink, edge, round = false }: { fill: string; ink: string; edge: string; round?: boolean }) {
    ctx.beginPath();
    ctx.roundRect(left, top, width, height, round ? height / 2 : 3);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.font = `700 ${height / 1.3}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + width / 2, top + height / 2 + 0.5);
}

const numberOf = ({ scale }: PictureSurface, row: string) => scale < NUMBERS_FROM ? '' : row.slice(row.indexOf(':') + 1);

/** The numbers of the inserters, as the timeline calls them. What is on at the playhead has its number filled, with a dot; that of a drill shows only then, over its own */
export function numbersLayer(picture: BuildPicture, on: ReadonlySet<string>, only?: ReadonlySet<string>): PictureLayer {
    return { key: 'numbers', paint(surface) {
        const { ctx, scale } = surface;
        for (const item of surface.inView()) {
            const row = picture.rows.get(item.key);
            if (row === undefined || (item.kind !== 'inserter' && !row.startsWith('drill:')) || only?.has(row) === false) continue;
            const is_on = on.has(row);
            if (!is_on && (item.kind !== 'inserter' || scale < NUMBERS_FROM)) continue;
            const text = numberOf(surface, row);
            const badge = badgeOf(surface, item, text);
            paintBadge(surface, badge, text, is_on ? { fill: BADGE_FILL.on, ink: COMBINATOR_INK, edge: COMBINATOR_INK } : { fill: COMBINATOR_INK, ink: '#ffffff', edge: RIM });
            if (!is_on || text === '') continue;
            ctx.beginPath();
            ctx.arc(badge.left + 1, badge.top + 1, 3, 0, 2 * Math.PI);
            ctx.fillStyle = COMBINATOR_INK;
            ctx.fill();
            ctx.strokeStyle = BADGE_FILL.on;
            ctx.stroke();
        }
    } };
}

const sharedArea = (a: Badge, b: Badge) => Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left))
    * Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

/** Where a letter of this size stands: beside the number of its inserter, or over or under it where the first place would cover another number or letter */
function besideNumber(number: Badge, { width, height }: { width: number; height: number }, taken: readonly Badge[]): Badge {
    const top = number.top + (number.height - height) / 2, left = number.left + (number.width - width) / 2;
    const places = [[number.left + number.width, top], [number.left - width, top], [left, number.top - height], [left, number.top + number.height]].map(([left, top]) => ({ left, top, width, height }));
    let best = places[0], least = Infinity;
    for (const place of places) {
        const covered = taken.reduce((sum, badge) => sum + sharedArea(place, badge), 0);
        // less than a pixel is rounding
        if (covered < 1) return place;
        if (covered < least) { best = place; least = covered; }
    }
    return best;
}

/** The letter of each combinator on what it switches on: a square, or round where its colour is used a second time. Those of `selected` have the rim of a selection */
export function lettersLayer(picture: BuildPicture, combinators: readonly LayoutCombinator[], selected?: LayoutCombinator): PictureLayer {
    // the places from the middle of each entity: they stay the same until the zoom changes, also while the picture moves
    let placed: { scale: number; at: Map<string, Badge> } | null = null;
    const placesOf = (surface: PictureSurface): Map<string, Badge> => {
        const { scale, scene } = surface;
        if (placed?.scale === scale) return placed.at;
        const font = fontOf(scale, 0.34);
        const numbers = new Map(scene.items.flatMap(item => {
            const row = picture.rows.get(item.key);
            return item.kind === 'inserter' && row !== undefined ? [[item.key, badgeOf(surface, item, numberOf(surface, row))] as const] : [];
        }));
        const taken = [...numbers.values()], at = new Map<string, Badge>();
        for (const { kind, ids, letter: { letter } } of combinators) for (const id of ids) for (const item of itemsOf(surface, picture, `${kind}:${id}`)) {
            const size = { width: Math.max(font * 1.3, letter.length * font * 0.7 + font * 0.5), height: font * 1.3 };
            const number = numbers.get(item.key), box = surface.boxOf(item.rect), middle = middleOf(surface, item);
            const badge = number === undefined ? { left: box.x + box.width - size.width - 1, top: box.y + 1, ...size } : besideNumber(number, size, taken);
            taken.push(badge);
            at.set(item.key, { ...size, left: badge.left - middle.x, top: badge.top - middle.y });
        }
        placed = { scale, at };
        return at;
    };
    return { key: 'letters', paint(surface) {
        const { ctx } = surface;
        const places = placesOf(surface);
        for (const combinator of combinators) for (const id of combinator.ids) for (const item of itemsOf(surface, picture, `${combinator.kind}:${id}`)) {
            const { letter, round } = combinator.letter;
            const place = places.get(item.key);
            if (place === undefined) continue;
            const { x, y } = middleOf(surface, item), { width, height } = place;
            const badge = { ...place, left: x + place.left, top: y + place.top };
            if (combinator === selected) {
                for (const [stroke, line] of [[LAYOUT_MARKS.selection.dark, 7], [LAYOUT_MARKS.selection.light, 4]] as const) {
                    ctx.beginPath();
                    ctx.roundRect(badge.left, badge.top, width, height, round ? height / 2 : 3);
                    ctx.strokeStyle = stroke;
                    ctx.lineWidth = line;
                    ctx.stroke();
                }
            }
            paintBadge(surface, badge, letter, { fill: combinatorColour(combinator.letter), ink: COMBINATOR_INK, edge: COMBINATOR_INK, round });
        }
    } };
}

/** The line that joins what one combinator switches on, dashed, so that what lies under it shows */
export function joinLayer(picture: BuildPicture, combinator: LayoutCombinator): PictureLayer {
    return { key: 'join', paint(surface) {
        const { ctx } = surface;
        const points = combinator.ids.flatMap(id => itemsOf(surface, picture, `${combinator.kind}:${id}`).map(item => middleOf(surface, item)));
        if (points.length < 2) return;
        ctx.beginPath();
        points.forEach(({ x, y }, index) => { if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = COMBINATOR_INK;
        ctx.lineWidth = 5;
        ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.setLineDash([7, 5]);
        ctx.strokeStyle = combinatorColour(combinator.letter);
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.setLineDash([]);
    } };
}

/** Outlines the entities of these rows, in the colour of what the timeline points at or in one of its own */
export function outlinesLayer(picture: BuildPicture, rows: ReadonlySet<string>, colour = OUTLINE): PictureLayer {
    return { key: 'outlines', paint(surface) {
        const { ctx, boxOf, scale } = surface;
        // round the mark of what is on also where a tile is smaller than that
        const room = Math.max(2, (10 - scale) / 2);
        const items = [...rows].flatMap(row => itemsOf(surface, picture, row));
        if (items.length === 0) return;
        ctx.beginPath();
        for (const { rect } of items) {
            const { x, y, width, height } = boxOf(rect, room);
            ctx.roundRect(x, y, width, height, 3);
        }
        for (const [stroke, line] of [[COMBINATOR_INK, 6], [colour, 3.5]] as const) {
            ctx.strokeStyle = stroke;
            ctx.lineWidth = line;
            ctx.stroke();
        }
    } };
}

/** Everything but these rows is paler */
export function dimmedLayer(picture: BuildPicture, rows: ReadonlySet<string>): PictureLayer {
    return { key: 'dimmed', paint(surface) {
        const { ctx, width, height } = surface;
        ctx.globalAlpha = 0.65;
        ctx.fillStyle = LAYOUT_GROUND;
        ctx.fillRect(0, 0, width, height);
        ctx.globalAlpha = 1;
        surface.drawItems([...rows].flatMap(row => itemsOf(surface, picture, row)));
    } };
}

const selectionOf = (row: string | undefined): EntitySelection | null => {
    if (row === undefined) return null;
    const [kind, id] = row.split(':');
    return { kind: kind as SelectorEntityType, id: Number(id) };
};

/** Selects one entity at a time, by click or key, and tells which one is under the pointer */
export function pinTool({ rows }: BuildPicture, onPoint: (entity: EntitySelection | null) => void): PictureTool {
    const selecting = selectTool();
    return { ...selecting, key: 'pin', guide: 'One entity is selected at a time, so Shift and Ctrl add none.', start(picture) {
        const session = selecting.start(picture);
        let pointed: string | undefined;
        const point = (row: string | undefined) => {
            if (row === pointed) return;
            pointed = row;
            onPoint(selectionOf(row));
        };
        return {
            ...session,
            pointer(event) {
                if (event.phase === 'hover') point(rows.get(picture.itemAt(event)?.key ?? ''));
                else if (event.phase === 'leave') point(undefined);
                return session.pointer?.({ ...event, shift: false, ctrl: false });
            },
            // the keys that add to a selection
            key: ({ key, shift, ctrl }) => (ctrl && key.toLowerCase() === 'a') || (shift && /^(Arrow|Page|Enter$| $)/.test(key)),
            end: () => { point(undefined); session.end?.(); },
        };
    } };
}

/** The entity that a selection of the picture means, null for one that is no row of the clock */
export const pinnedOf = ({ rows }: BuildPicture, keys: ReadonlySet<string>): EntitySelection | null => selectionOf([...keys].flatMap(key => rows.get(key) ?? []).at(0));
