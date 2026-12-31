import Close from '@mui/icons-material/Close';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, type DialogProps } from '@mui/material';
import { EditingDialogContext } from './editingDialogs';
import { useContext, useLayoutEffect, useId, useRef, type FormEvent, type ReactNode, type Ref } from 'react';

// An editor owns a draft even before its focus trap runs, and releases it as soon as it closes.
export function EditingDialog(props: DialogProps) {
    const register = useContext(EditingDialogContext);
    useLayoutEffect(() => {
        if (!props.open) return;
        if (!register) throw new Error('An open EditingDialog requires a EditingDialogContext provider');
        return register();
    }, [props.open, register]);
    return <Dialog {...props} />;
}

interface AppDialogProps {
    open?: boolean;
    onClose: () => void;
    /** The dialog's name */
    title: ReactNode;
    /** Its description: a paragraph under the title, read out with the name */
    description?: ReactNode;
    /** The ids of more of the content to read out as its description */
    described_by?: string;
    /** The button that closes the dialog doing nothing ("Cancel", "Close", "Keep editing"), first of its actions */
    cancel?: string;
    /** Start on that button, so that Enter does nothing: for a dialog that asks before something that cannot be undone */
    focus_cancel?: boolean;
    /** The dialog's other actions, after the cancel button */
    actions?: ReactNode;
    /** An × in the title bar that closes it, for a dialog with nothing to cancel */
    close_button?: boolean;
    /** The dialog is a form: Enter in a field, or an action of type submit, submits it */
    onSubmit?: () => void;
    children?: ReactNode;
    max_width?: DialogProps['maxWidth'];
    /** The whole screen, for a dialog with a wide table on a phone */
    full_screen?: boolean;
    /**
     * A bounded column, 24 pixels inside the window (1320 by 844 pixels in a 1400 by 900 window, more on a bigger screen),
     * whose title and actions stay put while the content takes the rest: the content is a flex column that scrolls its own
     * regions, not the dialog
     */
    bounded?: boolean;
    /** Rules above and below the content, for content that scrolls */
    dividers?: boolean;
    scroll?: DialogProps['scroll'];
    disable_restore_focus?: boolean;
    onEntered?: () => void;
    onExited?: () => void;
    ref?: Ref<HTMLDivElement>;
}

/**
 * The page's dialogs: a title that names it, an optional description that is read out with the name, the content, and
 * the actions with the cancel button first. Full width up to `maxWidth`.
 */
export function AppDialog({ open = true, onClose, title, description, described_by, cancel, focus_cancel = false, actions, close_button = false,
    onSubmit, children, max_width = 'sm', full_screen = false, bounded = false, dividers = false, scroll, disable_restore_focus, onEntered, onExited, ref }: AppDialogProps) {
    const id = useId();
    const cancel_ref = useRef<HTMLButtonElement>(null);
    const description_ids = [description !== undefined ? `${id}-description` : null, described_by].filter(Boolean).join(' ') || undefined;
    const body = <>
        <DialogTitle id={`${id}-title`} sx={close_button ? { display: 'flex', alignItems: 'center' } : undefined}>
            {close_button ? <Box sx={{ flexGrow: 1 }}>{title}</Box> : title}
            {close_button && <IconButton aria-label="Close" onClick={onClose} size="small"><Close fontSize="small" /></IconButton>}
        </DialogTitle>
        <DialogContent dividers={dividers} data-bounded-content={bounded ? '' : undefined}
            sx={bounded ? { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } : undefined}>
            {description !== undefined && <DialogContentText id={`${id}-description`} sx={children ? { mb: 2 } : undefined}>{description}</DialogContentText>}
            {children}
        </DialogContent>
        {(cancel || actions) && <DialogActions sx={{ flexWrap: { xs: 'wrap', md: 'nowrap' }, rowGap: { xs: 0.75, md: 0 }, '& .MuiButton-root': { minHeight: { xs: 40, md: 0 } } }}>
            {cancel && <Button ref={cancel_ref} onClick={onClose} color="inherit" autoFocus={focus_cancel}>{cancel}</Button>}
            {actions}
        </DialogActions>}
    </>;
    // the data attribute marks the variant on the dialog element itself
    const marked: object = { 'data-bounded': '' };
    const bounded_paper = !bounded ? undefined : full_screen ? { ...marked, sx: { display: 'flex', flexDirection: 'column' as const } } : {
        ...marked,
        sx: { width: 'min(calc(100vw - 48px), max(1320px, calc(100vw - 80px)))', height: 'min(calc(100dvh - 48px), max(844px, calc(100dvh - 56px)))', maxWidth: 'none', maxHeight: 'none', m: 3, display: 'flex', flexDirection: 'column' as const },
    };
    return <Dialog ref={ref} open={open} onClose={onClose} maxWidth={bounded ? false : max_width} fullScreen={full_screen} fullWidth scroll={scroll} disableRestoreFocus={disable_restore_focus}
        aria-labelledby={`${id}-title`} aria-describedby={description_ids}
        slotProps={{
            ...(bounded_paper && { paper: bounded_paper }),
            transition: {
                // opened over another dialog, autoFocus alone loses the focus to the dialogs' focus traps
                onEntered: () => { if (focus_cancel) cancel_ref.current?.focus(); onEntered?.(); },
                onExited,
            },
        }}>
        {onSubmit ? <form onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit(); }}>{body}</form> : body}
    </Dialog>;
}
