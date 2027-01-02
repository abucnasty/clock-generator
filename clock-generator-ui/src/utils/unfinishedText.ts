import { isTextField } from './undoKeys';

/** Spread on an open editor that holds a choice or a text of the build until it is applied or saved */
export const HOLDS_DRAFT = { 'data-holds-draft': '' } as const;
/** Spread on a text field that is no part of the build */
export const NOT_OF_BUILD = { 'data-not-of-build': '' } as const;

type TextField = HTMLInputElement | HTMLTextAreaElement;
const textFields = () => [...document.querySelectorAll<TextField>('input, textarea')].filter(isTextField);

/**
 * Tells whether the page holds work that is in no revision of the build yet: an editor that is still open, or a field
 * whose text was changed by typing since `start` ("12/" of a fraction). It only looks: no field is left for it.
 */
export function unfinishedText() {
    let before = new Map<Element, string>();
    const typed = new Set<TextField>();
    const onTyping = ({ target }: Event) => {
        if (target instanceof Element && isTextField(target)) typed.add(target as TextField);
    };
    return {
        listen: () => {
            document.addEventListener('input', onTyping, true);
            document.addEventListener('change', onTyping, true);
            return () => {
                document.removeEventListener('input', onTyping, true);
                document.removeEventListener('change', onTyping, true);
            };
        },
        start: () => {
            before = new Map(textFields().map(field => [field, field.value]));
            typed.clear();
        },
        isThere: () => document.querySelector('[data-holds-draft]') !== null || [...typed].some(field =>
            field.isConnected && field.value !== (before.get(field) ?? '') && field.type !== 'search' && field.closest('[data-not-of-build]') === null),
    };
}
