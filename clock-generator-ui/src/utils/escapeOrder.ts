/** The overlays that open above a view and close on their own Escape: menus, popovers, poppers, listboxes and dialogs */
const OVERLAY = '.MuiPopover-root, .MuiMenu-root, .MuiPopper-root, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * Whether an Escape belongs to something open above `view`: a menu, popover or dialog that does not hold the view, or an
 * open list of a field. That one closes first; the view's own Escape (a box being drawn) waits for the next.
 */
export function escapeIsAbove(event: KeyboardEvent, view: Element | null): boolean {
    const target = event.target instanceof Element ? event.target : null;
    if (target === null) return false;
    return target.getAttribute('aria-expanded') === 'true' || inOverlayAbove(target, view);
}

/** Whether `element` is in a menu, popover or dialog opened above `view`: one that does not hold the view */
export function inOverlayAbove(element: Element, view: Element | null): boolean {
    const overlay = element.closest(OVERLAY);
    return overlay !== null && (view === null || !overlay.contains(view));
}
