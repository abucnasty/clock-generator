import { entityLabel } from 'clock-generator/light';
import ArrowForward from '@mui/icons-material/ArrowForward';
import { Box, Button, Typography } from '@mui/material';
import { useGameNames } from '../hooks/useGameNames';
import { collectInputRoutes, type CollectInputRoutesArgs } from '../utils/inputRoutes';
import { GameName } from '@/controls/GameName';
import { ItemIcon } from '@/controls/FactorioIcon';

interface InputRoutesPanelProps extends CollectInputRoutesArgs {
    onEditInserter?: (id: number) => void;
}

export function InputRoutesPanel({ machine_id, build, getRecipeInfo, inputs, mayBeFuel, transfers, loading = false, onEditInserter }: InputRoutesPanelProps) {
    const { itemLabel } = useGameNames();
    const { rows, unassigned: shown_unassigned, unavailable, has_unavailable_summary } = collectInputRoutes({
        machine_id, build, getRecipeInfo, inputs, mayBeFuel, transfers, loading,
    });

    return <Box>
        <Typography variant="caption" color="textSecondary" component="div" sx={{ mb: 0.5 }}>Configured connections; timing and throughput are checked separately.</Typography>
        {loading && <Typography variant="body2" color="textSecondary">Checking input routes…</Typography>}
        {transfers === null && !loading && <Typography variant="body2" color="textSecondary">Input route details unavailable</Typography>}
        {has_unavailable_summary && <Typography variant="body2" color="textSecondary">Some input route details unavailable</Typography>}
        {inputs.length === 0 ? <Typography variant="body2" color="textSecondary">No known inputs</Typography> : inputs.map((item, index) => {
            const routes = rows.get(item) ?? [];
            return <Box key={index} role="group" aria-label={itemLabel(item)} sx={{ display: 'flex', gap: 1, py: 0.75, borderTop: 1, borderColor: 'divider' }}>
                <ItemIcon item={item} size={24} alt="" />
                <Box sx={{ minWidth: 0 }}><Typography variant="body2" sx={{ fontWeight: 600 }}><GameName id={item} with_quality_pip /></Typography>
                    {routes.length ? routes.map((route, index) => <Box key={`${route.label}-${route.inserter_id ?? index}`} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5 }}>
                        <Typography variant="body2" color="textSecondary">{route.label}{route.label === 'From' ? ' ' : ': '}{route.detail}{route.inferred ? ' · configured' : ''}</Typography>
                        {route.inserter_id !== undefined && onEditInserter && <Button size="small" sx={{ minHeight: 26, p: 0 }} onClick={() => onEditInserter(route.inserter_id!)} aria-label={`Edit ${entityLabel('inserter', route.inserter_id)}`}><ArrowForward sx={{ fontSize: 14, mr: 0.25 }} />{entityLabel('inserter', route.inserter_id)}</Button>}
                    </Box>) : <Typography variant="body2" color="textSecondary">{unavailable ? 'Input routes unavailable' : 'No known incoming route'}</Typography>}
                </Box>
            </Box>;
        })}
        {shown_unassigned.length > 0 && <Box sx={{ mt: 1 }}><Typography variant="body2" sx={{ fontWeight: 600 }}>Unassigned configured connections</Typography>
            {shown_unassigned.map((route, index) => <Box key={`${route.inserter_id}-${index}`} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5 }}>
                <Typography variant="body2" color="textSecondary">{route.item && <><GameName id={route.item} icon_size={16} /> · </>}{route.label}: {route.detail}</Typography>
                {route.inserter_id !== undefined && onEditInserter && <Button size="small" sx={{ minHeight: 26, p: 0 }} onClick={() => onEditInserter(route.inserter_id!)} aria-label={`Edit ${entityLabel('inserter', route.inserter_id)}`}><ArrowForward sx={{ fontSize: 14, mr: 0.25 }} />{entityLabel('inserter', route.inserter_id)}</Button>}
            </Box>)}</Box>}
    </Box>;
}
