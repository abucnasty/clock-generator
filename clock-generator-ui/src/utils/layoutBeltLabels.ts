import { DRAWING, beltColour } from '@/theme/layoutColors';
import { preSideFeedPiecesOf } from 'clock-generator/light';
import { LAYOUT_TILE_PX } from './layoutBounds';
import { showsItems, UNKNOWN_ITEM } from './layoutBeltArt';
import type { PictureLook } from './layoutLook';
import { dot, INK, lanesOf, paintPlate, paintText, paintThing, rateText, RUN, type PicturePictures, type Point, type RouteAnswer, type RouteLod } from './layoutPainter';
import type { RouteCamera, ViewBox, ViewSize } from './layoutRouteCamera';
import type { BeltSceneRate, RoutePiece, RouteScene } from './layoutRouteScene';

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

const TEXT = DRAWING.label, QUIET_TEXT = DRAWING.quiet, RATE_TEXT = DRAWING.rate, EDGE = DRAWING.edge;
const ICON = 15, ROW = 18, PAD = 6;
/** Below this picture width, rate numbers are shown only at detail zoom so labels stay readable on phone screens. */
const NARROW_RATE_PX = 480;
/** The distances from its belt that a label is tried at, and so many tiles of the belt */
const GAPS = [3, 16, 32, 51, 74, 100, 135, 171], TRIED_TILES = 12;
/** The room between two labels, and to the edge of the view */
const CLEAR = 2, EDGE_ROOM = 3;
/** At most so many items of a lane; the rest is a number */
const LANE_ICONS = 3;

interface NumberedBelt {
    first: number;
    place: number;
    tiles: RoutePiece[];
    /** Tiles on the downstream stretch after any internal side feed; on upstream stubs, lanes do not match the numbered belt. */
    main_tiles: RoutePiece[];
    /** True for a splitter-only numbered line: hidden normally, shown with its dash while lane rates are on. */
    splitter_only: boolean;
    lanes: readonly [Thing[], Thing[]] | null;
    not_known: readonly [boolean, boolean];
    /** Downstream-stretch lanes/open flags used only while lane rates are on so labels match the rated stretch. */
    main_lanes: readonly [Thing[], Thing[]] | null;
    main_not_known: readonly [boolean, boolean];
    shows: boolean;
    stacks: readonly [number | null, number | null];
    rates?: BeltSceneRate | null;
}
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
    const lanesFrom = (source: readonly RoutePiece[]) => {
        const lanes = ([0, 1] as const).map(lane => {
            const things = new Map<string, Thing>();
            for (const piece of source) for (const item of piece.lanes?.[lane].items ?? []) things.set(`${item.name} ${item.quality}`, item);
            return [...things.values()];
        });
        const open = ([0, 1] as const).map(lane => source.some(piece => piece.lanes?.[lane].not_known === true));
        const known = source.some(piece => piece.lanes !== undefined);
        return { lanes: known ? [lanes[0], lanes[1]] as readonly [Thing[], Thing[]] : null, not_known: [open[0], open[1]] as readonly [boolean, boolean] };
    };
    const belts = [...scene.lines.values()].flatMap(({ first, place, stacks = [null, null], rates }): NumberedBelt[] => {
        // a splitter beside a belt is a line of its own: omitted normally, kept so lane rates can mark it with a dash
        const all_pieces = scene.by_line.get(first) ?? [];
        const belt_pieces = all_pieces.filter(piece => piece.kind !== 'splitter');
        const splitter_only = belt_pieces.length === 0;
        const pieces = splitter_only ? all_pieces : belt_pieces;
        if (pieces.length === 0) return [];
        const pre_side_feed = preSideFeedPiecesOf(pieces);
        const start = pieces.find(isStart) ?? pieces[0];
        const ordered = [start, ...pieces.filter(piece => piece !== start)];
        const main_tiles = ordered.filter(piece => !pre_side_feed.has(piece.entity_number));
        const all_info = lanesFrom(pieces);
        const main_info = main_tiles.length > 0 && main_tiles.length < pieces.length ? lanesFrom(main_tiles) : all_info;
        return [{ first, place, tiles: ordered, main_tiles, splitter_only,
            lanes: all_info.lanes, not_known: all_info.not_known,
            main_lanes: main_info.lanes, main_not_known: main_info.not_known,
            shows: pieces.some(showsItems), stacks, ...(rates !== undefined && { rates }) }];
    });
    const ground = { belts, taken, beacons, machines };
    grounds.set(scene, ground);
    return ground;
}

