import { Close } from '@mui/icons-material';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, type DialogProps } from '@mui/material';
import { useId, useRef, type FormEvent, type ReactNode, type Ref } from 'react';

interface AppDialogProps {
    open?: boolean;
    onClose: () => void;
    /** The dialog's name */
    title: ReactNode;
    /** Its description: a paragraph under the title, read out with the name */
    description?: ReactNode;
    /** The ids of more of the content to read out as its description */
    describedBy?: string;
    /** The button that closes the dialog doing nothing ("Cancel", "Close", "Keep editing"), first of its actions */
    cancel?: string;
    /** Start on that button, so that Enter does nothing: for a dialog that asks before something that cannot be undone */
    focusCancel?: boolean;
    /** The dialog's other actions, after the cancel button */
    actions?: ReactNode;
    /** An × in the title bar that closes it, for a dialog with nothing to cancel */
    closeButton?: boolean;
    /** The dialog is a form: Enter in a field, or an action of type submit, submits it */
    onSubmit?: () => void;
    children?: ReactNode;
    maxWidth?: DialogProps['maxWidth'];
    /** The whole screen, for a dialog with a wide table on a phone */
    fullScreen?: boolean;
    /**
     * A fixed-size column (at most 1320 by 844 pixels, 24 pixels inside the window) whose title and actions stay put while
     * the content takes the rest: the content is a flex column that scrolls its own regions, not the dialog
     */
    bounded?: boolean;
    /** Rules above and below the content, for content that scrolls */
    dividers?: boolean;
    scroll?: DialogProps['scroll'];
    disableRestoreFocus?: boolean;
    onEntered?: () => void;
    onExited?: () => void;
    ref?: Ref<HTMLDivElement>;
}

/**
 * The page's dialogs: a title that names it, an optional description that is read out with the name, the content, and
 * the actions with the cancel button first. Full width up to `maxWidth`.
 */
export function AppDialog({ open = true, onClose, title, description, describedBy, cancel, focusCancel = false, actions, closeButton = false,
    onSubmit, children, maxWidth = 'sm', fullScreen = false, bounded = false, dividers = false, scroll, disableRestoreFocus, onEntered, onExited, ref }: AppDialogProps) {
    const id = useId();
    const cancelRef = useRef<HTMLButtonElement>(null);
    const descriptionIds = [description !== undefined ? `${id}-description` : null, describedBy].filter(Boolean).join(' ') || undefined;
    const body = <>
        <DialogTitle id={`${id}-title`} sx={closeButton ? { display: 'flex', alignItems: 'center' } : undefined}>
            {closeButton ? <Box sx={{ flexGrow: 1 }}>{title}</Box> : title}
            {closeButton && <IconButton aria-label="Close" onClick={onClose} size="small"><Close fontSize="small" /></IconButton>}
        </DialogTitle>
        <DialogContent dividers={dividers} data-bounded-content={bounded ? '' : undefined}
            sx={bounded ? { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } : undefined}>
            {description !== undefined && <DialogContentText id={`${id}-description`} sx={children ? { mb: 2 } : undefined}>{description}</DialogContentText>}
            {children}
        </DialogContent>
        {(cancel || actions) && <DialogActions>
            {cancel && <Button ref={cancelRef} onClick={onClose} color="inherit" autoFocus={focusCancel}>{cancel}</Button>}
            {actions}
        </DialogActions>}
    </>;
    // the data attribute marks the variant on the dialog element itself
    const marked: object = { 'data-bounded': '' };
    const boundedPaper = !bounded ? undefined : fullScreen ? { ...marked, sx: { display: 'flex', flexDirection: 'column' as const } } : {
        ...marked,
        sx: { width: 'min(1320px, calc(100vw - 48px))', height: 'min(844px, calc(100dvh - 48px))', maxWidth: 'none', maxHeight: 'none', m: 3, display: 'flex', flexDirection: 'column' as const },
    };
    return <Dialog ref={ref} open={open} onClose={onClose} maxWidth={bounded ? false : maxWidth} fullScreen={fullScreen} fullWidth scroll={scroll} disableRestoreFocus={disableRestoreFocus}
        aria-labelledby={`${id}-title`} aria-describedby={descriptionIds}
        slotProps={{
            ...(boundedPaper && { paper: boundedPaper }),
            transition: {
                // opened over another dialog, autoFocus alone loses the focus to the dialogs' focus traps
                onEntered: () => { if (focusCancel) cancelRef.current?.focus(); onEntered?.(); },
                onExited,
            },
        }}>
        {onSubmit ? <form onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit(); }}>{body}</form> : body}
    </Dialog>;
}
