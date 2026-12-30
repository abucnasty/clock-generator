import { useMemo } from 'react';
import { useGameNames } from '@/hooks/useGameNames';
import type { EditorEntity } from './model/entities';

/** The names of an entity: `title` is "Machine 1", or its prototype where it has no number, and `detail` what it is or makes */
export function useEntityWords() {
    const { iconLabel, itemLabel, recipeLabel } = useGameNames();
    return useMemo(() => {
        const titleOf = ({ label, entity }: EditorEntity): string => label ?? iconLabel(entity.name);
        const detailOf = (entity: EditorEntity): string => {
            if (entity.kind === 'machine' && entity.row?.recipe) return recipeLabel(entity.row.recipe);
            if (entity.kind === 'drill' && entity.row?.mined_item_name) return itemLabel(entity.row.mined_item_name);
            return entity.label === null ? '' : iconLabel(entity.entity.name);
        };
        return { titleOf, detailOf, nameOf: (entity: EditorEntity) => [titleOf(entity), detailOf(entity)].filter(Boolean).join(', ') };
    }, [iconLabel, itemLabel, recipeLabel]);
}
