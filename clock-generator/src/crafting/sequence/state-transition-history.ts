import { itemLabel } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { chestName } from "../../common/entity-types";
import { Entity, EntityId, ReadableEntityRegistry } from "../../entities";
import { DrillStatus, InserterStatus, MachineStatus } from "../../state/entity-status";
import type { CompactEntityStateTransitions, HistoryEntityEnd } from "./compact-history";

/**
 * Union type representing any entity status
 */
export type EntityStatus = InserterStatus | MachineStatus | DrillStatus;

/**
 * Entity type discriminator for state transitions
 */
export type StateTransitionEntityType = 'inserter' | 'machine' | 'drill';

export function describedEntity(entity: Entity, entity_id: EntityId, entity_registry: ReadableEntityRegistry):
    Pick<CompactEntityStateTransitions, "entity_id" | "label" | "source" | "sink" | "items"> {
    let label: string;
    let source: HistoryEntityEnd | undefined;
    let sink: HistoryEntityEnd | undefined;
    let items: ItemRef[] = [];

    if (Entity.isInserter(entity)) {
        label = `Inserter ${entity_id.number}`;

        const source_entity = entity_registry.getEntityById(entity.source.entity_id);
        const sink_entity = entity_registry.getEntityById(entity.sink.entity_id);

        source = {
            entity_id: entity.source.entity_id.id,
            entity_type: entity.source.entity_id.type,
            label: source_entity ? getEntityLabel(source_entity) : entity.source.entity_id.id,
        };
        sink = {
            entity_id: entity.sink.entity_id.id,
            entity_type: entity.sink.entity_id.type,
            label: sink_entity ? getEntityLabel(sink_entity) : entity.sink.entity_id.id,
        };

        // Get items from inserter filters, or from source/sink if available
        if (entity.filtered_items && entity.filtered_items.size > 0) {
            items = Array.from(entity.filtered_items);
        } else if (source_entity && Entity.isMachine(source_entity)) {
            items = [source_entity.output.item_name];
        } else if (sink_entity && Entity.isMachine(sink_entity)) {
            items = Array.from(sink_entity.inputs.keys());
        }
    } else if (Entity.isMachine(entity)) {
        label = `Machine ${entity_id.number} (${entity.metadata.recipe.name})`;
        items = [entity.output.item_name];
    } else if (Entity.isDrill(entity)) {
        label = `Drill ${entity_id.number} (${itemLabel(entity.item.name)})`;
        items = [entity.item.name];

        const target_entity = entity_registry.getEntityById(entity.sink_id);
        sink = {
            entity_id: entity.sink_id.id,
            entity_type: entity.sink_id.type,
            label: target_entity ? getEntityLabel(target_entity) : entity.sink_id.id,
        };
    } else {
        label = entity_id.id;
    }
    return { entity_id: entity_id.id, label, source, sink, items };
}

function getEntityLabel(entity: Entity): string {
    if (Entity.isMachine(entity)) {
        return `Machine ${entity.entity_id.number} (${entity.metadata.recipe.name})`;
    }
    if (Entity.isBelt(entity)) {
        return `Belt ${entity.entity_id.number}`;
    }
    if (Entity.isDrill(entity)) {
        return `Drill ${entity.entity_id.number} (${itemLabel(entity.item.name)})`;
    }
    if (Entity.isInserter(entity)) {
        return `Inserter ${entity.entity_id.number}`;
    }
    if (Entity.isChest(entity)) {
        return chestName(entity.chest_type, entity.entity_id.number);
    }
    return entity.entity_id.id;
}
