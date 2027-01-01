import type { LaneItems } from 'clock-generator/browser';
import { beltColour } from './layoutColours';
import { lanesOf, paintText, paintThing, RUN, type Painter, type Point } from './layoutPainter';
import type { RoutePiece, RouteScene, UndergroundLink } from './layoutRouteScene';

/** The centre line of a piece in tiles: from where its items come in to where they leave, through `via` on a curve */
export interface PieceTrack { from: Point; to: Point; via?: Point; beside?: readonly { from: Point; to: Point }[] }

// adding zero turns a negative zero into zero, so equal points compare equal
const point = (x: number, y: number): Point => ({ x: x + 0, y: y + 0 });

/**
 * The track of one piece, inside its own footprint only: a belt from its back edge to its front edge (a curve from the side
 * its items come in, through its centre), an underground entrance to its hood and an exit from it, a splitter with a track
 * for each of its halves. Pieces that touch meet at their shared edge; nothing joins two pieces across a gap.
 */
export function pieceTrackOf(piece: RoutePiece): PieceTrack {
    const run = RUN[piece.direction] ?? RUN[0];
    const half_along = (run[0] !== 0 ? piece.width : piece.height) / 2;
    const back = point(piece.x - run[0] * half_along, piece.y - run[1] * half_along);
    const front = point(piece.x + run[0] * half_along, piece.y + run[1] * half_along);
    const centre = point(piece.x, piece.y);
    if (piece.kind === 'underground') return piece.end === 'output' ? { from: centre, to: front } : { from: back, to: centre };
    if (piece.kind === 'splitter') {
        const across = (run[0] !== 0 ? piece.height : piece.width) / 4;
        const side = [run[1] * across, -run[0] * across];
        return {
            from: back, to: front,
            beside: [-1, 1].map(sign => ({ from: point(back.x + sign * side[0], back.y + sign * side[1]), to: point(front.x + sign * side[0], front.y + sign * side[1]) }))
                .sort((a, b) => a.from.x - b.from.x || a.from.y - b.from.y),
        };
    }
    if (isCurve(piece)) {
        const incoming = RUN[incomingOf(piece)] ?? run;
        return { from: point(piece.x - incoming[0] * 0.5, piece.y - incoming[1] * 0.5), via: centre, to: front };
    }
    return { from: back, to: front };
}

const isCurve = (piece: RoutePiece) => piece.kind === 'belt' && (piece.shape === 'left' || piece.shape === 'right');
/** The way the items of a piece travel as they come in: a left turn came travelling the way to the right of where it goes */
const incomingOf = (piece: RoutePiece) => isCurve(piece) ? (piece.direction + (piece.shape === 'left' ? 4 : 12)) % 16 : piece.direction;
/** The unit vector to the left of a way of travel, on a picture with north up */
const leftOf = (direction: number): Point => {
    const run = RUN[direction] ?? RUN[0];
    return point(run[1], -run[0]);
};
/** How far the middle of a lane, and the edge of a belt, run from the centre line, in tiles */
const LANE_OFFSET = 0.22, RIM_OFFSET = 0.45;

/**
 * The track of each lane of a piece: lane 1 on the left looking the way the items travel, then lane 2, for each track of
 * the piece. Through a curve each lane enters beside the incoming way and leaves beside the outgoing way, so both stay
 * joined to the straight pieces on either side.
 */
export const laneTracksOf = (piece: RoutePiece): PieceTrack[] => sideTracksOf(piece, LANE_OFFSET);

/** The two tracks that run `offset` tiles to the left and to the right of each track of a piece */
function sideTracksOf(piece: RoutePiece, offset: number): PieceTrack[] {
    const track = pieceTrackOf(piece);
    const out = leftOf(piece.direction), into = leftOf(incomingOf(piece));
    const shift = (at: Point, normal: Point, side: number) => point(at.x + normal.x * offset * side, at.y + normal.y * offset * side);
    const parts: readonly Pick<PieceTrack, 'from' | 'to' | 'via'>[] = track.beside ?? [track];
    return parts.flatMap(part => [1, -1].map((side): PieceTrack => ({
        from: shift(part.from, into, side),
        ...(part.via === undefined ? {} : { via: shift(part.via, point(into.x + out.x, into.y + out.y), side) }),
        to: shift(part.to, out, side),
    })));
}

