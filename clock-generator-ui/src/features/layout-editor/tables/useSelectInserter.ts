import { useBuildEditor } from '../editorPart';
import { isRow } from '../model/entities';

/** Selects an inserter that the routes of a machine or a drill name */
export function useSelectInserter(): (id: number) => void {
    const { entities, select } = useBuildEditor();
    return id => select(entities.filter(entity => isRow(entity, { type: 'inserter', id })).map(({ entity_number }) => entity_number));
}
