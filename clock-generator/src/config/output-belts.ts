/**
 * Source of truth: on which of the belts that the output inserters of a product drop it onto it leaves the build. A belt that the build
 * takes the product from is none, unless the product's lane on it states an infinite end. Where that leaves no belt, all of them
 * are, but where the product leaves the build another way (`leaves_elsewhere`).
 */
export function outputBeltsOf<T>(belts: readonly T[], isTakenFrom: (belt: T) => boolean, isEndless: (belt: T) => boolean, leaves_elsewhere = false): readonly T[] {
    const outputs = belts.filter(belt => !isTakenFrom(belt) || isEndless(belt));
    return outputs.length > 0 || leaves_elsewhere ? outputs : belts;
}
