import type { ItemRef } from 'clock-generator/light';

/** A stored product choice that the last read could not cut out (route/rate refusal or no longer made). */
export interface ProductProblem {
    item: ItemRef;
    reason: 'route' | 'rate' | 'missing';
    in_section: boolean;
    /** True when the problem appeared after an edit in the open page; false for a build just opened. */
    after_edit: boolean;
}

/** A product refusal returned when probing a candidate product choice before committing it. */
export interface ProductRefusal {
    item: ItemRef;
    reason: 'route' | 'rate' | 'missing' | 'error';
    message?: string;
}

const scopeOf = (in_section: boolean) => in_section ? 'this section' : 'this build';

/** Prompt shown when a build or chosen section has more than one product and none is chosen. */
export function needsProductChoiceText(
    in_section: boolean,
    typed_other_item?: ItemRef | null,
    itemLabel?: (item: ItemRef | string) => string,
): string {
    const base = in_section
        ? 'This section has more than one product.'
        : 'This build has more than one product.';
    if (typed_other_item != null && itemLabel !== undefined) {
        return `${base} Choose a product to keep its machines, then set Item back to ${itemLabel(typed_other_item)} if you want to clock it.`;
    }
    return `${base} Choose what to clock.`;
}

/** Note shown under Choose what to clock when Setpoint names a different item than the chosen product. */
export function clockedItemNote(
    clocked_item: ItemRef,
    chosen_product: ItemRef,
    itemLabel: (item: ItemRef | string) => string,
): string {
    return `Clocks ${itemLabel(clocked_item)} using the machines kept for ${itemLabel(chosen_product)}.`;
}

/** Status shown in the place of "Checking…" when an edit interrupts an in-flight product check. */
export function cancelledProductCheckText(
    item: ItemRef,
    itemLabel: (item: ItemRef | string) => string,
): string {
    return `The build changed while checking ${itemLabel(item)}. Choose a product again.`;
}

/** Note shown under an unavailable product option in Choose what to clock. */
export function productUnavailableNote(reason: 'route' | 'rate' | 'missing', in_section: boolean): string {
    const scope = scopeOf(in_section);
    if (reason === 'route') {
        return `Its route cannot be separated from the rest of ${scope}. Separate its belts or machines, or choose another product.`;
    }
    if (reason === 'rate') {
        return `${in_section ? 'This section' : 'This build'} makes no output of this product. Check its machines, or choose another product.`;
    }
    return `${in_section ? 'This section' : 'This build'} does not make this product. Choose another product.`;
}

/** Alert shown under Choose what to clock when probing a candidate product fails. */
export function productRefusalText(
    refusal: ProductRefusal,
    itemLabel: (item: ItemRef | string) => string,
    in_section: boolean,
): string {
    const name = itemLabel(refusal.item);
    const scope = scopeOf(in_section);
    if (refusal.reason === 'route') {
        return `${name} cannot be clocked on its own: its route cannot be separated from the rest of ${scope}. Separate its belts or machines, or choose another product.`;
    }
    if (refusal.reason === 'rate') {
        return `${name} cannot be clocked: ${scope} makes no output of it. Check its machines, or choose another product.`;
    }
    if (refusal.reason === 'error') {
        const detail = refusal.message?.trim().replace(/\.+$/, '');
        return detail ? `${name} could not be checked: ${detail}. Try choosing it again.` : `${name} could not be checked. Try choosing it again.`;
    }
    return `${name} is not made in ${scope}. Choose another product.`;
}

/** Blocking problem text when a stored product choice cannot be cut out. */
export function productProblemText(
    problem: ProductProblem,
    itemLabel: (item: ItemRef | string) => string,
): string {
    const name = itemLabel(problem.item);
    const scope = scopeOf(problem.in_section);
    if (problem.reason === 'route') {
        const lead = problem.after_edit
            ? `Chosen product ${name} is no longer possible:`
            : `Chosen product ${name} cannot be clocked on its own:`;
        return `${lead} its route cannot be separated from the rest of ${scope}. Separate its belts or machines, or choose another product.`;
    }
    if (problem.reason === 'rate') {
        const lead = problem.after_edit
            ? `Chosen product ${name} is no longer possible:`
            : `Chosen product ${name} cannot be clocked:`;
        return `${lead} ${scope} makes no output of it. Check its machines, or choose another product.`;
    }
    return problem.after_edit
        ? `Chosen product ${name} is no longer in ${scope}. Choose another product or clear the choice.`
        : `Chosen product ${name} is not in ${scope}. Choose another product or clear the choice.`;
}
