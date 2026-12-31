import { isItemRef, sameItem, setBeltAdditions, type ItemRef, type LayoutEdit } from 'clock-generator/light';
import type { BeltAddition, LaneAddition, LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';

// What is stated of a belt, on which of its tiles, and the one edit that states it. Where a build keeps it is known here alone.

/** All that can be stated of one lane of a belt. The item is null for a lane that is said to be empty. */
interface LaneStatements {
    item: ItemRef | null;
    supply_rate: number;
    lane_end: NonNullable<LaneAddition['lane_end']>;
    sharing: NonNullable<LaneAddition['sharing']>;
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

/** A whole belt, as the last read joins its tiles, with what the open build states on them */
export interface StatedBelt {
    /** Every tile, by entity number */
    tiles: readonly number[];
    /** The way it runs, for a belt whose tiles do not show it; empty where nothing is stated */
    flow_direction: readonly Stated<number>[];
    lanes: readonly [StatedLane, StatedLane];
}

export type LanePatch = { readonly [Name in LaneField]?: LaneStatements[Name] | undefined };
/** A change of what is stated of a belt: `undefined` takes a statement back from all of its tiles */
export interface BeltPatch { readonly flow_direction?: number | undefined; readonly lanes?: Readonly<Partial<Record<LaneNumber, LanePatch>>> }

/** The name that the draft has for a field of a lane, where it is another one */
const KEPT_AS: Readonly<Record<LaneField, keyof LaneAddition>> = {
    item: 'item', supply_rate: 'supply_rate', lane_end: 'lane_end', sharing: 'sharing', stack_size: 'stack_size', secondary_setpoint: 'export_rate',
};
const LANE_FIELDS = Object.keys(KEPT_AS) as LaneField[];
const LANES = [[1, 'lane_1'], [2, 'lane_2']] as const;

/** The contract's name of a field that the engine names, also one of an entity */
export const contractFieldOf = <Name extends string>(kept_as: Name): Exclude<Name, 'export_rate'> | 'secondary_setpoint' =>
    kept_as === 'export_rate' ? 'secondary_setpoint' : kept_as as Exclude<Name, 'export_rate'>;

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

/** The belts of the last read by each of their tiles, with the statements of the build as it is now */
export function statedBeltsOf(statements: Readonly<Record<string, BeltAddition>> | undefined, read: LayoutBuildRead | null): ReadonlyMap<number, StatedBelt> {
    const lines = new Map<number, number[]>();
    for (const { entity_number, line } of read?.belt_tiles ?? []) {
        const tiles = lines.get(line);
        if (tiles === undefined) lines.set(line, [entity_number]);
        else tiles.push(entity_number);
    }
    const layout_of = new Map(read?.build.layout.lines.map(line => [line.first, line]));
    const belts = new Map<number, StatedBelt>();
    for (const [first, tiles] of lines) {
        const own = tiles.filter(tile => statements?.[tile] !== undefined);
        const layout = layout_of.get(first);
        const [one, two] = LANES.map(([lane, key]): StatedLane => {
            const at = layout === undefined || layout.belt === null ? -1 : layout.lane_lines?.indexOf(lane) ?? -1;
            return { lane, at: at < 0 ? null : at, stated: Object.fromEntries(LANE_FIELDS.flatMap(name => {
                const values = statedOn<unknown>(own, tile => statements![tile][key]?.[KEPT_AS[name]]);
                return values.length === 0 ? [] : [[name, values]];
            })) };
        });
        const belt: StatedBelt = { tiles, flow_direction: statedOn(own, tile => statements![tile].flow_direction), lanes: [one, two] };
        for (const tile of tiles) belts.set(tile, belt);
    }
    return belts;
}

export const beltStatementsIn = (build: LayoutBuild): Readonly<Record<string, BeltAddition>> | undefined => build.additions?.belts;

/** States values of a whole belt on one of its tiles, in place of what its other tiles state for them, or takes them back */
export function stateBeltEdit(tile: number, { lanes, ...of_belt }: BeltPatch): LayoutEdit {
    const kept = LANES.flatMap(([lane, key]) => {
        const patch = lanes?.[lane];
        return patch === undefined ? [] : [[key, Object.fromEntries(Object.entries(patch).map(([name, value]) => [KEPT_AS[name as LaneField], value]))]];
    });
    return setBeltAdditions(tile, { ...of_belt, ...Object.fromEntries(kept) });
}
