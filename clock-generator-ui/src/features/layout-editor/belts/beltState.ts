import {
    isItemRef,
    laneStack,
    setBeltLine,
    type EditData,
    type EditOutcome,
    type ItemRef,
    type LayoutEdit,
} from 'clock-generator/light';
import { BELT_TYPES, entityTypeLabel } from '@/components/entityTypes';
import { BELT_STRATEGIES, type BeltFormData } from '@/utils/configForm/formData';
import { beltRoleLine, type FormLaneFacts } from '@/utils/laneFacts';
import { entityKindOf } from '@/utils/layoutSizes';
import { decimalInputToken, formatNumberText } from '@/utils/numberText';
import { stateBeltFieldEdit, type LaneField, type LaneNumber, type Stated, type StatedBelt } from '../model/belts';
import { rowsOf, type EditorEntity, type EntityOf, type RowRef } from '../model/entities';
import type { BeltConflict, BuildFacts, BuildQuestion } from '../model/facts';

export type BeltEntity = EntityOf<'belt'>;
export type BeltPieceKind = 'belt' | 'underground' | 'splitter' | 'loader';

/** Fine-grained piece kind for a belt-tab entity. */
export function beltPieceKindOf(prototype: string): BeltPieceKind {
    const kind = entityKindOf(prototype);
    if (kind === 'underground' || kind === 'splitter' || kind === 'loader') return kind;
    return 'belt';
}

/** Belt row from the chosen section, falling back to `whole_rows` when excluded by a chosen section. */
export function beltRowOf(entity: BeltEntity, facts: Pick<BuildFacts, 'whole_rows'>): BeltFormData | null {
    if (entity.row !== null) return entity.row;
    if (entity.id === null || facts.whole_rows === null) return null;
    return facts.whole_rows.belts.find(row => row.id === entity.id) ?? null;
}

/** Builds a single-field belt or lane edit that resolves the live holder inside the edit from the open build. */
export function beltFieldEdit(
    selected_tile: number,
    field: 'flow_direction' | LaneField,
    lane: LaneNumber | null,
    value: unknown,
): LayoutEdit {
    return stateBeltFieldEdit(selected_tile, field, lane, value);
}

/** Honest reason why a belt line currently has no active row (outside section, waiting on a question, or not in the clock yet). */
export function beltNoRowReason(
    entity: BeltEntity,
    belt: StatedBelt | null,
    row: BeltFormData | null,
    facts: Pick<BuildFacts, 'questions' | 'read_state'>,
): string | null {
    if (entity.row !== null) return null;
    if (row !== null) return 'Outside the chosen section. Values shown here are from the whole build.';
    if (belt !== null) {
        const line_tiles = new Set(belt.tiles);
        const waits = facts.questions.some(question =>
            (question.kind === 'output-end' && line_tiles.has(question.subject.entity_number))
            || ((question.kind === 'lane-item' || question.kind === 'lane-sharing' || question.kind === 'lane-export' || question.kind === 'belt-conflict')
                && question.subject.entity_number === belt.line));
        if (waits) return 'Waits for an answer before this belt is read.';
    }
    if (facts.read_state === 'reading') return 'Updating…';
    return 'No item or connection is read on this belt yet.';
}

/** Stable DOM id for a belt override field so the header's override list focuses it directly. */
export const beltOverrideFieldId = (field: 'flow_direction' | 'output_end' | LaneField, lane?: LaneNumber): string =>
    lane === undefined ? `layout-override-belt-${field}` : `layout-override-belt-lane-${lane}-${field}`;

export interface BeltOverrideEntry {
    key: string;
    label: string;
    tab: 'general' | 'lanes';
    field_id: string;
}

