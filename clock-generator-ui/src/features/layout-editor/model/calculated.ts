import type { LayoutBuild } from 'clock-generator/browser';
import { layoutForm } from '@/utils/configForm/layoutForm';
import type { LayoutRead } from '@/worker/layoutTypes';
import type { CraftingMachineData } from '@/worker/types';
import { editorEntitiesOf, type EditorEntity } from './entities';
import { overridesOf, withoutOverrides } from './overrides';

/** A build whose read gives the calculated values of some entities, which have others set in their place */
export interface CalculatedQuery {
    build: LayoutBuild;
    /** The same for two builds that differ in the overrides alone */
    key: string;
    /** The entities that have an override */
    overridden: ReadonlySet<number>;
}

/** What to read for the calculated values of these entities; null where their own rows have them */
export function calculatedQueryOf(build: LayoutBuild, entities: readonly EditorEntity[], crafting_machines?: CraftingMachineData): CalculatedQuery | null {
    const overridden = entities.filter(entity => overridesOf(entity, crafting_machines).length > 0);
    if (overridden.length === 0) return null;
    const asked = withoutOverrides(build, overridden, crafting_machines);
    const numbers = new Set(overridden.map(({ entity_number }) => entity_number));
    return { build: asked, key: JSON.stringify([[...numbers], asked]), overridden: numbers };
}

/** The rows that a read of the query gives its entities, by entity number; null where it gave none */
export function calculatedRowsOf({ build, overridden }: CalculatedQuery, read: LayoutRead): ReadonlyMap<number, EditorEntity['row']> | null {
    if (read.kind !== 'read') return null;
    const form = layoutForm(build, read);
    return new Map(editorEntitiesOf(form._layout!.build, form).filter(({ entity_number }) => overridden.has(entity_number)).map(({ entity_number, row }) => [entity_number, row]));
}
