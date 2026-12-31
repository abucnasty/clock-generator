import type { LayoutBuild } from 'clock-generator/browser';
import { layoutForm } from '@/utils/configForm/layoutForm';
import type { LayoutRead } from '@/worker/layoutTypes';
import type { CraftingMachineData } from '@/worker/types';
import { editorEntitiesOf, type EditorEntity } from './entities';
import { factsOf, type BuildFacts } from './facts';
import { overridesOf, withoutOverrides } from './overrides';

/** A build whose read gives the calculated values of some entities, which have others set in their place */
export interface CalculatedQuery {
    build: LayoutBuild;
    /** The same for two builds that differ in the overrides alone */
    key: string;
    /** The entities that have an override */
    overridden: ReadonlySet<number>;
}

/** Looks up an entity's whole-build row when a chosen section omits it from `entity.row`. */
export function wholeRowOf<Entity extends EditorEntity>(entity: Entity, whole_rows: BuildFacts['whole_rows']): Entity['row'] {
    if (whole_rows === null || entity.id === null) return null;
    switch (entity.kind) {
        case 'machine': return (whole_rows.machines.find(row => row.id === entity.id) ?? null) as Entity['row'];
        case 'drill': return (whole_rows.drills.find(row => row.id === entity.id) ?? null) as Entity['row'];
        case 'inserter': return (whole_rows.inserters.find(row => row.id === entity.id) ?? null) as Entity['row'];
        case 'belt': return (whole_rows.belts.find(row => row.id === entity.id) ?? null) as Entity['row'];
        case 'chest': return (whole_rows.chests.find(row => row.id === entity.id) ?? null) as Entity['row'];
        default: return null;
    }
}

/** What to read for the calculated values of these entities; null where their own rows have them */
export function calculatedQueryOf(build: LayoutBuild, entities: readonly EditorEntity[], crafting_machines?: CraftingMachineData): CalculatedQuery | null {
    const overridden = entities.filter(entity => overridesOf(entity, crafting_machines).length > 0);
    if (overridden.length === 0) return null;
    const asked = withoutOverrides(build, overridden, crafting_machines);
    const numbers = new Set(overridden.map(({ entity_number }) => entity_number));
    return { build: asked, key: JSON.stringify([[...numbers], asked]), overridden: numbers };
}

/** The rows that a read of the query gives its entities (with whole-build fallback outside a chosen section), by entity number; null where it gave none */
export function calculatedRowsOf({ build, overridden }: CalculatedQuery, read: LayoutRead): ReadonlyMap<number, EditorEntity['row']> | null {
    if (read.kind !== 'read') return null;
    const form = layoutForm(build, read);
    const whole_rows = factsOf(build, read).whole_rows;
    return new Map(editorEntitiesOf(form._layout!.build, form)
        .filter(({ entity_number }) => overridden.has(entity_number))
        .map(entity => [entity.entity_number, entity.row ?? wholeRowOf(entity, whole_rows)]));
}
