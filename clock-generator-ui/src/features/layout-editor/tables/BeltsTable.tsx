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
import { shownBeltOf, type ShownBelt, type ShownBeltLane } from '../model/entityShown';
import { Facts, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';

type Belt = EntityOf<'belt'>;

const perSecond = (rate: number) => `${formatNumberText(rate)}/s`;
/** A value that the user stated, or the one that the engine worked out automatically */
const byOrigin = (is_stated: boolean, value: string | undefined) => {
    if (value === undefined) return LANE_FACT_COPY.notStated;
    return is_stated ? value : <>{value} <Quiet>automatic</Quiet></>;
};

function LaneCell({ lane, has_row, stale_type }: { lane: ShownBeltLane; has_row: boolean; stale_type: boolean }) {
    if (stale_type) return <>—</>;
    if (lane.item !== null) {
        return <ItemWith item={lane.item}>
            <span aria-hidden><GameName id={lane.item} with_quality_pip /></span>
            {lane.stack_size !== null && <Quiet>{`×${lane.stack_size}`}</Quiet>}
        </ItemWith>;
    }
    if (has_row) return <Quiet>empty</Quiet>;
    if (lane.item_field.is_stated) return <Quiet>empty · set</Quiet>;
    if (lane.stack_field.is_stated && lane.stack_size !== null) return <Quiet>{`×${lane.stack_size}`}</Quiet>;
    return <>—</>;
}

/** What each lane does at its end, brings and is shared with */
function BeltDetails({ entity }: { entity: Belt }) {
    const { facts } = useBuildEditor();
    const { itemLabel } = useGameNames();
    const { lane_facts, config: { setpoint: { copies } } } = useConfigurationState();
    const shown = shownBeltOf(entity, facts);
    const flow_label = FLOW_DIRECTIONS.find(({ value }) => value === shown.flow_direction)?.label;

    if (shown.row === null) {
        const lane_blocks = shown.lanes.map(lane => {
            const entries = [
                lane.item_field.is_stated && ['Item', lane.item ? <GameName key="item" id={lane.item} /> : <>empty <Quiet>set</Quiet></>] as const,
                lane.stack_field.is_stated && lane.stack_size !== null && ['Stack size', <>{lane.stack_size} <Quiet>override</Quiet></>] as const,
                lane.end_field.is_stated && [LANE_FACT_COPY.laneEnd, byOrigin(true, lane.end_field.value ? LANE_FACT_COPY.ends[lane.end_field.value] : undefined)] as const,
                lane.supply_field.is_stated && ['Supply rate', byOrigin(true, lane.supply_field.value === null ? undefined : perSecond(lane.supply_field.value))] as const,
                lane.sharing_field.is_stated && [LANE_FACT_COPY.sharing, byOrigin(true, lane.sharing_field.value ? LANE_FACT_COPY.sharings[lane.sharing_field.value] : undefined)] as const,
                lane.secondary_field.is_stated && ['Consumed', byOrigin(true, lane.secondary_field.value === null ? undefined : perSecond(lane.secondary_field.value))] as const,
            ].filter((entry): entry is Exclude<typeof entry, false> => entry !== false);
            return entries.length === 0 ? null : <Box key={lane.lane_num} component="section" aria-label={`Lane ${lane.lane_num}`}>
                <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Lane {lane.lane_num}</Typography>
                <Facts facts={entries} />
            </Box>;
        }).filter(block => block !== null);
        return <Box sx={{ display: 'grid', gap: 1.5 }}>
            <Typography variant="body2">No inserter reaches this belt.</Typography>
            {shown.flow_field.is_stated && <Facts facts={[['Flow direction', byOrigin(true, flow_label)]]} />}
            {lane_blocks.length > 0 && <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))' }}>{lane_blocks}</Box>}
        </Box>;
    }
    const strategy = BELT_STRATEGIES.find(({ value }) => value === shown.strategy)!;
    const exports = shown.strategy === 'export';
    return <Box sx={{ display: 'grid', gap: 2 }}>
        {!shown.in_clock && <Typography variant="body2">Left out of the clock.</Typography>}
        <Facts facts={[
            ['Strategy', <span key="strategy" title={strategy.description}>{strategy.label}</span>],
            ['Flow direction', byOrigin(shown.flow_field.is_stated, flow_label)],
        ]} />
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))' }}>
            {shown.lanes.map(lane => {
                const fact = shown.clocked_id !== null ? lane_facts?.of(shown.clocked_id, (lane.at + 1) as 1 | 2) : undefined;
                const known = fact?.role !== undefined ? fact : undefined;
                const end_settled_cleared = lane.end_cleared && lane.end_field.calculated.kind === 'calculated';
                const sharing_settled_cleared = lane.sharing_cleared && lane.sharing_field.calculated.kind === 'calculated';
                const end_kind = lane.end_kind ?? (end_settled_cleared ? undefined : known?.end);
                const supply_val = lane.supply_rate ?? known?.capacity;
                const sharing_val = lane.sharing ?? (sharing_settled_cleared ? undefined : known?.sharing);
                const secondary_val = lane.consumption_per_second;
                return <Box key={lane.at} component="section" aria-label={`Lane ${lane.at + 1}`}>
                    <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>Lane {lane.at + 1}</Typography>
                    <Facts facts={[
                        ['Item', lane.item
                            ? <><GameName key="item" id={lane.item} /> {!lane.item_field.is_stated && <Quiet>automatic</Quiet>}</>
                            : lane.item_field.is_stated ? <>empty <Quiet>set</Quiet></> : 'empty'],
                        lane.stack_size !== null && ['Stack size', <>{lane.stack_size} <Quiet>{lane.stack_field.is_stated ? 'override' : 'automatic'}</Quiet></>],
                        secondary_val === undefined && (isTakenLane(fact) || lane.end_field.is_stated || (!end_settled_cleared && lane.has_row_end)) && [LANE_FACT_COPY.laneEnd, byOrigin(lane.end_field.is_stated, end_kind && LANE_FACT_COPY.ends[end_kind])],
                        (isTakenLane(fact) || lane.supply_field.is_stated || lane.has_row_supply) && ['Supply rate', byOrigin(lane.supply_field.is_stated, supply_val === undefined ? undefined : perSecond(supply_val))],
                        lane.row_lane !== null && isSharingShown(sharing_settled_cleared ? { ...lane.row_lane, sharing: lane.sharing } : lane.row_lane, fact, copies) && [LANE_FACT_COPY.sharing, byOrigin(lane.sharing_field.is_stated, sharing_val && LANE_FACT_COPY.sharings[sharing_val])],
                        exports && ['Consumed', secondary_val === undefined ? 'Automatic' : byOrigin(lane.secondary_field.is_stated, perSecond(secondary_val))],
                        exports && fact?.by_product === true && lane.item !== null && ['By-product', LANE_FACT_COPY.byProductRate(itemLabel(lane.item))],
                    ]} />
                </Box>;
            })}
        </Box>
    </Box>;
}

