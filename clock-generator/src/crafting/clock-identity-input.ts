import type { FactorioBlueprint, FactorioBlueprintFile } from "../blueprints/blueprint";
import type { ClockSchedule } from "./blueprint";

/** The blueprint and schedule that determine the behavior of an exported clock. */
export function clockIdentityInput(clock: { blueprint: FactorioBlueprint; schedule: ClockSchedule }) {
    const { label, description, ...rest } = clock.blueprint;
    const blueprint = {
        ...rest,
        entities: rest.entities.map(({ player_description, tags, ...entity }: typeof rest.entities[number] & { tags?: unknown }) => entity),
    };
    return { blueprint: { blueprint } as FactorioBlueprintFile, schedule: clock.schedule };
}
