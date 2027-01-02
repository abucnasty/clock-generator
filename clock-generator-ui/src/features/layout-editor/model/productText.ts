import type { ItemRef } from 'clock-generator/light';
import { PRODUCT_UNAVAILABLE } from '@/utils/blueprintPaste';

/** A stored product choice that the last read could not cut out (route/rate refusal or no longer made). */
export interface ProductProblem {
    item: ItemRef;
    reason: 'route' | 'rate' | 'missing';
    in_section: boolean;
}

/** A product refusal returned when probing a candidate product choice before committing it. */
export interface ProductRefusal {
    item: ItemRef;
    reason: 'route' | 'rate' | 'missing' | 'error';
    message?: string;
}

/** Prompt shown when a build or chosen section has more than one end product and none is chosen. */
export function needsProductChoiceText(in_section: boolean): string {
    return in_section
        ? 'This section has more than one product. Choose what to clock.'
        : 'This build has more than one product. Choose what to clock.';
}

/** Note shown under an unavailable product option in Choose what to clock. */
export function productUnavailableNote(reason: 'route' | 'rate' | 'missing', in_section: boolean): string {
    if (reason === 'route' || reason === 'rate') return PRODUCT_UNAVAILABLE[reason];
    return in_section
        ? 'This product cannot be cut out of this section.'
        : 'This product cannot be cut out of this build.';
}

/** Alert shown under Choose what to clock when probing a candidate product fails. */
export function productRefusalText(
    refusal: ProductRefusal,
    itemLabel: (item: ItemRef | string) => string,
    in_section: boolean,
): string {
    const name = itemLabel(refusal.item);
    if (refusal.reason === 'route' || refusal.reason === 'rate') {
        return `${name}: ${PRODUCT_UNAVAILABLE[refusal.reason]}`;
    }
    if (refusal.reason === 'error') {
        const detail = refusal.message?.trim().replace(/\.+$/, '');
        return detail ? `${name} could not be checked: ${detail}.` : `${name} could not be checked.`;
    }
    return in_section
        ? `${name} cannot be cut out of this section.`
        : `${name} cannot be cut out of this build.`;
}

/** Blocking problem text when an edit makes an already chosen product impossible. */
export function productProblemText(
    problem: ProductProblem,
    itemLabel: (item: ItemRef | string) => string,
): string {
    const name = itemLabel(problem.item);
    if (problem.reason === 'route') {
        return `Chosen product ${name} is no longer possible: the section cannot keep the product’s route. Choose what to clock.`;
    }
    if (problem.reason === 'rate') {
        return `Chosen product ${name} is no longer possible: the section has no positive rate for this product. Choose what to clock.`;
    }
    return problem.in_section
        ? `Chosen product ${name} is no longer in this section. Choose what to clock.`
        : `Chosen product ${name} is no longer in this build. Choose what to clock.`;
}
