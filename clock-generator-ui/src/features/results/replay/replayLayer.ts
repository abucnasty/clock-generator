import { isItemRef, type ItemRef } from 'clock-generator/light';
import { RUN } from '@/utils/layoutPainter';
import type { SceneBox, SceneInserter } from '@/utils/layoutRouteScene';
import { reachOf } from '@/utils/layoutSizes';
import type { PictureLayer, PictureSurface } from '@/utils/layoutTools';
import { timelineStateStyle } from '../timing/timelinePresentation';
import { entityStateAt, type LayoutEntityReplayState, type LayoutReplayIndex, type ReplayStock } from './replayState';

const ARM_COLOURS: Readonly<Record<string, { shaft: string; rim: string }>> = {
    'burner-inserter': { shaft: '#8f8478', rim: '#1a1816' }, 'inserter': { shaft: '#e8b838', rim: '#1a1816' },
    'long-handed-inserter': { shaft: '#e05648', rim: '#1a1816' }, 'fast-inserter': { shaft: '#4a9ee8', rim: '#1a1816' },
    'bulk-inserter': { shaft: '#68c44a', rim: '#1a1816' }, 'stack-inserter': { shaft: '#e8c65a', rim: '#141820' },
};
const COUNT_BG = 'rgba(13, 16, 22, 0.88)', COUNT_BORDER = 'rgba(223, 230, 241, 0.55)', BONUS_COLOUR = '#b678f5', DISABLED = '#707070';

/** Replay overlay layer: `moving: true` while playing smoothly so `LayoutEntityPicture` paints only this canvas. */
export function layoutReplayLayer(
    index: LayoutReplayIndex,
    tickAt: (now: number) => number,
    options: { moving: boolean; reduced_motion: boolean; onFrame?: (tick: number) => void },
): PictureLayer {
    const paint = (surface: PictureSurface) => {
        const tick = tickAt(surface.now);
        options.onFrame?.(tick);
        for (const item of surface.inView()) {
            if (!index.recorded_keys.has(item.key)) continue;
            const state = entityStateAt(index, item.key, tick);
            if (state.kind !== 'recorded') continue;
            if (item.kind === 'inserter') paintMovingInserter(surface, item.inserter, state, options.reduced_motion);
            else if (item.kind === 'box') (state.entity_type === 'chest' ? paintChest : paintMachineOrDrill)(surface, item.box, state);
        }
    };
    return options.moving ? { key: 'layout-replay', moving: true, paint } : { key: 'layout-replay', paint };
}

const stockAmount = (stock: ReplayStock) => !isItemRef(stock.value) && typeof stock.value === 'number' ? stock.value : 0;
const shortCount = (value: number) => value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value));

