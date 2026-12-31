import type { LayoutBuild } from 'clock-generator/browser';
import { burnsFuel } from '@/utils/machinePrototype';
import type { CraftingMachineData } from '@/worker/types';
import type { EditorEntity, SettingsKind } from './entities';
import { recordsIn } from './statements';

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

/** The value that the user set, `undefined` where the calculated one counts */
export const overrideValueOf = ({ stated }: EditorEntity, name: OverrideName): unknown => (stated as Partial<Record<OverrideName, unknown>>)[name];

/** Whether a stated override actually affects this entity's prototype (energy consumption only affects modelled burners). */
const appliesTo = (entity: EditorEntity, name: OverrideName, crafting_machines?: CraftingMachineData): boolean =>
    name !== 'energy_consumption_bonus' || entity.kind !== 'machine' || crafting_machines === undefined
    || crafting_machines.machines.length === 0 || burnsFuel({ prototype: entity.prototype }, crafting_machines);

/** What the user set in place of a calculated value, in the order of the fields */
export const overridesOf = (entity: EditorEntity, crafting_machines?: CraftingMachineData): readonly OverrideInfo[] =>
    (OVERRIDES[entity.kind] ?? []).filter(({ name }) => overrideValueOf(entity, name) !== undefined && appliesTo(entity, name, crafting_machines));

/** The build with the calculated values of some entities in place of those that the user set */
export function withoutOverrides(build: LayoutBuild, entities: readonly EditorEntity[], crafting_machines?: CraftingMachineData): LayoutBuild {
    const changed = new Map(entities.map(entity => [entity.entity_number, new Set<string>(overridesOf(entity, crafting_machines).map(({ name }) => name))]));
    return { ...build, entities: recordsIn(build).map(record => {
        const set = changed.get(record.entity_number);
        if (set === undefined) return record;
        const { overrides = {}, ...rest } = record;
        const kept = Object.entries(overrides).filter(([name]) => !set.has(name));
        const others = Object.entries(rest).filter(([name]) => !set.has(name));
        return Object.fromEntries(kept.length === 0 ? others : [...others, ['overrides', Object.fromEntries(kept)]]);
    }) } as LayoutBuild;
}

/** The element of an override's field, which the count of overrides leads to */
export const overrideFieldId = (name: OverrideName): string => `layout-override-${name}`;
