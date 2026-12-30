/**
 * The copies step: a build of equal copies written out one by one is planned as one big unit, and the searches then choose for every
 * machine of every copy. Here one copy is cut out (`equalCopiesOf`), planned alone by the whole generation, and its clocks are put on
 * every copy. The pairing is loose and the one copy knows nothing of the belts the copies drop onto, so its clock is a proposal: each is
 * judged on the whole build as every listed clock is, and one that is unstable there or misses the rate is not listed.
 */
import type { Config } from "../../config";
import { equalCopiesOf } from "../../config/repeated-unit-conversion";
import type { RegionLift } from "../candidates/region-lift";
import type { CutToLift } from "./region-layer";

/** One copy of the build and the lift of its clocks onto every copy; null where the build has no equal copies */
export function copiesCutOf(whole: Config): CutToLift | null {
    const copies = equalCopiesOf(whole);
    if (copies === null) return null;
    const { count, one_copy, partners } = copies;
    const imageIn = (key: string, k: number): string | null => partners[key]?.[k] ?? null;
    const clocked = Object.keys(partners).filter(key => /^(inserter|drill):/.test(key));
    const takersIn = (k: number): string[] => clocked.map(key => partners[key][k]);
    const onEveryCopy = <T>(own: Iterable<readonly [string, T]>, copyOf: (value: T) => T): [string, T][] =>
        [...own].flatMap(([key, value]) => (partners[key] ?? []).map((to): [string, T] => [to, copyOf(value)]));
    const lift: RegionLift["lift"] = (windows, left_open = new Map()) => ({
        windows: Object.fromEntries(onEveryCopy(Object.entries(windows), own => own.map(range => ({ ...range })))),
        left_open: new Map(onEveryCopy(left_open, reason => reason)), code: "lifted",
    });
    const regions = Array.from({ length: count }, (_, k) => ({ key: `copy:${k + 1}`, nodes: [], arms: takersIn(k) }));
    return { cut: one_copy, region: regions[0].key, count,
        lift: { orbit: { group: "copies", anchor: [], regions, maps: [] }, solved: 0, imageIn, lift, takersIn, shared_anchor_machine: false } };
}
