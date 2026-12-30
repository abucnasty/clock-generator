import { setEntityAdditions, setValues, type EntityAdditionPatch, type LayoutEdit } from 'clock-generator/light';
import type { LayoutBuild } from 'clock-generator/browser';
import type { EditorEntity, SettingsKind } from './entities';

/**
 * The values that the clock generator calculates and a user can set in their place. An answer to a question of the import is
 * none, nor is what the blueprint holds because the game asks for it, as a recipe.
 */
export type OverrideName = 'crafting_speed' | 'productivity' | 'energy_consumption_bonus' | 'speed_bonus' | 'enable_control' | 'override_stack_size';

interface OverrideInfo { name: OverrideName; label: string; /** The key of the settings tab that has its field */ tab: string }

const SPEED: OverrideInfo = { name: 'crafting_speed', label: 'Crafting speed', tab: 'general' };
const PRODUCTIVITY: OverrideInfo = { name: 'productivity', label: 'Productivity', tab: 'general' };
const ENABLED: OverrideInfo = { name: 'enable_control', label: 'Enabled', tab: 'general' };
const OVERRIDES: Readonly<Partial<Record<SettingsKind, readonly OverrideInfo[]>>> = {
    machine: [PRODUCTIVITY, SPEED, { name: 'energy_consumption_bonus', label: 'Energy consumption', tab: 'general' }],
    drill: [PRODUCTIVITY, { name: 'speed_bonus', label: 'Speed bonus', tab: 'general' }, ENABLED],
    inserter: [ENABLED, { name: 'override_stack_size', label: 'Hand size', tab: 'general' }],
    // a rocket silo
    chest: [PRODUCTIVITY, SPEED],
};

const isInBlueprint = (name: OverrideName) => name === 'override_stack_size';

/** The value that the user set, `undefined` where the calculated one counts */
export function overrideValueOf(build: LayoutBuild, { entity_number, entity }: EditorEntity, name: OverrideName): unknown {
    if (name === 'override_stack_size') return entity.override_stack_size;
    return build.additions?.entities?.[entity_number]?.[name];
}

/** What the user set in place of a calculated value, in the order of the fields */
export function overridesOf(build: LayoutBuild, entity: EditorEntity): readonly OverrideInfo[] {
    return (OVERRIDES[entity.kind] ?? []).filter(({ name }) => overrideValueOf(build, entity, name) !== undefined);
}

/** Sets a value in place of the calculated one; `undefined` takes the calculated one again */
export function overrideEdit(entity_number: number, name: OverrideName, value: unknown): LayoutEdit {
    return isInBlueprint(name) ? setValues([entity_number], { [name]: value } as Parameters<typeof setValues>[1]) : setEntityAdditions([entity_number], { [name]: value } as EntityAdditionPatch);
}

/** The element of an override's field, which the count of overrides leads to */
export const overrideFieldId = (name: OverrideName): string => `layout-override-${name}`;