// ---------------------------------------------------------------------------------------------------------------------
// The picture

const BODY = '#353e47', LANE = '#444e59', RIB = '#303943', TEXTURE = '#17202b', HOUSING = '#232b32', HOOD = '#1b2129', SHADE = '#05090c', ARROW_EDGE = '#192129', WAYS = '#cad3da';
/** The belts of the overview, where a tile is too small for more */
const FAR = '#8290a5';
export const UNKNOWN_ITEM = '#ffe162';

/** The colour of a belt's type and how many ticks mark it, so that it can be told without the colour */
function tierOf(name = ''): { colour: string; ticks: number } {
    if (name.startsWith('turbo')) return { colour: '#85cf66', ticks: 4 };
    if (name.startsWith('express')) return { colour: '#67b3ff', ticks: 3 };
    if (name.startsWith('fast')) return { colour: '#ed8068', ticks: 2 };
    return { colour: '#ebbf4b', ticks: 1 };
}

/** The number the picture prints for the belt of a piece */
const placeOf = (scene: RouteScene, piece: RoutePiece) => scene.lines.get(piece.line)?.place ?? piece.line;
const edgeColourOf = ({ scene, look }: Painter, piece: RoutePiece) => look.belts.colours ? beltColour(placeOf(scene, piece)) : tierOf(piece.name).colour;

/** A point of a piece in pixels: `along` the way it runs and `right` of it, in parts of a tile from its centre */
function localOf({ sx, sy, unit }: Painter, piece: RoutePiece) {
    const run = RUN[piece.direction] ?? RUN[0];
    const x = sx(piece.x), y = sy(piece.y);
    return (along: number, right: number): [number, number] => [x + (along * run[0] - right * run[1]) * unit, y + (along * run[1] + right * run[0]) * unit];
}

function trace({ ctx, sx, sy }: Painter, { from, to, via }: PieceTrack) {
    ctx.moveTo(sx(from.x), sy(from.y));
    if (via === undefined) ctx.lineTo(sx(to.x), sy(to.y));
    else ctx.quadraticCurveTo(sx(via.x), sy(via.y), sx(to.x), sy(to.y));
}

function grouped<Thing>(things: readonly Thing[], keyOf: (thing: Thing) => string): Map<string, Thing[]> {
    const groups = new Map<string, Thing[]>();
    for (const thing of things) {
        const key = keyOf(thing);
        const group = groups.get(key);
        if (group === undefined) groups.set(key, [thing]);
        else group.push(thing);
    }
    return groups;
}

/** Whether a tile has an arrow: each second one, and each piece that is not a straight belt */
const hasArrow = (piece: RoutePiece) => piece.kind !== 'belt' || isCurve(piece) || (Math.floor(piece.x) + Math.floor(piece.y)) % 2 === 0;
const isStraight = (piece: RoutePiece) => piece.kind === 'belt' && !isCurve(piece) && RUN[piece.direction] !== undefined;
/** What can show items: a belt, and the open half of an underground belt */
export const showsItems = (piece: RoutePiece) => (piece.kind === 'belt' || piece.kind === 'underground') && RUN[piece.direction] !== undefined;
const holdsItems = (lane: LaneItems | undefined) => lane !== undefined && (lane.items.length > 0 || lane.not_known === true);
/** From this size a long belt has items on each of its tiles, and the ticks of its type are shown */
const CLOSE_PX = 36;
const LONG_BELT = 10;

