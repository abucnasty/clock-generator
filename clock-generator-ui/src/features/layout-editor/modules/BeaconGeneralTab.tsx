import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { beaconQualityInfo, isItemQuality } from 'clock-generator/light';
import { EntityTypeField } from '@/components/fields/EntityFields';
import { QualityField } from '@/controls/QualityBadge';
import { useGameNames } from '@/hooks/useGameNames';
import { formatNumberText } from '@/utils/numberText';
import { useBuildEditor } from '../editorPart';
import { EntityIcon } from '../EntityIcon';
import { MachineEntityLink } from '../machines/MachineEntityLink';
import { rawRecordDisplayOf } from '../model/chestFilters';
import type { EditorEntity, EntityOf } from '../model/entities';
import { beaconPrototypesOf, isBeaconReceiver } from '../model/modules';
import { stateEdit } from '../model/statements';
import { ModuleSlotsEditor } from './ModuleSlotsEditor';

const CARD_SX = { p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1, bgcolor: 'var(--studio-inset)' } as const;

/** General settings tab for a beacon: type, quality, engine stats, module slots, and entities in range. */
export function BeaconGeneralTab({ entity }: { entity: EditorEntity }) {
    return entity.kind === 'beacon' ? <BeaconGeneralBody entity={entity} /> : null;
}

function BeaconGeneralBody({ entity }: { entity: EntityOf<'beacon'> }) {
    const { build, edit, edit_data, facts, entityOf } = useBuildEditor();
    const { iconLabel } = useGameNames();
    const raw_display = useMemo(() => rawRecordDisplayOf(build, entity.entity_number), [build, entity.entity_number]);
    const beacon_types = useMemo(() => beaconPrototypesOf(edit_data), [edit_data]);
    const options = useMemo(
        () => beacon_types.map(value => ({ value, label: iconLabel(value) })),
        [beacon_types, iconLabel],
    );
    const quality_info = useMemo(
        () => beaconQualityInfo(edit_data?.[entity.prototype], entity.quality),
        [edit_data, entity.prototype, entity.quality],
    );
    const reached_entities = useMemo(
        () => (facts.reaches.get(entity.entity_number) ?? [])
            .map(entityOf)
            .filter((found): found is EditorEntity => found !== null && isBeaconReceiver(edit_data, found)),
        [facts.reaches, entity.entity_number, entityOf, edit_data],
    );

    const quality = entity.quality !== undefined && isItemQuality(entity.quality)
        ? entity.quality
        : raw_display.unknown_quality !== null ? undefined : 'normal';
    const efficiency_percent = quality_info === null
        ? null
        : formatNumberText(quality_info.distribution_effectivity * 100, { max_decimals: 2 });

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}

        <Box sx={{ display: 'grid', gap: 0.5 }}>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.55fr) minmax(0, 1fr)', gap: 1.5, alignItems: 'start' }}>
                {options.length > 1 ? (
                    <EntityTypeField
                        label="Beacon type"
                        value={entity.prototype}
                        options={options}
                        nameOf={iconLabel}
                        input_aria_label="Beacon type"
                        onChange={next => edit(stateEdit([entity.entity_number], { prototype: next }))}
                    />
                ) : (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600, fontSize: 14, minHeight: 40 }}>
                        <EntityIcon entity={entity} size={28} itself />
                        <span>{iconLabel(entity.prototype)}</span>
                    </Box>
                )}
                <QualityField
                    label="Beacon quality"
                    value={quality}
                    placeholder={raw_display.unknown_quality ?? undefined}
                    input_aria_label="Beacon quality"
                    onChange={next => edit(stateEdit([entity.entity_number], { quality: next }))}
                />
            </Box>
            {raw_display.unknown_quality !== null && (
                <Typography data-unknown-beacon-quality="" variant="caption" sx={{ color: 'warning.main' }}>
                    Stored quality ({raw_display.unknown_quality}) is not recognized; calculated as normal.
                </Typography>
            )}
        </Box>

        {quality_info !== null && (
            <Box component="section" aria-label="Beacon stats" data-beacon-stats="" sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1 }}>
                <Box sx={CARD_SX}>
                    <Typography variant="caption" color="textSecondary" component="div">Efficiency</Typography>
                    <Typography variant="body1" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                        {efficiency_percent}%
                    </Typography>
                </Box>
                <Box sx={CARD_SX}>
                    <Typography variant="caption" color="textSecondary" component="div">Supply area</Typography>
                    <Typography variant="body1" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                        {quality_info.supply_area_distance} tiles
                    </Typography>
                </Box>
                <Box sx={CARD_SX}>
                    <Typography variant="caption" color="textSecondary" component="div">Slots</Typography>
                    <Typography variant="body1" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                        {quality_info.module_slots}
                    </Typography>
                </Box>
            </Box>
        )}

        <ModuleSlotsEditor entity={entity} />

        <Box component="section" aria-label="Machines in range" data-beacon-reaches="" sx={{ display: 'grid', gap: 0.75, pt: 1, borderTop: '1px solid var(--studio-frame)' }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>
                Machines in range ({reached_entities.length})
            </Typography>
            {reached_entities.length === 0 ? (
                <Typography variant="body2" color="textSecondary">No machines in range.</Typography>
            ) : (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                    {reached_entities.map(target => <MachineEntityLink key={target.key} entity={target} />)}
                </Box>
            )}
        </Box>
    </Box>;
}
