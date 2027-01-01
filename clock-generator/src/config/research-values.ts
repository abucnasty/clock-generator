import type { InserterResearch } from "../data/factorio-data-types";
import type { ResearchBonuses } from "./research-block";

/** The most the game keeps of a bulk inserter's capacity bonus */
export const BULK_CAPACITY_MAX = 254;
/** The longest name of a research profile */
export const PROFILE_NAME_MAX = 60;

/** Research changes the hand by the bonus for the prototype's kind. */
export function researchedHand(base: number, bulk: boolean, bonuses: InserterResearch): number {
    return 1 + base + (bulk ? bonuses.bulk_inserter_capacity_bonus : bonuses.inserter_stack_size_bonus);
}

/** True when a stored inserter `override_stack_size` counts in the engine (values <= 0 are ignored). */
export const countsInserterHandOverride = (value: number | undefined): value is number =>
    value !== undefined && value > 0;

/** The largest belt stack the game supports */
export const MAX_BELT_STACK_SIZE = 4;

/** The game caps belt stacks at four items. */
export const laneStack = (bonuses: ResearchBonuses): number => Math.min(MAX_BELT_STACK_SIZE, 1 + bonuses.belt_stack_size_bonus);
