import { chestName, type ChestType } from "./entity-types";
import { EntityType } from "../entities/entity-type";

export type LabelKind = Exclude<EntityType, typeof EntityType.FURNACE>;

const KIND_NAMES = {
    machine: "Machine",
    furnace: "Machine",
    inserter: "Inserter",
    belt: "Belt",
    drill: "Drill",
} as const;

/** A build entity by kind and config id, with a container's own name when its type is known. */
export function entityLabel(kind: EntityType, id: number, chestType?: ChestType): string {
    return kind === EntityType.CHEST ? chestName(chestType, id) : `${KIND_NAMES[kind]} ${id}`;
}
