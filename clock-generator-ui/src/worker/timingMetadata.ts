import type { CompactEntityStateTransitions, SerializableTransferHistory } from 'clock-generator/browser';
import { ItemSet, type ItemRef } from 'clock-generator/light';
import type { ClockAlternativeView } from './resultTypes';

export interface TimingMetadata {
    entities: Pick<CompactEntityStateTransitions, 'entity_id' | 'entity_type' | 'source' | 'sink' | 'items'>[];
    /** Actual items for pickups with an exclusion filter. Keep them separate from configured items. */
    transferred: { entity_id: string; items: ItemRef[] }[];
}

function transferredItems(history: SerializableTransferHistory) {
    return history.entities.map(({ entity_id, transfers }) => ({
        entity_id, items: [...new ItemSet(transfers.map(transfer => transfer.item_name))],
    }));
}

/** Only the labels and distinct items are needed before the blueprint replay arrives. */
export function timingMetadata(entities: CompactEntityStateTransitions[], transfers: SerializableTransferHistory): TimingMetadata {
    return {
        entities: entities.map(({ entity_id, entity_type, source, sink, items }) => ({ entity_id, entity_type, source, sink, items })),
        transferred: transferredItems(transfers),
    };
}

/** Older saved clocks still carry the original histories. */
export function timingEntitiesOf(clock: ClockAlternativeView): TimingMetadata['entities'] {
    return clock.timing?.entities ?? clock.stateTransitionHistory?.entities ?? [];
}

export function transferredItemsOf(clock: ClockAlternativeView): TimingMetadata['transferred'] {
    return clock.timing?.transferred ?? (clock.transferHistory ? transferredItems(clock.transferHistory) : []);
}