/** Active, agreed, non-unused overrides on a single belt (excluding `item` and plain `secondary_setpoint`). */
export function beltOverridesOf(entity: BeltEntity, facts: Pick<BuildFacts, 'beltOf' | 'unused'>): BeltOverrideEntry[] {
    const belt = facts.beltOf(entity);
    const unused = unusedBeltFlagsOf(entity, belt, facts);
    const entries: BeltOverrideEntry[] = [];
    if (belt !== null && belt.flow_direction.length === 1 && !unused.flow_direction) {
        entries.push({ key: 'flow_direction', label: 'Flow direction', tab: 'general', field_id: beltOverrideFieldId('flow_direction') });
    }
    if (entity.stated.output_end !== undefined && !unused.output_end) {
        entries.push({ key: 'output_end', label: 'Output end', tab: 'general', field_id: beltOverrideFieldId('output_end') });
    }
    if (belt !== null) {
        const lane_overrides: { field: LaneField; label: string }[] = [
            { field: 'stack_size', label: 'Stack size' },
            { field: 'supply_rate', label: 'Supply rate' },
            { field: 'lane_end', label: 'Lane end' },
            { field: 'sharing', label: 'Sharing' },
        ];
        for (const stated_lane of belt.lanes) {
            const lane_unused = unused.lanes[stated_lane.lane];
            for (const { field, label } of lane_overrides) {
                const values = stated_lane.stated[field] ?? [];
                if (values.length === 1 && !lane_unused[field]) {
                    entries.push({
                        key: `lane-${stated_lane.lane}-${field}`,
                        label: `Lane ${stated_lane.lane}: ${label}`,
                        tab: 'lanes',
                        field_id: beltOverrideFieldId(field, stated_lane.lane),
                    });
                }
            }
        }
    }
    return entries;
}

/** Belt tier prototype name matching `prototype`'s speed in `edit_data`, or `null` when unknown. */
export function beltTierOf(prototype: string, edit_data: EditData | null): string | null {
    if (edit_data === null) return null;
    const speed = edit_data[prototype]?.belt_speed;
    if (speed === undefined) return null;
    return BELT_TYPES.find(option => edit_data[option.value]?.belt_speed === speed)?.value ?? null;
}

/** Common tier across every piece of a belt line, or `null` when pieces mix tiers or speeds are unknown. */
export function lineTierOf(entity: BeltEntity, belt: StatedBelt | null, entities: readonly EditorEntity[], edit_data: EditData | null): string | null {
    if (edit_data === null) return null;
    const tile_numbers = belt ? belt.tiles : [entity.entity_number];
    const tiers = new Set<string>();
    for (const tile_number of tile_numbers) {
        const piece = entities.find(item => item.entity_number === tile_number);
        if (piece === undefined) continue;
        const tier = beltTierOf(piece.prototype, edit_data);
        if (tier === null) return null;
        tiers.add(tier);
    }
    return tiers.size === 1 ? [...tiers][0] : null;
}

export interface BeltTierOption {
    value: string;
    label: string;
    disabled_reason: string | null;
}

/**
 * Tier choices for changing a whole belt line with `setBeltLine`.
 * Checks every tier with `tryEdit` so any tier missing a counterpart or breaking an underground pair is disabled with the reason and offending piece named.
 */
export function beltTierOptionsOf(
    entity: BeltEntity,
    current_tier: string | null,
    entities: readonly EditorEntity[],
    edit_data: EditData | null,
    tryEdit: (edit: LayoutEdit) => EditOutcome | null,
    itemLabel: (id: string) => string,
    line_tiles: readonly number[] = [entity.entity_number],
): BeltTierOption[] {
    const labelOf = (prototype: string) => entityTypeLabel(prototype, itemLabel);
    const pieceName = (entity_number: number) => {
        const piece = entities.find(item => item.entity_number === entity_number);
        return piece === undefined ? `tile #${entity_number}` : `${labelOf(piece.prototype)} (#${entity_number})`;
    };
    const own_tiles = new Set(line_tiles);
    return BELT_TYPES.map(option => {
        if (edit_data === null) return { value: option.value, label: option.label, disabled_reason: null };
        if (option.value === current_tier) return { value: option.value, label: option.label, disabled_reason: null };
        const outcome = tryEdit(setBeltLine(entity.entity_number, { name: option.value }));
        if (outcome === null || outcome.kind === 'edited') {
            return { value: option.value, label: option.label, disabled_reason: null };
        }
        if (outcome.code === 'other-kind' || outcome.code === 'unknown-entity') {
            const missing = outcome.entities.map(pieceName).join(', ');
            return {
                value: option.value,
                label: option.label,
                disabled_reason: missing ? `No ${option.label.toLowerCase()} counterpart for ${missing}.` : outcome.reason,
            };
        }
        if (outcome.code === 'underground-too-far') {
            const others = outcome.entities.filter(number => !own_tiles.has(number)).map(pieceName).join(', ');
            return {
                value: option.value,
                label: option.label,
                disabled_reason: others
                    ? `Would break underground belt pair ${others}.`
                    : `Underground belt pair would not connect at ${option.label.toLowerCase()} tier.`,
            };
        }
        return { value: option.value, label: option.label, disabled_reason: outcome.reason };
    });
}

