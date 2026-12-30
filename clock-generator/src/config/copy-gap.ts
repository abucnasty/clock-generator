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
 * Puts the units of each group in the order of the copies as they stand, where one even step leads from every unit of a copy to
 * the same unit of the next one and the order they are listed in gives none. The shortest such step counts, from left to right
 * (then downwards). Where there is none it leaves the groups as they are.
 */
export function orderByPlace<Unit extends { places: Place[] }>(groups: Map<string, Unit[]>, multiplicity: number): void {
    if (copyOffsetOf(groups.values(), multiplicity) !== undefined) return;
    if ([...groups.values()].some(group => group.some(unit => unit.places.some(place => place.at === undefined)))) return;
    const corner = ({ places }: Unit): Step => ({ x: Math.min(...places.map(place => place.at!.x)), y: Math.min(...places.map(place => place.at!.y)) });
    const [first, ...others] = [...groups.values()].reduce((least, group) => group.length < least.length ? group : least).map(corner);
    const steps = others.map(at => ({ x: at.x - first.x, y: at.y - first.y }))
        .map(({ x, y }) => x < 0 || (x === 0 && y < 0) ? { x: -x, y: -y } : { x, y }).sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
    // the first unit is some copy's and its partner in the next one is among the others, so every possible step is tried
    for (const step of steps) {
        const rows = new Map<string, Unit[]>();
        for (const [key, group] of groups) {
            const row = inSteps(group, corner, step, multiplicity);
            if (row === null) break;
            rows.set(key, row);
        }
        if (rows.size < groups.size || copyOffsetOf(rows.values(), multiplicity) === undefined) continue;
        rows.forEach((row, key) => groups.set(key, row));
        return;
    }
}

type Step = { x: number; y: number };

/** The units of the first copy, then those one step on, and so on; null where some unit is in no line of exactly `count` such steps */
function inSteps<Unit>(units: readonly Unit[], cornerOf: (unit: Unit) => Step, step: Step, count: number): Unit[] | null {
    const nameOf = (at: Step, steps: number): string => `${(at.x + steps * step.x).toFixed(3)},${(at.y + steps * step.y).toFixed(3)}`;
    const standing = new Map(units.map(unit => [nameOf(cornerOf(unit), 0), unit]));
    const heads = units.filter(unit => !standing.has(nameOf(cornerOf(unit), -1)));
    const copies = Array.from({ length: count }, (_, at) => heads.map(head => standing.get(nameOf(cornerOf(head), at))));
    const row = copies.flat().filter(unit => unit !== undefined);
    return standing.size === units.length && heads.length * count === units.length && new Set(row).size === units.length ? row : null;
}
