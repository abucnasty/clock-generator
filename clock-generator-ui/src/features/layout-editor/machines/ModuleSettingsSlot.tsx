import type { EntityOf } from '../model/entities';
import { ModuleSlotsEditor } from '../modules/ModuleSlotsEditor';

/** Module slot editor rendered inside machine Effects settings ("In this machine"). */
export function ModuleSettingsSlot({ entity }: { entity: EntityOf<'machine'> }) {
    return <ModuleSlotsEditor entity={entity} heading="Edit modules" />;
}
