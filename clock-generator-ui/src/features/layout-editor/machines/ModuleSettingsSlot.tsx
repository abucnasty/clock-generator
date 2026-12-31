import type { EntityOf } from '../model/entities';

/** Placeholder inside machine Effects settings for editing installed modules. */
export function ModuleSettingsSlot({ entity: _entity }: { entity: EntityOf<'machine'> }) {
    void _entity;
    return null;
}
