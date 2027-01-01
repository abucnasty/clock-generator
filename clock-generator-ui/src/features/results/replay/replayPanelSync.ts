import type { Config, TimelineEvent } from 'clock-generator/browser';
import { isItemRef, type ItemRef, type LabelKind } from 'clock-generator/light';
import { timingPaint } from '@/theme/timingPaint';
import { entityLabelIn, nameInSentence } from '@/utils/entityLabel';
import { formatNumberText } from '@/utils/numberText';
import { timelineStateLabel, timelineStateStyle } from '../timing/timelinePresentation';
import { entityStateAt, type LayoutReplayIndex, type ReplayStock } from './replayState';

export const panelNum = (value: number) => formatNumberText(value, { max_decimals: 2 });
export const panelItemKey = (item: ItemRef) => `${item.name}:${item.quality}`;

export function armPositionLabel(arm_angle: number): string {
    if (arm_angle <= 0.001) return 'At pickup';
    if (arm_angle >= 0.999) return 'At drop';
    return 'Turning';
}

export function panelRowLabel(row_id: string, chests: Config['chests']): string {
    const colon = row_id.indexOf(':');
    if (colon < 0) return row_id;
    const kind = row_id.slice(0, colon) as LabelKind;
    const id = Number(row_id.slice(colon + 1));
    if (!Number.isFinite(id)) return row_id;
    return entityLabelIn(chests, kind, id);
}

export function stockValueText(stock: ReplayStock): string {
    const raw = !isItemRef(stock.value) && typeof stock.value === 'number' ? stock.value : 0;
    const formatted = panelNum(raw);
    if (stock.unit === 'MJ') return `${formatted} MJ`;
    if (stock.kind === 'stock' && stock.limit !== undefined) return `${formatted} / ${panelNum(stock.limit)}`;
    return formatted;
}

/** Quiet limit caption for threshold-based stocks where `limit` is not a hard maximum capacity. */
export function stockLimitNote(stock: ReplayStock): string | null {
    if (stock.limit === undefined || stock.unit === 'MJ') return null;
    if (stock.kind === 'input' || stock.kind === 'fuel') return `inserters stop at ${panelNum(stock.limit)}`;
    if (stock.kind === 'output') return `inputs stop at ${panelNum(stock.limit)}`;
    return null;
}

export interface PanelFormatters {
    chests: Config['chests'];
    itemLabel: (item: ItemRef | string) => string;
}

export function formatEventText(ev: TimelineEvent, own: boolean, { chests, itemLabel }: PanelFormatters): string {
    const item_text = ev.item ? ` ${nameInSentence(itemLabel(ev.item))}` : '';
    const amount = panelNum(ev.amount);
    if (ev.kind === 'pickup') {
        if (own) return `Picked up ${amount}${item_text}${ev.source ? ` from ${panelRowLabel(ev.source, chests)}` : ''}`;
        return `${panelRowLabel(ev.entity_id, chests)} picked up ${amount}${item_text}`;
    }
    if (ev.kind === 'drop') {
        if (own) return `Dropped ${amount}${item_text}${ev.sink ? ` into ${panelRowLabel(ev.sink, chests)}` : ''}`;
        return `${panelRowLabel(ev.entity_id, chests)} dropped ${amount}${item_text}`;
    }
    if (ev.kind === 'produce') return `Produced ${amount}${item_text}`;
    if (ev.kind === 'craft-start') return ev.amount > 1 ? `Craft started (×${amount})` : 'Craft started';
    if (ev.kind === 'craft-complete') return ev.amount > 1 ? `Craft completed (×${amount})` : 'Craft completed';
    return ev.amount > 1 ? `Productivity payout (+${amount})` : 'Productivity payout';
}

interface PanelNodes {
    tick: Element | null;
    state_swatch: HTMLElement | null;
    state_label: Element | null;
    enabled: Element | null;
    craft_val: Element | null;
    craft_bar: HTMLElement | null;
    bonus_val: Element | null;
    bonus_bar: HTMLElement | null;
    produced: Element | null;
    pending_row: HTMLElement | null;
    pending: Element | null;
    hand_empty: HTMLElement | null;
    hand_held: HTMLElement | null;
    hand_count: Element | null;
    hand_items: Map<string, HTMLElement>;
    arm_phase: Element | null;
    stocks: Map<string, Element>;
    events_list: HTMLElement | null;
    events_empty: HTMLElement | null;
    last_index: LayoutReplayIndex | null;
    last_key: string;
    last_discrete: number;
    last_phase: string;
}

