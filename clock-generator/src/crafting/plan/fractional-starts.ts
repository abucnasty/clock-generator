import type Fraction from '../../data-types/fraction';
import type { OutputCyclePlan } from '../sequence/cycle/output-cycle';

// The output swings a cycle the machines of a plan's run make, as fractional swings plan them; no serialized field
export const fractional_starts = new WeakMap<OutputCyclePlan, Fraction>();

/**
 * The output swings a cycle the output machines of the run a plan was made in make before they block, before any count
 * is forced or made whole and without the belts backed up: where the "Euclidean Swings" alternative's first plan of
 * the build starts. Undefined for a plan made in no run (a target that counts an item destroyed, or arithmetic alone).
 */
export function fractionalStartOf(output_cycle_plan: OutputCyclePlan): Fraction | undefined {
    return fractional_starts.get(output_cycle_plan);
}

/**
 * Sets what `fractionalStartOf` reads of a plan made from data rather than by a run here (a run answered by the core: its
 * `plan_marks.fractional_start`). A plan a run here made has it set already.
 */
export function setFractionalStart(output_cycle_plan: OutputCyclePlan, start: Fraction): void {
    fractional_starts.set(output_cycle_plan, start);
}
