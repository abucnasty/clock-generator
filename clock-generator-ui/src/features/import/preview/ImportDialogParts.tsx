import { Alert, Box, Button, Link, Typography, type SxProps, type Theme } from '@mui/material';
import { Option, type ItemRef } from 'clock-generator/light';
import type { ReactNode } from 'react';
import type { GameNames } from '@/utils/gameNames';
import type { ConfigFormData } from '@/utils/configForm/formData';
import type { openProfileStore } from '@/utils/researchProfiles';
import { GroundInserterList } from '@/components/AdvisoryLine';
import { useGameNames } from '@/hooks/useGameNames';
import { LinkedText } from '../questions/PictureLink';
import { CLOCK_CAUSES_HEADING, connectedName, groundInserterName, groundInsertersGuidance, groundInsertersHeading, IMPORT_CAUSES_HEADING } from '@/utils/blueprintPaste';
import { CLOCK_CAUSES_ID, GROUND_INSERTERS_ID, IMPORT_CAUSES_ID, IMPORT_LINE_ID, IMPORT_PROGRESS_ID, type BlueprintChange } from './pendingImport';
import type { ImportPreviewState } from './useImportPreviewState';

export interface ConfigImportConfirmDialogProps {
    state: ImportPreviewState;
    current_form: ConfigFormData;
    current_target: ConfigFormData['setpoint'];
    profile_store: ReturnType<typeof openProfileStore>;
    mined_item_names?: readonly string[];
    names: GameNames;
    itemLabel: (item: string | ItemRef) => string;
    changeBlueprint: (change: BlueprintChange) => void;
    handleConfirmImport: () => void;
    handleCancelImport: () => void;
    handleConfirmExited: () => void;
    toggleBlueprintTarget: () => void;
    /** Asks the import again with what the failed ask tried */
    retryBlueprint?: () => void;
}

/** The alerts of a short window: no padding above and below, so the question below them keeps its room */
export const DENSE_ALERT = { py: 0, '& .MuiAlert-icon, & .MuiAlert-message': { py: 0.5 } } as const;

/**
 * Why the paste stops, first: what keeps Import off, then what the clock generator refuses after import, then ground
 * inserters. `dense` (a short window) takes the padding out of the alert that keeps Import off.
 */
export function PasteAlerts({ state, onRetry, dense = false }: { state: ImportPreviewState; onRetry?: () => void; dense?: boolean }) {
    const { import_errors, clock_causes, ground_inserters, connectedEntity } = state;
    const { itemLabel } = useGameNames();
    return <>
        {/* why the paste stops, first: what keeps Import off, then what the clock generator refuses after import */}
        {import_errors.length > 0 && <Alert severity="error" sx={{ mb: dense ? 1 : 2, ...(dense && DENSE_ALERT) }} aria-labelledby={`${IMPORT_CAUSES_ID}-heading`}>
            <Typography id={`${IMPORT_CAUSES_ID}-heading`} variant="subtitle2">{IMPORT_CAUSES_HEADING}</Typography>
            <Box component="ul" id={IMPORT_CAUSES_ID} tabIndex={-1} sx={{ pl: 2.5, my: 0, outline: 'none', '&:focus-visible': { outline: '2px solid', outlineColor: 'error.main' } }}>
                {import_errors.map(cause => <li key={cause.text}><LinkedText text={cause.text} names={cause.names ?? []} />
                    {cause.code === 'failed' && onRetry && <Button size="small" color="inherit" onClick={onRetry} sx={{ ml: 1 }}>Retry</Button>}</li>)}
            </Box>
        </Alert>}
        {clock_causes.length > 0 && <Alert severity="error" sx={{ mb: 2 }} aria-labelledby={`${CLOCK_CAUSES_ID}-heading`}>
            <Typography id={`${CLOCK_CAUSES_ID}-heading`} variant="subtitle2">{CLOCK_CAUSES_HEADING}</Typography>
            <Box component="ul" sx={{ pl: 2.5, my: 0 }}>
                {clock_causes.map((cause, index) => <li key={index}><LinkedText {...cause} /></li>)}
            </Box>
        </Alert>}
        {ground_inserters.length > 0 && <Alert severity="warning" sx={{ mb: 2 }} role="region" aria-labelledby={GROUND_INSERTERS_ID}>
            <Typography id={GROUND_INSERTERS_ID} variant="subtitle2">{groundInsertersHeading(ground_inserters)}:</Typography>
            <GroundInserterList inserters={ground_inserters} line={(row, text) => {
                const connected = connectedEntity(row);
                return <LinkedText text={text} names={[{ name: groundInserterName(row, itemLabel), entity: { entity_number: row.entity_number } },
                    ...(connected ? [{ name: connectedName(row.connected!), entity: connected }] : [])]} />;
            }} />
            <Typography variant="body2">{groundInsertersGuidance(ground_inserters)}</Typography>
        </Alert>}
    </>;
}