const PANEL_CACHE = new WeakMap<HTMLElement, PanelNodes>();

function panelNodesOf(root: HTMLElement, index: LayoutReplayIndex, entity_key: string): PanelNodes {
    let nodes = PANEL_CACHE.get(root);
    if (!nodes || nodes.last_key !== entity_key || nodes.last_index !== index || !nodes.tick?.isConnected) {
        const stocks = new Map<string, Element>();
        root.querySelectorAll('[data-panel-stock]').forEach(el => {
            const id = el.getAttribute('data-panel-stock');
            if (id) stocks.set(id, el);
        });
        const hand_items = new Map<string, HTMLElement>();
        root.querySelectorAll<HTMLElement>('[data-panel-hand-item]').forEach(el => {
            const id = el.getAttribute('data-panel-hand-item');
            if (id) hand_items.set(id, el);
        });
        nodes = {
            tick: root.querySelector('[data-panel-tick]'),
            state_swatch: root.querySelector<HTMLElement>('[data-panel-state-swatch]'),
            state_label: root.querySelector('[data-panel-state-label]'),
            enabled: root.querySelector('[data-panel-enabled]'),
            craft_val: root.querySelector('[data-panel-craft-val]'),
            craft_bar: root.querySelector<HTMLElement>('[data-panel-craft-bar]'),
            bonus_val: root.querySelector('[data-panel-bonus-val]'),
            bonus_bar: root.querySelector<HTMLElement>('[data-panel-bonus-bar]'),
            produced: root.querySelector('[data-panel-produced]'),
            pending_row: root.querySelector<HTMLElement>('[data-panel-pending-row]'),
            pending: root.querySelector('[data-panel-pending]'),
            hand_empty: root.querySelector<HTMLElement>('[data-panel-hand-empty]'),
            hand_held: root.querySelector<HTMLElement>('[data-panel-hand-held]'),
            hand_count: root.querySelector('[data-panel-hand-count]'),
            hand_items,
            arm_phase: root.querySelector('[data-panel-arm-phase]'),
            stocks,
            events_list: root.querySelector<HTMLElement>('[data-panel-events]'),
            events_empty: root.querySelector<HTMLElement>('[data-panel-events-empty]'),
            last_index: index,
            last_key: entity_key,
            last_discrete: -1,
            last_phase: '',
        };
        PANEL_CACHE.set(root, nodes);
    }
    return nodes;
}

function applyPaintToSwatch(el: HTMLElement, state: string) {
    const paint = timingPaint(timelineStateStyle(state));
    el.style.background = paint.background;
    el.style.boxShadow = paint.boxShadow ?? '';
}

export function syncEventNodes(list: HTMLElement | null, empty: HTMLElement | null, lines: readonly string[]) {
    if (!list) return;
    if (empty) empty.hidden = lines.length > 0;
    list.hidden = lines.length === 0;
    while (list.children.length > lines.length) list.lastElementChild?.remove();
    lines.forEach((text, i) => {
        let li = list.children[i] as HTMLElement | undefined;
        if (!li) {
            li = document.createElement('li');
            li.style.fontSize = '12px';
            li.style.lineHeight = '1.35';
            li.style.color = 'var(--studio-detail)';
            list.appendChild(li);
        }
        if (li.textContent !== text) li.textContent = text;
    });
}

/**
 * Updates the open entity panel directly from `entityStateAt(index, entity_key, tick)` with zero React re-renders.
 * Called from the same `onFrame(tick)` callback that paints the canvas so panel and picture always share one tick.
 * Pass `force = true` from `useLayoutEffect` after a mid-play React render so cached DOM values are rewritten immediately.
 */
