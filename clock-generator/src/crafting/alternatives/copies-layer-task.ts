/**
 * The copies step as a task (copies-layer.ts): where the build is equal copies written out one by one, one copy is planned and its
 * clock is judged on the whole build. It runs after Coordinated Sources and before the region step, whatever clock is on offer: on
 * several copies planned as one unit the searches settle on a clock that a stable one of a single copy can beat. Light, as the
 * task of the region step is: what it is given is the same (`RegionLayerInput`).
 */
import type { BuildRegions } from "../graph/build-regions";
import type { ClockAlternativeTask } from "./alternatives-types";

/** The maker slot of the copies step: its seconds and ticks, the generation of the one copy included */
export const COPIES_LAYER_MAKER = "copies-layer";
export const COPIES_LAYER_LABEL = "One copy's clock on every copy";

/** The task of the copies step, where the detection found two or more equal copies, else null */
export function copiesLayerTaskOf(context: { regions?: BuildRegions }): ClockAlternativeTask | null {
    return context.regions?.equal_copies === undefined ? null
        : { id: COPIES_LAYER_MAKER, label: COPIES_LAYER_LABEL, only_when_needed: false, copies_layer: true };
}
