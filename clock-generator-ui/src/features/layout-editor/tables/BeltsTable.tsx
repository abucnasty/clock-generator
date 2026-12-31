import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { BeltLanePreview } from '@/components/BeltLanePreview';
import { GameName } from '@/controls/GameName';
import { useConfigurationState } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import { BELT_STRATEGIES } from '@/utils/configForm/formData';
import { FLOW_DIRECTIONS, LANE_FACT_COPY, beltRoleLine, inputLanesText, isSharingShown, isTakenLane, outputBeltSummary } from '@/utils/laneFacts';
import { formatNumberText } from '@/utils/numberText';
import { EntityIcon } from '../EntityIcon';
import { useBuildEditor } from '../editorPart';
import { inserterCountsOf, listedOf, type EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import { resolvedFieldOf } from '../model/resolved';
import { Facts, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';

type Belt = EntityOf<'belt'>;
type Lane = NonNullable<Belt['row']>['lanes'][number];

const perSecond = (rate: number) => `${formatNumberText(rate)}/s`;
/** A value that the lane states, or the one that the engine takes for it */
const orEngine = (stated: string | undefined, engine: string | undefined) => stated ?? (engine === undefined ? LANE_FACT_COPY.notStated : <>{engine} <Quiet>by default</Quiet></>);

function physicalLaneOf(belt: Belt, facts: BuildFacts, at: number): 1 | 2 {
    const stated = facts.beltOf(belt);
    if (stated !== null) {
        const found = stated.lanes.find(lane => lane.at === at);
        if (found !== undefined) return found.lane;
    }
    return (at + 1) as 1 | 2;
}

function LaneCell({ belt, facts, lane, at }: { belt: Belt; facts: BuildFacts; lane: Lane | undefined; at: number }) {
    const physical = physicalLaneOf(belt, facts, at);
    const resolved_item = resolvedFieldOf(belt, facts, 'item', physical);
    const item = resolved_item.is_stated ? resolved_item.value : (lane?.ingredient ?? resolved_item.value);
    if (!item) return <Quiet>empty</Quiet>;
    const stack = resolvedFieldOf(belt, facts, 'stack_size', physical).value ?? lane?.stack_size;
    return <ItemWith item={item}><span aria-hidden><GameName id={item} with_quality_pip /></span>{stack !== undefined && <Quiet>{`×${stack}`}</Quiet>}</ItemWith>;
}

/** What each lane does at its end, brings and is shared with */
function BeltDetails({ entity }: { entity: Belt }) {
    const { facts } = useBuildEditor();
    const { row } = entity;
    const { itemLabel } = useGameNames();
    const { lane_facts, config: { setpoint: { copies } } } = useConfigurationState();
    if (row === null) return <Typography variant="body2">No inserter reaches this belt.</Typography>;
    const strategy = BELT_STRATEGIES.find(({ value }) => value === (row.strategy ?? 'normal'))!;
    const flow_direction = resolvedFieldOf(entity, facts, 'flow_direction').value ?? row.flow_direction;
    return <Box sx={{ display: 'grid', gap: 2 }}>
        <Facts facts={[['Strategy', <span key="strategy" title={strategy.description}>{strategy.label}</span>], ['Flow direction', FLOW_DIRECTIONS.find(({ value }) => value === flow_direction)?.label ?? LANE_FACT_COPY.notStated]]} />
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))' }}>
            {row.lanes.map((lane, at) => {
                const physical = physicalLaneOf(entity, facts, at);
                const fact = lane_facts?.of(row.id, at + 1 as 1 | 2);
                const known = fact?.role !== undefined ? fact : undefined;
                const exports = row.strategy === 'export';
                const resolved_item = resolvedFieldOf(entity, facts, 'item', physical);
                const shown_item = resolved_item.is_stated ? resolved_item.value : (lane.ingredient ?? resolved_item.value);
                const shown_stack = resolvedFieldOf(entity, facts, 'stack_size', physical).value ?? lane.stack_size;
                const resolved_end = resolvedFieldOf(entity, facts, 'lane_end', physical);
                const shown_end = resolved_end.is_stated ? (resolved_end.value ?? undefined) : (lane.lane_end?.kind ?? resolved_end.value ?? undefined);
                const resolved_supply = resolvedFieldOf(entity, facts, 'supply_rate', physical);
                const shown_supply = resolved_supply.is_stated ? (resolved_supply.value ?? undefined) : (lane.supply_rate ?? resolved_supply.value ?? undefined);
                const resolved_sharing = resolvedFieldOf(entity, facts, 'sharing', physical);
                const shown_sharing = resolved_sharing.is_stated ? (resolved_sharing.value ?? undefined) : (lane.sharing ?? resolved_sharing.value ?? undefined);
                const resolved_export = resolvedFieldOf(entity, facts, 'secondary_setpoint', physical);
                const shown_export = resolved_export.is_stated ? (resolved_export.value ?? undefined) : (lane.consumption_per_second ?? resolved_export.value ?? undefined);
                return <Box key={at} component="section" aria-label={`Lane ${at + 1}`}>
                    <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Lane {at + 1}</Typography>
                    <Facts facts={[
                        ['Item', shown_item ? <GameName key="item" id={shown_item} /> : 'empty'],
                        ['Stack size', shown_stack],
                        shown_export === undefined && (isTakenLane(fact) || shown_end !== undefined) && [LANE_FACT_COPY.laneEnd, orEngine(shown_end && LANE_FACT_COPY.ends[shown_end], known?.end && LANE_FACT_COPY.ends[known.end])],
                        (isTakenLane(fact) || shown_supply !== undefined) && ['Supply rate', orEngine(shown_supply === undefined ? undefined : perSecond(shown_supply), known && perSecond(known.capacity))],
                        isSharingShown(lane, fact, copies) && [LANE_FACT_COPY.sharing, orEngine(shown_sharing && LANE_FACT_COPY.sharings[shown_sharing], known && LANE_FACT_COPY.sharings[known.sharing])],
                        exports && ['Consumed', shown_export === undefined ? 'Automatic' : perSecond(shown_export)],
                        exports && fact?.by_product === true && shown_item !== null && ['By-product', LANE_FACT_COPY.byProductRate(itemLabel(shown_item))],
                    ]} />
                </Box>;
            })}
        </Box>
    </Box>;
}

