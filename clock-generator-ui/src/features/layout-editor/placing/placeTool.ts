import { editInOneStep, placeEntities } from 'clock-generator/light';
import { entityKey, sceneItemOf, type PlacedEntity } from '@/utils/layoutEntityScene';
import { queryRouteScene, type TileRect } from '@/utils/layoutRouteScene';
import { entityKindOf, facesFreely, tileSizeOf, type EntityKind } from '@/utils/layoutSizes';
import { nextUnderground, wayAround } from '../drawing/beltPlan';
import { turned, type Way } from '../drawing/dragWay';
import { takePlace } from '../drawing/takePlace';
import type { Editor, EditorTool } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import { carry, PICK_HINT, type Carried } from './carry';
import { likeOf } from './like';
import { prototypeLabel } from './prototypeLabel';

/** Which prototypes a new entity of the kind can face with; a vehicle turns by its orientation */
const TURNS: ReadonlySet<EntityKind | 'other'> = new Set<EntityKind>(['inserter', 'machine', 'drill', 'underground', 'splitter', 'loader', 'vehicle']);

/** The centre of an entity whose middle is nearest to a point: on a tile's middle along an odd side, on a line along an even one */
function placeNear(point: { x: number; y: number }, name: string, direction: number): { x: number; y: number } {
    const [width, height] = tileSizeOf(name) ?? [1, 1];
    const lies = direction === 4 || direction === 12;
    const along = (value: number, size: number) => Math.round(size) % 2 === 1 ? Math.floor(value) + 0.5 : Math.round(value);
    return { x: along(point.x, lies ? height : width), y: along(point.y, lies ? width : height) };
}

/** The other end that an underground belt here would have: `behind` it is an entrance, and `ahead` an exit. The first one of its name in reach counts, as the game joins them. */
function otherEndOf({ scene, edit_data }: Editor, { name, position: { x, y }, direction = 0 }: PlacedEntity, side: 'behind' | 'ahead'): boolean {
    const way = direction as Way;
    const found = nextUnderground(scene, { x: Math.floor(x), y: Math.floor(y) }, side === 'ahead' ? way : turned(way, 2), { name, reach: edit_data?.[name]?.max_distance ?? 0 });
    return found !== null && found.piece.direction === way && found.piece.end === (side === 'behind' ? 'input' : 'output');
}

/** The belts that an entity would stand on, all of which it takes the place of; none where something else is there too */
function beltsUnder({ scene }: Editor, { min_x, min_y, max_x, max_y }: TileRect): number[] {
    const there = queryRouteScene(scene, { min_x: min_x + 0.01, min_y: min_y + 0.01, max_x: max_x - 0.01, max_y: max_y - 0.01 }).items;
    const belts = there.flatMap(item => item.kind === 'piece' && item.piece.kind === 'belt' ? [item.piece.entity_number] : []);
    return belts.length === there.length ? belts : [];
}

const WAY_NAMES = ['north', 'east', 'south', 'west'] as const;
const END_WORDS = {
    underground: { input: 'Entrance', output: 'Exit' },
    loader: { input: 'From the belt to the chest', output: 'From the chest to the belt' },
} as const;

/** What the end of an underground belt lacks while its other end is not there */
const loneEnd = ({ edit_data }: Editor, name: string, is_exit: boolean) => `, with no ${is_exit ? 'entrance' : 'exit'} in reach yet. It can be ${edit_data?.[name]?.max_distance ?? 0} tiles away at most.`;

/** What a new end does to the underground belt between whose ends it comes, as the game joins an entrance with the first end on its line */
function partedBy({ scene, edit_data }: Editor, { name, position, direction = 0 }: PlacedEntity, is_exit: boolean): string | null {
    const tile = { x: Math.floor(position.x), y: Math.floor(position.y) };
    const way = wayAround(scene, tile, tile, direction as Way, { name, reach: edit_data?.[name]?.max_distance ?? 0 });
    if (way === null) return null;
    const left = way !== direction ? 'its two ends are not joined any more' : is_exit ? 'its exit is left without an entrance' : 'its entrance is left without an exit';
    return `This parts another underground belt: ${left}.`;
}

/** The settings that another piece of a belt like this one gets */
const settingsOf = ({ quality, placed: { input_priority, output_priority } }: EditorEntity) => ({
    ...(quality !== undefined && { quality }), ...(input_priority !== undefined && { input_priority }), ...(output_priority !== undefined && { output_priority }),
});

