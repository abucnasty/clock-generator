import { copyEntities, moveEntities } from 'clock-generator/light';
import { sceneItemOf, type PlacedEntity } from '@/utils/layoutEntityScene';
import type { SceneItem, TileRect } from '@/utils/layoutRouteScene';
import { selectTool } from '@/utils/layoutSelectTool';
import type { PictureHandle, ToolSession } from '@/utils/layoutTools';
import { countOf } from '@/utils/undoSnapshot';
import type { Editor, EditorTool } from '../editorPart';
import { editorEntitiesOf } from '../model/entities';
import { boundsOf, carry, type Carried } from './carry';

interface Point { x: number; y: number }

/** Far from every build, where a turned copy has the room to be looked at */
const ASIDE = 1_000_000;
const NO_ROWS = { machines: [], inserters: [], belts: [], chests: [] };

/** An item of the scene as it stands in another place, with all that is known of it */
function standingAs(item: SceneItem, entity: PlacedEntity, is_new: boolean): SceneItem {
    const there = sceneItemOf(entity);
    const { rect } = there;
    const place = { ...entity.position, width: rect.max_x - rect.min_x, height: rect.max_y - rect.min_y };
    // a copy has no number yet
    if (item.kind === 'box') return { ...item, rect, box: { ...item.box, ...place, ...(is_new && { id: 0 }) } };
    if (item.kind === 'piece') return { ...item, rect, piece: { ...item.piece, ...place, direction: entity.direction ?? 0 } };
    if (item.kind === 'inserter' && there.kind === 'inserter') return { ...item, rect, inserter: { ...item.inserter, ...entity.position, direction: there.inserter.direction } };
    return item;
}

const middleOf = (rects: readonly TileRect[]): Point => {
    const { min_x, min_y, max_x, max_y } = boundsOf(rects);
    return { x: (min_x + max_x) / 2, y: (min_y + max_y) / 2 };
};

/** Moves or copies the selected entities as a group. With nothing selected, a click or a box first takes what is meant. */
function groupTool({ key, label, copies }: { key: string; label: string; copies: boolean }): EditorTool {
    const hint = `Click where ${copies ? 'the copy' : 'it'} goes${copies ? ', with Shift to keep it in hand' : ''}. With nothing selected, first click an entity or draw a box. R turns it.`;
    return {
        key, label, hint, needs_entities: true,
        start(editor: () => Editor) {
            let quarters = 0;
            let redraw = () => {};
            /** Carries these entities. `held_at` is the point that stays under the pointer, their middle when left out */
            const hold = (picture: PictureHandle, keys: ReadonlySet<string>, held_at?: Point): ToolSession => {
                const { by_key } = picture.scene();
                const taken = editor().entities.filter(entity => keys.has(entity.key) && by_key.has(entity.key));
                const numbers = taken.map(({ entity_number }) => entity_number);
                const stood = taken.map(entity => by_key.get(entity.key)!);
                const from = held_at ?? middleOf(stood.map(({ rect }) => rect));
                let shape: { quarters: number; items: readonly SceneItem[] } = { quarters: 0, items: copies ? stood.map((item, at) => standingAs(item, taken[at].entity, true)) : stood };
                /** Turned by the edit that puts them down, so that the picture and the build cannot differ */
                const turned = (): readonly SceneItem[] => {
                    const { build, edit_data } = editor();
                    if (shape.quarters === quarters || edit_data === null) return shape.items;
                    const outcome = copyEntities(numbers, { by: { x: ASIDE, y: 0 }, quarter_turns: quarters })(build, edit_data);
                    if (outcome.kind === 'refused') return shape.items;
                    const made = new Map(editorEntitiesOf(outcome.build, NO_ROWS).map(({ entity_number, entity }) => [entity_number, entity]));
                    shape = { quarters, items: stood.map((item, at) => {
                        const entity = made.get(outcome.placed[at])!;
                        return standingAs(item, { ...entity, position: { x: entity.position.x - ASIDE, y: entity.position.y } }, copies);
                    }) };
                    return shape.items;
                };
                return carry(editor, picture, {
                    at({ x, y }): Carried | null {
                        if (stood.length === 0) return null;
                        const by = { x: Math.round(x - from.x), y: Math.round(y - from.y) };
                        const move = { by, quarter_turns: quarters };
                        return { items: turned(), by, edit: copies ? copyEntities(numbers, move) : moveEntities(numbers, move), target: `${by.x},${by.y},${quarters}` };
                    },
                    ...(!copies && { leaves: keys }), again: copies, done: `${countOf(numbers.length, 'entity', 'entities')} ${copies ? 'copied' : 'moved'}`,
                });
            };
            return {
                turn: () => { quarters = (quarters + 1) % 4; redraw(); },
                tool: {
                    key, cursor: 'move', guide: `${hint} Escape puts it away.`,
                    start(picture) {
                        redraw = picture.redraw;
                        const chosen = picture.selection();
                        if (chosen.size > 0) return hold(picture, chosen);
                        let session: ToolSession;
                        let point: Point = { x: 0, y: 0 };
                        let ended = false;
                        const picking = selectTool({ boxing: true }).start({ ...picture, select(keys) {
                            const found = new Set(keys);
                            picture.select(found);
                            if (found.size > 0) session = hold(picture, found, point);
                        } });
                        session = { ...picking, cancel() {
                            // a box that is being drawn goes first, then the tool
                            if (picking.cancel?.() !== true) queueMicrotask(() => { if (!ended) editor().takeTool(null); });
                            return true;
                        } };
                        return {
                            pointer(event) { point = { x: event.x, y: event.y }; return session.pointer?.(event); },
                            cancel: () => session.cancel?.(),
                            paint: surface => session.paint?.(surface),
                            end() { ended = true; session.end?.(); },
                        };
                    },
                },
            };
        },
    };
}

export const GROUP_TOOLS: readonly EditorTool[] = [groupTool({ key: 'move', label: 'Move', copies: false }), groupTool({ key: 'copy', label: 'Copy', copies: true })];
