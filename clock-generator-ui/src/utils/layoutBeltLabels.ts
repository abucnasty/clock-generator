import { formatNumberText } from './numberText';
import { LAYOUT_TILE_PX } from './layoutBounds';
import { showsItems, UNKNOWN_ITEM } from './layoutBeltArt';
import { beltColour } from './layoutColours';
import type { PictureLook } from './layoutLook';
import { dot, INK, lanesOf, paintPlate, paintText, paintThing, RUN, type PicturePictures, type Point, type RouteAnswer, type RouteLod } from './layoutPainter';
import type { RouteCamera, ViewBox, ViewSize } from './layoutRouteCamera';
import type { RoutePiece, RouteScene } from './layoutRouteScene';

type Thing = { name: string; quality?: string };
/** What stands in a label, from its left edge: words, or a picture about its centre */
type LabelPart = { x: number; y: number } & ({ text: string; size: number; colour: string } | { thing: Thing });

/** The number of a belt beside it, with the items of its lanes where the belt itself does not show them */
export interface BeltLabel extends ViewBox {
    first: number;
    parts: LabelPart[];
    edge: string;
    /** The line to its belt, which a dot marks; none where it stands on the belt itself */
    leader: { from: Point; to: Point } | null;
}

const TEXT = '#f3f6fc', QUIET_TEXT = '#aab6c8', EDGE = '#93a2b5';
const ICON = 15, ROW = 18, PAD = 6;
/** The distances from its belt that a label is tried at, and so many tiles of the belt */
const GAPS = [3, 16, 32, 51, 74, 100, 135, 171], TRIED_TILES = 12;
/** The room between two labels, and to the edge of the view */
const CLEAR = 2, EDGE_ROOM = 3;
/** At most so many items of a lane; the rest is a number */
const LANE_ICONS = 3;

interface NumberedBelt { first: number; place: number; tiles: RoutePiece[]; lanes: readonly [Thing[], Thing[]] | null; not_known: readonly [boolean, boolean]; shows: boolean; stacks: readonly [number | null, number | null] }
/** The tiles of the beacons are apart: a label keeps clear of them only while they are drawn with their modules */
interface LabelGround { belts: NumberedBelt[]; taken: Set<number>; beacons: Set<number>; machines: Set<number> }

const tileKey = (x: number, y: number) => (x + 0x80000) * 0x100000 + (y + 0x80000);
const grounds = new WeakMap<RouteScene, LabelGround>();

/** The belts of a scene that have a number, and the tiles a label keeps clear of: all but beacons, poles and pipes. Read once per scene */
function groundOf(scene: RouteScene): LabelGround {
    const kept = grounds.get(scene);
    if (kept !== undefined) return kept;
    const taken = new Set<number>(), beacons = new Set<number>(), machines = new Set<number>(), line_at = new Map<number, number>();
    for (const item of scene.items) {
        if (item.kind === 'box' && item.box.kind === 'other') continue;
        const tiles = item.kind === 'box' && item.box.kind === 'beacon' ? beacons : taken;
        for (let x = Math.floor(item.rect.min_x); x < item.rect.max_x; x++) for (let y = Math.floor(item.rect.min_y); y < item.rect.max_y; y++) {
            tiles.add(tileKey(x, y));
            if (item.kind === 'box' && item.box.kind === 'machine') machines.add(tileKey(x, y));
            if (item.kind === 'piece') line_at.set(tileKey(x, y), item.piece.line);
        }
    }
    const isStart = (piece: RoutePiece) => {
        const run = RUN[piece.direction];
        return piece.kind === 'belt' && (piece.shape ?? 'straight') === 'straight' && run !== undefined && line_at.get(tileKey(Math.floor(piece.x - run[0]), Math.floor(piece.y - run[1]))) !== piece.line;
    };
    const belts = [...scene.lines.values()].flatMap(({ first, place, stacks = [null, null] }): NumberedBelt[] => {
        // a splitter beside a belt is a line of its own, and no belt
        const pieces = (scene.by_line.get(first) ?? []).filter(piece => piece.kind !== 'splitter');
        if (pieces.length === 0) return [];
        const start = pieces.find(isStart) ?? pieces[0];
        const lanes = ([0, 1] as const).map(lane => {
            const things = new Map<string, Thing>();
            for (const piece of pieces) for (const item of piece.lanes?.[lane].items ?? []) things.set(`${item.name} ${item.quality}`, item);
            return [...things.values()];
        });
        const open = ([0, 1] as const).map(lane => pieces.some(piece => piece.lanes?.[lane].not_known === true));
        const known = pieces.some(piece => piece.lanes !== undefined);
        return [{ first, place, tiles: [start, ...pieces.filter(piece => piece !== start)], lanes: known ? [lanes[0], lanes[1]] : null, not_known: [open[0], open[1]],
            shows: pieces.some(showsItems), stacks }];
    });
    const ground = { belts, taken, beacons, machines };
    grounds.set(scene, ground);
    return ground;
}

