import { useResultsActions, useResultsState } from './useResults';
import { Alert, Box, Button, Checkbox, FormControlLabel, Tooltip, Typography } from '@mui/material';
import { useEffect, useId, useRef, useState } from 'react';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import {
    DEEPER_SEARCH_BUTTON,
    DEEPER_SEARCH_KEEP_ON,
    DEEPER_SEARCH_KEEP_ON_NOTE,
    DEEPER_SEARCH_OFFER,
    DEEPER_SEARCH_SEARCHING,
    deeperSearchDoneKept,
    deeperSearchDoneOnce,
    type DeeperSearchNoticeKind,
} from '@/utils/deeperSearch';
import { strategyNameOf } from '@/utils/strategyNames';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';

/**
 * Under the clock table: the offer to search deeper when the slower searches were left out, that a deeper search is
 * going, or what a run that searched deeper did. A note, not an alert: it follows the player's own action or the
 * arrival of the clocks. Its message stays the same element from the offer to the end of the run, so the keyboard focus
 * put on it when Search deeper is pressed is not lost.
 */
export function DeeperSearchNotice({ kind }: { kind: DeeperSearchNoticeKind }) {
    const { recommended_index, alternatives, can_search_deeper, search_deeper_blocked_by: blocked_by, incoming_loading } = useResultsState();
    const { onSearchDeeper } = useResultsActions();
    const recommended = recommended_index === null ? undefined : alternatives[recommended_index];
    const recommended_label = recommended ? strategyNameOf(recommended) : null;
    const [keep_on, setKeepOn] = useState(false);
    const [offered, setOffered] = useState(kind === 'offer');
    const message_ref = useRef<HTMLParagraphElement>(null);
    const button_ref = useRef<HTMLButtonElement>(null);
    const note_id = useId();
    const message_id = useId();
    const loading_reason_id = useId();

    // "Always search deeper" starts unticked each time the offer comes back
    if ((kind === 'offer') !== offered) {
        setOffered(kind === 'offer');
        setKeepOn(false);
    }

    useEffect(() => {
        // the button is disabled while the search goes, which takes the keyboard focus from it: keep it on the note
        const focused = document.activeElement;
        if (kind === 'searching' && (focused === null || focused === document.body || focused === button_ref.current)) {
            message_ref.current?.focus();
        }
    }, [kind]);

    if (kind === 'none') {
        return null;
    }
    const show_loading_reason = kind === 'offer' && incoming_loading;
    const message = kind === 'offer' ? DEEPER_SEARCH_OFFER
        : kind === 'searching' ? DEEPER_SEARCH_SEARCHING
            : kind === 'searched-kept' ? deeperSearchDoneKept(recommended_label) : deeperSearchDoneOnce(recommended_label);
    return (
        <Alert
            severity="info"
            role="note"
            // the message box clips what overflows it, which cut the checkbox's focus ring in half
            sx={{ mt: 1, maxWidth: '72ch', '& .MuiAlert-message': { overflow: 'visible' } }}
            action={kind === 'offer' || kind === 'searching' ? (
                // the reason is also the text under the workflow bar's buttons, which describes this one for the keyboard
                <Tooltip
                    title={kind === 'searching'
                        ? DEEPER_SEARCH_SEARCHING
                        : show_loading_reason
                            ? CHECK_TEXT.loadingBuildTooltip
                            : kind === 'offer' ? blocked_by?.text ?? '' : ''}
                    arrow describeChild>
                    {/* a disabled button fires no events, so the tooltip listens on the wrapper */}
                    <span>
                        <Button
                            ref={button_ref}
                            size="small"
                            variant="outlined"
                            color="inherit"
                            disabled={kind === 'searching' || !can_search_deeper || incoming_loading}
                            onClick={() => onSearchDeeper(keep_on)}
                            aria-describedby={kind === 'searching'
                                ? message_id
                                : show_loading_reason
                                    ? loading_reason_id
                                    : kind === 'offer' && blocked_by ? ELEMENT_IDS.blockReason : undefined}
                            sx={{ whiteSpace: 'nowrap' }}
                        >
                            {DEEPER_SEARCH_BUTTON}
                        </Button>
                    </span>
                </Tooltip>
            ) : undefined}
        >
            {/* not a live region of its own: Search deeper puts the focus here, which reads it, and the app's one
                announcements region says when the run starts and ends */}
            <Typography ref={message_ref} id={message_id} variant="body2" tabIndex={-1}>{message}</Typography>
            {show_loading_reason && <Box component="span" id={loading_reason_id} sx={VISUALLY_HIDDEN}>{CHECK_TEXT.loadingBuildTooltip}</Box>}
            {kind === 'offer' && (
                <>
                    <FormControlLabel
                        control={(
                            <Checkbox
                                size="small"
                                checked={keep_on}
                                onChange={(_, checked) => setKeepOn(checked)}
                                slotProps={{ input: { 'aria-describedby': note_id } }}
                            />
                        )}
                        label={<Typography variant="body2">{DEEPER_SEARCH_KEEP_ON}</Typography>}
                        sx={{ mt: 0.5, mr: 0 }}
                    />
                    <Typography id={note_id} variant="caption" color="textSecondary" component="p">
                        {DEEPER_SEARCH_KEEP_ON_NOTE}
                    </Typography>
                </>
            )}
        </Alert>
    );
}
