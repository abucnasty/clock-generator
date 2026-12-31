import { burnsFuel } from '@/utils/machinePrototype';
import type { CraftingMachineData } from '@/worker/types';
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

/** True when a stored enable-control value is the default `AUTO` mode (not an override). */
export const isAutoEnableRule = (value: unknown): boolean =>
    typeof value === 'object' && value !== null && (value as { mode?: unknown }).mode === 'AUTO';

/** The value that the user set, `undefined` where the calculated one counts (`AUTO` enable rules are not overrides). */
export const overrideValueOf = ({ stated }: EditorEntity, name: OverrideName): unknown => {
    const value = (stated as Partial<Record<OverrideName, unknown>>)[name];
    return name === 'enable_control' && isAutoEnableRule(value) ? undefined : value;
};

/** Whether a stated override actually affects this entity's prototype (energy consumption only affects modelled burners). */
const appliesTo = (entity: EditorEntity, name: OverrideName, crafting_machines?: CraftingMachineData): boolean => {
    if (name === 'energy_consumption_bonus' && entity.kind === 'machine' && crafting_machines !== undefined
        && crafting_machines.machines.length > 0 && !burnsFuel({ prototype: entity.prototype }, crafting_machines)) {
        return false;
    }
    return true;
};

/** What the user set in place of a calculated value, in the order of the fields. Saved unused overrides stay here so Reset remains reachable. */
export const overridesOf = (entity: EditorEntity, crafting_machines?: CraftingMachineData): readonly OverrideInfo[] =>
    (OVERRIDES[entity.kind] ?? []).filter(({ name }) => overrideValueOf(entity, name) !== undefined && appliesTo(entity, name, crafting_machines));

/** The element of an override's field, which the count of overrides leads to */
export const overrideFieldId = (name: OverrideName): string => `layout-override-${name}`;
