import { DRAWING, ENTITY, regionColour } from '@/theme/layoutColors';
import type { GroundInserter } from 'clock-generator/browser';
import { entityLabel } from 'clock-generator/light';
import { NO_ROW_STATUS } from './layoutOf';
import { dot, INK, MIN_TEXT_PX, OVERRIDE, paintPlate, paintText, paintThing, rateText, RUN, shortNumber, type Painter, type Point } from './layoutPainter';
import type { SceneBox, SceneInserter, SceneItem, SceneMarks } from './layoutRouteScene';
import { reachOf } from './layoutSizes';

const PLATE = ENTITY.plate, EDGE = ENTITY.edge, TEXT = DRAWING.label, NUMBER = ENTITY.number;
const SLOT = ENTITY.slot, SLOT_EDGE = ENTITY.slotEdge;
const QUIET = ENTITY.quiet, QUIET_EDGE = ENTITY.quietEdge;
/** A box of the overview, where only its place can be seen */
const FAR_FILL: Record<SceneBox['kind'], string> = { ...ENTITY.overview, beacon: ENTITY.quietEdge };
const NOT_CLOCKED = ENTITY.notClocked;

/** The sides of a box in pixels */
interface Sides { left: number; top: number; w: number; h: number }
const sidesOf = ({ sx, sy, scale }: Painter, box: SceneBox): Sides => ({ left: sx(box.x - box.width / 2), top: sy(box.y - box.height / 2), w: box.width * scale, h: box.height * scale });

/** A machine, drill, chest or any other thing that is no belt, inserter or beacon */
export function paintBox(painter: Painter, box: SceneBox, marks: SceneMarks = {}) {
    const { ctx, lod, unit } = painter;
    const sides = sidesOf(painter, box), { left, top, w, h } = sides;
    const region = box.tint === undefined || box.tint === 0 ? null : regionColour(box.tint);
    if (lod === 'overview') {
        ctx.fillStyle = region ?? FAR_FILL[box.kind];
        ctx.fillRect(left, top, w, h);
        return;
    }
    if (box.kind === 'not-clocked') { paintNotClocked(painter, box, sides); return; }
    if (box.kind === 'other') { paintOther(painter, box, sides); return; }
    const inset = Math.min(2 * unit, w * 0.05);
    paintPlate(painter, left + inset, top + inset, w - 2 * inset, h - 2 * inset, 3 * unit, PLATE, region ?? EDGE, Math.max(1, 2 * unit));
    if (region !== null) {
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = region;
        ctx.fill();
        ctx.globalAlpha = 1;
    }
    if (box.kind === 'chest') paintThing(painter, box.corner ?? { name: box.icon ?? box.name }, left + w / 2, top + h / 2, Math.min(w, h) * 0.8);
    else paintContents(painter, box, sides, marks);
    if (marks.overridden !== undefined) paintOverridden(painter, left + w - 5 * unit, top + 5 * unit, 7 * unit);
}

function paintOverridden({ ctx }: Painter, x: number, y: number, radius: number) {
    dot(ctx, x, y, Math.max(3, radius), INK);
    dot(ctx, x, y, Math.max(2, radius * 0.75), OVERRIDE);
}

/** What a machine makes or a drill mines, its number, its module slots and the values that are asked for, one under the other */
function paintContents(painter: Painter, box: SceneBox, { left, top, w, h }: Sides, { overridden = [] }: SceneMarks) {
    const { unit, look: { machines: shown } } = painter;
    const values = [
        ...(shown.speed && box.speed !== undefined ? [{ text: `${shortNumber(box.speed, 3)}×`, set: overridden.includes('speed') }] : []),
        ...(shown.productivity && box.productivity !== undefined ? [{ text: `${shortNumber(box.productivity, 1)}%`, set: overridden.includes('productivity') }] : []),
        ...(shown.rate && box.rate !== undefined ? [{ text: rateText(box.rate), set: false }] : []),
    ];
    // the box is laid out as 96 parts of its shorter side: the picture, the slots, then the values
    const side = Math.min(w, h), part = side / 96, middle = left + w / 2, start = top + (h - side) / 2;
    const slots = shown.modules ? box.modules ?? [] : [];
    const line = values.length === 3 ? 14.5 : 16.5;
    const readable = (line - 0.5) * part >= MIN_TEXT_PX;
    const values_high = readable ? values.length * line : 0;
    const { rows, pitch } = slotRowsOf(slots.length);
    const room = 83 - values_high - rows.length * pitch;
    const size = Math.min(46, room - 2);
    const centre = 6 + room / 2;
    const thing = box.corner ?? { name: box.icon ?? box.name, recipe: false };
    paintThing(painter, thing, middle, start + centre * part, size * part, thing.recipe);
    rows.forEach(([from, count], row) => paintSlots(painter, slots.slice(from, from + count), middle, start + (6 + room + pitch * (row + 0.5)) * part, pitch * part));
    if (readable) values.forEach(({ text, set }, index) => {
        paintText(painter, text, middle, start + (90 - values_high + (index + 0.5) * line) * part, Math.min(line - 0.5, 160 / text.length) * part, set ? OVERRIDE : TEXT);
    });
    // an entity in the hand has no number yet
    if (box.id > 0 && 14 * unit >= MIN_TEXT_PX) paintText(painter, String(box.id), left + 6 * unit, top + 14 * unit, 14 * unit, NUMBER, { align: 'left' });
}

