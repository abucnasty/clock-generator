import { EntityType } from "./entity-type";

/**
 * The order of two entity keys ("inserter:3"): by kind, then by number, so "inserter:9" comes before "inserter:10".
 * Source of truth: wherever the order of entities can decide a clock, it is this one. The text of the keys would change
 * the order of two inserters where their numbers go from 9 to 10.
 */
export function compareEntityKeys(a: string, b: string): number {
    const [kind_a, number_a] = a.split(":"), [kind_b, number_b] = b.split(":");
    return kind_a.localeCompare(kind_b) || Number(number_a) - Number(number_b);
}

/**
 * An entity of the config: its type and its id there. `id` is the one string both make, as "inserter:3", for keys of
 * maps and records; read the type and number from the fields, not from that string.
 */
export class EntityId {

    public static forEntity(id: number, type: EntityType): EntityId {
        return new EntityId(`${type}:${id}`, type, id);
    }

    public static forBelt(id: number): EntityId {
        return this.forEntity(id, EntityType.BELT);
    }

    public static forInserter(id: number): EntityId {
        return this.forEntity(id, EntityType.INSERTER);
    }

    public static forMachine(id: number): EntityId {
        return this.forEntity(id, EntityType.MACHINE);
    }

    public static forDrill(id: number): EntityId {
        return this.forEntity(id, EntityType.DRILL);
    }

    public static forChest(id: number): EntityId {
        return this.forEntity(id, EntityType.CHEST);
    }

    public static isInserter(entity_id: EntityId): boolean {
        return entity_id.type === EntityType.INSERTER;
    }

    public static isBelt(entity_id: EntityId): boolean {
        return entity_id.type === EntityType.BELT;
    }

    public static isMachine(entity_id: EntityId): boolean {
        return entity_id.type === EntityType.MACHINE;
    }

    public static isDrill(entity_id: EntityId): boolean {
        return entity_id.type === EntityType.DRILL;
    }

    public static isChest(entity_id: EntityId): boolean {
        return entity_id.type === EntityType.CHEST;
    }

    private constructor(
        public readonly id: string,
        public readonly type: EntityType,
        /** The id of the entity in the config */
        public readonly number: number,
    ) { }

    compareTo(other: EntityId): number {
        return compareEntityKeys(this.id, other.id);
    }

    valueOf(): string {
        return this.id;
    }

    toString(): string {
        return this.id;
    }
}