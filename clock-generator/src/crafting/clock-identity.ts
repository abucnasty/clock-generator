import { FactorioBlueprint } from "../blueprints/blueprint";
import { encodeBlueprintFile } from "../blueprints/serde";
import { ClockSchedule } from "./installation";
import { clockIdentityInput } from "./clock-identity-input";

/**
 * What a clock does, for the hashes that pin it (the blast, the controls files and their generation tests): the blueprint
 * as the game builds it, without the text a player reads (the label, the descriptions) or the generator's metadata (the
 * entities' tags), and the schedule. Changing a description or releasing a new version leaves it as it is; changing a
 * condition, an output, a wire or the schedule changes it.
 */
export interface ClockIdentity {
    /** The stripped blueprint, encoded as a blueprint string */
    blueprint: string;
    schedule: ClockSchedule;
}

/** The identity of an exported clock: `result.subtick ?? result` of a generation, or anything with its blueprint and schedule */
export function clockIdentity(clock: { blueprint: FactorioBlueprint; schedule: ClockSchedule }): ClockIdentity {
    const { blueprint, schedule } = clockIdentityInput(clock);
    return { blueprint: encodeBlueprintFile(blueprint), schedule };
}
