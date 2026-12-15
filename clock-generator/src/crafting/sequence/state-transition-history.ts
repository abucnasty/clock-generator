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

        const sourceEntity = entity_registry.getEntityById(entity.source.entity_id);
        const sinkEntity = entity_registry.getEntityById(entity.sink.entity_id);

        source = {
            entity_id: entity.source.entity_id.id,
            entity_type: entity.source.entity_id.type,
            label: sourceEntity ? getEntityLabel(sourceEntity) : entity.source.entity_id.id,
        };
        sink = {
            entity_id: entity.sink.entity_id.id,
            entity_type: entity.sink.entity_id.type,
            label: sinkEntity ? getEntityLabel(sinkEntity) : entity.sink.entity_id.id,
        };

        // Get items from inserter filters, or from source/sink if available
        if (entity.filtered_items && entity.filtered_items.size > 0) {
            items = Array.from(entity.filtered_items);
        } else if (sourceEntity && Entity.isMachine(sourceEntity)) {
            items = [sourceEntity.output.item_name];
        } else if (sinkEntity && Entity.isMachine(sinkEntity)) {
            items = Array.from(sinkEntity.inputs.keys());
        }
    } else if (Entity.isMachine(entity)) {
        label = `Machine ${entity_id.number} (${entity.metadata.recipe.name})`;
        items = [entity.output.item_name];
    } else if (Entity.isDrill(entity)) {
        label = `Drill ${entity_id.number} (${itemLabel(entity.item.name)})`;
        items = [entity.item.name];

        const targetEntity = entity_registry.getEntityById(entity.sink_id);
        sink = {
            entity_id: entity.sink_id.id,
            entity_type: entity.sink_id.type,
            label: targetEntity ? getEntityLabel(targetEntity) : entity.sink_id.id,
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