/** Draws belts, each layer over all of them at once: belts never lie over each other, and one path costs less than hundreds */
export function paintPieces(painter: Painter, pieces: readonly RoutePiece[]) {
    if (pieces.length === 0) return;
    const { ctx, scale, unit, lod, look } = painter;
    const strokeAll = (colour: string, width: number, tracks: readonly PieceTrack[], dash?: readonly number[]) => {
        ctx.strokeStyle = colour;
        ctx.lineWidth = width;
        if (dash !== undefined) ctx.setLineDash(dash.map(part => part * unit));
        ctx.beginPath();
        for (const track of tracks) trace(painter, track);
        ctx.stroke();
        if (dash !== undefined) ctx.setLineDash([]);
    };
    if (lod === 'overview') {
        for (const [colour, group] of grouped(pieces, piece => look.belts.colours ? edgeColourOf(painter, piece) : FAR)) {
            strokeAll(colour, Math.max(1, scale * 0.6), group.flatMap(piece => pieceTrackOf(piece).beside ?? [pieceTrackOf(piece)]));
        }
        return;
    }
    const boxed = pieces.filter(piece => piece.kind === 'splitter' || piece.kind === 'loader');
    ctx.fillStyle = HOUSING;
    for (const piece of boxed) ctx.fillRect(painter.sx(piece.x - piece.width / 2) + unit, painter.sy(piece.y - piece.height / 2) + unit, piece.width * scale - 2 * unit, piece.height * scale - 2 * unit);
    strokeAll(BODY, 30 * unit, pieces.flatMap(piece => pieceTrackOf(piece).beside ?? [pieceTrackOf(piece)]));
    const lanes = pieces.flatMap(laneTracksOf);
    strokeAll(LANE, 12.6 * unit, lanes);
    if (lod === 'detail') strokeAll(RIB, 12.6 * unit, lanes, [2, 4]);
    const by_colour = grouped(pieces, piece => edgeColourOf(painter, piece));
    for (const [colour, group] of by_colour) strokeAll(colour, Math.max(1, (lod === 'detail' ? 2.1 : 3) * unit), group.flatMap(piece => sideTracksOf(piece, RIM_OFFSET)));
    if (lod === 'detail') strokeAll(TEXTURE, 2.3 * unit, pieces.flatMap(piece => sideTracksOf(piece, RIM_OFFSET)), [2.5, 5.5]);
    for (const piece of pieces) {
        if (piece.kind === 'splitter') paintHousing(painter, piece);
        else if (piece.kind !== 'belt') paintHood(painter, piece);
    }
    if (look.belts.direction) for (const [colour, group] of by_colour) paintArrows(painter, group, colour);
    if (lod !== 'detail') return;
    if (scale >= CLOSE_PX) for (const [colour, group] of grouped(pieces.filter(isStraight), piece => tierOf(piece.name).colour)) {
        ctx.strokeStyle = colour;
        ctx.lineWidth = 1.5 * unit;
        ctx.beginPath();
        for (const piece of group) {
            const at = localOf(painter, piece);
            for (let tick = 0; tick < tierOf(piece.name).ticks; tick++) {
                ctx.moveTo(...at(5 + tick * 3, 14));
                ctx.lineTo(...at(5 + tick * 3, 10.5));
            }
        }
        ctx.stroke();
    }
    if (look.belts.items) for (const piece of pieces) paintLanes(painter, piece);
}

function polygon(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[]) {
    ctx.beginPath();
    points.forEach(([x, y], index) => index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
    ctx.closePath();
}

/** The hood that an underground belt or a loader goes in under, or comes out of */
function paintHood(painter: Painter, piece: RoutePiece) {
    const { ctx, unit } = painter;
    const at = localOf(painter, piece), sign = piece.end === 'output' ? -1 : 1;
    const to = (along: number, right: number) => at(along * sign, right);
    const colour = edgeColourOf(painter, piece);
    polygon(ctx, [to(-5, -14), to(12, -14), to(15, -10), to(15, 10), to(12, 14), to(-5, 14)]);
    ctx.fillStyle = HOOD;
    ctx.fill();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2 * unit;
    ctx.stroke();
    for (const [along, width, stroke] of [[-3, 5, SHADE], [3, 3, colour], [9, 3, colour]] as const) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width * unit;
        ctx.beginPath();
        ctx.moveTo(...to(along, -12.5));
        ctx.lineTo(...to(along, 12.5));
        ctx.stroke();
    }
}

