import type { FactorioBlueprint, FactorioBlueprintFile } from "../../blueprints/blueprint";
import { sha256 } from "../../common/sha256";
import type { ClockSchedule } from "../installation";

/** An exported clock: `result.subtick ?? result` of a generation, or anything with its blueprint and schedule */
interface ExportedClock {
    blueprint: FactorioBlueprint;
    schedule: ClockSchedule;
}

/**
 * What a clock does, for the hashes that pin it (the blast, the controls files and their generation tests): the blueprint
 * as the game builds it, without the text a player reads (the label, the descriptions) or the generator's metadata (the
 * entities' tags), and the schedule. Changing a description or releasing a new version leaves it as it is; changing a
 * condition, an output, a wire or the schedule changes it.
 */
export function clockIdentity(clock: ExportedClock): { blueprint: FactorioBlueprintFile; schedule: ClockSchedule } {
    const { label, description, ...rest } = clock.blueprint;
    const blueprint = {
        ...rest,
        entities: rest.entities.map(({ player_description, tags, ...entity }: typeof rest.entities[number] & { tags?: unknown }) => entity),
    };
    return { blueprint: { blueprint } as FactorioBlueprintFile, schedule: clock.schedule };
}

/**
 * The hash that names a clock in Node and on the page: the sha256 of its identity as JSON. It never reads the encoded blueprint
 * string, whose bytes depend on the compression library, so another version of Node or of the page's library gives the same hash.
 */
export function clockHash(clock: ExportedClock): string {
    return sha256(JSON.stringify(clockIdentity(clock)));
}
