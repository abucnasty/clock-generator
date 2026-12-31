import { placeEntities, removeEntities, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import type { Editor } from '../editorPart';
import { stateBeltEdit, type BeltPatch, type StatedBelt } from '../model/belts';

/** A new entity, and the belts that it stands in place of */
export interface Replacement {
    entity: NewEntity;
    over: readonly number[];
    /** A belt of the same edit runs on into one of `over` or comes from it, and takes along what is stated there */
    joined?: boolean;
}

/** What is stated of a belt, as a change that states it */
function patchOf({ flow_direction, lanes }: StatedBelt): BeltPatch | null {
    const of_lanes = lanes.flatMap(({ lane, stated }) => {
        const fields = Object.entries(stated).map(([name, [{ value }]]) => [name, value]);
        return fields.length === 0 ? [] : [[lane, Object.fromEntries(fields)]];
    });
    if (flow_direction.length === 0 && of_lanes.length === 0) return null;
    return { ...(flow_direction.length > 0 && { flow_direction: flow_direction[0].value as BeltPatch['flow_direction'] }), lanes: Object.fromEntries(of_lanes) };
}

/**
 * Places entities where belts stand, which go. What is stated of a belt goes to the tiles that are left of it, and where none
 * is left to the entity that is in its place: then `restated` is true.
 */
export function takePlace({ facts, entityOf }: Pick<Editor, 'facts' | 'entityOf'>, replacements: readonly Replacement[]): { edits: LayoutEdit[]; restated: boolean } {
    const gone = new Set(replacements.flatMap(({ over }) => over));
    const told = new Set<StatedBelt>();
    const stated = replacements.flatMap(({ over, joined = false }, index) => over.flatMap((number): LayoutEdit[] => {
        const entity = entityOf(number);
        const belt = entity === null ? null : facts.beltOf(entity);
        if (belt === null || joined || told.has(belt) || !belt.tiles.every(tile => gone.has(tile))) return [];
        told.add(belt);
        const patch = patchOf(belt);
        return patch === null ? [] : [(build, data, placed = []) => stateBeltEdit(placed[placed.length - replacements.length + index], patch)(build, data)];
    }));
    return { restated: stated.length > 0, edits: [...(gone.size > 0 ? [removeEntities([...gone])] : []), placeEntities(replacements.map(({ entity }) => entity)), ...stated] };
}
