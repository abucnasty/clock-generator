import { copyEntities, moveEntities } from 'clock-generator/light';
import { sceneItemOf, type PlacedEntity } from '@/utils/layoutEntityScene';
import type { SceneItem, TileRect } from '@/utils/layoutRouteScene';
import { selectTool } from '@/utils/layoutSelectTool';
import type { PictureHandle, ToolSession } from '@/utils/layoutTools';
import { countOf } from '@/utils/undoSnapshot';
import type { Editor, EditorTool } from '../editorPart';
import { placesIn } from '../model/entities';
import { boundsOf, carry, PICK_HINT, type Carried } from './carry';
import { placeOf } from './pointerPlace';

interface Point { x: number; y: number }

/** Far from every build, where a turned copy has the room to be looked at */
const ASIDE = 1_000_000;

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
    const hint = `Click where ${copies ? 'the copy' : 'it'} goes${copies ? ', with Shift to keep it in hand' : ''}. With nothing selected, first click an entity or draw a box. R turns it. ${PICK_HINT}`;
    return {
        key, label, hint, needs_entities: true,
        start(editor: () => Editor) {
            let quarters = 0;
            let redraw = () => {};
            let announceTurn: ((text: string) => void) | null = null;
            /** Carries these entities. `held_at` is the point that stays under the pointer, their middle when left out */
            const hold = (picture: PictureHandle, keys: ReadonlySet<string>, held_at?: Point): ToolSession => {
                /** The group as the open build has it. Undo and Redo change that while it is in hand, so it is taken anew then. */
                const takenFrom = ({ build, scene, entities }: Editor) => {
                    const taken = entities.filter(({ key }) => keys.has(key) && scene.by_key.has(key));
                    const stood = taken.map(({ key }) => scene.by_key.get(key)!);
                    return {
                        build, scene, stood, numbers: taken.map(({ entity_number }) => entity_number), middle: stood.length === 0 ? null : middleOf(stood.map(({ rect }) => rect)),
                        quarters: 0, items: copies ? stood.map((item, at) => standingAs(item, taken[at].placed, true)) : stood,
                    };
                };
                let group = takenFrom(editor());
                const held_by: Point = held_at === undefined || group.middle === null ? { x: 0, y: 0 } : { x: held_at.x - group.middle.x, y: held_at.y - group.middle.y };
                /** Turned by the edit that puts them down, so that the picture and the build cannot differ */
                const groupNow = () => {
                    const now = editor();
                    if (group.build !== now.build || group.scene !== now.scene) group = takenFrom(now);
                    if (group.quarters === quarters || now.edit_data === null) return group;
                    const outcome = copyEntities(group.numbers, { by: { x: ASIDE, y: 0 }, quarter_turns: quarters })(now.build, now.edit_data);
                    if (outcome.kind === 'refused') return group;
                    const made = placesIn(outcome.build);
                    group = { ...group, quarters, items: group.stood.map((item, at) => {
                        const entity = made.get(outcome.placed[at])!;
                        return standingAs(item, { ...entity, position: { x: entity.position.x - ASIDE, y: entity.position.y } }, copies);
                    }) };
                    return group;
                };
                const session = carry(editor, picture, {
                    at({ x, y }): Carried | null {
                        const { numbers, middle, items } = groupNow();
                        if (middle === null) return null;
                        const by = { x: Math.round(x - middle.x - held_by.x), y: Math.round(y - middle.y - held_by.y) };
                        const move = { by, quarter_turns: quarters };
                        return { items, by, edit: copies ? copyEntities(numbers, move) : moveEntities(numbers, move), target: `${by.x},${by.y},${quarters}` };
                    },
                    ...(!copies && { leaves: keys }), again: copies, done: () => `${countOf(group.numbers.length, 'entity', 'entities')} ${copies ? 'copied' : 'moved'}`,
                });
                return { ...session, paint(surface) {
                    // the scene that is painted is newer than the editor here
                    if ([...keys].some(key => surface.scene.by_key.has(key))) session.paint?.(surface);
                    // an edit or Undo took all of it away
                    else session.cancel?.();
                } };
            };
            return {
                turn: (by = 1) => {
                    quarters = ((quarters + by) % 4 + 4) % 4;
                    redraw();
                    announceTurn?.(by > 0 ? 'Turned clockwise' : 'Turned counter-clockwise');
                },
                tool: {
                    key, cursor: 'move', guide: `${hint} Escape puts it away.`,
                    start(picture) {
                        redraw = picture.redraw;
                        announceTurn = text => picture.say(text);
                        const chosen = picture.selection();
                        if (chosen.size > 0) {
                            const session = hold(picture, chosen);
                            return { ...session, end() { announceTurn = null; session.end?.(); } };
                        }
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
                            pointer(event) { point = placeOf(picture, event) ?? point; return session.pointer?.(event); },
                            cancel: () => session.cancel?.(),
                            paint: surface => session.paint?.(surface),
                            end() { ended = true; announceTurn = null; session.end?.(); },
                        };
                    },
                },
            };
        },
    };
}

export const GROUP_TOOLS: readonly EditorTool[] = [groupTool({ key: 'move', label: 'Move', copies: false }), groupTool({ key: 'copy', label: 'Copy', copies: true })];
