import { Entity, EntityWithId } from "../components";

export function entityWithId(entity: Entity, id: number): EntityWithId {

    const properties_only = JSON.stringify(entity);
    const reparsed_entity: Entity = JSON.parse(properties_only);

    return {
        ...reparsed_entity,
        entity_number: id,
    }
}