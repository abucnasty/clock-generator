import { Alert, Typography } from '@mui/material';
import { entityLabel } from 'clock-generator/light';
import { useConfigurationState } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { productKindOf } from '@/utils/fluids';
import { formatNumberText, formatRateText } from '@/utils/numberText';
import { highestRoundedRate } from '@/utils/targetRateLimit';
import { countOf } from '@/utils/undoSnapshot';
import { useBuildEditor } from '../editorPart';
import type { EditorEntity, EntityOf } from '../model/entities';
import { useEntityWords } from '../useEntityWords';
import { highestSetpointText, whySlowerThanPeers } from './whySlower';

function beltListText(belt_ids: readonly number[]): string {
    const names = belt_ids.map(id => entityLabel('belt', id));
    if (names.length === 1) return names[0];
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Warning panel shown inside a machine's or drill's General settings when it limits the setpoint. */
export function SetpointLimitWarning({ entity }: { entity: EntityOf<'machine' | 'drill'> }) {
    const { entities, facts, setpoint_limits } = useBuildEditor();
    const { config, getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const { iconLabel, itemLabel } = useGameNames();
    const { titleOf } = useEntityWords();
    const limit = setpoint_limits.by_entity.get(entity.entity_number);
    if (limit === undefined) return null;

    const item_kind = productKindOf(limit.item);
    const cap_text = formatRateText(limit.capacity_per_second, { product_kind: item_kind });
    const recipe = entity.kind === 'machine' && entity.row?.recipe ? getRecipeInfo(entity.row.recipe) : undefined;
    const product_suffix = (recipe?.results.length ?? 0) > 1 ? ` ${itemLabel(limit.item)}` : '';
    const per_copy = (config.setpoint.copies ?? 1) > 1 ? ' per copy' : '';
    const is_fluid_setpoint = config.setpoint.item !== null && productKindOf(config.setpoint.item) === 'fluid';
    const verb = entity.kind === 'drill' ? 'Mines' : 'Makes';

    const marked = new Set(setpoint_limits.by_entity.keys());
    const comparison = whySlowerThanPeers(entity, entities, facts, { iconLabel }, {
        marked,
        pool_peers: setpoint_limits.pool_peers.get(entity.entity_number),
        crafting_machines,
    });

    const build_highest = setpoint_limits.highest_setpoint ?? limit.highest_setpoint;
    const own_rounded = highestRoundedRate(limit.highest_setpoint);
    const build_rounded = highestRoundedRate(build_highest);
    const stops_later = limit.highest_setpoint > build_highest * (1 + 1e-9) && own_rounded > build_rounded;
    const own_text = highestSetpointText(limit.highest_setpoint, is_fluid_setpoint);
    const build_text = highestSetpointText(build_highest, is_fluid_setpoint);
    const setter = setpoint_limits.lowest_setter === null
        ? null
        : entities.find(candidate => candidate.entity_number === setpoint_limits.lowest_setter) ?? null;
    const setter_suffix = stops_later && setter !== null && setter.entity_number !== entity.entity_number
        ? ` (set by ${titleOf(setter)})`
        : '';

    const belts = limit.assumed_internal_belts;
    const one_belt = belts.length === 1;

    return <Alert severity="warning" data-setpoint-limit-warning="" sx={{ py: 0.75, '& .MuiAlert-message': { display: 'grid', gap: 0.5 } }}>
        {limit.planned_per_second !== null && limit.planned_share !== null ? (
            <Typography variant="body2">
                Cannot meet its share of the setpoint. {verb} {cap_text}{product_suffix}{per_copy}; the setpoint asks for{' '}
                {formatRateText(limit.planned_per_second, { product_kind: item_kind })}{per_copy} ({formatNumberText(limit.planned_share * 100, { max_decimals: 1 })}%).
            </Typography>
        ) : (
            <Typography variant="body2">
                Limits the setpoint. {verb} at most {cap_text}{product_suffix}{per_copy}.
            </Typography>
        )}
        {comparison !== null && (
            <Typography variant="body2">
                Slower than {titleOf(comparison.peer)}: {comparison.reason}.
            </Typography>
        )}
        {stops_later && (
            <Typography variant="body2">
                This {entity.kind === 'drill' ? 'drill' : 'machine'} holds up to {own_text}.
            </Typography>
        )}
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
            Highest setpoint: {build_text}{setter_suffix}.
        </Typography>
        {belts.length > 0 && (
            <Typography variant="body2">
                Counts only what this build puts on {beltListText(belts)}. If {one_belt ? 'it also brings' : 'they also bring'} items from outside, set {one_belt ? 'its supply rate' : 'their supply rates'}.
            </Typography>
        )}
        {setpoint_limits.uneven_shares_can_hold ? (
            <Typography variant="caption" color="textSecondary">
                This is a warning and does not stop Generate: uneven shares can still hold the setpoint.
            </Typography>
        ) : (
            <Typography variant="caption" color="textSecondary">
                No clock can hold this setpoint.
            </Typography>
        )}
    </Alert>;
}

/** Single warning with the count when several machines or drills are selected together. */
export function MultiSetpointWarning({ entities }: { entities: readonly EditorEntity[] }) {
    const { setpoint_limits } = useBuildEditor();
    const { config } = useConfigurationState();
    const producers = entities.filter((entity): entity is EntityOf<'machine' | 'drill'> => entity.kind === 'machine' || entity.kind === 'drill');
    if (producers.length <= 1) return null;
    const limited = producers.flatMap(entity => {
        const limit = setpoint_limits.by_entity.get(entity.entity_number);
        return limit === undefined ? [] : [{ entity, limit }];
    });
    if (limited.length === 0) return null;

    const lowest = setpoint_limits.highest_setpoint ?? Math.min(...limited.map(({ limit }) => limit.highest_setpoint));
    const is_fluid_setpoint = config.setpoint.item !== null && productKindOf(config.setpoint.item) === 'fluid';
    const highest_text = highestSetpointText(lowest, is_fluid_setpoint);
    const all_machines = producers.every(entity => entity.kind === 'machine');
    const all_drills = producers.every(entity => entity.kind === 'drill');
    const singular = all_drills ? 'selected drill' : all_machines ? 'selected machine' : 'selected entity';
    const plural = all_drills ? 'selected drills' : all_machines ? 'selected machines' : 'selected entities';
    const subject = limited.length === producers.length
        ? countOf(limited.length, singular, plural)
        : `${limited.length} of ${producers.length} ${plural}`;
    const verb = limited.length === 1 ? 'limits' : 'limit';

    return <Alert severity="warning" data-multi-setpoint-limit-warning="" sx={{ py: 0.75, mt: 1 }}>
        <Typography variant="body2">
            {subject} {verb} the setpoint. Highest setpoint: {highest_text}.
            {!setpoint_limits.uneven_shares_can_hold && ' No clock can hold this setpoint.'}
        </Typography>
    </Alert>;
}

/** Notice shown above the register when several machines or drills are selected without multi-entity settings tabs. */
export function SelectedManySetpointWarning() {
    const { entities, selection, selected } = useBuildEditor();
    if (selected !== null || selection.size <= 1) return null;
    const chosen = entities.filter(entity => selection.has(entity.entity_number));
    return <MultiSetpointWarning entities={chosen} />;
}
