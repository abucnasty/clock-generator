import { Alert, Typography } from '@mui/material';
import { useState } from 'react';
import { canonicalRate, Option } from 'clock-generator/light';
import { AppDialog } from '@/controls/AppDialog';
import { BlueprintConfirmDialog } from './BlueprintConfirmDialog';
import { ImportActions, PasteAlerts, type ConfigImportConfirmDialogProps } from './ImportDialogParts';
import { ImportChoices } from './ImportSettingsPanel';
import { ImportSimplification } from './ImportSimplification';
import { importReduction } from '@/utils/importReduction';

/**
 * The confirm dialog of a paste: the wide dialog of a pasted blueprint, or the dialog of any other paste. The kind is kept
 * while the dialog closes, so it closes as it opened.
 */
export function ConfigImportConfirmDialog(props: ConfigImportConfirmDialogProps) {
    const pending = props.state.pending_import;
    const now = pending === null ? null : pending.blueprint !== undefined;
    const [blueprint_dialog, setBlueprintDialog] = useState(false);
    if (now !== null && now !== blueprint_dialog) setBlueprintDialog(now);
    return (now ?? blueprint_dialog) ? <BlueprintConfirmDialog {...props} /> : <PlainConfirmDialog {...props} />;
}

/** The confirm dialog of any paste that is not a blueprint: a build file, or a paste a simpler build stands in for */
function PlainConfirmDialog({
    state, current_form, current_target, names, itemLabel, changeBlueprint, handleConfirmImport, handleCancelImport, handleConfirmExited,
    handleSelectionChange, toggleBlueprintTarget,
}: ConfigImportConfirmDialogProps) {
    const {
        pending_import, setPendingImport, import_selections, setImportSelections, blueprint_asked, complete_preview, simplification_config,
        checking_plan, default_copy_plan, selected_plan, copy_fallback_reason,
    } = state;
    return (
        <AppDialog open={pending_import !== null} max_width={blueprint_asked ? 'md' : undefined} onClose={handleCancelImport} title="Confirm Import from Factorio" disable_restore_focus onExited={handleConfirmExited}
            cancel="Cancel" actions={<ImportActions state={state} handleConfirmImport={handleConfirmImport} />}>
            <PasteAlerts state={state} />
            <Typography variant="body2" sx={{ mb: 2 }}>
                Choose what to import. Selected parts replace those in your current build; unselected parts stay as they are.
            </Typography>
            
            {pending_import?.guidance && Option.match(
                () => null,
                (message: string) => <Alert severity="warning" sx={{ mb: 2 }}>{message}</Alert>,
            )(pending_import.guidance)}

            {default_copy_plan && complete_preview && !checking_plan && !selected_plan && <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                {copy_fallback_reason} This section will import with all its machines.
            </Typography>}
            {pending_import && !pending_import.blueprint && <ImportSimplification config={simplification_config} applied={pending_import.reduction}
                onRepeated={source_key => {
                    if (simplification_config && source_key === JSON.stringify(canonicalRate(simplification_config)) && pending_import.repeated_source_key !== source_key)
                        setPendingImport(current => current === pending_import ? { ...current, repeated_source_key: source_key } : current);
                }}
                onRestore={() => {
                    if (pending_import.original) setPendingImport(pending_import.original);
                    if (pending_import.original_selections) setImportSelections(pending_import.original_selections);
                }}
                onSimplify={plan => {
                    if (!simplification_config || plan.sourceConfigKey !== JSON.stringify(canonicalRate(simplification_config))) return;
                    const candidate = plan.candidate;
                    setPendingImport({
                        ...pending_import,
                        original: pending_import,
                        original_selections: import_selections,
                        reduction: importReduction(simplification_config, candidate),
                        machines: candidate.machines,
                        inserters: candidate.inserters,
                        belts: candidate.belts,
                        chests: candidate.chests ?? [],
                        drills: candidate.drills?.configs ?? [],
                        fluid_topology: candidate.fluid_topology,
                        fill: { ...pending_import.fill!, values: candidate.setpoint },
                    });
                    // The explicit simplify action also accepts its displayed Copies change.
                    setImportSelections(current => ({ ...current, target: true }));
                }} />}
            <ImportChoices state={state} current_form={current_form} current_target={current_target} names={names} itemLabel={itemLabel}
                changeBlueprint={changeBlueprint} handleSelectionChange={handleSelectionChange} toggleBlueprintTarget={toggleBlueprintTarget} />
        </AppDialog>
    );
}