/** The rows of so many slots, each by its first slot and how many it has, and the pitch of the slots in parts of the box */
function slotRowsOf(count: number): { rows: [number, number][]; pitch: number } {
    if (count === 0) return { rows: [], pitch: 0 };
    const across = count > 5 ? 4 : count;
    const rows = Array.from({ length: Math.ceil(count / across) }, (_, row): [number, number] => [row * across, Math.min(across, count - row * across)]);
    return { rows, pitch: Math.min(21, 84 / across, rows.length > 1 ? 16 : 21) };
}

/** A row of module slots about its middle; an empty one stays dark */
function paintSlots(painter: Painter, modules: readonly ({ name: string; quality?: string } | null)[], middle: number, y: number, pitch: number) {
    const size = pitch * 0.93;
    modules.forEach((module, index) => {
        const x = middle + (index - (modules.length - 1) / 2) * pitch;
        paintPlate(painter, x - size / 2, y - size / 2, size, size, size * 0.1, SLOT, SLOT_EDGE, Math.max(0.5, size * 0.04));
        if (module !== null) paintThing(painter, module, x, y, size * 0.9);
    });
}

/** What the import reads nothing of: a pole as a ring, a pipe or anything else of one tile, such as a lamp, as a dot, and what is larger by its icon */
function paintOther(painter: Painter, box: SceneBox, { left, top, w, h }: Sides) {
    const { ctx, unit } = painter;
    const x = left + w / 2, y = top + h / 2;
    if (/pole$|^substation$/.test(box.name)) {
        ctx.strokeStyle = ENTITY.pipe;
        ctx.lineWidth = Math.max(1, 3 * unit);
        ctx.beginPath();
        ctx.arc(x, y, 6 * unit, 0, 2 * Math.PI);
        ctx.stroke();
    } else if (/(^|-)pipe(-|$)/.test(box.name) || (box.width <= 1 && box.height <= 1)) dot(ctx, x, y, 5 * unit, ENTITY.pipe);
    else {
        paintPlate(painter, left + unit, top + unit, w - 2 * unit, h - 2 * unit, 3 * unit, QUIET, QUIET_EDGE, Math.max(1, unit));
        ctx.globalAlpha = 0.7;
        paintThing(painter, { name: box.icon ?? box.name }, x, y, Math.min(w, h, 64 * unit) * 0.7);
        ctx.globalAlpha = 1;
    }
}

/** A machine that is not clocked or a drill that is left out: a hatched box with a dashed edge, and in detail its number and status */
function paintNotClocked(painter: Painter, box: SceneBox, { left, top, w, h }: Sides) {
    const { ctx, scale, lod, sx, sy } = painter;
    ctx.fillStyle = NOT_CLOCKED.fill;
    ctx.fillRect(left, top, w, h);
    ctx.strokeStyle = NOT_CLOCKED.hatch;
    ctx.lineWidth = Math.max(1, scale * 0.12);
    ctx.beginPath();
    // one stroke across each tile, so no line is longer than a tile's diagonal
    for (let tx = Math.ceil(box.x - box.width / 2); tx < box.x + box.width / 2; tx++) {
        for (let ty = Math.ceil(box.y - box.height / 2); ty < box.y + box.height / 2; ty++) {
            ctx.moveTo(sx(tx), sy(ty + 1));
            ctx.lineTo(sx(tx + 1), sy(ty));
        }
    }
    ctx.stroke();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = NOT_CLOCKED.edge;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(left, top, w, h);
    ctx.setLineDash([]);
    if (lod !== 'detail') return;
    const size = Math.min(box.width, box.height) >= 3 ? 11 : 8;
    const entity = box.no_row ?? 'machine';
    paintText(painter, entityLabel(entity, box.id), left + w / 2, top + h / 2 - size / 2, size, DRAWING.text);
    paintText(painter, NO_ROW_STATUS[entity], left + w / 2, top + h / 2 + size / 2 + 2, size, DRAWING.text);
}