function BeltRole({ shown }: { shown: ShownBelt }) {
    const { lane_facts, config: { setpoint: { copies } } } = useConfigurationState();
    if (shown.clocked_id === null) return <>—</>;
    // an empty lane has the role of the other one, and is nobody's but where the drops of the copies read it
    const role = beltRoleLine(shown.lanes.flatMap(lane => {
        const fact = lane_facts?.of(shown.clocked_id!, (lane.at + 1) as 1 | 2);
        return lane.item === null && !fact?.drop_spacing ? [] : [fact];
    }), copies);
    return role === null ? <>—</> : <span data-belt-role="">{role}</span>;
}

function BeltLead({ belt, shown }: { belt: Belt; shown: ShownBelt }) {
    const { iconLabel } = useGameNames();
    const preview_belt = useMemo(() => shown.row === null ? null : {
        type: shown.prototype,
        lanes: shown.lanes.map(lane => ({ ingredient: lane.item, stack_size: lane.stack_size ?? 1 })),
    }, [shown]);
    return <>
        <Box component="span" sx={{ minWidth: 22, textAlign: 'right', fontWeight: 700 }}>{belt.id}</Box>
        {preview_belt ? <BeltLanePreview belt={preview_belt} /> : <EntityIcon entity={belt} size={30} itself />}<span>{iconLabel(shown.prototype)}</span>
    </>;
}

export function BeltsTable() {
    const { entities, facts } = useBuildEditor();
    const { input_ends, config: { output_belt } } = useConfigurationState();
    const belts = useMemo(() => listedOf(entities, ['belt']) as Belt[], [entities]);
    const countOf = useMemo(() => inserterCountsOf(entities), [entities]);
    const shown_map = useMemo(
        () => new Map(belts.map(belt => [belt.entity_number, shownBeltOf(belt, facts)])),
        [belts, facts],
    );
    const lead = useMemo(() => ({
        header: 'Belt',
        cell: (belt: Belt) => <BeltLead belt={belt} shown={shown_map.get(belt.entity_number)!} />,
    }), [shown_map]);
    const columns = useMemo((): EntityColumn<Belt>[] => [
        { key: 'lane-1', header: 'Lane 1', cell: belt => { const s = shown_map.get(belt.entity_number)!; return <LaneCell lane={s.lanes[0]} has_row={s.row !== null} stale_type={s.stale_type} />; } },
        { key: 'lane-2', header: 'Lane 2', cell: belt => { const s = shown_map.get(belt.entity_number)!; return <LaneCell lane={s.lanes[1]} has_row={s.row !== null} stale_type={s.stale_type} />; } },
        { key: 'role', header: 'Role', cell: belt => <BeltRole shown={shown_map.get(belt.entity_number)!} /> },
        { key: 'inserters', header: 'Inserters', title: 'How many take from it or drop on it', align: 'right', cell: belt => countOf(belt) },
    ], [countOf, shown_map]);
    return <>
        {input_ends !== null && input_ends.dead_end + input_ends.infinite + input_ends.unknown > 0 && <Typography variant="body2" data-input-lanes="" sx={{ px: 1.5, py: 0.75 }}>
            <Quiet>{LANE_FACT_COPY.countLabel}</Quiet> {inputLanesText(input_ends)}
        </Typography>}
        <EntityTable label="Belts" entities={belts} lead={lead} columns={columns} details={BeltDetails} min_width={620} />
        {output_belt !== undefined && <Typography variant="body2" sx={{ px: 1.5, py: 1 }}><strong>{LANE_FACT_COPY.outputBeltLabel}</strong> {outputBeltSummary(output_belt)}</Typography>}
    </>;
}
