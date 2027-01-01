import { copiesText } from './numberText';
import type { Config } from 'clock-generator/browser';
import { beltLaneFactsOf, type ItemRef, type LaneEnd, type LaneRole, type LaneSharing } from 'clock-generator/light';
import type { LaneRoleOfLane } from '../worker/types';

/**
 * The fields of a config that the roles of its lanes come from, as the engine's own store of roles keys them
 * (build-traits.ts `laneRolesOfConfig`): the belts' items, the machines, chests and drills, and each inserter's ends and
 * filters and filter mode; the setpoint's item, which says which items are by-products; and what the drop
 * spacing finds its lines by (drop-spacing-lines.ts `dropLines`). Two configs with the same key have the same roles, so an edit of a lane's end or supply rate asks nothing new.
 */
export function laneRolesKeyOf(config: Pick<Config, 'belts' | 'machines' | 'chests' | 'drills' | 'inserters' | 'setpoint' | 'output_belt' | 'output_lines'>): string {
    return JSON.stringify([
        config.belts.map(belt => [belt.id, belt.lanes.map(lane => lane.ingredient)]),
        config.machines, config.chests ?? null, config.drills ?? null,
        config.inserters.map(inserter => [inserter.source.type, inserter.source.id, inserter.sink.type, inserter.sink.id, inserter.filters ?? null, inserter.filter_mode ?? null]),
        config.setpoint.item,
        config.setpoint.copies, config.setpoint.copy_offset ?? null, config.output_belt ?? null, config.output_lines ?? null,
        config.belts.map(belt => new Set(belt.lanes.map(lane => lane.stack_size)).size),
        config.inserters.map(inserter => inserter.sink.type === 'belt' ? [inserter.id ?? null, inserter.position ?? null, inserter.direction ?? null, inserter.sink] : null),
    ]);
}

/** One lane as the engine reads it, for the form */
export interface FormLaneFact {
    /** Its role; null where no inserter takes or drops its item; undefined while the engine cannot tell */
    role: LaneRole | null | undefined;
    /** The end the engine reads: the stated one, else the one its role (or the config's switch) gives; undefined while the engine cannot tell */
    end: LaneEnd['kind'] | undefined;
    /** Items a second the lane carries: the supply rate of a lane that states none */
    capacity: number;
    /** Whether the copies share it: the stated value, else the engine's default; undefined when cleared to no calculated value before the next read */
    sharing: LaneSharing | undefined;
    /** Its item is a by-product, so a rate it states has no effect; absent where it is none and while the engine cannot tell */
    by_product?: true;
    /** The drop spacing of the copies reads the sharing of both lanes of its belt, an empty one too; absent while the engine cannot tell */
    drop_spacing?: true;
}

/** The lanes of a config as the engine reads them, by belt id and lane number */
export interface FormLaneFacts {
    of(belt_id: number, lane: 1 | 2): FormLaneFact | undefined;
    /** Every lane the belts state, belt by belt and lane 1 first */
    readonly lanes: readonly (FormLaneFact & { belt_id: number; lane: 1 | 2 })[];
}

const decimal = (ratio: { numerator: number; denominator: number }) => ratio.numerator / ratio.denominator;

/**
 * The facts of the lanes of `config` from the light entry (`beltLaneFactsOf`), with the roles the engine gave (the
 * worker's 'lane-roles'). Without roles, the capacity and the sharing only: the role and the end are left unknown, never
 * guessed. Null where the light entry cannot read the belts.
 */