// ---------------------------------------------------------------------------------------------------------------------
// Beacons

/** A beacon: a faint outline where it stands, or with its modules; `linked` where it reaches a selected machine */
export function paintBeacon(painter: Painter, box: SceneBox, state: 'outline' | 'shown' | 'linked') {
    const { ctx, lod, unit } = painter;
    const { left, top, w, h } = sidesOf(painter, box);
    if (lod === 'overview') {
        ctx.fillStyle = state === 'linked' ? DRAWING.beaconReach : FAR_FILL.beacon;
        ctx.fillRect(left + 1, top + 1, w - 2, h - 2);
        return;
    }
    if (state === 'outline') {
        paintPlate(painter, left + 2 * unit, top + 2 * unit, w - 4 * unit, h - 4 * unit, 4 * unit, QUIET, QUIET_EDGE, Math.max(1, 1.5 * unit));
        const part = Math.min(w, h) / 96;
        const prev_alpha = ctx.globalAlpha;
        ctx.globalAlpha = prev_alpha * 0.5;
        paintThing(painter, { name: box.icon ?? box.name, quality: box.quality }, left + w / 2, top + h / 2, 46 * part);
        ctx.globalAlpha = prev_alpha;
        return;
    }
    const linked = state === 'linked';
    paintPlate(painter, left + 3 * unit, top + 3 * unit, w - 6 * unit, h - 6 * unit, 5 * unit, linked ? ENTITY.linked : ENTITY.unlinked, linked ? ENTITY.linkedEdge : ENTITY.unlinkedEdge, Math.max(1, 2 * unit));
    const part = Math.min(w, h) / 96, x = left + w / 2, y = top + h / 2;
    const modules = box.modules ?? [];
    paintThing(painter, { name: box.icon ?? box.name, quality: box.quality }, x, y - (modules.length > 0 ? 18 : 0) * part, 48 * part);
    paintSlots(painter, modules, x, y + 24 * part, 36 * part);
}

// ---------------------------------------------------------------------------------------------------------------------
// Inserters

/** The rows of the sheet of arms; its columns are the directions 0, 4, 8 and 12 */
const ARM_ROWS = ['burner-inserter', 'inserter', 'long-handed-inserter', 'fast-inserter', 'bulk-inserter', 'stack-inserter'];
/** The side of one arm on the sheet, and how much of a tile it covers in the picture */
const ARM_CELL_PX = 132, ARM_TILES = 1.8;
const ARM = ENTITY.arm, DROP = ENTITY.drop, DROP_EDGE = ENTITY.dropEdge;

/** An inserter with its arm; `ends` are its arrow and ring, drawn by themselves over what they point at */
export function paintInserter(painter: Painter, item: SceneInserter, marks: SceneMarks = {}, hide_arm = false) {
    const { ctx, unit, lod, sx, sy, look, pictures } = painter;
    const x = sx(item.x), y = sy(item.y);
    const set = marks.overridden !== undefined;
    paintPlate(painter, x - 13 * unit, y - 13 * unit, 26 * unit, 26 * unit, 5 * unit, ENTITY.pivot, set ? OVERRIDE : ENTITY.pivotEdge, Math.max(1, (set ? 3 : 1.3) * unit));
    if (!hide_arm) {
        const row = ARM_ROWS.indexOf(item.name ?? ''), run = item.direction === null ? undefined : RUN[item.direction];
        const sheet = row < 0 || run === undefined ? null : pictures.arms?.() ?? null;
        if (sheet !== null) {
            const size = ARM_TILES * painter.scale;
            ctx.drawImage(sheet, item.direction! / 4 * ARM_CELL_PX, row * ARM_CELL_PX, ARM_CELL_PX, ARM_CELL_PX, x - size / 2, y - size / 2, size, size);
        } else if (run !== undefined) {
            ctx.strokeStyle = ARM;
            ctx.lineWidth = Math.max(1, 2.5 * unit);
            ctx.beginPath();
            ctx.moveTo(x + run[0] * 13 * unit, y + run[1] * 13 * unit);
            ctx.lineTo(x - run[0] * 13 * unit, y - run[1] * 13 * unit);
            ctx.stroke();
        }
    }
    if (lod === 'detail' && look.inserters.label !== 'none') paintInserterLabel(painter, item, x, y);
    if (set) paintOverridden(painter, x + 10.5 * unit, y - 10.5 * unit, 5 * unit);
}

