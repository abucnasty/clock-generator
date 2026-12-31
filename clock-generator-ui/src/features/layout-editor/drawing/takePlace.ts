import { moveEntities, placeEntities, removeEntities, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import type { Editor } from '../editorPart';
import { stateBeltEdit, type BeltPatch, type StatedBelt } from '../model/belts';

/** A new entity, and the belts that it stands in place of */
export interface Replacement {
    entity: NewEntity;
    over: readonly number[];
    /** A belt of the same edit runs on into one of `over` or comes from it, and takes along what is stated there */
    joined?: boolean;
}

/** Far from every build, where nothing joins what stands there, in tiles */
const APART = 1_000_000;
const TWO_VALUES = 'The belts here have different values stated, and what you place can keep only one of them. Give them the same values first, or remove one of them.';

/** What is stated on some tiles, as a change that states it; null where that is nothing, and `different` where one field has two values */
function patchOf(tiles: readonly { number: number; belt: StatedBelt }[]): BeltPatch | 'different' | null {
    const lanes: Record<number, Record<string, unknown>> = {};
    const of_belt: Record<string, unknown> = {};
    let is_different = false;
    const put = (to: Record<string, unknown>, name: string, value: unknown) => {
        if (name in to && JSON.stringify(to[name]) !== JSON.stringify(value)) is_different = true;
        to[name] = value;
    };
    for (const { number, belt } of tiles) {
        for (const { value, tiles: on } of belt.flow_direction) if (on.includes(number)) put(of_belt, 'flow_direction', value);
        for (const { lane, stated } of belt.lanes) for (const [name, values] of Object.entries(stated)) for (const { value, tiles: on } of values) {
            if (on.includes(number)) put(lanes[lane] ??= {}, name, value);
        }
    }
    if (is_different) return 'different';
    return Object.keys(lanes).length + Object.keys(of_belt).length === 0 ? null : { ...of_belt, lanes };
}

/**
 * Places an entity with what is stated for it. It is stated while the entity stands alone, since a value that is stated on a
 * belt takes the place of all others there: a belt that it then joins keeps its own values, and the reader asks where they differ.
 */
const placeStated = (entity: NewEntity, patch: BeltPatch): LayoutEdit[] => [
    placeEntities([{ ...entity, position: { x: entity.position.x, y: entity.position.y + APART } }]),
    (build, data, placed = []) => stateBeltEdit(placed.at(-1)!, patch)(build, data),
    (build, data, placed = []) => moveEntities([placed.at(-1)!], { by: { x: 0, y: -APART } })(build, data),
];

/**
 * Places entities where belts stand, which go. What is stated of a belt goes to the tiles that are left of it, and where none
 * is left to the entities that are in its place: then `restated` is true. It is refused where one entity would need two values.
 */
export function takePlace({ facts, entityOf }: Pick<Editor, 'facts' | 'entityOf'>, replacements: readonly Replacement[]): { edits: LayoutEdit[]; restated: boolean } {
    const gone = new Set(replacements.flatMap(({ over }) => over));
    const patches = replacements.map(({ over, joined = false }) => joined ? null : patchOf(over.flatMap(number => {
        const entity = entityOf(number);
        const belt = entity === null ? null : facts.beltOf(entity);
        return belt !== null && belt.tiles.every(tile => gone.has(tile)) ? [{ number, belt }] : [];
    })));
    if (patches.includes('different')) return { restated: false, edits: [() => ({ kind: 'refused', code: 'occupied', reason: TWO_VALUES, entities: [...gone] })] };
    const placed = replacements.flatMap(({ entity }, index) => {
        const patch = patches[index];
        return patch === null || patch === 'different' ? [placeEntities([entity])] : placeStated(entity, patch);
    });
    return { restated: patches.some(patch => patch !== null), edits: [...(gone.size > 0 ? [removeEntities([...gone])] : []), ...placed] };
}
