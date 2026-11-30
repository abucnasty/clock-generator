import type { PastedBlueprint } from '../worker/types';
import type { RegionTints } from './layoutRegions';
import { pictureOf } from './questionLayoutFeed';
import { pictureKeyOf } from './selectionIds';

/** The fill of each part on the picture, in the shape of the region tints; the picture is always the whole paste's */
export interface PartTints extends RegionTints {
    /** The numbers (from 1) of the parts the selection holds a unit of */
    picked: ReadonlySet<number>;
}

/**
 * Which part each entity of a unit is in, by the key the whole paste's picture gives it. The number of a part is its place in
 * the engine's list, from 1. A belt, a pole and an inserter that is in no unit stand between the parts and have no tint.
 */
export function partTintsOf(pasted: PastedBlueprint): PartTints {
    const picture = pictureOf(pasted);
    const of = new Map<string, number>();
    const numberOfPart = (key: number) => pasted.parts.findIndex(part => part.key === key) + 1;
    for (const unit of pasted.units) {
        const part = numberOfPart(unit.part);
        for (const number of [...unit.machines, ...unit.chests, ...unit.drills, ...unit.inserters]) {
            const key = pictureKeyOf(picture, number);
            if (key !== null) of.set(key, part);
        }
    }
    const taken = new Set(pasted.selection?.units ?? []);
    const picked = new Set(pasted.units.filter(unit => taken.has(unit.key)).map(unit => numberOfPart(unit.part)));
    return { of, twins: new Map(), count: pasted.parts.length, picked };
}
