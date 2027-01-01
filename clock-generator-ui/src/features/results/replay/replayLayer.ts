import { isItemRef, type ItemRef } from 'clock-generator/light';
import { RUN } from '@/utils/layoutPainter';
import type { SceneBox, SceneInserter } from '@/utils/layoutRouteScene';
import { reachOf } from '@/utils/layoutSizes';
import type { PictureLayer, PictureSurface } from '@/utils/layoutTools';
import { timelineStateStyle } from '../timing/timelinePresentation';
import { entityStateAt, type LayoutEntityReplayState, type LayoutReplayIndex, type ReplayFilter, type ReplayStock } from './replayState';

const ARM_COLOURS: Readonly<Record<string, { shaft: string; rim: string }>> = {
    'burner-inserter': { shaft: '#8f8478', rim: '#1a1816' }, 'inserter': { shaft: '#e8b838', rim: '#1a1816' },
    'long-handed-inserter': { shaft: '#e05648', rim: '#1a1816' }, 'fast-inserter': { shaft: '#4a9ee8', rim: '#1a1816' },
    'bulk-inserter': { shaft: '#68c44a', rim: '#1a1816' }, 'stack-inserter': { shaft: '#e8c65a', rim: '#141820' },
};
const COUNT_BG = 'rgba(13, 16, 22, 0.88)', COUNT_BORDER = 'rgba(223, 230, 241, 0.55)', BONUS_COLOUR = '#b678f5', DISABLED = '#707070';

const stockAmount = (stock: ReplayStock) => !isItemRef(stock.value) && typeof stock.value === 'number' ? stock.value : 0;
const shortCount = (value: number) => value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value));

function measurePill(ctx: CanvasRenderingContext2D, count: number, icon_px: number) {
    const text = shortCount(count), font = Math.max(7, Math.round(icon_px * 0.62)), pad = Math.max(1.5, icon_px * 0.16);
    ctx.font = `700 ${font}px "Titillium Web", sans-serif`;
    return { text, font, pad, w: icon_px + ctx.measureText(text).width + pad * 2.6, h: Math.max(icon_px + pad, font + pad * 1.4) };
}

function paintItemPill(surface: PictureSurface, item: ItemRef, count: number, cx: number, cy: number, icon_px: number, highlight?: string) {
    const { ctx } = surface;
    const { text, pad, w, h } = measurePill(ctx, count, icon_px);
    const left = cx - w / 2, top = cy - h / 2;
    ctx.beginPath(); ctx.roundRect(left, top, w, h, 3);
    ctx.fillStyle = COUNT_BG; ctx.fill();
    ctx.strokeStyle = highlight ?? COUNT_BORDER; ctx.lineWidth = 1; ctx.stroke();
    const img = surface.icon(item.name, false);
    if (img !== null) ctx.drawImage(img, left + pad, cy - icon_px / 2, icon_px, icon_px);
    else { ctx.beginPath(); ctx.arc(left + pad + icon_px / 2, cy, icon_px * 0.32, 0, Math.PI * 2); ctx.fillStyle = '#bfc9d6'; ctx.fill(); }
    ctx.fillStyle = '#f3f6fc'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(text, left + pad * 1.6 + icon_px, cy + 0.5);
}

