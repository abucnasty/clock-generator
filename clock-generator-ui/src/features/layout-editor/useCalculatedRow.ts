import { useEffect, useMemo, useState } from 'react';
import type { LayoutBuild } from 'clock-generator/browser';
import { layoutForm } from '@/utils/configForm/layoutForm';
import { askEngine } from '@/worker/engineClient';
import { useBuildEditor } from './editorPart';
import { editorEntitiesOf, type EditorEntity } from './model/entities';
import { overridesOf, withoutOverrides } from './model/overrides';

/**
 * The rows of some entities with their calculated values, which Reset gives back: the own row of one that has no override,
 * else that of a read without the overrides of all of them. Null until that is in.
 */
export function useCalculatedRows(entities: readonly EditorEntity[]): <Entity extends EditorEntity>(entity: Entity) => Entity['row'] {
    const { build } = useBuildEditor();
    const overridden = useMemo(() => new Set(entities.filter(entity => overridesOf(build, entity).length > 0).map(({ entity_number }) => entity_number)), [build, entities]);
    // typing another value in an overridden field gives the same build here, so it is read once
    const key = useMemo(() => overridden.size === 0 ? null : JSON.stringify(withoutOverrides(build, entities.filter(({ entity_number }) => overridden.has(entity_number)))), [build, entities, overridden]);
    const numbers = [...overridden].join();
    const [found, setFound] = useState<ReadonlyMap<number, EditorEntity['row']>>(new Map());
    const asked = useMemo(() => key === null ? null : JSON.parse(key) as LayoutBuild, [key]);
    useEffect(() => {
        if (asked === null) return;
        let live = true;
        askEngine({ kind: 'layout-read', build: asked }).then(read => {
            if (!live || read.kind !== 'read') return;
            const form = layoutForm(asked, read);
            const wanted = new Set(numbers.split(',').map(Number));
            setFound(new Map(editorEntitiesOf(form._layout!.build, form).filter(({ entity_number }) => wanted.has(entity_number)).map(({ entity_number, row }) => [entity_number, row])));
        }, error => console.error('Calculated values error:', error));
        return () => { live = false; };
    }, [asked, numbers]);
    // the last answer still holds while the next one is on its way
    return useMemo(() => <Entity extends EditorEntity>(entity: Entity): Entity['row'] =>
        overridden.has(entity.entity_number) ? (found.get(entity.entity_number) ?? null) as Entity['row'] : entity.row, [overridden, found]);
}

export function useCalculatedRow<Entity extends EditorEntity>(entity: Entity): Entity['row'] {
    return useCalculatedRows(useMemo(() => [entity], [entity]))(entity);
}
