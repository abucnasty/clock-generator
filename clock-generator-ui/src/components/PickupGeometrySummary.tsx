import { Box, Button, Typography } from '@mui/material';
import { entityLabel } from 'clock-generator/light';
import { OUT_OF_SCOPE_PICKUP_SCOPE, OUT_OF_SCOPE_PICKUPS, pickupGeometryOf, unsupportedPickupOf, type PickupBuild } from '../utils/pickupGeometry';

/** Current builds default to straight belts; saved runs retain the assumptions they actually used. */
export function PickupGeometrySummary({ build, onEdit, busy = false, saved_run = false, compact = false, backed_up }: {
    build: PickupBuild;
    /**
     * Every lane an inserter takes from ends in a dead end: the engine's belt of the clock shown, or the engine's reading
     * of the build's lanes; null where the engine cannot tell (an import not yet placed, a form it cannot read yet)
     */
    backed_up: boolean | null;
    onEdit?: (id: number) => void;
    busy?: boolean;
    saved_run?: boolean;
    compact?: boolean;
}) {
    const geometry = pickupGeometryOf(build);
    if (!geometry.total) return null;
    // An out-of-scope pickup is named by what puts it out of scope, never by its entity type alone
    const detailsOf = (ids: readonly number[]) => build.inserters.flatMap((inserter, index) => {
        const capture = inserter.source.pickup_capture;
        const out_of_scope = unsupportedPickupOf(inserter.source);
        return capture && ids.includes(inserter.id ?? index + 1)
            ? [`${inserter.id ?? index + 1} (${out_of_scope ? OUT_OF_SCOPE_PICKUPS[out_of_scope].label
                : capture.status === 'supported' ? 'layout not captured' : capture.entity_type ?? capture.reason})`] : [];
    });
    // Out-of-scope pickups are a subset of the unverified ones; a new capture may still support the rest
    const unverified_only = geometry.unverified.filter(id => !geometry.unsupported.includes(id));
    return <Box data-pickup-summary="" sx={{ my: compact ? 0 : 1, overflowWrap: 'anywhere' }}>
        <Typography variant={compact ? 'caption' : 'body2'} color={compact && !geometry.unverified.length ? 'text.secondary' : undefined}>
            {geometry.unverified.length && !unverified_only.length ? `${geometry.unverified.length} belt ${geometry.unverified.length === 1 ? 'pickup is not supported and blocks' : 'pickups are not supported and block'} generation.`
                : geometry.unverified.length ? `${geometry.unverified.length} belt ${geometry.unverified.length === 1 ? 'pickup needs' : 'pickups need'} a supported capture before generation. Recorded unsupported or unclassified pickups are retained when this build is saved.`
                : backed_up ? compact ? 'Belt pickups assume backpressure' : 'The simulation assumes backpressure at the belt pickups.'
                : saved_run ? `Pickup type known for ${geometry.known === geometry.total ? `all ${geometry.total}` : `${geometry.known} of ${geometry.total}`} belt-fed ${geometry.total === 1 ? 'inserter' : 'inserters'}.`
                    : 'Straight belt is the default. Choose the belt shape and pickup approach.'}
        </Typography>
        {geometry.unsupported.length > 0 && <Typography variant="body2" color="text.secondary">
            Not supported: Inserter {detailsOf(geometry.unsupported).join(', ')}. {OUT_OF_SCOPE_PICKUP_SCOPE}
        </Typography>}
        {unverified_only.length > 0 && <Typography variant="body2" color="text.secondary">
            Unverified: Inserter {detailsOf(unverified_only).join(', ')}. Paste the blueprint again when the geometry is supported.
        </Typography>}
        {geometry.missing.length > 0 && (saved_run || build.inserters.some(i => i.source.pickup_length === 0.5 && !i.source.pickup_layout)) && <>
            <Typography variant="body2" color="text.secondary">
                Pickup type is missing for {geometry.missing.length} {geometry.missing.length === 1 ? 'inserter' : 'inserters'}.
                {' '}Choose a pickup layout before generating again. Saved results retain their original timing assumptions.
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                {geometry.missing.map(id => onEdit
                    ? <Button key={id} size="small" aria-disabled={busy || undefined} onClick={() => { if (!busy) onEdit(id); }}>Set pickup for {entityLabel('inserter', id)}</Button>
                    : <Typography key={id} variant="body2" color="text.secondary">{entityLabel('inserter', id)}{id === geometry.missing.at(-1) ? '' : ','}</Typography>)}
            </Box>
        </>}
    </Box>;
}
