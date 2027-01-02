import { ELEMENT_IDS } from './firstProblem';

/** Marks the first useful place on an empty Layout build (first machine button on wide screens, Start with a blueprint on narrow screens). */
export const EMPTY_START_ATTRIBUTE = 'data-empty-start';

function canFocus(element: Element | null): element is HTMLElement {
    return element instanceof HTMLElement
        && element.isConnected
        && !element.closest('[hidden], [inert], [aria-hidden="true"]')
        && !element.matches(':disabled, [aria-disabled="true"]');
}

/**
 * Moves focus after the introduction card leaves the page: to the setpoint item field when present, else to the empty
 * Layout start (first machine on wide screens, Start with a blueprint on narrow screens), else to open entity settings,
 * active editor register/table group, skip-to-picture link, or header fallback. False when none is on the page.
 */
export function focusAfterIntro(): boolean {
    const candidates: (Element | null)[] = [
        document.getElementById(ELEMENT_IDS.targetItem),
        document.querySelector(`[${EMPTY_START_ATTRIBUTE}]`),
        document.getElementById(ELEMENT_IDS.layoutSettings),
        document.querySelector('[data-layout-editor] [role="group"] [aria-pressed="true"]'),
        document.querySelector('[data-skip-to-picture]'),
        document.querySelector('[data-focus-fallback] [aria-pressed="true"]'),
    ];
    for (const element of candidates) {
        if (canFocus(element)) {
            element.focus();
            return true;
        }
    }
    return false;
}

/**
 * Recovers focus after the introduction card or a closing dialog leaves the page, once the replacement view has
 * mounted. Never steals focus if the user or another dialog already holds a connected control.
 */
export function focusAfterIntroIfLost(leaving: Element | null = null): void {
    const recover = () => {
        const active = document.activeElement;
        if (active === null || active === document.body || active === document.documentElement || !active.isConnected || leaving?.contains(active)) {
            focusAfterIntro();
        }
    };
    queueMicrotask(recover);
    if (leaving !== null) requestAnimationFrame(recover);
}

/** Set once the player closes the intro card; read and written in try/catch, since storage can be blocked */
export const INTRO_STORAGE_KEY = 'clock-generator-intro-dismissed';

/**
 * The card shows on a blank build until it is closed (remembered) or the player chose to build by hand (this visit
 * only); "Getting started" in the ⋮ menu shows it whatever the rest says.
 */
export function shouldShowIntro({ dismissed, built_by_hand, forced, blank }: {
    dismissed: boolean;
    built_by_hand: boolean;
    forced: boolean;
    blank: boolean;
}): boolean {
    return forced || (!dismissed && !built_by_hand && blank);
}

/** Whether the card was closed in this browser; a storage that throws reads as not closed */
export function readIntroDismissed(storage: Pick<Storage, 'getItem'>): boolean {
    try {
        return storage.getItem(INTRO_STORAGE_KEY) !== null;
    } catch {
        return false;
    }
}

/** Remembers that the card was closed; a storage that throws remembers nothing (it stays closed for the visit) */
export function writeIntroDismissed(storage: Pick<Storage, 'setItem'>): void {
    try {
        storage.setItem(INTRO_STORAGE_KEY, 'true');
    } catch {
        // blocked storage: closed for this visit only
    }
}