function paintItemPill(surface: PictureSurface, item: ItemRef, count: number, cx: number, cy: number, icon_px: number, highlight?: string) {
    const { ctx } = surface;
    const text = shortCount(count);
    const font = Math.max(8, Math.round(icon_px * 0.62));
    ctx.font = `700 ${font}px "Titillium Web", sans-serif`;
    const pad = Math.max(2, icon_px * 0.16);
    const w = icon_px + ctx.measureText(text).width + pad * 2.6, h = Math.max(icon_px + pad, font + pad * 1.4);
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

function paintMachineOrDrill(surface: PictureSurface, box: SceneBox, state: Extract<LayoutEntityReplayState, { kind: 'recorded' }>) {
    const { ctx, boxOf, scale } = surface;
    const { x, y, width, height } = boxOf({ min_x: box.x - box.width / 2, min_y: box.y - box.height / 2, max_x: box.x + box.width / 2, max_y: box.y + box.height / 2 });
    const colour = state.state ? timelineStateStyle(state.state).color : DISABLED;

    ctx.strokeStyle = colour; ctx.lineWidth = Math.max(1.5, Math.min(3.5, scale * 0.1));
    ctx.beginPath(); ctx.roundRect(x + 1, y + 1, Math.max(2, width - 2), Math.max(2, height - 2), Math.min(5, scale * 0.12)); ctx.stroke();
    const pip = Math.max(2.5, Math.min(6, width * 0.08));
    ctx.beginPath(); ctx.arc(x + width - pip - 3, y + pip + 3, pip, 0, Math.PI * 2); ctx.fillStyle = colour; ctx.fill();

    if (state.craft !== undefined && width >= 18) {
        const bar_h = Math.max(2.5, Math.min(5, height * 0.07)), pad = Math.max(3, width * 0.08);
        const bar_w = Math.max(4, width - pad * 2), bar_y = y + height - pad - bar_h;
        ctx.fillStyle = COUNT_BG;
        ctx.fillRect(x + pad, bar_y, bar_w, bar_h);
        const frac = Math.max(0, Math.min(1, state.craft / 100));
        if (frac > 0) { ctx.fillStyle = '#009E73'; ctx.fillRect(x + pad, bar_y, bar_w * frac, bar_h); }
        if (state.bonus !== undefined && state.bonus > 0 && height >= 28) {
            const b_h = Math.max(2, bar_h * 0.7), b_y = bar_y - b_h - 1;
            ctx.fillStyle = COUNT_BG;
            ctx.fillRect(x + pad, b_y, bar_w, b_h);
            ctx.fillStyle = BONUS_COLOUR;
            ctx.fillRect(x + pad, b_y, bar_w * Math.max(0, Math.min(1, state.bonus / 100)), b_h);
        }
    }

    if (width < 52) return;
    const held = [
        ...state.inventory.filter(s => s.item !== undefined && stockAmount(s) > 0),
        ...state.fuel.filter(s => s.item !== undefined && s.unit === 'items' && stockAmount(s) > 0),
    ];
    if (held.length === 0) return;
    const icon_px = Math.max(9, Math.min(14, scale * 0.36));
    const left_room = Math.min(22, width * 0.22), right_room = pip * 2 + 10, avail = width - left_room - right_room;
    if (avail < icon_px * 2) return;
    const max_shown = Math.min(held.length, Math.max(1, Math.floor(avail / (icon_px * 2.5 + 8))), 3);
    const row_y = y + icon_px * 0.72 + 4, step = avail / max_shown;
    for (let i = 0; i < max_shown; i++) {
        paintItemPill(surface, held[i].item!, stockAmount(held[i]), x + left_room + step * (i + 0.5), row_y, icon_px, held[i].kind === 'output' ? '#47c985' : undefined);
    }
}

function paintChest(surface: PictureSurface, box: SceneBox, state: Extract<LayoutEntityReplayState, { kind: 'recorded' }>) {
    const { ctx, boxOf, scale } = surface;
    const { x, y, width, height } = boxOf({ min_x: box.x - box.width / 2, min_y: box.y - box.height / 2, max_x: box.x + box.width / 2, max_y: box.y + box.height / 2 });
    const first = state.inventory.find(s => s.item !== undefined && stockAmount(s) > 0);
    ctx.strokeStyle = first ? '#47c985' : '#647189';
    ctx.lineWidth = Math.max(1.2, Math.min(2.5, scale * 0.08));
    ctx.strokeRect(x + 1, y + 1, Math.max(2, width - 2), Math.max(2, height - 2));
    if (first?.item !== undefined && scale >= 18) paintItemPill(surface, first.item, stockAmount(first), x + width / 2, y + height / 2, Math.max(10, Math.min(14, scale * 0.42)));
}

function paintMovingInserter(surface: PictureSurface, inserter: SceneInserter, state: Extract<LayoutEntityReplayState, { kind: 'recorded' }>, reduced_motion: boolean) {
    const { ctx, at, scale } = surface;
    const { x, y } = at({ x: inserter.x, y: inserter.y });
    const state_colour = state.state ? timelineStateStyle(state.state).color : DISABLED;
    const disabled = state.enabled === false;
    const colours = ARM_COLOURS[inserter.name ?? ''] ?? ARM_COLOURS['stack-inserter'];

    if (scale < 6) {
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1.5, scale * 0.35), 0, Math.PI * 2);
        ctx.fillStyle = (state.hand ?? 0) > 0 ? '#ffd84d' : state_colour;
        ctx.fill();
        return;
    }

    const run = inserter.direction === null ? undefined : RUN[inserter.direction];
    const theta = (run === undefined ? -Math.PI / 2 : Math.atan2(run[1], run[0])) + (state.arm_angle ?? 0) * Math.PI;
    const arm_len = scale * (reachOf(inserter.name).pickup > 1 ? 1.55 : 0.72);
    const tip_x = x + Math.cos(theta) * arm_len, tip_y = y + Math.sin(theta) * arm_len;

    ctx.beginPath(); ctx.arc(x, y, Math.max(2.5, scale * 0.24), 0, Math.PI * 2);
    ctx.fillStyle = '#1b2029'; ctx.fill();
    ctx.strokeStyle = disabled ? DISABLED : state_colour; ctx.lineWidth = Math.max(1.4, scale * 0.08); ctx.stroke();
    ctx.save();
    if (disabled) ctx.globalAlpha = 0.55;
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

    if (!reduced_motion && state.events.length > 0 && scale >= 10) {
        ctx.beginPath();
        ctx.arc(tip_x, tip_y, Math.max(4, scale * 0.28), 0, Math.PI * 2);
        ctx.strokeStyle = '#47c985';
        ctx.lineWidth = Math.max(1.5, scale * 0.07);
        ctx.stroke();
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


