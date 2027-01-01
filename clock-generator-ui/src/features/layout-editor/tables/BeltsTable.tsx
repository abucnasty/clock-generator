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
import { resolvedFieldOf } from '../model/resolved';
import { Facts, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';

type Belt = EntityOf<'belt'>;
type Lane = NonNullable<Belt['row']>['lanes'][number];

const perSecond = (rate: number) => `${formatNumberText(rate)}/s`;
/** A value that the user stated, or the one that the engine worked out automatically */
const byOrigin = (is_stated: boolean, value: string | undefined) => {
    if (value === undefined) return LANE_FACT_COPY.notStated;
    return is_stated ? value : <>{value} <Quiet>automatic</Quiet></>;
};

function LaneCell({ lane }: { lane: Lane | undefined }) {
    if (!lane?.ingredient) return <Quiet>empty</Quiet>;
    return <ItemWith item={lane.ingredient}><span aria-hidden><GameName id={lane.ingredient} with_quality_pip /></span><Quiet>{`×${lane.stack_size}`}</Quiet></ItemWith>;
}

/** What each lane does at its end, brings and is shared with */
function BeltDetails({ entity }: { entity: Belt }) {
    const { row } = entity;
    const { facts } = useBuildEditor();
    const { itemLabel } = useGameNames();
    const { lane_facts, config: { setpoint: { copies } } } = useConfigurationState();
    if (row === null) return <Typography variant="body2">No inserter reaches this belt.</Typography>;
    const strategy = BELT_STRATEGIES.find(({ value }) => value === (row.strategy ?? 'normal'))!;
    const flow = resolvedFieldOf(entity, facts, 'flow_direction');
    const flow_label = FLOW_DIRECTIONS.find(({ value }) => value === (flow.value ?? row.flow_direction))?.label;
    const stated_belt = facts.beltOf(entity);
    return <Box sx={{ display: 'grid', gap: 2 }}>
        <Facts facts={[
            ['Strategy', <span key="strategy" title={strategy.description}>{strategy.label}</span>],
            ['Flow direction', byOrigin(flow.is_stated, flow_label)],
        ]} />
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))' }}>
            {row.lanes.map((lane, at) => {
                const fact = lane_facts?.of(row.id, at + 1 as 1 | 2);
                const known = fact?.role !== undefined ? fact : undefined;
                const exports = row.strategy === 'export';
                const lane_num = (stated_belt?.lanes.find(entry => entry.at === at)?.lane ?? (at + 1)) as 1 | 2;
                const item_res = resolvedFieldOf(entity, facts, 'item', lane_num);
                const stack_res = resolvedFieldOf(entity, facts, 'stack_size', lane_num);
                const end_res = resolvedFieldOf(entity, facts, 'lane_end', lane_num);
                const supply_res = resolvedFieldOf(entity, facts, 'supply_rate', lane_num);
                const sharing_res = resolvedFieldOf(entity, facts, 'sharing', lane_num);
                const secondary_res = resolvedFieldOf(entity, facts, 'secondary_setpoint', lane_num);
                const end_kind = end_res.value ?? lane.lane_end?.kind ?? known?.end;
                const supply_val = supply_res.value ?? lane.supply_rate ?? known?.capacity;
                const sharing_val = sharing_res.value ?? lane.sharing ?? known?.sharing;
                const secondary_val = secondary_res.value ?? lane.consumption_per_second;
                return <Box key={at} component="section" aria-label={`Lane ${at + 1}`}>
                    <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Lane {at + 1}</Typography>
                    <Facts facts={[
                        ['Item', lane.ingredient
                            ? <><GameName key="item" id={lane.ingredient} /> {!item_res.is_stated && <Quiet>automatic</Quiet>}</>
                            : item_res.is_stated ? <>empty <Quiet>set</Quiet></> : 'empty'],
                        ['Stack size', <>{lane.stack_size} <Quiet>{stack_res.is_stated ? 'override' : 'automatic'}</Quiet></>],
                        secondary_val === undefined && (isTakenLane(fact) || end_res.is_stated || lane.lane_end !== undefined) && [LANE_FACT_COPY.laneEnd, byOrigin(end_res.is_stated, end_kind && LANE_FACT_COPY.ends[end_kind])],
                        (isTakenLane(fact) || supply_res.is_stated || lane.supply_rate !== undefined) && ['Supply rate', byOrigin(supply_res.is_stated, supply_val === undefined ? undefined : perSecond(supply_val))],
                        isSharingShown(lane, fact, copies) && [LANE_FACT_COPY.sharing, byOrigin(sharing_res.is_stated, sharing_val && LANE_FACT_COPY.sharings[sharing_val])],
                        exports && ['Consumed', secondary_val === undefined ? 'Automatic' : byOrigin(secondary_res.is_stated, perSecond(secondary_val))],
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
        {belt.row ? <BeltLanePreview belt={belt.row} /> : <EntityIcon entity={belt} size={30} itself />}<span>{iconLabel(belt.row?.type ?? belt.prototype)}</span>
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