/** Target flow rate for a belt's physical lanes, using only generator-supplied machine output rates. */
export type BeltTargetRate =
    | { kind: 'lanes'; lane1: number | null; lane2: number | null }
    | { kind: 'combined'; total: number }
    | { kind: 'unknown' };

interface BeltLabelInput {
    scene: RouteScene;
    camera: RouteCamera;
    size: ViewSize;
    look: PictureLook;
    lod: RouteLod;
    answers?: ReadonlyMap<number, RouteAnswer>;
    /** Target rates keyed by belt line `first`, shown when `show_lane_rates` is enabled. */
    belt_rates?: ReadonlyMap<number, BeltTargetRate>;
    show_lane_rates?: boolean;
    /** What lies over the view: the zoom buttons and the locator */
    obstacles?: readonly ViewBox[];
}

const formatLaneRate = (rate: number | null | undefined): string =>
    rate === null || rate === undefined ? '—' : `${formatNumberText(rate, { max_decimals: 2 })}/s`;

/** What a label says, and how large that makes it */
function contentsOf({ first, place, tiles, lanes, not_known, shows, stacks }: NumberedBelt, { look, lod, answers, belt_rates, show_lane_rates = false }: BeltLabelInput): { parts: LabelPart[]; width: number; height: number } | null {
    const answered = lanes === null ? lanesOf(tiles[0], answers) : undefined;
    // the belt shows its items itself, but from afar, or where no tile of it is long enough
    const with_items = look.belts.items && (lod !== 'detail' || !shows);
    const belt_rate = show_lane_rates ? belt_rates?.get(first) ?? { kind: 'unknown' } : null;
    const parts: LabelPart[] = [];
    let right = PAD;
    if (look.belts.numbers) {
        const text = `B${place}`;
        parts.push({ x: right, y: 0, text, size: 13, colour: TEXT });
        right += text.length * 7.4 + 3;
    }
    const start = right;
    const is_combined = belt_rate?.kind === 'combined';
    const is_unknown_rate = belt_rate?.kind === 'unknown';
    const rows = ([0, 1] as const).map(lane => {
        const items = !with_items && !look.belts.stacks && !show_lane_rates ? [] : lanes?.[lane] ?? answered?.[lane].items ?? [];
        const open = not_known[lane] || answered?.[lane].not_known === true;
        const empty = (lanes?.[lane] ?? answered?.[lane].items)?.length === 0 && !open;
        const stack = look.belts.stacks && !empty ? stacks[lane] : null;
        const rate = belt_rate?.kind === 'lanes' ? (lane === 0 ? belt_rate.lane1 : belt_rate.lane2) : null;
        const show_lane_dash = belt_rate?.kind === 'lanes' && rate === null && !empty;
        return { lane, items: look.belts.items ? items : [], open: open && with_items, stack, rate, show_lane_dash };
    }).filter(row => row.items.length > 0 || row.open || row.stack !== null || row.rate !== null || row.show_lane_dash);
    const stacked = (look.belts.stacks || belt_rate?.kind === 'lanes') && rows.length > 0;
    const saidOf = ({ items, open }: (typeof rows)[number]) => JSON.stringify([items.map(({ name, quality = 'normal' }) => [name, quality]), open]);
    // two lanes with the same on them are said once
    if (!stacked && rows.length === 2 && saidOf(rows[0]) === saidOf(rows[1])) rows.pop();
    let widest = right;
    rows.forEach(({ lane, items, open, stack, rate, show_lane_dash }, index) => {
        const y = stacked ? (index - (rows.length - 1) / 2) * (ROW - 1) : 0;
        if (stacked) right = start;
        const words = (text: string, colour: string, size = 11) => {
            parts.push({ x: right, y, text, size, colour });
            right += text.length * size * 0.56 + 3;
        };
        if (stacked) words(`L${lane + 1}`, QUIET_TEXT);
        for (const thing of items.slice(0, LANE_ICONS)) {
            parts.push({ x: right + ICON / 2, y, thing });
            right += ICON + 2;
        }
        if (items.length > LANE_ICONS) words(`+${items.length - LANE_ICONS}`, QUIET_TEXT);
        if (open) words('?', UNKNOWN_ITEM, 13);
        if (stack !== null) words(`×${stack}`, TEXT);
        if (rate !== null) words(formatLaneRate(rate), TEXT);
        else if (show_lane_dash) words('—', QUIET_TEXT);
        widest = Math.max(widest, right);
    });
    if (is_combined) {
        const text = `${formatLaneRate(belt_rate.total)} total`;
        parts.push({ x: widest + 2, y: 0, text, size: 11, colour: TEXT });
        widest += text.length * 11 * 0.56 + 5;
    } else if (is_unknown_rate) {
        parts.push({ x: widest + 2, y: 0, text: '—', size: 11, colour: QUIET_TEXT });
        widest += 11;
    }
    return parts.length === 0 ? null : { parts, width: Math.round(widest + PAD - 2), height: stacked && rows.length > 1 ? 2 * ROW + 2 : ROW + 2 };
}

