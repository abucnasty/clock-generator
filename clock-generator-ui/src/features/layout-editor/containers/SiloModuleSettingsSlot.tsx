import type { EntityOf } from '../model/entities';
import { ModuleSlotsEditor } from '../modules/ModuleSlotsEditor';

/** Module slot editor rendered inside rocket silo settings. */
export function SiloModuleSettingsSlot({ entity }: { entity: EntityOf<'chest'> }) {
    return <ModuleSlotsEditor entity={entity} />;
}
