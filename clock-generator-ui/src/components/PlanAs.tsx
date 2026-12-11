import type { Config, RepeatedUnitConversionPlan, RepeatedUnitSource, RepeatedUnitStructure } from 'clock-generator/browser';
import { fraction } from 'clock-generator/light';
import { Alert, AlertTitle, Box, FormControl, FormControlLabel, FormLabel, Radio, RadioGroup, Typography } from '@mui/material';
import type { CheckedRepeatedUnitConversion } from '../worker/types';

type Preview = RepeatedUnitSource & { setpoint: Pick<Config['setpoint'], 'copies'> };

const counts = (config: Preview) => ({ copies: config.setpoint.copies, machines: config.machines.length,
    inserters: config.inserters.length, belts: config.belts.length, chests: config.chests?.length ?? 0, drills: config.drills?.configs.length ?? 0 });

/** One explicit choice before Import. Whole build always means the original paste, never a split-1 candidate. */
export function PlanAs({ config, checked, structure, setpointPrompt, selected, onSelect }: {
    config: Preview;
    checked: CheckedRepeatedUnitConversion | null;
    structure?: RepeatedUnitStructure | null;
    setpointPrompt?: string;
    selected: RepeatedUnitConversionPlan | null;
    onSelect: (plan: RepeatedUnitConversionPlan | null) => void;
}) {
    if (!structure && checked?.kind === 'unavailable') {
        const named = 'units' in checked.reason && (checked.reason.units?.length ?? 0) > 0;
        const belts = 'belts' in checked.reason && (checked.reason.belts?.length ?? 0) > 0;
        if (checked.repeatedGroups <= 1 && !named && !belts) return null;
        return <Alert severity="info" sx={{ mb: 2 }} data-plan-as="refused">
            <AlertTitle>Plan as: whole build only</AlertTitle>
            <Typography variant="body2">{checked.reason.message}</Typography>
            <Typography variant="body2" sx={{ mt: 0.75 }}>
                {named || belts ? `The ${belts ? 'belts' : 'units'} it names are outlined on the layout below. ` : ''}The build comes in as one build.
            </Typography>
        </Alert>;
    }
    const available = checked?.kind === 'available' ? checked.splits.filter(split => split.kind === 'available') : [];
    if (!structure && available.length === 0) return null;
    const before = counts(config), after = counts(selected?.candidate ?? config);
    const splits = [...new Set([...(structure?.splits ?? []), ...available.map(choice => choice.split)])].sort((a, b) => a - b);
    return <Box sx={{ mb: 2, p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 1 }} data-plan-as="choice">
        <FormControl>
            <FormLabel id="plan-as">Plan as</FormLabel>
            <RadioGroup aria-labelledby="plan-as" value={selected?.split ?? 1} onChange={event => {
                const split = Number(event.target.value);
                if (split === 1) onSelect(null);
                else {
                    const choice = available.find(choice => choice.split === split);
                    if (choice) onSelect(choice.plan);
                }
            }}>
                <FormControlLabel value={1} control={<Radio size="small" />} label={`Whole build: ${before.machines} machines`} />
                {splits.map(split => {
                    const plan = available.find(choice => choice.split === split)?.plan;
                    const units = plan ? plan.units.filter(unit => unit.kept).length : structure!.units.length / split;
                    const copies = plan?.copies ?? fraction(before.copies).multiply(split).toDecimal();
                    const machines = plan?.candidate.machines.length ?? before.machines / split;
                    return <FormControlLabel key={split} value={split} control={<Radio size="small" />} disabled={!plan}
                        label={`${units} ${units === 1 ? 'unit' : 'units'} × ${copies} copies: ${machines} machines`} />;
                })}
            </RadioGroup>
        </FormControl>
        {available.length > 0 && <Typography variant="body2" sx={{ mt: 1 }} data-plan-counts>
            Copies {before.copies} → {after.copies}. Machines {before.machines} → {after.machines}. Inserters {before.inserters} → {after.inserters}. Belts {before.belts} → {after.belts}. Chests {before.chests} → {after.chests}.{before.drills > 0 && ` Drills ${before.drills} → ${after.drills}.`}
        </Typography>}
        {available.length > 0 && <Typography variant="caption" color="text.secondary">Nothing changes until Import. Each unit is framed on the layout; the clock is made for the kept units (gold frame), and the faded units repeat them.</Typography>}
        {structure && setpointPrompt && <Typography variant="body2" sx={{ mt: 1 }}>{setpointPrompt}</Typography>}
        {structure && checked?.kind === 'unavailable' && <Typography variant="body2" sx={{ mt: 1 }}>{checked.reason.message}</Typography>}
        {checked?.kind === 'available' && checked.splits.filter(split => split.kind === 'unavailable').map(split => <Typography key={split.split} variant="body2" sx={{ mt: 1 }}>
            {config.setpoint.copies * split.split} copies: {split.kind === 'unavailable' && split.reason.message}
        </Typography>)}
    </Box>;
}