/**
 * Places one entity of a prototype: it follows the pointer, a click puts it down and selects it, R or Turn turns it. A whole
 * turn swaps the entrance and the exit of an underground belt, and the way a loader works.
 */
export function placeTool(name: string, group?: EditorTool['group']): EditorTool {
    const key = `place:${name}`;
    const label = prototypeLabel(name);
    const kind = entityKindOf(name);
    const turns = TURNS.has(kind);
    const has_ends = kind === 'underground' || kind === 'loader';
    const is_piece = has_ends || kind === 'splitter';
    const stays = kind === 'underground';
    const hint = [stays ? 'Click the entrance, then the exit.' : 'Click to place it, with Shift to keep it in hand.', is_piece && 'It can take the place of a belt.', turns && 'R turns it.', has_ends && `A whole turn makes it ${kind === 'loader' ? 'work the other way' : 'the other end'}.`, PICK_HINT].filter(Boolean).join(' ');
    return {
        key, label, icon: name, adds: true, hint, ...(group && { group }),
        start(editor: () => Editor) {
            const like = likeOf(name);
            const works_out = kind === 'loader' && like?.placed.type === 'output';
            let quarters = Math.floor((like?.placed.direction ?? 0) / 4) + (works_out ? 4 : 0);
            let redraw = () => {};
            let last_point: { x: number; y: number } | null = null;
            let announceTurn: ((text: string) => void) | null = null;
            const placementOf = (point: { x: number; y: number } | null) => {
                const direction = quarters % 4 * 4;
                const faced: PlacedEntity | null = point === null ? null : {
                    entity_number: 0,
                    name,
                    position: placeNear(point, name, direction),
                    ...(direction !== 0 && (facesFreely(name) ? { orientation: direction / 16 } : { direction })),
                };
                const swapped = quarters >= 4;
                const is_exit = has_ends && swapped !== (kind === 'underground' && faced !== null && otherEndOf(editor(), faced, 'behind'));
                return { direction, faced, is_exit };
            };
            const at = (point: { x: number; y: number }): Carried => {
                last_point = point;
                const { faced, is_exit } = placementOf(point);
                const { entity_number, ...entity }: PlacedEntity & { quality?: string } = { ...faced!, ...(has_ends && { type: is_exit ? 'output' : 'input' }), ...(like !== null && settingsOf(like)) };
                const item = sceneItemOf({ entity_number, ...entity });
                const over = is_piece ? beltsUnder(editor(), item.rect) : [];
                const { edits, restated } = takePlace(editor(), [{ entity, over }]);
                const parted = kind === 'underground' ? partedBy(editor(), faced!, is_exit) : null;
                // a splitter is a belt of its own, whatever it joins
                const tells = restated && kind === 'splitter' ? 'What was stated for the belt here is now stated for the splitter alone.' : parted;
                const lone = kind === 'underground' && !otherEndOf(editor(), faced!, is_exit ? 'behind' : 'ahead') ? loneEnd(editor(), name, is_exit) : '';
                return {
                    items: [item], by: { x: 0, y: 0 }, target: JSON.stringify(entity), over: over.map(entityKey),
                    edit: over.length === 0 ? placeEntities([entity]) : editInOneStep(edits),
                    ...(tells !== null && { tells }),
                    ...(has_ends && { words: `${END_WORDS[kind][is_exit ? 'output' : 'input']}${lone}${parted === null ? '' : `${lone === '' ? '.' : ''} ${parted}`}` }),
                };
            };
            return {
                ...(turns && { turn: (by = 1) => {
                    const cycle = has_ends ? 8 : 4;
                    quarters = ((quarters + by) % cycle + cycle) % cycle;
                    redraw();
                    const { is_exit } = placementOf(last_point);
                    const end = has_ends ? `, ${END_WORDS[kind][is_exit ? 'output' : 'input'].toLowerCase()}` : '';
                    announceTurn?.(`Facing ${WAY_NAMES[quarters % 4]}${end}`);
                } }),
                tool: {
                    key, cursor: 'copy', guide: `${label} is in hand. ${hint} Escape puts it away.`,
                    start(picture) {
                        redraw = picture.redraw;
                        announceTurn = text => picture.say(text);
                        const session = carry(editor, picture, { at, again: true, stays, done: () => `${label} placed` });
                        return { ...session, end() { announceTurn = null; last_point = null; session.end?.(); } };
                    },
                },
            };
        },
    };
}