/** Compact overview label: belt number and at most one representative item. */
function overviewContentsOf({ place, tiles, lanes, not_known }: NumberedBelt, { look, answers }: BeltLabelInput): { parts: LabelPart[]; width: number; height: number } | null {
    const answered = lanes === null ? lanesOf(tiles[0], answers) : undefined;
    const parts: LabelPart[] = [];
    let right = PAD - 1;
    if (look.belts.numbers) {
        const text = `B${place}`;
        parts.push({ x: right, y: 0, text, size: 11, colour: TEXT });
        right += text.length * 6.4 + 3;
    }
    if (look.belts.items) {
        const lane_items = [lanes?.[0] ?? answered?.[0].items ?? [], lanes?.[1] ?? answered?.[1].items ?? []];
        const first_item = lane_items[0][0] ?? lane_items[1][0];
        const open = not_known[0] || not_known[1] || answered?.[0].not_known === true || answered?.[1].not_known === true;
        if (first_item !== undefined) {
            parts.push({ x: right + (ICON - 2) / 2, y: 0, thing: first_item });
            right += ICON;
        } else if (open) {
            parts.push({ x: right, y: 0, text: '?', size: 11, colour: UNKNOWN_ITEM });
            right += 7.5;
        }
    }
    return parts.length === 0 ? null : { parts, width: Math.round(right + PAD - 2), height: ROW };
}