/** Packs all held items into wrapped rows inside a box, shrinking icons if needed so detail zoom never drops an item. */
function paintHeldPills(
    surface: PictureSurface, held: readonly ReplayStock[], x: number, top: number, width: number, max_height: number,
    base_icon: number, first_row_left: number, first_row_right: number, center_vertically = false,
) {
    if (held.length === 0 || max_height < 10) return;
    const gap = 3;
    const pack = (icon_px: number) => {
        const rows: { left: number; span: number; items: { stock: ReplayStock; w: number; h: number }[]; used: number; h: number }[] = [];
        const makeRow = (index: number) => {
            const left = index === 0 ? x + first_row_left : x + 4;
            const span = index === 0 ? width - first_row_left - first_row_right : width - 8;
            return { left, span, items: [] as { stock: ReplayStock; w: number; h: number }[], used: 0, h: 0 };
        };
        let row = makeRow(0);
        for (const stock of held) {
            const { w, h } = measurePill(surface.ctx, stockAmount(stock), icon_px);
            const next_used = row.items.length > 0 ? row.used + gap + w : w;
            if (row.items.length > 0 && next_used > row.span) {
                rows.push(row);
                row = makeRow(rows.length);
            }
            if (row.span < w && rows.length === 0 && row.items.length === 0 && (first_row_left > 4 || first_row_right > 4)) {
                rows.push(row);
                row = makeRow(1);
            }
            row.items.push({ stock, w, h });
            row.used = row.items.length > 1 ? row.used + gap + w : w;
            row.h = Math.max(row.h, h);
        }
        if (row.items.length > 0) rows.push(row);
        const total_h = rows.reduce((sum, r, i) => sum + r.h + (i > 0 && r.h > 0 ? gap : 0), 0);
        return { rows, total_h, icon_px };
    };
    let layout = pack(base_icon);
    for (const shrink of [0.82, 0.68, 0.56]) {
        if (layout.total_h <= max_height) break;
        const next_px = Math.max(7, base_icon * shrink);
        if (next_px < layout.icon_px - 0.4) layout = pack(next_px);
    }
    const non_empty = layout.rows.filter(r => r.items.length > 0);
    const drawn_h = non_empty.reduce((sum, r, i) => sum + r.h + (i > 0 ? gap : 0), 0);
    let cursor_y = top + (center_vertically ? Math.max(0, (max_height - drawn_h) / 2) : 0);
    for (const row of non_empty) {
        if (cursor_y + row.h > top + max_height + 2) break;
        let cursor_x = row.left + Math.max(0, (row.span - row.used) / 2);
        const cy = cursor_y + row.h / 2;
        for (const entry of row.items) {
            paintItemPill(surface, entry.stock.item!, stockAmount(entry.stock), cursor_x + entry.w / 2, cy, layout.icon_px,
                entry.stock.kind === 'output' ? '#47c985' : undefined);
            cursor_x += entry.w + gap;
        }
        cursor_y += row.h + gap;
    }
}

function paintMachineOrDrill(surface: PictureSurface, box: SceneBox, state: Extract<LayoutEntityReplayState, { kind: 'recorded' }>, filter: ReplayFilter) {
    const show_states = filter === 'everything' || filter === 'states';
    const show_inventories = filter === 'everything' || filter === 'inventories';
    if (!show_states && !show_inventories) return;
    const { ctx, boxOf, scale } = surface;
    const { x, y, width, height } = boxOf({ min_x: box.x - box.width / 2, min_y: box.y - box.height / 2, max_x: box.x + box.width / 2, max_y: box.y + box.height / 2 });
    const pip = Math.max(2.5, Math.min(6, width * 0.08));
    let bottom_limit = y + height - 4;

    if (show_states) {
        const colour = state.state ? timelineStateStyle(state.state).color : DISABLED;
        ctx.strokeStyle = colour; ctx.lineWidth = Math.max(1.5, Math.min(3.5, scale * 0.1));
        ctx.beginPath(); ctx.roundRect(x + 1, y + 1, Math.max(2, width - 2), Math.max(2, height - 2), Math.min(5, scale * 0.12)); ctx.stroke();
        ctx.beginPath(); ctx.arc(x + width - pip - 3, y + pip + 3, pip, 0, Math.PI * 2); ctx.fillStyle = colour; ctx.fill();

        if (state.craft !== undefined && width >= 18) {
            const bar_h = Math.max(2.5, Math.min(5, height * 0.07)), pad = Math.max(3, width * 0.08);
            const bar_w = Math.max(4, width - pad * 2), bar_y = y + height - pad - bar_h;
            ctx.fillStyle = COUNT_BG;
            ctx.fillRect(x + pad, bar_y, bar_w, bar_h);
            const frac = Math.max(0, Math.min(1, state.craft / 100));
            if (frac > 0) { ctx.fillStyle = '#009E73'; ctx.fillRect(x + pad, bar_y, bar_w * frac, bar_h); }
            bottom_limit = bar_y - 2;
            if (state.bonus !== undefined && state.bonus > 0 && height >= 28) {
                const b_h = Math.max(2, bar_h * 0.7), b_y = bar_y - b_h - 1;
                ctx.fillStyle = COUNT_BG; ctx.fillRect(x + pad, b_y, bar_w, b_h);
                ctx.fillStyle = BONUS_COLOUR; ctx.fillRect(x + pad, b_y, bar_w * Math.max(0, Math.min(1, state.bonus / 100)), b_h);
                bottom_limit = b_y - 2;
            }
        }
    }

    if (!show_inventories || width < 52) return;
    const held = [
        ...state.inventory.filter(s => s.item !== undefined && stockAmount(s) > 0),
        ...state.fuel.filter(s => s.item !== undefined && s.unit === 'items' && stockAmount(s) > 0),
    ];
    const icon_px = Math.max(9, Math.min(14, scale * 0.36));
    paintHeldPills(surface, held, x, y + 4, width, bottom_limit - (y + 4), icon_px, Math.min(22, width * 0.22), show_states ? pip * 2 + 10 : 4);
}

