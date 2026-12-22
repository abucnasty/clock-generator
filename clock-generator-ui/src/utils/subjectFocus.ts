import { inOverlayAbove } from './escapeOrder';

/**
 * Move initial focus from the dialog or its trap to the heading. A control,
 * a link destination or a picker may already have focus before entry finishes.
 */
export function focusSubject(id: string): void {
    const heading = document.getElementById(id);
    if (heading === null) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) {
        if (inOverlayAbove(active, heading)) return;
        const dialog = heading.closest('[role="dialog"]');
        if (active !== dialog && dialog?.contains(active)) return;
    }
    heading.focus();
}
