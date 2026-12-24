import { Alert, AlertTitle, Box, Button, Typography } from '@mui/material';
import { ALL_DECIMALS, copiesText, formatRateText } from '@/utils/numberText';
import { productKindOf } from '@/utils/fluids';
import { useEffect, useRef } from 'react';
import type { Config, RepeatedUnitConversionPlan } from 'clock-generator/browser';
import { GameName } from '@/controls/GameName';
import { importReduction, type ImportReduction } from '@/utils/importReduction';
import { IMPORTED_AS_ONE_BUILD, importedAsOneUnitText } from '@/utils/pasteText';
import { configKeyOf } from '@/utils/resultsStaleness';
import { usePlanAs } from './planAsState';

function Changes({ reduction }: { reduction: ImportReduction }) {
    return <Box component="ul" sx={{ my: 1, pl: 2 }}>
        {reduction.changes.map(change => <Typography component="li" variant="body2" key={change.label}>
            <strong>{change.label}:</strong> {change.before} → {change.after}
        </Typography>)}
    </Box>;
}

/** One conversion check per exact preview; never runs generation or modifies the build. */
export function ImportSimplification({ config, applied, onSimplify, onRestore, onRepeated }: {
    config: Config | null;
    applied?: ImportReduction;
    onSimplify: (plan: RepeatedUnitConversionPlan) => void;
    onRestore: () => void;
    onRepeated: (sourceKey: string) => void;
}) {
    const key = config ? configKeyOf(config) : null;
    const { answer: checked, pending } = usePlanAs(applied ? null : config, undefined, Boolean(applied));
    const reported_key = useRef<string | null>(null);
    const simplify_button = useRef<HTMLButtonElement>(null);
    const was_applied = useRef(false);
    useEffect(() => {
        if (applied) document.getElementById('confirm-factorio-import')?.focus();
        else if (was_applied.current) simplify_button.current?.focus();
        was_applied.current = Boolean(applied);
    }, [applied]);
    useEffect(() => {
        if (key && !applied && !pending && checked?.kind === 'available' && reported_key.current !== key) {
            reported_key.current = key;
            onRepeated(key);
        }
    }, [key, applied, pending, checked, onRepeated]);
    if (applied) return <Alert severity="success" sx={{ mb: 2 }}>
        <AlertTitle>Simpler build ready to import</AlertTitle>
        <Changes reduction={applied} />
        <Typography variant="body2">Total output: {formatRateText(applied.target.items_per_second, { max_decimals: ALL_DECIMALS, product_kind: productKindOf(applied.target.item) })} <GameName id={applied.target.item} icon_size={16} in_sentence /> across {copiesText(applied.copies)}.</Typography>
        <Button size="small" color="inherit" onClick={onRestore} sx={{ mt: 0.5 }}>Review full pasted build</Button>
    </Alert>;
    if (!config) return null;
    if (pending) return <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>Checking for a simpler version…</Typography>;
    // a refusal matters to an export of several copies, which Check will not take as it is; one copy needs no box
    if (checked?.kind === 'unavailable' && checked.repeatedGroups > 1) {
        const text = importedAsOneUnitText(checked, config);
        return <Alert severity="info" sx={{ mb: 2 }}>
            <AlertTitle>{IMPORTED_AS_ONE_BUILD}</AlertTitle>
            <Typography variant="body2">{text.what}</Typography>
            <Typography variant="body2" sx={{ mt: 0.75 }}>{text.next}</Typography>
        </Alert>;
    }
    if (checked?.kind !== 'available') return null;
    return <Alert severity="warning" sx={{ mb: 2 }}>
        <AlertTitle>Hold up, fellow engineer—trying to melt your CPU?</AlertTitle>
        <Typography variant="body2">We found {checked.plan.multiplicity} identical groups. Keep one complete group and use Copies for the rest: fewer entities to calculate, the same total output.</Typography>
        <Changes reduction={importReduction(config, checked.plan.candidate)} />
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, p: 0.5 }}>
            <Button ref={simplify_button} size="small" variant="contained" color="success" onClick={() => onSimplify(checked.plan)}>Use simpler version</Button>
        </Box>
        <Typography variant="caption" component="p" sx={{ mt: 0.75, mb: 0 }}>Force importing keeps every pasted entity, and the clock is made for all of them.</Typography>
    </Alert>;
}
