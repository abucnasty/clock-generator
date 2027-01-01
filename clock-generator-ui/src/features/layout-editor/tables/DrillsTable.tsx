import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { OutputTransferPanel } from '@/components/OutputTransferPanel';
import { GameName } from '@/controls/GameName';
import { useConfigurationState } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import { speedBonusPercent } from '@/utils/drillsSection';
import { MIN_DRILL_SPEED_BONUS } from '../drills/drillState';
import { useBuildEditor } from '../editorPart';
import { listedOf, type EntityOf } from '../model/entities';
import { calculatedValueOf, calculatedValueOr, hasStaleReadType, resolvedFieldOf } from '../model/resolved';
import { EndOf, EntityTile, Facts, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';
import { OverrideValue } from './OverrideValue';
import { useReadBuild } from './useReadBuild';
import { useRuleFacts } from './useRuleFacts';
import { useSelectInserter } from './useSelectInserter';
import { enabledText, percentText, textOr } from './values';

type Drill = EntityOf<'drill'>;
const bonusText = (speed_bonus: number) => percentText(speedBonusPercent(speed_bonus));

const summaryOf = (transfers: ReturnType<typeof useConfigurationState>['output_transfers'], id: number) =>
    transfers?.find(({ source }) => source.type === 'drill' && source.id === id) ?? null;

function DrillDetails({ entity }: { entity: Drill }) {
    const { row } = entity;
    const { facts } = useBuildEditor();
    const build = useReadBuild();
    const ruleFacts = useRuleFacts('drill');
    const selectInserter = useSelectInserter();
    const { output_transfers, output_transfers_loading } = useConfigurationState();
    const ore = resolvedFieldOf(entity, facts, 'ore');
    if (row === null) {
        return <Box sx={{ display: 'grid', gap: 1 }}>
            <Typography variant="body2">The clock leaves this drill out.</Typography>
            {ore.value !== null && <Facts facts={[['Mined resource', <><GameName key="ore" id={ore.value} /> {!ore.is_stated && <Quiet>automatic</Quiet>}</>]]} />}
        </Box>;
    }
    return <Box sx={{ display: 'grid', gap: 2 }}>
        <Facts facts={[
            ...(ore.value !== null ? [['Mined resource', <><GameName key="ore" id={ore.value} /> {!ore.is_stated && <Quiet>automatic</Quiet>}</>] as const] : []),
            ...ruleFacts(row),
        ]} />
        <Box><OutputTransferPanel summary={summaryOf(output_transfers, row.id)} chests={build.chests} inserters={build.inserters} belts={build.belts}
            fallback_items={row.mined_item_name ? [row.mined_item_name] : []} loading={output_transfers_loading} onEditInserter={selectInserter} /></Box>
    </Box>;
}

function DrillRouteNote({ id }: { id: number }) {
    const { output_transfers, output_transfers_loading } = useConfigurationState();
    const summary = summaryOf(output_transfers, id);
    if (output_transfers_loading) return null;
    if (summary?.results.some(({ coverage }) => coverage === 'missing')) return <Box component="span" sx={{ display: 'block', fontSize: 13, color: 'warning.main' }}>Output needs a route</Box>;
    return summary === null || summary.status === 'unavailable' ? <Box component="span" sx={{ display: 'block', fontSize: 13, color: 'text.secondary' }}>Output routes unavailable</Box> : null;
}

function DrillLead({ drill }: { drill: Drill }) {
    const { iconLabel } = useGameNames();
    return <><EntityTile entity={drill} /><span>{iconLabel(drill.prototype)}</span></>;
}

const lead = { header: 'Drill', cell: (drill: Drill) => <DrillLead drill={drill} /> };

export function DrillsTable() {
    const { entities, facts } = useBuildEditor();
    const drills = useMemo(() => listedOf(entities, ['drill']) as Drill[], [entities]);
    const columns = useMemo((): EntityColumn<Drill>[] => [
        { key: 'mines', header: 'Mines', cell: drill => {
            if (drill.row === null && hasStaleReadType(drill, facts)) return 'Not selected';
            const ore = resolvedFieldOf(drill, facts, 'ore');
            const item = drill.row?.mined_item_name ?? ore.value;
            return item ? <ItemWith item={item}><span aria-hidden><GameName id={item} with_quality_pip /></span></ItemWith> : 'Not selected';
        } },
        { key: 'into', header: 'Drops into', cell: ({ row }) => row === null ? '—' : <><EndOf end={row.target} /><DrillRouteNote id={row.id} /></> },
        { key: 'speed', header: 'Speed bonus', align: 'right', cell: drill => {
            if (drill.row === null && hasStaleReadType(drill, facts)) return '—';
            const resolved = resolvedFieldOf(drill, facts, 'speed_bonus');
            const val = drill.row?.speed_bonus ?? resolved.value;
            if (val === null) return '—';
            return <OverrideValue entity={drill} name="speed_bonus" label="Speed bonus" value={bonusText(Math.max(MIN_DRILL_SPEED_BONUS, val))} calculated={textOr(calculatedValueOf(resolved) ?? undefined, bonusText)} />;
        } },
        { key: 'productivity', header: 'Productivity', align: 'right', cell: drill => {
            if (drill.row === null && hasStaleReadType(drill, facts)) return '—';
            const resolved = resolvedFieldOf(drill, facts, 'productivity');
            const val = drill.row?.productivity ?? resolved.value;
            if (val === null) return '—';
            return <OverrideValue entity={drill} name="productivity" label="Productivity" value={percentText(val)} calculated={textOr(calculatedValueOf(resolved) ?? undefined, percentText)} />;
        } },
        { key: 'enabled', header: 'Enabled', cell: drill => {
            if (drill.row === null && hasStaleReadType(drill, facts)) return '—';
            const resolved_enable = resolvedFieldOf(drill, facts, 'enable_control');
            if (drill.row === null && !resolved_enable.is_stated) return '—';
            const calc_enable = resolved_enable.calculated.kind === 'calculated'
                ? enabledText({ overrides: calculatedValueOr(resolved_enable, undefined) ? { enable_control: calculatedValueOr(resolved_enable, undefined)! } : undefined })
                : null;
            const value = drill.row !== null
                ? enabledText(drill.row)
                : enabledText({ overrides: resolved_enable.value ? { enable_control: resolved_enable.value } : undefined });
            return <OverrideValue entity={drill} name="enable_control" label="Enabled" value={value} calculated={calc_enable} />;
        } },
    ], [facts]);
    return <EntityTable label="Drills" entities={drills} lead={lead} columns={columns} details={DrillDetails} min_width={620} />;
}
