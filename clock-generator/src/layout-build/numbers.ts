/**
 * The number of each machine, drill, inserter, chest and belt of a saved build. A number depends only on the blueprint and on
 * the stored table: no answer, chosen section or setpoint is read here. So "Inserter 5" stays the same inserter, also while a
 * question is open. The rules are in docs/maintainer/layout-build-format.md.
 */
import type { FactorioData } from "../data/factorio-data-types";
import { DRILL_TYPES, idsDataOf, own } from "../import/assemble-data";
import type { BuildGeometry } from "../import/geometry-paths";
import { numbersMachine } from "../import/ids";
import type { ImportList, ImportNumbers } from "../import/outcome";
import type { BuildWorld, PlacedEntity } from "../import/world";

/** The highest number that a build stores, far below where whole numbers end */
export const HIGHEST_ROW_NUMBER = 1_000_000;

/** A table as a build stores it: a list or an entity can be missing */
export type StoredNumbers = Readonly<Partial<Record<ImportList, Readonly<Record<number, number>>>>>;

/** The entity numbers of what gets one number: one entity, or the pieces of a belt line */
type Numbered = readonly number[];

const byNumber = (a: number, b: number) => a - b;

/** Gives new numbers: the one after the highest so far, and after `HIGHEST_ROW_NUMBER` the lowest that is free */
function numberGiver(used: Iterable<number>): () => number {
    const taken = new Set(used);
    let highest = 0;
    for (const number of taken) highest = Math.max(highest, number);
    let free = 1;
    return () => {
        if (highest < HIGHEST_ROW_NUMBER) {
            taken.add(++highest);
            return highest;
        }
        while (taken.has(free)) free++;
        taken.add(free);
        return free;
    };
}

/**
 * The number of each entity of `things`. A stored number that several of them have stays with the one that has the lowest entity
 * number with it. Each takes the lowest number that it keeps, and one that keeps none gets a new one, in the order of `things`.
 */
function completed(things: readonly Numbered[], stored: Readonly<Record<number, number>>): Record<number, number> {
    const thing_of = new Map(things.flatMap(thing => thing.map(entity => [entity, thing] as const)));
    const owners = new Map<number, Numbered>();
    for (const entity of Object.keys(stored).map(Number).sort(byNumber)) {
        const thing = thing_of.get(entity);
        if (thing !== undefined && !owners.has(stored[entity])) owners.set(stored[entity], thing);
    }
    const kept = new Map<Numbered, number>();
    for (const [number, thing] of [...owners].sort(([a], [b]) => a - b)) if (!kept.has(thing)) kept.set(thing, number);
    const next = numberGiver(Object.values(stored));
    return Object.fromEntries(things.flatMap(thing => {
        const number = kept.get(thing) ?? next();
        return thing.map(entity => [entity, number]);
    }));
}

/**
 * The belt lines by first piece: those that items can get onto, then the others. An inserter, a drill, a recycler or a loader
 * touches a line, and a line that a touched one is connected to counts with it.
 */
function beltLinesOf(world: BuildWorld, { lines, pickups, landings }: BuildGeometry): Numbered[] {
    const line_of = new Map(lines.flatMap(line => line.pieces.map(piece => [piece, line] as const)));
    const neighbors = new Map<number, number[]>();
    for (const { entity_number, outputs } of world.pieces) for (const output of outputs) {
        neighbors.set(entity_number, [...neighbors.get(entity_number) ?? [], output]);
        neighbors.set(output, [...neighbors.get(output) ?? [], entity_number]);
    }
    const touched = new Set<number>();
    const open = [...[...pickups, ...landings].map(({ piece }) => piece), ...world.pieces.filter(({ kind }) => kind === "loader").map(piece => piece.entity_number)];
    for (let piece = open.pop(); piece !== undefined; piece = open.pop()) {
        const line = line_of.get(piece);
        if (line === undefined || touched.has(line.first)) continue;
        touched.add(line.first);
        open.push(...line.pieces.flatMap(member => neighbors.get(member) ?? []));
    }
    const sorted = [...lines].sort((a, b) => a.first - b.first);
    return [...sorted.filter(({ first }) => touched.has(first)), ...sorted.filter(({ first }) => !touched.has(first))].map(({ pieces }) => pieces);
}

/** The completed table: each entity that can be a row, or a piece of one, has its number, also while it has no row */
export function rowNumbersOf(world: BuildWorld, geometry: BuildGeometry, data: FactorioData, stored: StoredNumbers = {}): ImportNumbers {
    const { crafting_machines } = idsDataOf(data);
    const isMachine = ({ kind, name, prototype }: PlacedEntity) => {
        const row = own(crafting_machines, name);
        return kind === "machine" && prototype !== null && row !== undefined && numbersMachine({ ...row, type: prototype });
    };
    const single = (list: ImportList, belongs: (entity: PlacedEntity) => boolean) =>
        completed(world.entities.filter(belongs).map(({ entity_number }) => [entity_number]), stored[list] ?? {});
    return {
        machines: single("machines", isMachine),
        drills: single("drills", ({ prototype }) => prototype !== null && DRILL_TYPES.includes(prototype)),
        inserters: single("inserters", ({ prototype }) => prototype === "inserter"),
        belts: completed(beltLinesOf(world, geometry), stored.belts ?? {}),
        chests: single("chests", ({ kind }) => kind === "chest"),
    };
}