function paintChest(surface: PictureSurface, box: SceneBox, state: Extract<LayoutEntityReplayState, { kind: 'recorded' }>, filter: ReplayFilter) {
    const show_inventories = filter === 'everything' || filter === 'inventories';
    const show_states = filter === 'everything' || filter === 'states';
    if (!show_inventories && !show_states) return;
    const { ctx, boxOf, scale } = surface;
    const { x, y, width, height } = boxOf({ min_x: box.x - box.width / 2, min_y: box.y - box.height / 2, max_x: box.x + box.width / 2, max_y: box.y + box.height / 2 });
    const held = state.inventory.filter(s => s.item !== undefined && stockAmount(s) > 0);
    ctx.strokeStyle = show_inventories && held.length > 0 ? '#47c985' : '#647189';
    ctx.lineWidth = Math.max(1.2, Math.min(2.5, scale * 0.08));
    ctx.strokeRect(x + 1, y + 1, Math.max(2, width - 2), Math.max(2, height - 2));
    if (!show_inventories || held.length === 0 || scale < 18) return;
    if (held.length === 1) {
        paintItemPill(surface, held[0].item!, stockAmount(held[0]), x + width / 2, y + height / 2, Math.max(10, Math.min(14, scale * 0.42)));
        return;
    }
    paintHeldPills(surface, held, x, y + 2, width, height - 4, Math.max(8, Math.min(12, scale * 0.32)), 3, 3, true);
}

