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
import { shownDrillOf } from '../model/entityShown';
import { calculatedValueOf } from '../model/resolved';
import { EndOf, EntityTile, Facts, ItemWith, Quiet } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';
import { OverrideValue } from './OverrideValue';
import { useReadBuild } from './useReadBuild';
import { useRuleFacts } from './useRuleFacts';
import { useSelectInserter } from './useSelectInserter';
import { percentText, textOr } from './values';

type Drill = EntityOf<'drill'>;
const bonusText = (speed_bonus: number) => percentText(speedBonusPercent(speed_bonus));

const summaryOf = (transfers: ReturnType<typeof useConfigurationState>['output_transfers'], id: number) =>
    transfers?.find(({ source }) => source.type === 'drill' && source.id === id) ?? null;

function DrillDetails({ entity }: { entity: Drill }) {
    const { facts } = useBuildEditor();
    const build = useReadBuild();
    const ruleFacts = useRuleFacts('drill');
    const selectInserter = useSelectInserter();
    const { output_transfers, output_transfers_loading } = useConfigurationState();
    const shown = shownDrillOf(entity, facts);
    if (shown.clocked_row === null) {
        return <Box sx={{ display: 'grid', gap: 1 }}>
            <Typography variant="body2">The clock leaves this drill out.</Typography>
            <Facts facts={[
                shown.ore !== null && ['Mined resource', <><GameName key="ore" id={shown.ore} /> {!shown.ore_field.is_stated && <Quiet>automatic</Quiet>}</>],
                shown.enable_field.is_stated && shown.enabled_text !== null && ['Enabled', `${shown.enabled_text}, set`],
            ]} />
        </Box>;
    }
    const clocked = shown.clocked_row;
    return <Box sx={{ display: 'grid', gap: 2 }}>
        <Facts facts={[
            ...(shown.ore !== null ? [['Mined resource', <><GameName key="ore" id={shown.ore} /> {!shown.ore_field.is_stated && <Quiet>automatic</Quiet>}</>] as const] : []),
            ...ruleFacts(clocked.id, shown.enable_control),
        ]} />
        <Box><OutputTransferPanel summary={summaryOf(output_transfers, clocked.id)} chests={build.chests} inserters={build.inserters} belts={build.belts}
            fallback_items={shown.ore ? [shown.ore] : []} loading={output_transfers_loading} onEditInserter={selectInserter} /></Box>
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
    const shown_map = useMemo(
        () => new Map(drills.map(drill => [drill.entity_number, shownDrillOf(drill, facts)])),
        [drills, facts],
    );
    const columns = useMemo((): EntityColumn<Drill>[] => [
        { key: 'mines', header: 'Mines', cell: drill => {
            const shown = shown_map.get(drill.entity_number)!;
            return shown.ore ? <ItemWith item={shown.ore}><span aria-hidden><GameName id={shown.ore} with_quality_pip /></span></ItemWith> : 'Not selected';
        } },
        { key: 'into', header: 'Drops into', cell: drill => {
            const shown = shown_map.get(drill.entity_number)!;
            return shown.clocked_id === null || shown.target === null ? '—' : <><EndOf end={shown.target} /><DrillRouteNote id={shown.clocked_id} /></>;
        } },
        { key: 'speed', header: 'Speed bonus', align: 'right', cell: drill => {
            const shown = shown_map.get(drill.entity_number)!;
            if (shown.speed_bonus === null) return '—';
            return <OverrideValue entity={drill} name="speed_bonus" label="Speed bonus" value={bonusText(Math.max(MIN_DRILL_SPEED_BONUS, shown.speed_bonus))} calculated={textOr(calculatedValueOf(shown.speed_field) ?? undefined, bonusText)} />;
        } },
        { key: 'productivity', header: 'Productivity', align: 'right', cell: drill => {
            const shown = shown_map.get(drill.entity_number)!;
            if (shown.productivity === null) return '—';
            return <OverrideValue entity={drill} name="productivity" label="Productivity" value={percentText(shown.productivity)} calculated={textOr(calculatedValueOf(shown.productivity_field) ?? undefined, percentText)} />;
        } },
        { key: 'enabled', header: 'Enabled', cell: drill => {
            const shown = shown_map.get(drill.entity_number)!;
            if (shown.enabled_text === null) return '—';
            return <OverrideValue entity={drill} name="enable_control" label="Enabled" value={shown.enabled_text} calculated={shown.calculated_enabled_text} />;
        } },
    ], [shown_map]);
    return <EntityTable label="Drills" entities={drills} lead={lead} columns={columns} details={DrillDetails} min_width={620} />;
}