/** The labels of the belts in view, each beside its belt on tiles where nothing stands, and none over another */
export function beltLabelsOf(input: BeltLabelInput): BeltLabel[] {
    const { scene, camera, size, look, lod, obstacles = [] } = input;
    const { belts, taken, beacons, machines } = groundOf(scene);
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const placed: ViewBox[] = [...obstacles];
    const covers = (box: ViewBox, others: readonly ViewBox[]) => others.some(other => box.left < other.left + other.width + CLEAR && other.left < box.left + box.width + CLEAR && box.top < other.top + other.height + CLEAR && other.top < box.top + box.height + CLEAR);
    const clamp = (value: number, length: number, most: number) => Math.max(EDGE_ROOM + 1, Math.min(most - length - EDGE_ROOM - 1, value));
    if (lod === 'overview') {
        if (!look.belts.numbers && !look.belts.items) return [];
        const overview_gaps = [10, 22, 36, 52];
        const overview_dirs = [[0, -1], [0, 1], [-1, 0], [1, 0]] as const;
        return belts.flatMap((belt): BeltLabel[] => {
            const contents = overviewContentsOf(belt, input);
            if (contents === null) return [];
            const { parts, width, height } = contents;
            const edge = look.belts.colours ? beltColour(belt.place) : EDGE;
            const visible = belt.tiles
                .map(({ x, y }) => ({ x: x * scale + camera.x, y: y * scale + camera.y }))
                .filter(({ x, y }) => x >= 0 && x <= size.width && y >= 0 && y <= size.height);
            if (visible.length === 0) return [];
            const picks = visible.length === 1 ? visible : [visible[Math.floor(visible.length / 2)], visible[0]];
            for (const { x, y } of picks) {
                const box = { left: Math.round(clamp(x - width / 2, width, size.width)), top: Math.round(clamp(y - height / 2, height, size.height)), width, height };
                if (covers(box, placed)) continue;
                placed.push(box);
                return [{ first: belt.first, ...box, parts, edge, leader: null }];
            }
            for (const gap of overview_gaps) for (const { x, y } of picks) for (const [dx, dy] of overview_dirs) {
                const left = Math.round(clamp(dx !== 0 ? x + dx * (gap + width / 2) - width / 2 : x - width / 2, width, size.width));
                const top = Math.round(clamp(dy !== 0 ? y + dy * (gap + height / 2) - height / 2 : y - height / 2, height, size.height));
                const box = { left, top, width, height };
                if (covers(box, placed)) continue;
                const to = { x: Math.max(left, Math.min(left + width, x)), y: Math.max(top, Math.min(top + height, y)) };
                placed.push(box);
                return [{ first: belt.first, ...box, parts, edge, leader: { from: { x, y }, to } }];
            }
            return [];
        });
    }
    const meetsTile = (box: ViewBox, has: (tile: number) => boolean) => {
        const x1 = (box.left + box.width + 1 - camera.x) / scale, y1 = (box.top + box.height + 1 - camera.y) / scale;
        for (let x = Math.floor((box.left - 1 - camera.x) / scale); x < x1; x++) for (let y = Math.floor((box.top - 1 - camera.y) / scale); y < y1; y++) if (has(tileKey(x, y))) return true;
        return false;
    };
    const isFree = (box: ViewBox) => {
        if (box.left < EDGE_ROOM || box.top < EDGE_ROOM || box.left + box.width > size.width - EDGE_ROOM || box.top + box.height > size.height - EDGE_ROOM || covers(box, placed)) return false;
        return !meetsTile(box, tile => taken.has(tile) || (look.beacons === 'all' && beacons.has(tile)));
    };
    return belts.flatMap((belt): BeltLabel[] => {
        const contents = contentsOf(belt, input);
        if (contents === null) return [];
        const { parts, width, height } = contents;
        const visible = belt.tiles.map(({ x, y, direction }) => ({ x: x * scale + camera.x, y: y * scale + camera.y, direction })).filter(({ x, y }) => x >= 0 && x <= size.width && y >= 0 && y <= size.height);
        if (visible.length === 0) return [];
        const every = Math.max(1, Math.ceil(visible.length / TRIED_TILES));
        const tried = visible.filter((_, index) => index % every === 0);
        const labelAt = (left: number, top: number, leader: BeltLabel['leader']): BeltLabel[] => {
            const label = { first: belt.first, left: Math.round(left), top: Math.round(top), width, height, parts, edge: look.belts.colours ? beltColour(belt.place) : EDGE, leader };
            placed.push(label);
            return [label];
        };
        // a line across a machine is hard to follow: only where there is no other place
        for (const over of [false, true]) for (const gap of GAPS) for (const { x, y, direction } of tried) {
            const run = RUN[direction] ?? RUN[0], far = scale / 2 + gap;
            for (const [dx, dy] of [[-run[0], -run[1]], [0, -1], [0, 1], [-1, 0], [1, 0]]) {
                const left = dx !== 0 ? x + dx * (far + width / 2) - width / 2 : clamp(x - width / 2, width, size.width);
                const top = dy !== 0 ? y + dy * (far + height / 2) - height / 2 : clamp(y - height / 2, height, size.height);
                const from = { x: x + dx * (scale / 2 - 2), y: y + dy * (scale / 2 - 2) }, to = { x: x + dx * far, y: y + dy * far };
                const line = { left: Math.min(from.x, to.x), top: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
                if (!isFree({ left, top, width, height }) || covers(line, placed) || (!over && meetsTile(line, tile => machines.has(tile)))) continue;
                placed.push(line);
                return labelAt(left, top, { from, to });
            }
        }
        // no free place near it: on the belt itself, where no other label is
        for (const { x, y } of tried) {
            const box = { left: clamp(x - width / 2, width, size.width), top: clamp(y - height / 2, height, size.height), width, height };
            if (!covers(box, placed)) return labelAt(box.left, box.top, null);
        }
        return [];
    });
}

export function paintBeltLabels(ctx: CanvasRenderingContext2D, labels: readonly BeltLabel[], pictures: PicturePictures) {
    ctx.strokeStyle = '#bfcadb';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const { leader } of labels) if (leader !== null) { ctx.moveTo(leader.from.x, leader.from.y); ctx.lineTo(leader.to.x, leader.to.y); }
    ctx.stroke();
    for (const { leader } of labels) if (leader !== null) dot(ctx, leader.from.x, leader.from.y, 2.75, '#f3f6fc');
    for (const { left, top, width, height, parts, edge } of labels) {
        paintPlate({ ctx }, left, top, width, height, 4, INK, edge, 1.25);
        for (const part of parts) {
            const x = left + part.x, y = top + height / 2 + part.y;
            if ('thing' in part) paintThing({ ctx, pictures }, part.thing, x, y, ICON);
            else paintText({ ctx }, part.text, x, y + 0.5, part.size, part.colour, { align: 'left' });
        }
    }
}