export function formLaneFactsOf(config: Pick<Config, 'belts' | 'overrides'>, roles: readonly LaneRoleOfLane[] | null): FormLaneFacts | null {
    const by_lane = new Map((roles ?? []).map(lane => [`${lane.belt_id}.${lane.lane}`, lane]));
    let read: ReturnType<typeof beltLaneFactsOf>;
    try {
        read = beltLaneFactsOf(config, { of: (belt_id, lane) => by_lane.get(`${belt_id}.${lane}`)?.role ?? null });
    } catch {
        return null;
    }
    const lanes = read.map(lane => ({
        belt_id: lane.belt_id,
        lane: lane.lane,
        role: roles === null ? undefined : lane.role,
        end: roles === null ? undefined : lane.lane_end.kind,
        capacity: decimal(lane.capacity),
        sharing: lane.sharing,
        ...(by_lane.get(`${lane.belt_id}.${lane.lane}`)?.by_product && { by_product: true as const }),
        ...(by_lane.get(`${lane.belt_id}.${lane.lane}`)?.drop_spacing && { drop_spacing: true as const }),
    }));
    const of = new Map(lanes.map(lane => [`${lane.belt_id}.${lane.lane}`, lane]));
    return { of: (belt_id, lane) => of.get(`${belt_id}.${lane}`), lanes };
}

/**
 * The facts of a belt being edited apart from the build (the diagram's dialog): the roles the engine gave the belt as the
 * build has it, while the draft's lanes carry the same items, since the roles come from the items; else none, so that
 * only what the draft states is shown
 */
export function draftLaneFactsOf(draft: { id: number; type: Config['belts'][number]['type']; flow_direction?: Config['belts'][number]['flow_direction'];
    lanes: readonly { ingredient: ItemRef | null }[] }, saved: readonly { id: number; lanes: readonly { ingredient: ItemRef | null }[] }[],
    roles: readonly LaneRoleOfLane[] | null, overrides: Config['overrides']): FormLaneFacts | null {
    const before = saved.find(belt => belt.id === draft.id);
    const same_items = before !== undefined && JSON.stringify(before.lanes.map(lane => lane.ingredient)) === JSON.stringify(draft.lanes.map(lane => lane.ingredient));
    const belt = { id: draft.id, type: draft.type, ...(draft.flow_direction !== undefined && { flow_direction: draft.flow_direction }), lanes: draft.lanes };
    return formLaneFactsOf({ belts: [belt] as unknown as Config['belts'], overrides },
        roles !== null && same_items ? roles.filter(lane => lane.belt_id === draft.id) : null);
}

/** Whether an inserter takes from the lane: an input or a buffer lane */
export const isTakenLane = (fact: Pick<FormLaneFact, 'role'> | undefined) => fact?.role === 'input' || fact?.role === 'buffer';

/** Whether the sharing of a lane matters to the build, or is stated all the same */
export function isSharingShown(lane: { ingredient: ItemRef | null; sharing?: LaneSharing }, fact: Pick<FormLaneFact, 'role' | 'drop_spacing'> | undefined, copies: number): boolean {
    if (lane.sharing !== undefined) return true;
    // where the engine cannot give the lane's facts there is no default to show
    if (copies <= 1 || fact?.role === undefined) return false;
    // an empty lane is nobody's, except where the build drops onto its belt or the drop spacing reads the sharing of both lanes
    return lane.ingredient !== null || fact.role === 'output' || fact.role === 'buffer' || fact.drop_spacing === true;
}

/** The input and buffer lanes of a build by the end the engine reads; null while the engine cannot tell */
export function inputLaneEnds(facts: FormLaneFacts | null): { dead_end: number; infinite: number; unknown: number } | null {
    if (facts === null || facts.lanes.some(lane => lane.role === undefined)) return null;
    const taken = facts.lanes.filter(isTakenLane);
    const count = (kind: LaneEnd['kind']) => taken.filter(lane => lane.end === kind).length;
    return { dead_end: count('dead_end'), infinite: count('infinite'), unknown: count('unknown') };
}

