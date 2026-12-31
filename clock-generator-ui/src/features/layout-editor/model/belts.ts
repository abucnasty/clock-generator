import { editInOneStep, isItemRef, sameItem, setBeltAdditions, setValues, turnEntities, type BeltAdditionPatch, type ItemRef, type LayoutEdit, type StatedOfLane } from 'clock-generator/light';
import type { LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';

// What is stated of a belt, on which of its tiles, and the one edit that states it. Where a build keeps it is known here alone.

/** All that can be stated of one lane of a belt. The item is null for a lane that is said to be empty. */
interface LaneStatements {
    item: ItemRef | null;
    supply_rate: number;
    lane_end: StatedOfLane['lane_end'];
    sharing: StatedOfLane['sharing'];
    stack_size: number;
    /** Items per second that leave the lane beside the setpoint of the build */
    secondary_setpoint: number;
}
export type LaneField = keyof LaneStatements;
export type LaneNumber = 1 | 2;

/** One value, and the tiles that state it, by entity number */
export interface Stated<Value> { value: Value; tiles: readonly number[] }

export interface StatedLane {
    /** Lane 1 or 2, as the game counts them */
    lane: LaneNumber;
    /** The place of this lane in `row.lanes` of the belt; null where the row has none for it, or does not say which lane is which */
    at: number | null;
    /** Each field that is stated, with one entry for each value: two or more after belts with different values were joined */
    stated: { readonly [Name in LaneField]?: readonly Stated<LaneStatements[Name]>[] };
}

/** Calculated values behind stated belt and lane fields, keyed by belt line (`first` piece entity number). */
export interface CalculatedBelt {
    flow_direction?: 0 | 4 | 8 | 12 | null;
    output_end?: 'drain' | 'shut' | null;
    stack_size?: Readonly<Partial<Record<LaneNumber, number | null>>>;
    supply_rate?: Readonly<Partial<Record<LaneNumber, number | null>>>;
    lane_end?: Readonly<Partial<Record<LaneNumber, 'dead_end' | 'infinite' | 'unknown' | null>>>;
    sharing?: Readonly<Partial<Record<LaneNumber, 'shared' | 'per_copy' | null>>>;
    secondary_setpoint?: Readonly<Partial<Record<LaneNumber, number | null>>>;
}

/** A whole belt, as the last read joins its tiles, with what the open build states on them */
export interface StatedBelt {
    /** First piece of the belt line */
    line: number;
    /** Every tile, by entity number */
    tiles: readonly number[];
    /** The way it runs, for a belt whose tiles do not show it; empty where nothing is stated */
    flow_direction: readonly Stated<number>[];
    lanes: readonly [StatedLane, StatedLane];
}

export type LanePatch = { readonly [Name in LaneField]?: LaneStatements[Name] | undefined };
/** A change of what is stated of a belt: `undefined` takes a statement back from all of its tiles */
export interface BeltPatch { readonly flow_direction?: BeltAdditionPatch['flow_direction']; readonly lanes?: Readonly<Partial<Record<LaneNumber, LanePatch>>> }

const LANE_FIELDS: readonly LaneField[] = ['item', 'supply_rate', 'lane_end', 'sharing', 'stack_size', 'secondary_setpoint'];
const LANES = [1, 2] as const;

/** The contract's name of a field that the engine names, also one of an entity */
export const contractFieldOf = <Name extends string>(name: Name): Exclude<Name, 'export_rate'> | 'secondary_setpoint' =>
    name === 'export_rate' ? 'secondary_setpoint' : name as Exclude<Name, 'export_rate'>;

const sameValue = (a: unknown, b: unknown) => a === b || (isItemRef(a) && isItemRef(b) && sameItem(a, b));

function statedOn<Value>(tiles: readonly number[], valueOf: (tile: number) => Value | undefined): Stated<Value>[] {
    const found: { value: Value; tiles: number[] }[] = [];
    for (const tile of tiles) {
        const value = valueOf(tile);
        if (value === undefined) continue;
        const same = found.find(entry => sameValue(entry.value, value));
        if (same === undefined) found.push({ value, tiles: [tile] });
        else same.tiles.push(tile);
    }
    return found;
}

/** What is stated on the tiles of belts, by entity number */
type BeltStatements = Readonly<Record<number, { flow_direction?: number; lanes?: Readonly<Partial<Record<LaneNumber, LanePatch>>> }>>;

/** The belts of the last read by each of their tiles, with the statements of the build as it is now */
export function statedBeltsOf(statements: BeltStatements, read: LayoutBuildRead | null): ReadonlyMap<number, StatedBelt> {
    const lines = new Map<number, number[]>();
    for (const { entity_number, line } of read?.belt_tiles ?? []) {
        const tiles = lines.get(line);
        if (tiles === undefined) lines.set(line, [entity_number]);
        else tiles.push(entity_number);
    }
    const layout_of = new Map(read?.build.layout.lines.map(line => [line.first, line]));
    const whole_layout_of = new Map(read?.build.whole?.layout.lines.map(line => [line.first, line]));
    const chosen_held_places = new Set(read?.build.layout.held_back.belts.map(row => row.id) ?? []);
    const whole_held_places = new Set(read?.build.whole?.layout.held_back.belts.map(row => row.id) ?? []);
    const belts = new Map<number, StatedBelt>();
    for (const [first, tiles] of lines) {
        const own = tiles.filter(tile => statements[tile] !== undefined);
        const chosen_layout = layout_of.get(first);
        const whole_layout = whole_layout_of.get(first);
        const chosen_has_row = chosen_layout !== undefined && (chosen_layout.belt !== null || chosen_held_places.has(chosen_layout.place));
        const whole_has_row = whole_layout !== undefined && (whole_layout.belt !== null || whole_held_places.has(whole_layout.place));
        const layout = chosen_has_row
            ? chosen_layout
            : whole_has_row
                ? whole_layout
                : chosen_layout;
        const has_row = chosen_has_row || whole_has_row;
        const [one, two] = LANES.map((lane): StatedLane => {
            const at = !has_row || layout === undefined ? -1 : layout.lane_lines?.indexOf(lane) ?? -1;
            return { lane, at: at < 0 ? null : at, stated: Object.fromEntries(LANE_FIELDS.flatMap(name => {
                const values = statedOn<unknown>(own, tile => statements[tile].lanes?.[lane]?.[name]);
                return values.length === 0 ? [] : [[name, values]];
            })) };
        });
        const belt: StatedBelt = { line: first, tiles, flow_direction: statedOn(own, tile => statements[tile].flow_direction), lanes: [one, two] };
        for (const tile of tiles) belts.set(tile, belt);
    }
    return belts;
}

/**
 * Single reader for calculated belt and lane values beside stated ones.
 * Reads strictly from `read.stated` (`calculated.kind === 'calculated'`), keyed by belt line.
 */
export function calculatedBeltsOf(read: LayoutBuildRead | null): ReadonlyMap<number, CalculatedBelt> {
    const result = new Map<number, {
        flow_direction?: 0 | 4 | 8 | 12 | null;
        stack_size?: Partial<Record<LaneNumber, number | null>>;
        supply_rate?: Partial<Record<LaneNumber, number | null>>;
        lane_end?: Partial<Record<LaneNumber, 'dead_end' | 'infinite' | 'unknown' | null>>;
        sharing?: Partial<Record<LaneNumber, 'shared' | 'per_copy' | null>>;
        secondary_setpoint?: Partial<Record<LaneNumber, number | null>>;
    }>();
    if (read === null) return result;
    const ensure = (line: number) => {
        let entry = result.get(line);
        if (entry === undefined) {
            entry = {};
            result.set(line, entry);
        }
        return entry;
    };
    const line_of_tile = new Map(read.belt_tiles.map(({ entity_number, line }) => [entity_number, line]));
    for (const item of read.stated) {
        if (item.calculated.kind !== 'calculated') continue;
        if (item.field === 'flow_direction') {
            const line = item.line ?? line_of_tile.get(item.entity_number);
            if (line === undefined) continue;
            ensure(line).flow_direction = item.calculated.value ?? null;
            continue;
        }
        if (item.field === 'stack_size' || item.field === 'supply_rate' || item.field === 'lane_end' || item.field === 'sharing' || item.field === 'export_rate') {
            const line = item.line ?? line_of_tile.get(item.entity_number);
            if (line === undefined) continue;
            const entry = ensure(line);
            const lane = item.lane;
            if (item.field === 'stack_size') entry.stack_size = { ...entry.stack_size, [lane]: item.calculated.value ?? null };
            else if (item.field === 'supply_rate') entry.supply_rate = { ...entry.supply_rate, [lane]: item.calculated.value ?? null };
            else if (item.field === 'lane_end') entry.lane_end = { ...entry.lane_end, [lane]: item.calculated.value ?? null };
            else if (item.field === 'sharing') entry.sharing = { ...entry.sharing, [lane]: item.calculated.value ?? null };
            else entry.secondary_setpoint = { ...entry.secondary_setpoint, [lane]: item.calculated.value ?? null };
        }
    }
    return result;
}

/** Calculated `output_end` values behind stated underground entrances, read strictly from `read.stated` and keyed by entity number. */
export function calculatedOutputEndsOf(read: LayoutBuildRead | null): ReadonlyMap<number, 'drain' | 'shut' | null> {
    const result = new Map<number, 'drain' | 'shut' | null>();
    if (read === null) return result;
    for (const item of read.stated) {
        if (item.field === 'output_end' && item.calculated.kind === 'calculated') {
            result.set(item.entity_number, item.calculated.value ?? null);
        }
    }
    return result;
}

export const beltStatementsIn = (build: LayoutBuild): BeltStatements => Object.fromEntries(build.entities
    .flatMap(record => 'lanes' in record || 'flow_direction' in record ? [[record.entity_number, { flow_direction: record.flow_direction, lanes: record.lanes }]] : []));

/** The change of a lane as the edit of the engine takes it, which has another name for the secondary setpoint */
function laneChange(patch: LanePatch) {
    const { secondary_setpoint, ...others } = patch;
    return { ...others, ...('secondary_setpoint' in patch && { export_rate: secondary_setpoint }) };
}

/** States values of a whole belt on one of its tiles, in place of what its other tiles state for them, or takes them back */
export const stateBeltEdit = (tile: number, { lanes = {}, ...of_belt }: BeltPatch, options?: { keep_holder?: boolean }): LayoutEdit =>
    setBeltAdditions(tile, { ...of_belt, ...(lanes[1] && { lane_1: laneChange(lanes[1]) }), ...(lanes[2] && { lane_2: laneChange(lanes[2]) }) }, options);

/**
 * States one belt or lane field from the open build (not a stale read):
 * updates keep an agreed single holder on the live line in `build`; new values and conflict settlements go to `selected_tile`;
 * `undefined` clears the field across the whole line.
 */
export function stateBeltFieldEdit(selected_tile: number, field: 'flow_direction' | LaneField, lane: LaneNumber | null, value: unknown): LayoutEdit {
    const patch: BeltPatch = field === 'flow_direction' || lane === null
        ? { flow_direction: value as BeltPatch['flow_direction'] }
        : { lanes: { [lane]: { [field]: value } } };
    return stateBeltEdit(selected_tile, patch, { keep_holder: value !== undefined });
}

/**
 * Flips a loader between input and output by changing `type` and turning it 180 degrees in one Undo step,
 * so its belt end stays on the belt and its machine end stays on the machine.
 */
export function flipLoaderTypeEdit(entity_number: number, next_type: 'input' | 'output'): LayoutEdit {
    return (build, data, placed) => {
        const record = build.entities.find(entity => entity.entity_number === entity_number);
        const old_type = record && 'type' in record && record.type === 'output' ? 'output' : 'input';
        if (next_type === old_type) {
            return setValues([entity_number], { type: next_type })(build, data, placed);
        }
        return editInOneStep([
            turnEntities([entity_number], 2),
            setValues([entity_number], { type: next_type }),
        ])(build, data, placed);
    };
}
