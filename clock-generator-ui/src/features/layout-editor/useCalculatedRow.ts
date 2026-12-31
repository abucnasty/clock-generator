import { useEffect, useMemo, useState } from 'react';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { askEngine } from '@/worker/engineClient';
import { useBuildEditor } from './editorPart';
import { calculatedQueryOf, calculatedRowsOf, wholeRowOf } from './model/calculated';
import type { EditorEntity } from './model/entities';

/**
 * The rows of some entities with their calculated values, which Reset gives back: the own row of one that has no override
 * (or its whole-build row outside a chosen section), else that of a read without the overrides of all of them. Null until that is in.
 */
export function useCalculatedRows(entities: readonly EditorEntity[]): <Entity extends EditorEntity>(entity: Entity) => Entity['row'] {
    const { build, facts } = useBuildEditor();
    const crafting_machines = useCraftingMachines();
    const query = useMemo(() => calculatedQueryOf(build, entities, crafting_machines), [build, entities, crafting_machines]);
    // typing another value in an overridden field gives the same query, so it is read once
    const [asked, setAsked] = useState(query);
    if (asked?.key !== query?.key) setAsked(query);
    const [found, setFound] = useState<ReadonlyMap<number, EditorEntity['row']>>(new Map());
    useEffect(() => {
        if (asked === null) return;
        let live = true;
        askEngine({ kind: 'layout-read', build: asked.build }).then(read => {
            const rows = calculatedRowsOf(asked, read);
            if (live && rows !== null) setFound(rows);
        }, error => console.error('Calculated values error:', error));
        return () => { live = false; };
    }, [asked]);
    const whole_rows = facts.whole_rows;
    // the last answer still holds while the next one is on its way
    return useMemo(() => <Entity extends EditorEntity>(entity: Entity): Entity['row'] =>
        query?.overridden.has(entity.entity_number)
            ? (found.get(entity.entity_number) ?? null) as Entity['row']
            : (entity.row ?? wholeRowOf(entity, whole_rows)) as Entity['row'], [query, found, whole_rows]);
}

export function useCalculatedRow<Entity extends EditorEntity>(entity: Entity): Entity['row'] {
    return useCalculatedRows(useMemo(() => [entity], [entity]))(entity);
}