export interface LaneUnusedFlags {
    item: boolean;
    stack_size: boolean;
    supply_rate: boolean;
    lane_end: boolean;
    sharing: boolean;
    secondary_setpoint: boolean;
}

export interface BeltUnusedFlags {
    flow_direction: boolean;
    output_end: boolean;
    lanes: Record<LaneNumber, LaneUnusedFlags>;
}

const emptyLaneUnused = (): LaneUnusedFlags => ({
    item: false, stack_size: false, supply_rate: false, lane_end: false, sharing: false, secondary_setpoint: false,
});

/** Reads unused flags solely from `facts.unused` across all tiles of the belt (never re-decides in the page). */
export function unusedBeltFlagsOf(entity: BeltEntity, belt: StatedBelt | null, facts: Pick<BuildFacts, 'unused'>): BeltUnusedFlags {
    const tiles = new Set(belt ? belt.tiles : [entity.entity_number]);
    const flags: BeltUnusedFlags = {
        flow_direction: false,
        output_end: false,
        lanes: { 1: emptyLaneUnused(), 2: emptyLaneUnused() },
    };
    for (const entry of facts.unused) {
        if (!tiles.has(entry.entity_number)) continue;
        if (entry.lane === undefined) {
            if (entry.field === 'flow_direction') flags.flow_direction = true;
            if (entry.field === 'output_end') flags.output_end = true;
            continue;
        }
        if (entry.field in flags.lanes[entry.lane]) {
            flags.lanes[entry.lane][entry.field as LaneField] = true;
        }
    }
    return flags;
}

/**
 * Calculated belt stack size for one physical lane from what the read gave (row when known, never guessing from research on a rowless belt).
 * When `is_overridden` is true, derives the calculated baseline from `single_item_lanes` and `research_bonuses` because `row.lanes[at].stack_size` holds the override.
 */
export function calculatedStackSizeOf(
    belt: StatedBelt | null,
    lane: LaneNumber,
    row: BeltFormData | null,
    at: number | null,
    is_overridden: boolean,
    facts: Pick<BuildFacts, 'single_item_lanes' | 'research_bonuses'>,
): number | null {
    if (belt === null || row === null || at === null) return null;
    if (!is_overridden) return row.lanes[at].stack_size;
    if (facts.research_bonuses === null) return null;
    if (facts.single_item_lanes.some(entry => entry.line === belt.line && entry.lane === lane)) return 1;
    return laneStack(facts.research_bonuses);
}

/** Formats a stored item value (including unrecognized names/qualities) as text without throwing. */
export function rawItemDisplay(value: unknown, itemLabel: (item: ItemRef | string) => string): string {
    if (value === null) return 'Empty';
    if (isItemRef(value)) return itemLabel(value);
    if (typeof value === 'object' && value !== null && 'name' in value) {
        const raw = value as { name?: unknown; quality?: unknown };
        const name = typeof raw.name === 'string' ? itemLabel(raw.name) : String(raw.name ?? '');
        const quality = typeof raw.quality === 'string' && raw.quality !== 'normal' ? raw.quality : null;
        return quality === null ? name : `${name} (${quality})`;
    }
    return String(value);
}

/** Returns the belt-conflict question for a specific belt field (or `null` when none is open). */
export function beltConflictFor(
    facts: Pick<BuildFacts, 'questions'>,
    belt: StatedBelt | null,
    field: BeltConflict['field'],
    lane?: LaneNumber,
): (BeltConflict & { blocks: boolean }) | null {
    if (belt === null) return null;
    const found = facts.questions.find((question): question is Extract<BuildQuestion, { kind: 'belt-conflict' }> =>
        question.kind === 'belt-conflict'
        && question.subject.entity_number === belt.line
        && question.field === field
        && question.subject.lane === lane);
    return found ?? null;
}

export type ParsedBeltNumber =
    | { kind: 'empty' }
    | { kind: 'valid'; value: number }
    | { kind: 'invalid'; message: string };

/** Parses a belt lane stack size (whole number 1..4). */
export function parseBeltStackSize(text: string): ParsedBeltNumber {
    const trimmed = text.trim();
    if (trimmed === '') return { kind: 'empty' };
    const token = decimalInputToken(trimmed);
    const value = Number(token);
    if (!/^\d+$/.test(token) || !Number.isSafeInteger(value) || value < 1 || value > 4) {
        return { kind: 'invalid', message: 'Enter a whole number from 1 to 4.' };
    }
    return { kind: 'valid', value };
}

