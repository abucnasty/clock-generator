import { Alert, Typography } from '@mui/material';
import { useConfigurationState } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import { productKindOf } from '@/utils/fluids';
import { formatNumberText, formatRateText } from '@/utils/numberText';
import { countOf } from '@/utils/undoSnapshot';
import { useBuildEditor } from '../editorPart';
import type { EditorEntity, EntityOf } from '../model/entities';
import { highestSetpointText, whySlowerThanPeers } from './whySlower';

/** Warning panel shown inside a machine's or drill's General settings when it limits the setpoint. */
export function SetpointLimitWarning({ entity }: { entity: EntityOf<'machine' | 'drill'> }) {
    const { entities, facts, setpoint_limits } = useBuildEditor();
    const { config, getRecipeInfo } = useConfigurationState();
    const { iconLabel, itemLabel, recipeLabel } = useGameNames();
    const limit = setpoint_limits.get(entity.entity_number);
    if (limit === undefined) return null;

    const item_kind = productKindOf(limit.item);
    const cap_text = formatRateText(limit.capacity_per_second, { product_kind: item_kind });
    const recipe = entity.kind === 'machine' && entity.row?.recipe ? getRecipeInfo(entity.row.recipe) : undefined;
    const product_suffix = (recipe?.results.length ?? 0) > 1 ? ` ${itemLabel(limit.item)}` : '';
    const is_fluid_setpoint = config.setpoint.item !== null && productKindOf(config.setpoint.item) === 'fluid';
    const highest_text = highestSetpointText(limit.highest_setpoint, is_fluid_setpoint);
    const verb = entity.kind === 'drill' ? 'Mines' : 'Makes';

    const reason = whySlowerThanPeers(entity, entities, facts, { iconLabel });
    const peer_group = entity.kind === 'machine'
        ? (entity.row?.recipe ? `${recipeLabel(entity.row.recipe)} machines` : 'machines with the same recipe')
        : (entity.row?.mined_item_name ? `${itemLabel(entity.row.mined_item_name)} drills` : 'drills mining the same resource');

    return <Alert severity="warning" data-setpoint-limit-warning="" sx={{ py: 0.75, '& .MuiAlert-message': { display: 'grid', gap: 0.5 } }}>
        {limit.planned_per_second !== null && limit.planned_share !== null ? (
            <Typography variant="body2">
                Cannot meet its share of the setpoint. {verb} {cap_text}{product_suffix}; the setpoint asks for{' '}
                {formatRateText(limit.planned_per_second, { product_kind: item_kind })} ({formatNumberText(limit.planned_share * 100, { max_decimals: 1 })}%).
            </Typography>
        ) : (
            <Typography variant="body2">
                Limits the setpoint. {verb} at most {cap_text}{product_suffix}.
            </Typography>
        )}
        {reason !== null && (
            <Typography variant="body2">
                Slower than the other {peer_group}: {reason}.
            </Typography>
        )}
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
            Highest setpoint with equal shares: {highest_text}.
        </Typography>
        <Typography variant="caption" color="textSecondary">
            This is a warning and does not stop Generate: uneven shares can still hold the setpoint.
        </Typography>
    </Alert>;
}

/** Single warning with the count when several machines or drills are selected together. */
export function MultiSetpointWarning({ entities }: { entities: readonly EditorEntity[] }) {
    const { setpoint_limits } = useBuildEditor();
    const { config } = useConfigurationState();
    const producers = entities.filter((entity): entity is EntityOf<'machine' | 'drill'> => entity.kind === 'machine' || entity.kind === 'drill');
    if (producers.length <= 1) return null;
    const limited = producers.flatMap(entity => {
        const limit = setpoint_limits.get(entity.entity_number);
        return limit === undefined ? [] : [{ entity, limit }];
    });
    if (limited.length === 0) return null;

    const lowest = Math.min(...limited.map(({ limit }) => limit.highest_setpoint));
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
            {subject} {verb} the setpoint. Highest setpoint with equal shares: {highest_text}.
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