/** The bar across both halves of a splitter with the ways through it; where one side goes first, the ways of the other are faint and an arrow marks it */
function paintHousing(painter: Painter, piece: RoutePiece) {
    const { ctx, unit, lod } = painter;
    const at = localOf(painter, piece), { input, output } = piece.priority ?? {};
    polygon(ctx, [at(-9, -30), at(7, -30), at(7, 30), at(-9, 30)]);
    ctx.fillStyle = HOOD;
    ctx.fill();
    ctx.strokeStyle = edgeColourOf(painter, piece);
    ctx.lineWidth = 2 * unit;
    ctx.stroke();
    const sides = ['left', 'right'] as const;
    const across = (side: 'left' | 'right') => side === 'left' ? -16 : 16;
    ctx.strokeStyle = WAYS;
    ctx.lineWidth = Math.max(1, 2.6 * unit);
    for (const from of sides) for (const to of sides) {
        ctx.globalAlpha = (input ?? from) === from && (output ?? to) === to ? 1 : 0.35;
        ctx.beginPath();
        ctx.moveTo(...at(-12, across(from)));
        ctx.lineTo(...at(7, across(to)));
        ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (lod !== 'detail') return;
    ctx.fillStyle = WAYS;
    for (const [side, along] of [[input, -14], [output, 5]] as const) if (side !== undefined) {
        polygon(ctx, [at(along, across(side) - 7), at(along + 9, across(side)), at(along, across(side) + 7)]);
        ctx.fill();
    }
}

function paintArrows(painter: Painter, pieces: readonly RoutePiece[], colour: string) {
    const { ctx, unit, lod, look } = painter;
    ctx.beginPath();
    for (const piece of pieces) {
        if (RUN[piece.direction] === undefined || !hasArrow(piece)) continue;
        const at = localOf(painter, piece);
        const beside_items = lod === 'detail' && look.belts.items;
        const under = beside_items && lanesOf(piece, painter.answers)?.some(holdsItems) ? -6 : 10;
        const along = piece.kind === 'splitter' ? 11 : piece.kind !== 'belt' ? (piece.end === 'output' ? under : -under) : beside_items && isStraight(piece) ? 6 : 0;
        for (const right of piece.kind === 'splitter' ? [-16, 16] : [0]) {
            ctx.moveTo(...at(along - 3, right - 5));
            ctx.lineTo(...at(along + 2, right));
            ctx.lineTo(...at(along - 3, right + 5));
        }
    }
    for (const [stroke, width] of [[ARROW_EDGE, 5], [colour, 3]] as const) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = Math.max(1, width * unit);
        ctx.stroke();
    }
}

type ChosenBelts = readonly [ReadonlySet<RoutePiece>, ReadonlySet<RoutePiece>];
const chosen = new WeakMap<RouteScene, { answers: Painter['answers']; belts: ChosenBelts }>();
/**
 * The belts that show what a lane holds whatever stands on them, so that no visible stretch of it looks empty: one for each
 * stretch that has neither an underground end nor a straight tile without an arrow, which show their items anyway.
 */
function chosenOf({ scene, answers }: Pick<Painter, 'scene' | 'answers'>): ChosenBelts {
    const kept = chosen.get(scene);
    if (kept !== undefined && kept.answers === answers) return kept.belts;
    const at = new Map(scene.pieces.filter(showsItems).map(piece => [`${piece.x},${piece.y}`, piece]));
    const made = ([0, 1] as const).map(lane => {
        const holds = (piece: RoutePiece) => holdsItems(lanesOf(piece, answers)?.[lane]);
        const nextOf = (piece: RoutePiece) => {
            if (piece.kind === 'underground' && piece.end !== 'output') return undefined;
            const [dx, dy] = RUN[piece.direction];
            const next = at.get(`${piece.x + dx},${piece.y + dy}`);
            return next?.line === piece.line && holds(next) && !(next.kind === 'underground' && next.end === 'output') ? next : undefined;
        };
        const holding = [...at.values()].filter(holds);
        const follows = new Set(holding.map(nextOf));
        const seen = new Set<RoutePiece>(), picked = new Set<RoutePiece>();
        // the last ones are of belts that run in a circle
        for (const start of [...holding.filter(piece => !follows.has(piece)), ...holding]) {
            const stretch: RoutePiece[] = [];
            for (let piece: RoutePiece | undefined = start; piece !== undefined && !seen.has(piece); piece = nextOf(piece)) {
                seen.add(piece);
                stretch.push(piece);
            }
            if (stretch.length === 0 || stretch.some(piece => piece.kind === 'underground' || (isStraight(piece) && !hasArrow(piece)))) continue;
            const straight = stretch.filter(isStraight), from = straight.length > 0 ? straight : stretch;
            picked.add(from[from.length >> 1]);
        }
        return picked;
    });
    const belts = [made[0], made[1]] as const;
    chosen.set(scene, { answers, belts });
    return belts;
}