function BeltRole({ belt }: { belt: Belt }) {
    const { lane_facts, config: { setpoint: { copies } } } = useConfigurationState();
    const { row } = belt;
    if (row === null) return <>—</>;
    // an empty lane has the role of the other one, and is nobody's but where the drops of the copies read it
    const role = beltRoleLine(row.lanes.flatMap((lane, at) => {
        const fact = lane_facts?.of(row.id, at + 1 as 1 | 2);
        return lane.ingredient === null && !fact?.drop_spacing ? [] : [fact];
    }), copies);
    return role === null ? <>—</> : <span data-belt-role="">{role}</span>;
}

function BeltLead({ belt }: { belt: Belt }) {
    const { iconLabel } = useGameNames();
    return <>
        <Box component="span" sx={{ minWidth: 22, textAlign: 'right', fontWeight: 700 }}>{belt.id}</Box>
        {belt.row ? <BeltLanePreview belt={belt.row} /> : <EntityIcon entity={belt} size={30} itself />}<span>{iconLabel(belt.row?.type ?? belt.prototype)}</span>
    </>;
}

const lead = { header: 'Belt', cell: (belt: Belt) => <BeltLead belt={belt} /> };

export function BeltsTable() {
    const { entities, facts } = useBuildEditor();
    const { input_ends, config: { output_belt } } = useConfigurationState();
    const belts = useMemo(() => listedOf(entities, ['belt']) as Belt[], [entities]);
    const countOf = useMemo(() => inserterCountsOf(entities), [entities]);
    const columns = useMemo((): EntityColumn<Belt>[] => [
        { key: 'lane-1', header: 'Lane 1', cell: belt => belt.row === null ? '—' : <LaneCell belt={belt} facts={facts} lane={belt.row.lanes[0]} at={0} /> },
        { key: 'lane-2', header: 'Lane 2', cell: belt => belt.row === null ? '—' : <LaneCell belt={belt} facts={facts} lane={belt.row.lanes[1]} at={1} /> },
        { key: 'role', header: 'Used as', cell: belt => <BeltRole belt={belt} /> },
        { key: 'inserters', header: 'Inserters', title: 'How many take from it or drop on it', align: 'right', cell: belt => countOf(belt) },
    ], [countOf, facts]);
    return <>
        {input_ends !== null && input_ends.dead_end + input_ends.infinite + input_ends.unknown > 0 && <Typography variant="body2" data-input-lanes="" sx={{ px: 1.5, py: 0.75 }}>
            <Quiet>{LANE_FACT_COPY.countLabel}</Quiet> {inputLanesText(input_ends)}
        </Typography>}
        <EntityTable label="Belts" entities={belts} lead={lead} columns={columns} details={BeltDetails} min_width={620} />
        {output_belt !== undefined && <Typography variant="body2" sx={{ px: 1.5, py: 1 }}><strong>{LANE_FACT_COPY.outputBeltLabel}</strong> {outputBeltSummary(output_belt)}</Typography>}
    </>;
}
