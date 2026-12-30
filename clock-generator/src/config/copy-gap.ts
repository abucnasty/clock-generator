/** Where a member of a copy stands, with its kind: a machine, chest or drill, or an inserter */
export type Place = { kind: string; at: { x: number; y: number } | undefined };

/**
 * Where the next copy stands from the one before it: the same step from every member of a copy to its counterpart in the
 * next. The members of a copy, from every unit of every group, are paired by kind and then by place (x, then y), not by the
 * order they are listed in: a copy moved along keeps that order, so a copy listed in another order (one that is symmetric
 * inside, listed from the other side) still pairs. None when a member has no place or the steps differ, as between copies
 * mirrored against each other.
 */
export function copyOffsetOf(groups: Iterable<{ places: Place[] }[]>, multiplicity: number): { x: number; y: number } | undefined {
    const copies: Place[][] = Array.from({ length: multiplicity }, () => []);
    for (const group of groups) {
        const step = group.length / multiplicity;
        group.forEach((unit, index) => copies[Math.floor(index / step)].push(...unit.places));
    }
    if (copies.some(copy => copy.some(member => member.at === undefined))) return undefined;
    const sorted = copies.map(copy => [...copy].sort((a, b) => a.kind.localeCompare(b.kind) || a.at!.x - b.at!.x || a.at!.y - b.at!.y));
    let offset: { x: number; y: number } | undefined;
    for (let copy = 1; copy < multiplicity; copy++) {
        const before = sorted[copy - 1], after = sorted[copy];
        for (let member = 0; member < before.length; member++) {
            const a = before[member].at!, b = after[member].at!;
            const moved = { x: Number((b.x - a.x).toFixed(6)), y: Number((b.y - a.y).toFixed(6)) };
            if (offset === undefined) offset = moved;
            else if (offset.x !== moved.x || offset.y !== moved.y) return undefined;
        }
    }
    return offset !== undefined && (offset.x !== 0 || offset.y !== 0) ? offset : undefined;
}

/**
 * Puts the units of each group in the order in which they stand (x, then y), where the copies have an even gap in that order
 * and none in the order they are listed in. Else it leaves the groups as they are.
 */
export function orderByPlace<Unit extends { places: Place[] }>(groups: Map<string, Unit[]>, multiplicity: number): void {
    if (copyOffsetOf(groups.values(), multiplicity) !== undefined) return;
    if ([...groups.values()].some(group => group.some(unit => unit.places.some(place => place.at === undefined)))) return;
    const corner = ({ places }: Unit, axis: 'x' | 'y'): number => Math.min(...places.map(place => place.at![axis]));
    const placed = new Map([...groups].map(([key, group]) => [key, [...group].sort((a, b) => corner(a, 'x') - corner(b, 'x') || corner(a, 'y') - corner(b, 'y'))]));
    if (copyOffsetOf(placed.values(), multiplicity) !== undefined) placed.forEach((group, key) => groups.set(key, group));
}
