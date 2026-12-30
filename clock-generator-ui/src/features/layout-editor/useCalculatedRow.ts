import { useEffect, useMemo, useState } from 'react';
import type { LayoutBuild } from 'clock-generator/browser';
import { layoutForm } from '@/utils/configForm/layoutForm';
import { askEngine } from '@/worker/engineClient';
import { useEditor } from './editorPart';
import { editorEntitiesOf, type EditorEntity } from './model/entities';
import { overridesOf } from './model/overrides';

/** The build with the calculated values of an entity in place of those that the user set. A set hand size stays: the game holds it. */
function withoutOverrides(build: LayoutBuild, entity: EditorEntity): LayoutBuild {
    const { [entity.entity_number]: own, ...others } = build.additions?.entities ?? {};
    const set = new Set<string>(overridesOf(build, entity).map(({ name }) => name));
    const kept = Object.fromEntries(Object.entries(own ?? {}).filter(([name]) => !set.has(name)));
    return { ...build,
        additions: { ...build.additions, entities: { ...others, ...(Object.keys(kept).length > 0 && { [entity.entity_number]: kept }) } },
        blueprint: { ...build.blueprint, entities: (build.blueprint.entities as { entity_number: number; override_stack_size?: number }[]).map(raw => {
            if (raw.entity_number !== entity.entity_number || raw.override_stack_size === undefined) return raw;
            const { override_stack_size: _set, ...rest } = raw;
            void _set;
            return rest;
        }) },
    } as LayoutBuild;
}

/**
 * The row of an entity with its calculated values, which Reset gives back: its own row while nothing of it is overridden,
 * else that of a read without the overrides. Null until that is in.
 */
export function useCalculatedRow<Entity extends EditorEntity>(entity: Entity): Entity['row'] {
    const { build } = useEditor();
    const { entity_number } = entity;
    // typing another value in an overridden field gives the same build here, so it is read once
    const key = overridesOf(build, entity).length === 0 ? null : JSON.stringify(withoutOverrides(build, entity));
    const [found, setFound] = useState<{ entity_number: number; row: Entity['row'] } | null>(null);
    const asked = useMemo(() => key === null ? null : JSON.parse(key) as LayoutBuild, [key]);
    useEffect(() => {
        if (asked === null) return;
        let live = true;
        askEngine({ kind: 'layout-read', build: asked }).then(read => {
            if (!live || read.kind !== 'read') return;
            const form = layoutForm(asked, read);
            setFound({ entity_number, row: editorEntitiesOf(form._layout!.build, form).find(it => it.entity_number === entity_number)?.row ?? null });
        }, error => console.error('Calculated values error:', error));
        return () => { live = false; };
    }, [asked, entity_number]);
    if (key === null) return entity.row;
    // the last answer still holds while the next one is on its way
    return found?.entity_number === entity_number ? found.row : null;
}