function paintInserterLabel(painter: Painter, { number, filters, hand }: SceneInserter, x: number, y: number) {
    const { ctx, unit, look: { inserters: { label } } } = painter;
    if (label === 'filters') {
        const [first] = filters?.items ?? [];
        if (first === undefined) return;
        const half = 11.5 * unit;
        paintPlate(painter, x - half, y - half, 2 * half, 2 * half, 4 * unit, INK, ENTITY.filterEdge, Math.max(1, 1.6 * unit));
        paintThing(painter, first, x, y, 21 * unit);
        if (filters!.excludes === true) {
            // it takes all but these
            ctx.strokeStyle = DRAWING.warning;
            ctx.lineWidth = Math.max(1.5, 3 * unit);
            ctx.beginPath();
            ctx.moveTo(x - half, y - half);
            ctx.lineTo(x + half, y + half);
            ctx.stroke();
        }
        const more = filters!.items.length - 1;
        if (more > 0) paintTag(painter, `+${more}`, x + half, y + half, 10 * unit, DRAWING.text, ENTITY.tagEdge);
        return;
    }
    if (label === 'hand') { if (hand !== undefined) paintTag(painter, `×${hand}`, x, y, 13 * unit, ENTITY.handText, ENTITY.handEdge); }
    else paintTag(painter, String(number), x, y, 15 * unit, DRAWING.text, ENTITY.tagEdge);
}

/** A few characters on a plate, as wide as they need */
function paintTag(painter: Painter, text: string, x: number, y: number, size: number, colour: string, edge: string) {
    const font = Math.max(9, size), width = Math.max(font * 1.1, text.length * font * 0.56 + font * 0.4), height = font * 1.25;
    paintPlate(painter, x - width / 2, y - height / 2, width, height, font * 0.2, INK, edge, Math.max(1, font * 0.08));
    paintText(painter, text, x, y + font * 0.06, font, colour);
}

/** Where an inserter picks up and where it drops, in tiles; null where its direction is not known */
export function inserterEndsOf({ x, y, direction, name }: SceneInserter): { pickup: Point; drop: Point } | null {
    const run = direction === null ? undefined : RUN[direction];
    if (run === undefined) return null;
    const reach = reachOf(name);
    return { pickup: { x: x + run[0] * reach.pickup, y: y + run[1] * reach.pickup }, drop: { x: x - run[0] * reach.drop, y: y - run[1] * reach.drop } };
}

/** The full arrow on the edge of what an inserter drops on, and the ring at the edge of what it picks from */
export function paintInserterEnds({ ctx, unit, sx, sy }: Painter, item: SceneInserter, { drop, pickup }: { drop: boolean; pickup: boolean }) {
    const run = item.direction === null ? undefined : RUN[item.direction];
    if (run === undefined || (!drop && !pickup)) return;
    const x = sx(item.x), y = sy(item.y);
    // along the way its items travel, from the pickup to the drop
    const at = (along: number, right: number): [number, number] => [x + (-along * run[0] + right * run[1]) * unit, y + (-along * run[1] - right * run[0]) * unit];
    const reach = reachOf(item.name), far = (tiles: number) => (tiles > 1 ? 47 : 16);
    const to = far(reach.drop), from = far(reach.pickup);
    ctx.strokeStyle = DRAWING.endpoint;
    ctx.lineWidth = Math.max(1, 2.5 * unit);
    ctx.setLineDash([5 * unit, 3 * unit]);
    ctx.beginPath();
    if (drop && to > 16) { ctx.moveTo(...at(13, 0)); ctx.lineTo(...at(to - 4, 0)); }
    if (pickup && from > 16) { ctx.moveTo(...at(-13, 0)); ctx.lineTo(...at(-from + 4, 0)); }
    ctx.stroke();
    ctx.setLineDash([]);
    if (drop) {
        ctx.beginPath();
        ctx.moveTo(...at(to - 4, -6.8));
        ctx.lineTo(...at(to - 4, 6.8));
        ctx.lineTo(...at(to + 6.5, 0));
        ctx.closePath();
        ctx.strokeStyle = DROP_EDGE;
        ctx.lineWidth = Math.max(1, 2.2 * unit);
        ctx.stroke();
        ctx.fillStyle = DROP;
        ctx.fill();
    }
    if (pickup) {
        ctx.beginPath();
        const [cx, cy] = at(-from - 2, 0);
        ctx.arc(cx, cy, 4.6 * unit, 0, 2 * Math.PI);
        ctx.fillStyle = INK;
        ctx.fill();
        for (const [colour, width] of [[INK, 5.5], [DRAWING.highlight, 2.5]] as const) {
            ctx.strokeStyle = colour;
            ctx.lineWidth = Math.max(1, width * unit);
            ctx.stroke();
        }
    }
}