export function syncReplayPanel(
    root: HTMLElement | null, index: LayoutReplayIndex | null, entity_key: string | null, frac_tick: number, formatters: PanelFormatters, force = false,
) {
    if (!root || !index || !entity_key) return;
    const clamped = Math.max(0, Math.min(index.recording.end_tick, frac_tick));
    const discrete = Math.floor(clamped);
    const nodes = panelNodesOf(root, index, entity_key);
    const state = entityStateAt(index, entity_key, clamped);
    const phase = state.kind === 'recorded' && state.arm_angle !== undefined ? armPositionLabel(state.arm_angle) : '';

    if (!force && nodes.last_discrete === discrete && nodes.last_phase === phase) return;
    if (nodes.arm_phase && (force || nodes.last_phase !== phase)) nodes.arm_phase.textContent = phase;
    nodes.last_phase = phase;
    if (!force && nodes.last_discrete === discrete) return;
    nodes.last_discrete = discrete;

    if (nodes.tick) nodes.tick.textContent = `Tick ${discrete}`;
    if (state.kind === 'unrecorded') return;
    if (state.kind === 'belt') {
        syncEventNodes(nodes.events_list, nodes.events_empty, state.transfers.map(ev => formatEventText(ev, false, formatters)));
        return;
    }

    if (state.state !== undefined) {
        if (nodes.state_label) nodes.state_label.textContent = timelineStateLabel(state.state);
        if (nodes.state_swatch) applyPaintToSwatch(nodes.state_swatch, state.state);
    }
    if (nodes.enabled && state.enabled !== undefined) {
        nodes.enabled.textContent = state.enabled ? 'Circuit enabled' : 'Circuit disabled';
    }
    if (state.craft !== undefined) {
        const pct = Math.max(0, Math.min(100, state.craft));
        if (nodes.craft_val) nodes.craft_val.textContent = `${panelNum(pct)}%`;
        if (nodes.craft_bar) {
            nodes.craft_bar.style.width = `${pct}%`;
            nodes.craft_bar.setAttribute('aria-valuenow', String(Math.round(pct)));
        }
    }
    if (state.bonus !== undefined && nodes.bonus_val && nodes.bonus_bar) {
        const pct = Math.max(0, Math.min(100, state.bonus));
        nodes.bonus_val.textContent = `${panelNum(pct)}%`;
        nodes.bonus_bar.style.width = `${pct}%`;
        nodes.bonus_bar.setAttribute('aria-valuenow', String(Math.round(pct)));
    }
    if (nodes.produced && state.produced !== undefined) {
        nodes.produced.textContent = panelNum(state.produced);
    }
    if (nodes.pending_row && nodes.pending && state.pending !== undefined) {
        nodes.pending_row.hidden = state.pending <= 0;
        nodes.pending.textContent = panelNum(state.pending);
    }
    if (state.entity_type === 'inserter') {
        const hand = state.hand ?? 0;
        if (nodes.hand_empty) nodes.hand_empty.hidden = hand > 0;
        if (nodes.hand_held) nodes.hand_held.hidden = hand <= 0;
        if (nodes.hand_count) {
            nodes.hand_count.textContent = state.hand_limit !== undefined ? `${panelNum(hand)} / ${panelNum(state.hand_limit)}` : panelNum(hand);
        }
        const active_key = state.hand_item ? panelItemKey(state.hand_item) : '';
        for (const [key, el] of nodes.hand_items) el.hidden = key !== active_key;
    }
    for (const stock of [...state.inventory, ...state.fuel]) {
        const el = nodes.stocks.get(stock.id);
        if (el) el.textContent = stockValueText(stock);
    }
    const event_lines = [
        ...state.events.map(ev => formatEventText(ev, true, formatters)),
        ...state.transfers.map(ev => formatEventText(ev, false, formatters)),
    ];
    syncEventNodes(nodes.events_list, nodes.events_empty, event_lines);
}

export interface VerticalScrollMetrics {
    scroll_top: number;
    client_height: number;
    scroll_height: number;
    top: number;
    bottom: number;
}

/**
 * Smallest `scrollTop` for the replay scroll container so a docked panel's head and first rows
 * sit inside the visible area, or `null` when already in sight or the container cannot scroll.
 */
export function dockPanelScrollTop(
    scroller: VerticalScrollMetrics,
    panel: { top: number; bottom: number; height: number },
    min_visible_px = 160,
): number | null {
    const max_scroll = Math.max(0, scroller.scroll_height - scroller.client_height);
    if (max_scroll <= 0) return null;
    const needed_height = Math.min(panel.height, Math.max(0, scroller.client_height), min_visible_px);
    const target_bottom = Math.min(panel.bottom, panel.top + needed_height);
    if (panel.top >= scroller.top && target_bottom <= scroller.bottom) return null;
    let delta = 0;
    if (panel.top < scroller.top) {
        delta = panel.top - scroller.top;
    } else if (target_bottom > scroller.bottom) {
        delta = Math.min(target_bottom - scroller.bottom, panel.top - scroller.top);
    }
    if (Math.abs(delta) < 1) return null;
    const next = Math.max(0, Math.min(max_scroll, Math.round(scroller.scroll_top + delta)));
    return Math.abs(next - scroller.scroll_top) < 1 ? null : next;
}
