import {compressed} from "../../../committed-data.cjs";
import type {Recording} from "../../../../src/verification/recording";

/** What one inserter of a copy held, as [ticks since the last change, items held] one after the other, from sample 0 on */
type HeldChanges = number[];

export interface KeptCopy {
    /** By inserter ID of the config */
    held: Record<string, HeldChanges>;
}

export function heldChanges(held: readonly number[]): HeldChanges {
    const changes: number[] = [];
    let at = 0;
    held.forEach((count, sample) => {
        if (sample > 0 && count === held[sample - 1]) return;
        changes.push(sample - at, count);
        at = sample;
    });
    return changes;
}

/** The hands of every inserter of each copy. `copies`: the unit number of each inserter ID, as the harness found the copies */
export function keptCopies(recording: Pick<Recording, "inserters">, copies: readonly ReadonlyMap<number, number>[]): KeptCopy[] {
    const by_unit = new Map(recording.inserters.map(it => [it.unit_number, it]));
    return copies.map(copy => ({held: Object.fromEntries(Array.from(copy, ([id, unit]) => [id, heldChanges(by_unit.get(unit)!.samples.held_count)]))}));
}

/** The items an inserter put down in each whole window cycle of `period` ticks: what its hand lost from one sample to the next, in the cycle of the later sample */
export function movedPerWindowCycle(changes: HeldChanges, sample_count: number, period: number): number[] {
    const moved = Array.from({length: Math.floor(sample_count / period)}, () => 0);
    let at = 0, last = 0;
    for (let i = 0; i < changes.length; i += 2) {
        at += changes[i];
        const cycle = Math.floor(at / period);
        if (i > 0 && changes[i + 1] < last && cycle < moved.length) moved[cycle] += last - changes[i + 1];
        last = changes[i + 1];
    }
    return moved;
}

/** The most bytes of the packed recording: with the other run it has to stay under 250,000 */
const MOST_BYTES = 200_000;

/** The recording, without the hands of the inserters if it is too large with them; the packs of each copy stay */
export function fitting<T extends {copies: KeptCopy[]}>(recording: T, most_bytes = MOST_BYTES): T | Omit<T, "copies"> & {left_out: string} {
    if (compressed(JSON.stringify(recording)).byteLength <= most_bytes) return recording;
    const {copies: _, ...rest} = recording;
    return {...rest, left_out: "copies"};
}