/** An inserter that uses the ground: a dashed square with its hand from pickup to drop, and in detail its number */
export function paintGround(painter: Painter, { position, pickup, drop, entity_number }: GroundInserter) {
    const { ctx, scale, lod, sx, sy } = painter;
    const towards = (at: Point) => {
        const x = at.x - position.x, y = at.y - position.y, length = Math.hypot(x, y) || 1;
        return { x: x / length, y: y / length };
    };
    const from = towards(pickup), to = towards(drop);
    const half = scale * 0.25;
    ctx.fillStyle = NOT_CLOCKED.fill;
    ctx.fillRect(sx(position.x) - half, sy(position.y) - half, 2 * half, 2 * half);
    ctx.setLineDash([3, 2]);
    ctx.strokeStyle = NOT_CLOCKED.edge;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(sx(position.x) - half, sy(position.y) - half, 2 * half, 2 * half);
    ctx.setLineDash([]);
    ctx.strokeStyle = EDGE;
    ctx.lineWidth = Math.max(1, scale * 0.08);
    ctx.beginPath();
    ctx.moveTo(sx(position.x + from.x * 0.4), sy(position.y + from.y * 0.4));
    ctx.lineTo(sx(position.x + to.x * 0.4), sy(position.y + to.y * 0.4));
    ctx.stroke();
    if (lod === 'detail') paintTag(painter, String(entity_number), sx(position.x) + half + 5, sy(position.y) - half - 5, 10, DRAWING.text, NOT_CLOCKED.edge);
}

// ---------------------------------------------------------------------------------------------------------------------
// Signs

/** What a warning (yellow) or a note (blue) is about has a frame, and a sign at its upper right */
export function paintSign({ ctx, sx, sy, unit, scale }: Painter, { rect, sign }: SceneItem, part: 'frame' | 'sign') {
    if (sign === undefined) return;
    const colour = sign === 'warning' ? DRAWING.caution : DRAWING.note;
    const left = sx(rect.min_x), top = sy(rect.min_y), w = (rect.max_x - rect.min_x) * scale, h = (rect.max_y - rect.min_y) * scale;
    if (part === 'frame') {
        for (const [stroke, width] of [[INK, 5], [colour, 3]] as const) {
            ctx.strokeStyle = stroke;
            ctx.lineWidth = Math.max(1.5, width * unit);
            ctx.beginPath();
            ctx.roundRect(left, top, w, h, 3 * unit);
            ctx.stroke();
        }
        return;
    }
    // the sign stays readable however far the view is
    const size = Math.max(14, Math.min(26, 24 * unit)), x = left + w - size * 0.05, y = top + size * 0.05;
    ctx.beginPath();
    if (sign === 'warning') {
        ctx.moveTo(x, y - size * 0.5);
        ctx.lineTo(x + size * 0.56, y + size * 0.46);
        ctx.lineTo(x - size * 0.56, y + size * 0.46);
        ctx.closePath();
    } else ctx.arc(x, y, size * 0.48, 0, 2 * Math.PI);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = colour;
    ctx.fill();
    ctx.lineJoin = 'miter';
    paintText({ ctx }, sign === 'warning' ? '!' : 'i', x, y + size * (sign === 'warning' ? 0.14 : 0.03), size * 0.68, INK);
}
