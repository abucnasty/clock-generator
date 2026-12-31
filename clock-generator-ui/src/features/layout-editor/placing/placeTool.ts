import { placeEntities } from 'clock-generator/light';
import { sceneItemOf, type PlacedEntity } from '@/utils/layoutEntityScene';
import { entityKindOf, facesFreely, tileSizeOf, type EntityKind } from '@/utils/layoutSizes';
import type { Editor, EditorTool } from '../editorPart';
import { carry, PICK_HINT, type Carried } from './carry';
import { prototypeLabel } from './prototypeLabel';

/** Which prototypes a new entity of the kind can face with; a vehicle turns by its orientation */
const TURNS: ReadonlySet<EntityKind | 'other'> = new Set<EntityKind>(['inserter', 'machine', 'drill', 'belt', 'underground', 'splitter', 'loader', 'vehicle']);
/** The way each direction runs, in tiles */
const RUN: Readonly<Record<number, readonly [number, number]>> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };

/** The centre of an entity whose middle is nearest to a point: on a tile's middle along an odd side, on a line along an even one */
function placeNear(point: { x: number; y: number }, name: string, direction: number): { x: number; y: number } {
    const [width, height] = tileSizeOf(name) ?? [1, 1];
    const lies = direction === 4 || direction === 12;
    const along = (value: number, size: number) => Math.round(size) % 2 === 1 ? Math.floor(value) + 0.5 : Math.round(value);
    return { x: along(point.x, lies ? height : width), y: along(point.y, lies ? width : height) };
}

/** Whether an underground belt here would be the exit of an entrance behind it: the first one of its name within its reach, as the game joins them */
function isBehindEntrance(editor: Editor, { name, position: { x, y }, direction = 0 }: PlacedEntity, reach: number): boolean {
    const [dx, dy] = RUN[direction];
    const pieces = [...editor.scene.by_key.values()].filter(item => item.kind === 'piece').filter(({ piece }) => piece.name === name);
    for (let far = 1; far <= reach; far++) {
        const at = { x: x - dx * far, y: y - dy * far };
        // a car can stand over it
        const found = pieces.find(({ rect }) => rect.min_x < at.x && at.x < rect.max_x && rect.min_y < at.y && at.y < rect.max_y);
        if (found !== undefined && (found.piece.direction - direction) % 8 === 0) return found.piece.direction === direction && found.piece.end === 'input';
    }
    return false;
}

const END_WORDS = {
    underground: { input: 'Entrance', output: 'Exit' },
    loader: { input: 'From the belt to the chest', output: 'From the chest to the belt' },
} as const;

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
    const hint = ['Click to place it, with Shift to keep it in hand.', turns && 'R turns it.', has_ends && `A whole turn makes it ${kind === 'loader' ? 'work the other way' : 'the other end'}.`, PICK_HINT].filter(Boolean).join(' ');
    return {
        key, label, icon: name, adds: true, hint, ...(group && { group }),
        start(editor: () => Editor) {
            let quarters = 0;
            let redraw = () => {};
            const at = (point: { x: number; y: number }): Carried => {
                const direction = quarters % 4 * 4;
                const faced: PlacedEntity = { entity_number: 0, name, position: placeNear(point, name, direction), ...(direction !== 0 && (facesFreely(name) ? { orientation: direction / 16 } : { direction })) };
                const swapped = quarters >= 4;
                const is_exit = has_ends && swapped !== (kind === 'underground' && isBehindEntrance(editor(), faced, editor().edit_data?.[name]?.max_distance ?? 0));
                const { entity_number, ...entity }: PlacedEntity = has_ends ? { ...faced, type: is_exit ? 'output' : 'input' } : faced;
                return {
                    items: [sceneItemOf({ entity_number, ...entity })], by: { x: 0, y: 0 }, edit: placeEntities([entity]), target: JSON.stringify(entity),
                    ...(has_ends && { words: END_WORDS[kind][is_exit ? 'output' : 'input'] }),
                };
            };
            return {
                ...(turns && { turn: () => { quarters = (quarters + 1) % (has_ends ? 8 : 4); redraw(); } }),
                tool: {
                    key, cursor: 'copy', guide: `${label} is in hand. ${hint} Escape puts it away.`,
                    start(picture) {
                        redraw = picture.redraw;
                        return carry(editor, picture, { at, again: true, done: () => `${label} placed` });
                    },
                },
            };
        },
    };
}
