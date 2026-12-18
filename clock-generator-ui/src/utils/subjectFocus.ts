import { inOverlayAbove } from './escapeOrder';

/** The controls whose focus is the user's: the subject's heading does not take it from them */
const CONTROLS = 'input, textarea, select, button, [role="application"], [role="radio"], [role="checkbox"]';

/**
 * Puts the focus on the heading `id` once its dialog is open, unless the user already took a control: one inside the
 * dialog, or anything in a menu or popover opened over it (a portal puts those outside the dialog's element)
 */
export function focusSubject(id: string): void {
    const heading = document.getElementById(id);
    if (heading === null) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) {
        if (inOverlayAbove(active, heading)) return;
        if (heading.closest('[role="dialog"]')?.contains(active) && active.closest(CONTROLS)) return;
    }
    heading.focus();
}
