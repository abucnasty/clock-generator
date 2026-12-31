import type { EntityOf } from '../model/entities';

/** Placeholder inside rocket silo settings for editing installed modules. */
export function SiloModuleSettingsSlot({ entity: _entity }: { entity: EntityOf<'chest'> }) {
    void _entity;
    return null;
}