/** What each lane of a belt holds. Where a lane can hold several, the tiles along the belt show them in turn */
function paintLanes(painter: Painter, piece: RoutePiece) {
    const lanes = showsItems(piece) ? lanesOf(piece, painter.answers) : undefined;
    if (lanes === undefined) return;
    const { unit, scale, scene, look } = painter;
    const under = piece.kind === 'underground', straight = isStraight(piece);
    const arrow = look.belts.direction && hasArrow(piece);
    const dense = scale >= CLOSE_PX || (scene.by_line.get(piece.line)?.length ?? 0) <= LONG_BELT;
    const each = under || (straight && (dense || !arrow));
    const tile = Math.floor(piece.x) + Math.floor(piece.y);
    const turn = Math.abs(look.belts.direction && !dense ? Math.floor(tile / 2) : tile);
    const at = localOf(painter, piece);
    const size = (under ? 11.5 : straight ? 14 : 12) * unit;
    lanes.forEach((lane, index) => {
        const shown = [...lane.items, ...(lane.not_known === true ? [null] : [])];
        if (shown.length === 0 || !(each || chosenOf(painter)[index].has(piece))) return;
        const item = shown[turn % shown.length];
        // lane 1 is on the left looking the way the belt runs
        const [x, y] = isCurve(piece) ? enteringAt(painter, laneTracksOf(piece)[index]) : at(under ? (piece.end === 'output' ? 10 : -10) : arrow ? -8 : 0, index === 0 ? -7.1 : 7.1);
        if (item === null) paintText(painter, '?', x, y, size, UNKNOWN_ITEM);
        else paintThing(painter, item, x, y, size);
    });
}

/** A point a quarter of the way along the track of a curve, before its arrow */
function enteringAt({ sx, sy }: Painter, { from, to, via = from }: PieceTrack): [number, number] {
    const mix = (a: number, b: number, c: number) => 0.5625 * a + 0.375 * b + 0.0625 * c;
    return [sx(mix(from.x, via.x, to.x)), sy(mix(from.y, via.y, to.y))];
}

/** The two dashed lines between the ends of each underground belt */
export function paintLinks(painter: Painter, links: readonly UndergroundLink[]) {
    const { ctx, unit, lod } = painter;
    if (lod === 'overview' || !painter.look.belts.links || links.length === 0) return;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = Math.max(1, 2.75 * unit);
    ctx.setLineDash([7 * unit, 5 * unit]);
    for (const [colour, group] of grouped(links, link => edgeColourOf(painter, link.from))) {
        ctx.strokeStyle = colour;
        ctx.beginPath();
        for (const { from, to } of group) {
            const start = localOf(painter, from), end = localOf(painter, to);
            for (const right of [-6, 6]) {
                ctx.moveTo(...start(16, right));
                ctx.lineTo(...end(-16, right));
            }
        }
        ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
}

/** Whether a piece runs from the side into a straight belt or an underground end, where its items change lanes. Mirrors the edges of the import's `world.ts`. */
export function isSideFeedEdge(from: RoutePiece, to: RoutePiece): boolean {
    if (from.kind === 'splitter' || to.kind === 'splitter' || to.kind === 'loader') return false;
    if (from.kind === 'underground' && from.end === 'input') return false;
    if (to.kind === 'belt' && (to.shape === 'left' || to.shape === 'right')) return false;
    return (from.direction - to.direction) % 8 !== 0;
}

/**
 * Entity numbers of pieces on a belt line that lie upstream of an internal side-feed edge within `pieces`:
 * on those stretches, physical lanes 1 and 2 are not the lanes of the merged numbered belt.
 */
export function preSideFeedPiecesOf(pieces: readonly RoutePiece[]): ReadonlySet<number> {
    const by_number = new Map(pieces.map(piece => [piece.entity_number, piece]));
    const pre = new Set<number>();
    const pending: number[] = [];
    for (const piece of pieces) {
        for (const next_number of piece.outputs ?? []) {
            const next = by_number.get(next_number);
            if (next !== undefined && isSideFeedEdge(piece, next)) pending.push(piece.entity_number);
        }
    }
    for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
        if (pre.has(current)) continue;
        pre.add(current);
        const piece = by_number.get(current);
        if (piece === undefined) continue;
        if (piece.partner !== undefined && by_number.has(piece.partner)) pending.push(piece.partner);
        for (const prev_number of piece.inputs ?? []) {
            const prev = by_number.get(prev_number);
            if (prev !== undefined && !isSideFeedEdge(prev, piece)) pending.push(prev_number);
        }
    }
    return pre;
}
