import { same } from '../buildChanges';
import type { BeltFormData, BeltLaneFormData, ChestFormData, ConfigFormData, DrillFormData, InserterFormData, MachineFormData } from './formData';

// Source of truth for the fields of a row that an edit may change while the build still matches its pasted blueprint.
// Any other field marks the build as changed, also one that a row gets later. The fields with an underscore are the form's own.
const MACHINE_FIELDS = ['_prototype_source'] satisfies (keyof MachineFormData)[];
const INSERTER_FIELDS = ['filters', 'filter_mode'] satisfies (keyof InserterFormData)[];
const BELT_FIELDS = ['strategy'] satisfies (keyof BeltFormData)[];
// Only the export strategy has a consumption rate
const LANE_FIELDS = ['ingredient', 'supply_rate', 'lane_end', 'sharing', 'consumption_per_second'] satisfies (keyof BeltLaneFormData)[];
// A rocket silo's cargo removal says how the build is modelled: the silo in the blueprint is the same
const CHEST_FIELDS = ['_chest_settings', 'remove_cargo'] satisfies (keyof ChestFormData | 'remove_cargo')[];
const RULE_FIELDS = ['enable_control'] satisfies (keyof NonNullable<InserterFormData['overrides'] | DrillFormData['overrides']>)[];

function without(row: object, fields: readonly string[]): object {
    return Object.fromEntries(Object.entries(row).filter(([field]) => !fields.includes(field)));
}

/** A row without when it is enabled; a row with no other override is as one with none */
function withoutRule<T extends InserterFormData | DrillFormData>(row: T): T {
    const overrides = without(row.overrides ?? {}, RULE_FIELDS);
    return { ...row, overrides: Object.keys(overrides).length > 0 ? overrides : undefined };
}

/** What the form says of the blueprint's entities */
function blueprintPart(form: ConfigFormData): object {
    return {
        ...form,
        pasted_build: undefined,
        machines: form.machines.map(row => without(row, MACHINE_FIELDS)),
        inserters: form.inserters.map(row => without(withoutRule(row), INSERTER_FIELDS)),
        belts: form.belts.map(row => ({ ...without(row, BELT_FIELDS), lanes: row.lanes.map(lane => without(lane, LANE_FIELDS)) })),
        chests: form.chests.map(row => without(row, CHEST_FIELDS)),
        drills: form.drills && { ...form.drills, configs: form.drills.configs.map(withoutRule) },
    };
}

/** The edited form, its pasted blueprint marked as changed when the edit contradicts it. The mark stays through later edits. */
export function markPastedBuild(prev: ConfigFormData, next: ConfigFormData): ConfigFormData {
    if (next === prev || next.pasted_build === undefined || next.pasted_build.changed) return next;
    return same(blueprintPart(prev), blueprintPart(next)) ? next : { ...next, pasted_build: { ...next.pasted_build, changed: true } };
}