/** The words of the lane facts, in one place for the glossary */
export const LANE_FACT_COPY = {
    laneEnd: 'Lane end',
    supplyRate: 'Supply rate /s',
    sharing: 'Sharing',
    flowDirection: 'Flow direction (the way items pass the copies)',
    ends: { dead_end: 'Dead end', infinite: 'Infinite', unknown: 'Unknown' } satisfies Record<LaneEnd['kind'], string>,
    sharings: { shared: 'Shared', per_copy: 'Per copy' } satisfies Record<LaneSharing, string>,
    /** What a control shows for a fact the lane does not state (a placeholder until the words are settled) */
    notStated: 'Not set',
    unknownChoice: 'Unknown: set the end',
    unknownNote: 'The blueprint did not tell this lane\'s end.',
    byProductRate: (item: string) => `Consumed /s has no effect here: ${item} is a by-product.`,
    countLabel: 'Input lanes',
    outputBeltLabel: 'Output belt:',
    outputBeltStated: 'set in the file.',
    outputBeltKept: 'The page keeps it as it is set. Change it in the build file.',
} as const;

/** The way the items on a belt move, as the config states it: 0 north, 4 east, 8 south, 12 west */
export type FlowDirectionValue = NonNullable<Config['belts'][number]['flow_direction']>;
export const FLOW_DIRECTIONS: readonly { value: FlowDirectionValue; label: string }[] = [
    { value: 0, label: 'North' },
    { value: 4, label: 'East' },
    { value: 8, label: 'South' },
    { value: 12, label: 'West' },
];

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "Input lanes: 2 dead ends · 0 infinite", with "· 1 unknown" where a lane carries an unknown end */
export function inputLanesText(ends: { dead_end: number; infinite: number; unknown: number }): string {
    return [plural(ends.dead_end, 'dead end', 'dead ends'), `${ends.infinite} infinite`, ...(ends.unknown > 0 ? [`${ends.unknown} unknown`] : [])].join(' · ');
}

/** What a stated output belt holds: "5 stretches, 1 splitter, 1 infinite end." */
export function outputBeltSummary(output_belt: NonNullable<Config['output_belt']>): string {
    const ends = output_belt.stretches.flatMap(stretch => stretch.points).filter(point => point.lane_end !== undefined).length;
    const parts = [plural(output_belt.stretches.length, 'stretch', 'stretches'),
        ...(output_belt.splitter !== undefined ? ['1 splitter'] : []),
        ...(ends > 0 ? [plural(ends, 'infinite end', 'infinite ends')] : [])];
    return `${parts.join(', ')}.`;
}

/**
 * What the build does with a belt, under its name: "input belt · the 9 copies share it", "input belt · each copy has its
 * own", "input belt · the 9 copies share lane 1, each copy has its own lane 2", "input belt" for one copy, "output belt · the output inserters drop on it", "buffer belt · inserters drop on it and
 * take from it", "lane 1 input, lane 2 output" where its lanes differ; null where no lane has a role or the engine cannot
 * tell. Interim words.
 */
export function beltRoleLine(lanes: readonly (Pick<FormLaneFact, 'role' | 'sharing'> | undefined)[], copies: number): string | null {
    if (lanes.length === 0 || lanes.some(lane => lane === undefined || lane.role === undefined)) return null;
    const known = lanes.map((lane, index) => ({ lane: index + 1, role: lane!.role, sharing: lane!.sharing })).filter(lane => lane.role !== null);
    const roles = new Set(known.map(lane => lane.role));
    if (roles.size === 0) return null;
    if (roles.size > 1) return known.map(lane => `lane ${lane.lane} ${lane.role}`).join(', ');
    const role = known[0].role;
    if (role === 'output') return 'output belt · the output inserters drop on it';
    if (role === 'buffer') return 'buffer belt · inserters drop on it and take from it';
    if (copies <= 1) return 'input belt';
    const own = known.filter(lane => lane.sharing === 'per_copy'), shared = known.filter(lane => lane.sharing !== 'per_copy');
    if (shared.length === 0) return 'input belt · each copy has its own';
    if (own.length === 0) return `input belt · the ${copiesText(copies)} share it`;
    return `input belt · the ${copiesText(copies)} share lane ${shared[0].lane}, each copy has its own lane ${own[0].lane}`;
}
