import type { EntityOf } from '../model/entities';
import { ModuleSlotsEditor } from '../modules/ModuleSlotsEditor';

/** Module slot editor rendered inside mining drill settings. */
export function DrillModuleSettingsSlot({ entity }: { entity: EntityOf<'drill'> }) {
    return <ModuleSlotsEditor entity={entity} />;
}