function paintMovingInserter(surface: PictureSurface, inserter: SceneInserter, state: Extract<LayoutEntityReplayState, { kind: 'recorded' }>, reduced_motion: boolean, filter: ReplayFilter) {
    const { ctx, at, scale } = surface;
    const { x, y } = at({ x: inserter.x, y: inserter.y });
    const show_states = filter === 'everything' || filter === 'states';
    const show_hands = filter === 'everything' || filter === 'hands';
    const state_colour = state.state ? timelineStateStyle(state.state).color : DISABLED;
    const disabled = state.enabled === false;
    const colours = ARM_COLOURS[inserter.name ?? ''] ?? ARM_COLOURS['stack-inserter'];

    if (scale < 6) {
        ctx.beginPath(); ctx.arc(x, y, Math.max(1.5, scale * 0.35), 0, Math.PI * 2);
        ctx.fillStyle = show_hands && (state.hand ?? 0) > 0 ? '#ffd84d' : show_states ? state_colour : '#647189'; ctx.fill();
        return;
    }

    const run = inserter.direction === null ? undefined : RUN[inserter.direction];
    const theta = (run === undefined ? -Math.PI / 2 : Math.atan2(run[1], run[0])) + (state.arm_angle ?? 0) * Math.PI;
    const arm_len = scale * (reachOf(inserter.name).pickup > 1 ? 1.55 : 0.72);
    const tip_x = x + Math.cos(theta) * arm_len, tip_y = y + Math.sin(theta) * arm_len;

    ctx.beginPath(); ctx.arc(x, y, Math.max(2.5, scale * 0.24), 0, Math.PI * 2);
    ctx.fillStyle = '#1b2029'; ctx.fill();
    ctx.strokeStyle = show_states ? (disabled ? DISABLED : state_colour) : '#647189'; ctx.lineWidth = Math.max(1.4, scale * 0.08); ctx.stroke();
    ctx.save();
    // An inserter disabled mid-swing still finishes swinging and dropping; dim only when stopped idle at pickup.
    if (filter === 'inventories') ctx.globalAlpha = 0.45;
    else if (disabled && (state.hand ?? 0) === 0 && (state.arm_angle ?? 0) === 0) ctx.globalAlpha = 0.55;
    ctx.translate(x, y); ctx.rotate(theta);
    const shaft_w = Math.max(2, scale * 0.14);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const [stroke, width] of [[colours.rim, shaft_w + Math.max(1.5, scale * 0.08)], [colours.shaft, shaft_w]] as const) {
        ctx.strokeStyle = stroke; ctx.lineWidth = width;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(arm_len, 0); ctx.stroke();
    }
    if (scale >= 10) {
        const claw = Math.max(3, scale * 0.2), cw = Math.max(1.5, scale * 0.09);
        ctx.beginPath();
        ctx.moveTo(arm_len + claw * 0.7, -claw); ctx.lineTo(arm_len, -claw); ctx.lineTo(arm_len, claw); ctx.lineTo(arm_len + claw * 0.7, claw);
        ctx.strokeStyle = colours.rim; ctx.lineWidth = cw + 1.4; ctx.stroke();
        ctx.strokeStyle = colours.shaft; ctx.lineWidth = cw; ctx.stroke();
    }
    ctx.restore();

    if (!show_hands) return;

    if (!reduced_motion && state.events.length > 0 && scale >= 10) {
        ctx.beginPath(); ctx.arc(tip_x, tip_y, Math.max(4, scale * 0.28), 0, Math.PI * 2);
        ctx.strokeStyle = '#47c985'; ctx.lineWidth = Math.max(1.5, scale * 0.07); ctx.stroke();
    }

    const hand = state.hand ?? 0;
    if (hand > 0 && state.hand_item !== null) {
        if (scale >= 14) paintItemPill(surface, state.hand_item, hand, tip_x, tip_y, Math.max(10, Math.min(16, scale * 0.44)), '#ffd84d');
        else {
            const px = Math.max(6, scale * 0.55), img = surface.icon(state.hand_item.name, false);
            if (img !== null) ctx.drawImage(img, tip_x - px / 2, tip_y - px / 2, px, px);
            else { ctx.beginPath(); ctx.arc(tip_x, tip_y, Math.max(2.5, scale * 0.22), 0, Math.PI * 2); ctx.fillStyle = '#ffd84d'; ctx.fill(); }
        }
    }
}

/** Replay overlay layer: `moving: true` while playing smoothly so `LayoutEntityPicture` paints only this canvas. */
export function layoutReplayLayer(
    index: LayoutReplayIndex,
    tickAt: (now: number) => number,
    options: { moving: boolean; reduced_motion: boolean; filter?: ReplayFilter; onFrame?: (tick: number) => void },
): PictureLayer {
    const filter = options.filter ?? 'everything';
    const paint = (surface: PictureSurface) => {
        const tick = tickAt(surface.now);
        options.onFrame?.(tick);
        for (const item of surface.inView()) {
            if (!index.recorded_keys.has(item.key)) continue;
            const state = entityStateAt(index, item.key, tick);
            if (state.kind !== 'recorded') continue;
            if (item.kind === 'inserter') paintMovingInserter(surface, item.inserter, state, options.reduced_motion, filter);
            else if (item.kind === 'box') (state.entity_type === 'chest' ? paintChest : paintMachineOrDrill)(surface, item.box, state, filter);
        }
    };
    return options.moving ? { key: 'layout-replay', moving: true, paint } : { key: 'layout-replay', paint };
}