/** Effective reader role label (e.g. Input / Output) for a belt row, matching the list table. */
export function beltRoleOf(row: BeltFormData | null, lane_facts: FormLaneFacts | null, copies: number): string | null {
    if (row === null) return null;
    return beltRoleLine(
        row.lanes.flatMap((lane, at) => {
            const fact = lane_facts?.of(row.id, (at + 1) as 1 | 2);
            return lane.ingredient === null && !fact?.drop_spacing ? [] : [fact];
        }),
        copies,
    );
}

/** Effective strategy label reported by the reader (`Normal`, `Export`, etc.). */
export function beltStrategyLabelOf(row: BeltFormData | null): string {
    if (row === null) return '—';
    return BELT_STRATEGIES.find(option => option.value === (row.strategy ?? 'normal'))?.label ?? 'Normal';
}

export interface BeltConnectionEntry {
    ref: RowRef;
    /** Other endpoint of a connected inserter (`source` for incoming, `sink` for outgoing). */
    other_end?: RowRef;
    /** Lane the inserter or drill explicitly drops onto. */
    lane?: number;
    /** Belt lane nearest to an outgoing inserter (proximity, not necessarily the lane it pulls from). */
    near_lane?: number;
}

export interface BeltConnections {
    incoming_inserters: readonly BeltConnectionEntry[];
    outgoing_inserters: readonly BeltConnectionEntry[];
    incoming_drills: readonly BeltConnectionEntry[];
    connected_machines: readonly RowRef[];
}

/** Collects inserters, drills, and connected machines directly at this belt (with `whole_rows` fallback outside a section). */
export function beltConnectionsOf(
    entity: BeltEntity,
    entities: readonly EditorEntity[],
    facts: Pick<BuildFacts, 'whole_rows'>,
): BeltConnections {
    const empty: BeltConnections = { incoming_inserters: [], outgoing_inserters: [], incoming_drills: [], connected_machines: [] };
    if (entity.id === null) return empty;
    const read_rows = entity.row !== null ? rowsOf(entities) : facts.whole_rows;
    if (read_rows === null) return empty;
    const id = entity.id;
    const machine_ids = new Set<number>();
    const incoming_inserters: BeltConnectionEntry[] = read_rows.inserters
        .filter(row => row.sink.type === 'belt' && row.sink.id === id)
        .map(row => {
            if (row.source.type === 'machine') machine_ids.add(row.source.id);
            return {
                ref: { type: 'inserter', id: row.id },
                other_end: { type: row.source.type, id: row.source.id },
                ...(row.sink.drop?.lane !== undefined && { lane: row.sink.drop.lane }),
            };
        });
    const outgoing_inserters: BeltConnectionEntry[] = read_rows.inserters
        .filter(row => row.source.type === 'belt' && row.source.id === id)
        .map(row => {
            if (row.sink.type === 'machine') machine_ids.add(row.sink.id);
            return {
                ref: { type: 'inserter', id: row.id },
                other_end: { type: row.sink.type, id: row.sink.id },
                ...(row.source.near_lane !== undefined && { near_lane: row.source.near_lane }),
            };
        });
    const incoming_drills: BeltConnectionEntry[] = read_rows.drills
        .filter(row => row.target.type === 'belt' && row.target.id === id)
        .map(row => ({ ref: { type: 'drill', id: row.id }, ...(row.target.type === 'belt' && { lane: row.target.drop.lane }) }));
    const connected_machines: RowRef[] = [...machine_ids]
        .sort((a, b) => a - b)
        .map(machine_id => ({ type: 'machine', id: machine_id }));
    return { incoming_inserters, outgoing_inserters, incoming_drills, connected_machines };
}

export const formatBeltRate = (rate: number): string => `${formatNumberText(rate, { max_decimals: 2 })}/s`;

/** Keeps a click on Reset/Clear/Remove from blurring an active field input into a separate Undo step. */
export const preventBlur = (event: { preventDefault: () => void }) => { event.preventDefault(); };

/** Plain-English reason why a belt's stated field is unused, using engine context where available. */
export function unusedLaneReason(field: LaneField, stated_item: readonly Stated<ItemRef | null>[] | undefined, has_secondary: boolean): string {
    if (field === 'lane_end' && has_secondary) {
        return 'Not used: secondary setpoint overrides the lane end.';
    }
    if ((field === 'supply_rate' || field === 'secondary_setpoint') && stated_item?.length === 1 && stated_item[0].value === null) {
        return 'Not used: this lane is stated as empty.';
    }
    return 'Not used by this build.';
}
