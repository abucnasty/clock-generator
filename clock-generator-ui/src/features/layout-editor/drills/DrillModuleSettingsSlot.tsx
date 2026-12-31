import type { EntityOf } from '../model/entities';

/** Placeholder inside mining drill settings for editing installed modules. */
export function DrillModuleSettingsSlot({ entity: _entity }: { entity: EntityOf<'drill'> }) {
    void _entity;
    return null;
}
