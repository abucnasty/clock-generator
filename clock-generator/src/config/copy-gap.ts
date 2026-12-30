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

type Point = { x: number; y: number };
/** A way to cut the units into copies: how many, and the even step from each copy to the next, null where there is none */
export type CopyCut = { count: number; step: Point | null };

const nameOf = ({ x, y }: Point): string => `${x.toFixed(3)},${y.toFixed(3)}`;
const hasPlaces = (units: readonly { places: Place[] }[]): boolean => units.every(unit => unit.places.every(place => place.at !== undefined));
/** The units with their upper left corners, from left to right, then downwards, so that the order they are listed in does not count */
const standing = <Unit extends { places: Place[] }>(group: readonly Unit[]) => group
    .map(unit => ({ unit, x: Math.min(...unit.places.map(place => place.at!.x)), y: Math.min(...unit.places.map(place => place.at!.y)) }))
    .sort((a, b) => a.x - b.x || a.y - b.y);

/**
 * The units of the first copy, then those one step on, and so on: each line of units that stand a step apart is cut into blocks
 * of `count`. Null, at the first line that does not come out even, where they do not stand so
 */
function inBlocks<Unit>(units: readonly (Point & { unit: Unit })[], at: ReadonlyMap<string, Unit>, step: Point, count: number): Unit[] | null {
    if (at.size !== units.length) return null;
    const copies: Unit[][] = Array.from({ length: count }, () => []);
    const unitAt = ({ x, y }: Point, steps: number): Unit | undefined => at.get(nameOf({ x: x + steps * step.x, y: y + steps * step.y }));
    for (const head of units) {
        if (unitAt(head, -1) !== undefined) continue;
        let length = 0;
        for (let unit: Unit | undefined = head.unit; unit !== undefined; unit = unitAt(head, ++length)) copies[length % count].push(unit);
        if (length % count !== 0) return null;
    }
    return copies.flat();
}
const byPlace = <Unit>(units: readonly (Point & { unit: Unit })[]): Map<string, Unit> => new Map(units.map(it => [nameOf(it), it.unit]));

/** The ways to cut groups of equal units into copies: by the shortest even step, most copies first, and last all of them without one */
export function* copyCuts<Unit extends { places: Place[] }>(groups: ReadonlyMap<string, Unit[]>, multiplicity: number): Generator<CopyCut> {
    const counts = Array.from({ length: multiplicity - 1 }, (_, at) => multiplicity - at).filter(count => multiplicity % count === 0);
    if (hasPlaces([...groups.values()].flat())) {
        const placed = [...groups.values()].map(standing).map(units => ({ units, at: byPlace(units) })).sort((a, b) => a.units.length - b.units.length);
        // every unit is one step from its partner in a neighboring copy, so the steps from the first unit are all there can be
        const [first, ...others] = placed[0]?.units ?? [];
        const steps = others.map(({ x, y }) => ({ x: x - first.x, y: y - first.y })).sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y) || a.y - b.y);
        for (const count of counts) {
            const step = steps.find(it => placed.every(({ units, at }) => inBlocks(units, at, it, count) !== null));
            if (step !== undefined) yield { count, step };
        }
    }
    if (multiplicity > 1) yield { count: multiplicity, step: null };
}

/** Puts the units of each group in the order of the copies of the cut, or from left to right where it has no step */
export function lineUp<Unit extends { places: Place[] }>(groups: Map<string, Unit[]>, { count, step }: CopyCut): void {
    if (!hasPlaces([...groups.values()].flat())) return;
    for (const [key, group] of groups) {
        const units = standing(group);
        groups.set(key, (step && inBlocks(units, byPlace(units), step, count)) ?? units.map(it => it.unit));
    }
}
