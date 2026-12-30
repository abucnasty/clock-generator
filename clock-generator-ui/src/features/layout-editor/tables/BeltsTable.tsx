import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { BeltLanePreview } from '@/components/BeltLanePreview';
import { GameName } from '@/controls/GameName';
import { useConfigurationState } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import { BELT_STRATEGIES } from '@/utils/configForm/formData';
import { FLOW_DIRECTIONS, LANE_FACT_COPY, beltRoleLine, inputLanesText, isTakenLane, outputBeltSummary } from '@/utils/laneFacts';
import { formatNumberText } from '@/utils/numberText';
import { EntityIcon } from '../EntityIcon';
import { useBuildEditor } from '../editorPart';
import { inserterCountsOf, listedOf, type EntityOf } from '../model/entities';
import { Facts, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';

type Belt = EntityOf<'belt'>;
type Lane = NonNullable<Belt['row']>['lanes'][number];

const perSecond = (rate: number) => `${formatNumberText(rate)}/s`;
/** A value that the lane states, or the one that the engine takes for it */
const orEngine = (stated: string | undefined, engine: string | undefined) => stated ?? (engine === undefined ? LANE_FACT_COPY.notStated : <>{engine} <Quiet>by default</Quiet></>);

function LaneCell({ lane }: { lane: Lane | undefined }) {
    if (!lane?.ingredient) return <Quiet>empty</Quiet>;
    return <ItemWith item={lane.ingredient}><span aria-hidden><GameName id={lane.ingredient} with_quality_pip /></span><Quiet>{`×${lane.stack_size}`}</Quiet></ItemWith>;
}

/** What each lane does at its end, brings and is shared with */
function BeltDetails({ entity: { row } }: { entity: Belt }) {
    const { itemLabel } = useGameNames();
    const { lane_facts, config: { setpoint: { copies } } } = useConfigurationState();
    if (row === null) return <Typography variant="body2">No inserter reaches this belt.</Typography>;
    const strategy = BELT_STRATEGIES.find(({ value }) => value === (row.strategy ?? 'normal'))!;
    return <Box sx={{ display: 'grid', gap: 2 }}>
        <Facts facts={[['Strategy', <span key="strategy" title={strategy.description}>{strategy.label}</span>], ['Flow direction', FLOW_DIRECTIONS.find(({ value }) => value === row.flow_direction)?.label ?? LANE_FACT_COPY.notStated]]} />
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))' }}>
            {row.lanes.map((lane, at) => {
                const fact = lane_facts?.of(row.id, at + 1 as 1 | 2);
                const known = fact?.role !== undefined ? fact : undefined;
                const exports = row.strategy === 'export';
                return <Box key={at} component="section" aria-label={`Lane ${at + 1}`}>
                    <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Lane {at + 1}</Typography>
                    <Facts facts={[
                        ['Item', lane.ingredient ? <GameName key="item" id={lane.ingredient} /> : 'empty'],
                        ['Stack size', lane.stack_size],
                        lane.consumption_per_second === undefined && (isTakenLane(fact) || lane.lane_end !== undefined) && [LANE_FACT_COPY.laneEnd, orEngine(lane.lane_end && LANE_FACT_COPY.ends[lane.lane_end.kind], known?.end && LANE_FACT_COPY.ends[known.end])],
                        (isTakenLane(fact) || lane.supply_rate !== undefined) && ['Supply rate', orEngine(lane.supply_rate === undefined ? undefined : perSecond(lane.supply_rate), known && perSecond(known.capacity))],
                        ((copies > 1 && lane.ingredient !== null) || lane.sharing !== undefined) && [LANE_FACT_COPY.sharing, orEngine(lane.sharing && LANE_FACT_COPY.sharings[lane.sharing], known && LANE_FACT_COPY.sharings[known.sharing])],
                        exports && ['Consumed', lane.consumption_per_second === undefined ? 'Automatic' : perSecond(lane.consumption_per_second)],
                        exports && fact?.by_product === true && lane.ingredient !== null && ['By-product', LANE_FACT_COPY.byProductRate(itemLabel(lane.ingredient))],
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
        {belt.row ? <BeltLanePreview belt={belt.row} /> : <EntityIcon entity={belt} size={30} itself />}<span>{iconLabel(belt.row?.type ?? belt.entity.name)}</span>
    </>;
}

const lead = { header: 'Belt', cell: (belt: Belt) => <BeltLead belt={belt} /> };

export function BeltsTable() {
    const { entities } = useBuildEditor();
    const { input_ends, config: { output_belt } } = useConfigurationState();
    const belts = useMemo(() => listedOf(entities, ['belt']) as Belt[], [entities]);
    const countOf = useMemo(() => inserterCountsOf(entities), [entities]);
    const columns = useMemo((): EntityColumn<Belt>[] => [
        { key: 'lane-1', header: 'Lane 1', cell: ({ row }) => row === null ? '—' : <LaneCell lane={row.lanes[0]} /> },
        { key: 'lane-2', header: 'Lane 2', cell: ({ row }) => row === null ? '—' : <LaneCell lane={row.lanes[1]} /> },
        { key: 'role', header: 'Used as', cell: belt => <BeltRole belt={belt} /> },
        { key: 'inserters', header: 'Inserters', title: 'How many take from it or drop on it', align: 'right', cell: belt => countOf(belt) },
    ], [countOf]);
    return <>
        {input_ends !== null && input_ends.dead_end + input_ends.infinite + input_ends.unknown > 0 && <Typography variant="body2" data-input-lanes="" sx={{ px: 1.5, py: 0.75 }}>
            <Quiet>{LANE_FACT_COPY.countLabel}</Quiet> {inputLanesText(input_ends)}
        </Typography>}
        <EntityTable label="Belts" entities={belts} lead={lead} columns={columns} details={BeltDetails} min_width={620} />
        {output_belt !== undefined && <Typography variant="body2" sx={{ px: 1.5, py: 1 }}><strong>{LANE_FACT_COPY.outputBeltLabel}</strong> {outputBeltSummary(output_belt)}</Typography>}
    </>;
}