/** Moves to what the footer's first cause names: an open question or rate entry through `openFirst`, else the list of causes */
function showCause(code: string, openFirst: (() => void) | null) {
    if ((code === 'questions' || code === 'lane-rate') && openFirst !== null) { openFirst(); return; }
    const list = document.getElementById(IMPORT_CAUSES_ID);
    list?.scrollIntoView?.({ block: 'nearest' });
    list?.focus();
}

/**
 * The footer's first cause, the progress line and Import; `slot` (Review all and Next) stands between Cancel and Import. A
 * cause that keeps Import off is a link to what it names, with `first_blocker` for an open question or rate entry.
 */
export function ImportActions({ state, handleConfirmImport, slot, first_blocker }: {
    state: ImportPreviewState; handleConfirmImport: () => void; slot?: ReactNode; first_blocker?: { current: (() => void) | null };
}) {
    const { import_causes, later_progress, pending_import, can_import, import_errors, force_full_import } = state;
    const first = import_causes[0];
    return <>
        {/* the first cause beside the button it keeps off: the one cause said twice */}
        {first !== undefined && (first.progress
            ? <Typography id={IMPORT_LINE_ID} variant="body2" color="text.secondary" role="status" sx={{ mr: 1 }}>{first.text}</Typography>
            : <Link id={IMPORT_LINE_ID} component="button" type="button" variant="body2" color="error" sx={{ mr: 1, textAlign: 'left' }} data-import-cause={first.code}
                onClick={() => showCause(first.code, first_blocker?.current ?? null)}>{first.text}</Link>)}
        {later_progress && <Typography id={IMPORT_PROGRESS_ID} variant="body2" color="text.secondary" role="status" sx={{ mr: 1 }}>
            {later_progress.text}
        </Typography>}
        {slot}
        <Button
            id="confirm-factorio-import"
            onClick={handleConfirmImport}
            variant={force_full_import ? 'outlined' : 'contained'}
            color={force_full_import ? 'inherit' : 'secondary'}
            disabled={!can_import}
            // the causes once: the progress lines and the alert's list, not the footer line where it repeats the list's first error
            aria-describedby={import_causes.length === 0 ? undefined : [...(import_causes[0].progress ? [IMPORT_LINE_ID] : []), ...(later_progress ? [IMPORT_PROGRESS_ID] : []), ...(import_errors.length > 0 ? [IMPORT_CAUSES_ID] : [])].join(' ')}
        >
            {pending_import?.reduction ? 'Import simpler build' : force_full_import ? 'Force import full pasted build' : 'Import Selected'}
        </Button>
    </>;
}

/** What both confirm dialogs say above their choices */
export function ChooseWhatToImport({ sx }: { sx?: SxProps<Theme> }) {
    return <Typography variant="body2" sx={sx}>
        Choose what to import. Selected parts replace those in your current build; unselected parts stay as they are.
    </Typography>;
}

/** The paste's own guidance, where it gives one */
export function PasteGuidance({ state, sx }: { state: ImportPreviewState; sx?: SxProps<Theme> }) {
    const guidance = state.pending_import?.guidance;
    return guidance && Option.match(
        () => null,
        (message: string) => <Alert severity="warning" sx={sx}>{message}</Alert>,
    )(guidance);
}

/** Why a copy section imports with all its machines: its copies split was not chosen and none is being checked */
export function CopyFallbackLine({ state, sx }: { state: ImportPreviewState; sx?: SxProps<Theme> }) {
    const { default_copy_plan, complete_preview, checking_plan, selected_plan, copy_fallback_reason } = state;
    return default_copy_plan && complete_preview && !checking_plan && !selected_plan && <Typography variant="body2" color="text.secondary" sx={sx}>
        {copy_fallback_reason} This section will import with all its machines.
    </Typography>;
}
