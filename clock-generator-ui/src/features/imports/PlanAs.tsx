import type { Config, RepeatedUnitConversionPlan, RepeatedUnitSource, RepeatedUnitStructure } from 'clock-generator/browser';
import { multipliedCopies } from 'clock-generator/light';
import { Alert, AlertTitle, Box, FormControl, FormControlLabel, FormLabel, Radio, RadioGroup, Typography } from '@mui/material';
import type { CheckedRepeatedUnitConversion } from '../../worker/types';

type Preview = RepeatedUnitSource & { setpoint: Pick<Config['setpoint'], 'copies'> };

const counts = (config: Preview) => ({ copies: config.setpoint.copies, machines: config.machines.length,
    inserters: config.inserters.length, belts: config.belts.length, chests: config.chests?.length ?? 0, drills: config.drills?.configs.length ?? 0 });

function PlanCounts({ before, after }: { before: ReturnType<typeof counts>; after: ReturnType<typeof counts> }) {
    return <Typography variant="body2" sx={{ mt: 1 }} data-plan-counts>
        Copies {before.copies} → {after.copies}. Machines {before.machines} → {after.machines}. Inserters {before.inserters} → {after.inserters}. Belts {before.belts} → {after.belts}. Chests {before.chests} → {after.chests}.{before.drills > 0 && ` Drills ${before.drills} → ${after.drills}.`}
    </Typography>;
}

/** One explicit choice before Import. Whole build always means the original paste, never a split-1 candidate. */
export function PlanAs({ config, checked, structure, setpoint_prompt, selected, onSelect }: {
    config: Preview;
    checked: CheckedRepeatedUnitConversion | null;
    structure?: RepeatedUnitStructure | null;
    setpoint_prompt?: string;
    selected: RepeatedUnitConversionPlan | null;
    onSelect: (plan: RepeatedUnitConversionPlan | null) => void;
}) {
    const before = counts(config), after = counts(selected?.candidate ?? config);
    if (!structure && checked?.kind === 'unavailable') {
        const named = 'units' in checked.reason && (checked.reason.units?.length ?? 0) > 0;
        const belts = 'belts' in checked.reason && (checked.reason.belts?.length ?? 0) > 0;
        if (checked.repeatedGroups <= 1 && !named && !belts) return null;
        return <Alert severity="info" sx={{ mb: 2 }} data-plan-as="refused">
            <AlertTitle>Plan as: whole build only</AlertTitle>
            <Typography variant="body2">{checked.reason.message}</Typography>
            <Typography variant="body2" sx={{ mt: 0.75 }}>
                {named || belts ? `The ${belts ? 'belts' : 'groups'} it names are outlined on the layout below. ` : ''}The build comes in as one build.
            </Typography>
            <PlanCounts before={before} after={after} />
        </Alert>;
    }
    const available = checked?.kind === 'available' ? checked.splits.filter(split => split.kind === 'available') : [];
    if (!structure && available.length === 0) return null;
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
                    const copies = plan?.copies ?? multipliedCopies(before.copies, split);
                    const machines = plan?.candidate.machines.length ?? before.machines / split;
                    const groups = `${units} ${units === 1 ? 'group' : 'groups'}`;
                    const label = copies === undefined ? `${groups}: ${machines} machines per copy` : `${groups} × ${copies} copies: ${machines} machines`;
                    return <FormControlLabel key={split} value={split} control={<Radio size="small" />} disabled={!plan}
                        label={label} />;
                })}
            </RadioGroup>
        </FormControl>
        <PlanCounts before={before} after={after} />
        {available.length > 0 && <Typography variant="caption" color="text.secondary">The layout frames each group. Gold frames show the groups used to make the clock. Faded frames show where they repeat.</Typography>}
        {structure && setpoint_prompt && <Typography variant="body2" sx={{ mt: 1 }}>{setpoint_prompt}</Typography>}
        {structure && checked?.kind === 'unavailable' && <Typography variant="body2" sx={{ mt: 1 }}>{checked.reason.message}</Typography>}
        {checked?.kind === 'available' && checked.splits.filter(split => split.kind === 'unavailable').map(split => {
            const copies = multipliedCopies(before.copies, split.split);
            return <Typography key={split.split} variant="body2" sx={{ mt: 1 }}>
                {copies !== undefined && `${copies} copies: `}{split.reason.message}
            </Typography>;
        })}
    </Box>;
}
