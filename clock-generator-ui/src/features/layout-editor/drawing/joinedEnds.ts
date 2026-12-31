import { queryRouteScene, type RouteScene, type TileRect } from '@/utils/layoutRouteScene';
import type { Editor } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import type { StatedBelt } from '../model/belts';
import { itemsOn } from './beltPlan';
import { stepped, type Way } from './dragWay';

/** The build as it was shown at one time */
export type Shown = Pick<Editor, 'facts' | 'scene' | 'entities' | 'entityOf'>;
type LaneEnd = NonNullable<StatedBelt['lanes'][number]['stated']['lane_end']>[number]['value'];
export interface JoinedEnd { lane: 1 | 2; value: LaneEnd; belt: StatedBelt }

const inside = ({ min_x, min_y, max_x, max_y }: TileRect): TileRect => ({ min_x: min_x + 0.01, min_y: min_y + 0.01, max_x: max_x - 0.01, max_y: max_y - 0.01 });
const piecesOn = (scene: RouteScene, rect: TileRect) => queryRouteScene(scene, inside(rect)).items.flatMap(item => item.kind === 'piece' ? [item.piece] : []);

const placeOf = ({ entity_number, placed: { name, position, direction = 0, type } }: EditorEntity) => JSON.stringify([entity_number, name, position.x, position.y, direction, type]);
/** Whether an edit left every entity where it was, so that it joined no belts */
export const isSamePlaces = (before: Shown, now: Shown): boolean => before.entities.length === now.entities.length && now.entities.every((entity, index) =>
    before.entities[index] === entity || placeOf(before.entities[index]) === placeOf(entity));

/**
 * The stated ends of lanes that count for a tile where they did not count before: a stated end goes for the whole belt. Before
 * is what the same entity had, or else the belts that stood in its place, in any of `before`. A belt of which nothing stood
 * there before, as a copy, only brings its own statement along. `placed` are the new entities.
 */
export function joinedEnds(before: readonly Shown[], now: Shown, placed: ReadonlySet<number>): JoinedEnd[] {
    /** The entities that a tile of a belt was before */
    const formerOf = (shown: Shown, number: number): EditorEntity[] => {
        const same = placed.has(number) ? null : shown.entityOf(number);
        if (same !== null) return [same];
        const entity = now.entityOf(number);
        const rect = entity === null ? undefined : now.scene.by_key.get(entity.key)?.rect;
        return rect === undefined ? [] : piecesOn(shown.scene, rect).flatMap(piece => shown.entityOf(piece.entity_number) ?? []);
    };
    /** Whether a tile of these is the last one of its belt */
    const hasLast = (tiles: readonly number[], { tiles: all }: StatedBelt) => tiles.some(number => {
        const placed_now = now.entityOf(number)?.placed;
        if (placed_now === undefined) return false;
        const tile = { x: Math.floor(placed_now.position.x), y: Math.floor(placed_now.position.y) };
        // the exit of an entrance is farther away than one tile
        const most = placed_now.type === 'input' ? 12 : 1;
        return !Array.from({ length: most }, (_, index) => itemsOn(now.scene, stepped(tile, (placed_now.direction ?? 0) as Way, index + 1)))
            .flat().some(item => item.kind === 'piece' && item.piece.entity_number !== number && all.includes(item.piece.entity_number));
    });
    const belts = new Set(now.entities.flatMap(entity => now.facts.beltOf(entity) ?? []));
    return [...belts].flatMap(belt => belt.lanes.flatMap(({ lane, stated: { lane_end = [] } }) => lane_end.flatMap(({ value, tiles: on }): JoinedEnd[] => {
        const had = (number: number) => before.some(shown => {
            const former = formerOf(shown, number);
            return former.length > 0 && former.every(entity => shown.facts.beltOf(entity)?.lanes[lane - 1].stated.lane_end?.some(one => one.value === value));
        });
        const stood = (number: number) => before.some(shown => formerOf(shown, number).length > 0);
        const joined = belt.tiles.filter(number => !had(number));
        if (joined.length === 0 || !belt.tiles.some(stood)) return [];
        // new pieces before the stated end of a belt, whose last tile a new one took the place of, leave that end where it was
        if (on.some(number => placed.has(number)) && !joined.some(stood) && hasLast(belt.tiles.filter(had), belt)) return [];
        return [{ lane, value, belt }];
    })));
}