interface BeltLabelInput {
    scene: RouteScene;
    camera: RouteCamera;
    size: ViewSize;
    look: PictureLook;
    lod: RouteLod;
    answers?: ReadonlyMap<number, RouteAnswer>;
    /** What lies over the view: the zoom buttons and the locator */
    obstacles?: readonly ViewBox[];
}

function formatBeltRate(value: number, scope: 'whole' | 'per_copy'): string {
    const base = rateText({ value });
    return scope === 'per_copy' ? `${base} (1 copy)` : base;
}

/** What a label says, and how large that makes it */
function contentsOf(
    { place, tiles, lanes: all_lanes, not_known: all_not_known, main_lanes, main_not_known, shows, stacks, rates }: NumberedBelt,
    { look, lod, answers }: BeltLabelInput,
    show_rates: boolean,
): { parts: LabelPart[]; width: number; height: number } | null {
    const active_rates = show_rates && look.belts.rates && rates !== undefined ? rates : undefined;
    const lanes = active_rates !== undefined ? main_lanes : all_lanes;
    const not_known = active_rates !== undefined ? main_not_known : all_not_known;
    const answered = lanes === null ? lanesOf(tiles[0], answers) : undefined;
    // the belt shows its items itself, but from afar, or where no tile of it is long enough
    const with_items = look.belts.items && (lod !== 'detail' || !shows);
    const has_lane_rates = active_rates !== undefined && active_rates !== null
        && (active_rates.lanes[0] !== null || active_rates.lanes[1] !== null);
    const has_total_rate = active_rates !== undefined && active_rates !== null && active_rates.total !== null;
    const has_dash_rate = active_rates === null;

    const parts: LabelPart[] = [];
    let right = PAD;
    if (look.belts.numbers) {
        const text = `B${place}`;
        parts.push({ x: right, y: 0, text, size: 13, colour: TEXT });
        right += text.length * 7.4 + 3;
    }
    const start = right;
    const per_lane_detail = look.belts.stacks || has_lane_rates;
    const rows = ([0, 1] as const).map(lane => {
        const items = !with_items && !per_lane_detail ? [] : lanes?.[lane] ?? answered?.[lane].items ?? [];
        const open = not_known[lane] || answered?.[lane].not_known === true;
        const empty = (lanes?.[lane] ?? answered?.[lane].items)?.length === 0 && !open;
        const stack = look.belts.stacks && !empty ? stacks[lane] : null;
        const lane_rate = has_lane_rates ? active_rates.lanes[lane] : null;
        const lane_dash = has_lane_rates && !empty && lane_rate === null;
        const lane_scope = has_lane_rates ? active_rates.lane_scopes[lane] : 'whole';
        return { lane, items: look.belts.items ? items : [], open: open && with_items, stack, lane_rate, lane_dash, lane_scope };
    }).filter(row => row.items.length > 0 || row.open || row.stack !== null || row.lane_rate !== null || row.lane_dash);
    const stacked = per_lane_detail && rows.length > 0;
    const saidOf = ({ items, open }: (typeof rows)[number]) => JSON.stringify([items.map(({ name, quality = 'normal' }) => [name, quality]), open]);
    // two lanes with the same on them are said once
    if (!stacked && rows.length === 2 && saidOf(rows[0]) === saidOf(rows[1])) rows.pop();

    const extra_footer = stacked && (has_total_rate || has_dash_rate);
    const total_rows = stacked ? rows.length + (extra_footer ? 1 : 0) : 1;
    let widest = right;
    const addWords = (text: string, y: number, colour: string, size = 11, factor = 0.56) => {
        parts.push({ x: right, y, text, size, colour });
        right += text.length * size * factor + 3;
    };

    rows.forEach(({ lane, items, open, stack, lane_rate, lane_dash, lane_scope }, index) => {
        const y = stacked ? (index - (total_rows - 1) / 2) * (ROW - 1) : 0;
        if (stacked) right = start;
        if (stacked) addWords(`L${lane + 1}`, y, QUIET_TEXT);
        for (const thing of items.slice(0, LANE_ICONS)) {
            parts.push({ x: right + ICON / 2, y, thing });
            right += ICON + 2;
        }
        if (items.length > LANE_ICONS) addWords(`+${items.length - LANE_ICONS}`, y, QUIET_TEXT);
        if (open) addWords('?', y, UNKNOWN_ITEM, 13);
        if (stack !== null) addWords(`×${stack}`, y, TEXT);
        if (lane_rate !== null) addWords(formatBeltRate(lane_rate, lane_scope), y, RATE_TEXT, 11, 0.58);
        else if (lane_dash) addWords('—', y, QUIET_TEXT);
        widest = Math.max(widest, right);
    });

    if (has_total_rate) {
        const y = extra_footer ? (rows.length - (total_rows - 1) / 2) * (ROW - 1) : 0;
        if (extra_footer) right = start;
        addWords('total', y, QUIET_TEXT, 11, 0.45);
        addWords(formatBeltRate(active_rates.total!, active_rates.scope), y, RATE_TEXT, 11, 0.58);
        widest = Math.max(widest, right);
    } else if (has_dash_rate) {
        const y = extra_footer ? (rows.length - (total_rows - 1) / 2) * (ROW - 1) : 0;
        if (extra_footer) right = start;
        addWords('—', y, QUIET_TEXT);
        widest = Math.max(widest, right);
    }

    const height = total_rows > 1 ? total_rows * ROW + 2 : ROW + 2;
    return parts.length === 0 ? null : { parts, width: Math.round(widest + PAD - 2), height };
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
            if (belt.splitter_only) return [];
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
    const rates_fit_viewport = size.width >= NARROW_RATE_PX || lod === 'detail';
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
        if (!look.belts.rates && belt.splitter_only) return [];
        const inView = (list: readonly RoutePiece[]) => list
            .map(({ x, y, direction }) => ({ x: x * scale + camera.x, y: y * scale + camera.y, direction }))
            .filter(({ x, y }) => x >= 0 && x <= size.width && y >= 0 && y <= size.height);
        const visible_main = look.belts.rates ? inView(belt.main_tiles) : [];
        const visible = look.belts.rates && visible_main.length > 0 ? visible_main : inView(belt.tiles);
        if (visible.length === 0) return [];
        // On a stretch before a side feed (only upstream stubs visible), physical lanes do not match the numbered belt: omit lane rates.
        const show_rates = look.belts.rates && rates_fit_viewport && visible_main.length > 0;
        if (belt.splitter_only && !(show_rates && belt.rates !== undefined)) return [];
        const contents = contentsOf(belt, input, show_rates);
        if (contents === null) return [];
        const { parts, width, height } = contents;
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
    ctx.strokeStyle = DRAWING.leader;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const { leader } of labels) if (leader !== null) { ctx.moveTo(leader.from.x, leader.from.y); ctx.lineTo(leader.to.x, leader.to.y); }
    ctx.stroke();
    for (const { leader } of labels) if (leader !== null) dot(ctx, leader.from.x, leader.from.y, 2.75, DRAWING.label);
    for (const { left, top, width, height, parts, edge } of labels) {
        paintPlate({ ctx }, left, top, width, height, 4, INK, edge, 1.25);
        for (const part of parts) {
            const x = left + part.x, y = top + height / 2 + part.y;
            if ('thing' in part) paintThing({ ctx, pictures }, part.thing, x, y, ICON);
            else paintText({ ctx }, part.text, x, y + 0.5, part.size, part.colour, { align: 'left' });
        }
    }
}
