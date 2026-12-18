import { ButtonBase, Tooltip, type ButtonBaseProps, type SxProps, type Theme, type TooltipProps } from '@mui/material';
import { insetSlotSx } from './insetSlot';

interface FilterSlotTriggerProps extends Omit<ButtonBaseProps<'button'>, 'onClick' | 'onContextMenu' | 'onAuxClick' | 'title'> {
    tooltip: TooltipProps['title'];
    tooltip_options?: Pick<TooltipProps, 'disableInteractive' | 'enterDelay' | 'disableHoverListener'>;
    open?: boolean;
    auto?: boolean;
    onOpen: (anchor: HTMLButtonElement) => void;
    onClear?: () => void;
    /** Inventory gestures that replace opening or clearing the slot. */
    onActivate?: ButtonBaseProps<'button'>['onClick'];
    onShiftActivate?: () => void;
    onCopy?: () => void;
    open_on_middle_click?: boolean;
}

/** A filter slot that opens its item picker and clears by right-click or keyboard. */
export function FilterSlotTrigger({ tooltip, tooltip_options, open, auto, onOpen, onClear, onActivate, onShiftActivate, onCopy,
    open_on_middle_click, onKeyDown, sx, ...button_props }: FilterSlotTriggerProps) {
    const base = insetSlotSx({ open, auto });
    return <Tooltip title={tooltip} {...tooltip_options}>
        <ButtonBase {...button_props}
            aria-haspopup={onActivate ? undefined : 'dialog'}
            aria-keyshortcuts={button_props['aria-keyshortcuts'] ?? (onClear ? 'Delete' : undefined)}
            onClick={onActivate ?? (event => {
                if (event.shiftKey && onShiftActivate) onShiftActivate();
                else onOpen(event.currentTarget);
            })}
            onAuxClick={open_on_middle_click ? event => {
                if (event.button === 1) { event.preventDefault(); onOpen(event.currentTarget); }
            } : undefined}
            onContextMenu={event => {
                event.preventDefault();
                if (event.shiftKey && onCopy) onCopy();
                else onClear?.();
            }}
            onKeyDown={event => {
                if (onClear && (event.key === 'Delete' || event.key === 'Backspace')) {
                    event.preventDefault();
                    onClear();
                } else onKeyDown?.(event);
            }}
            sx={[base, ...(Array.isArray(sx) ? sx : [sx])] as SxProps<Theme>} />
    </Tooltip>;
}
