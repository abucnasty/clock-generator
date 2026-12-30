import { placeEntities } from 'clock-generator/light';
import { sceneItemOf } from '@/utils/layoutEntityScene';
import { entityKindOf, facesFreely, tileSizeOf } from '@/utils/layoutSizes';
import type { Editor, EditorTool } from './editorPart';

const CAN = '#37b26c', CANNOT = '#e5534b';
/** Which prototypes a new entity of the kind can face with */
const TURNS = new Set(['inserter', 'machine', 'drill', 'belt', 'underground', 'splitter', 'loader']);

/** The centre of an entity whose middle is nearest to a point: on a tile's middle along an odd side, on a line along an even one */
export function placeNear(point: { x: number; y: number }, name: string, direction: number): { x: number; y: number } {
    const [width, height] = tileSizeOf(name) ?? [1, 1];
    const lies = direction === 4 || direction === 12;
    const along = (value: number, size: number) => Math.round(size) % 2 === 1 ? Math.floor(value) + 0.5 : Math.round(value);
    return { x: along(point.x, lies ? height : width), y: along(point.y, lies ? width : height) };
}

/** Places one entity of a prototype: it follows the pointer, a click puts it down and selects it, R or Turn turns it */
export function placeTool(name: string, label: string): EditorTool {
    const key = `place:${name}`;
    const turns = TURNS.has(entityKindOf(name)) && !facesFreely(name);
    return {
        key, label, icon: name, adds: true,
        start(editor: () => Editor) {
            let direction = 0;
            let point: { x: number; y: number } | null = null;
            let redraw = () => {};
            const turn = () => { direction = (direction + 4) % 16; redraw(); };
            const entity = (at: { x: number; y: number }) => ({ name, position: placeNear(at, name, direction), ...(direction !== 0 && { direction }) });
            return {
                ...(turns && { turn }),
                tool: {
                    key, cursor: 'copy', guide: `${label} is in hand.${turns ? ' R turns it.' : ''} Escape puts it away.`,
                    start(picture) {
                        redraw = picture.redraw;
                        let ended = false;
                        return {
                            pointer({ phase, x, y }) {
                                point = phase === 'leave' ? null : { x, y };
                                if (phase !== 'up') { picture.redraw(); return true; }
                                const outcome = editor().edit(placeEntities([entity({ x, y })]));
                                if (outcome?.kind !== 'edited') return;
                                editor().takeTool(null);
                                editor().select(outcome.placed);
                                picture.say(`${label} placed`);
                            },
                            key(event) {
                                if (!turns || event.ctrl || event.key.toLowerCase() !== 'r') return false;
                                turn();
                                return true;
                            },
                            cancel() {
                                // the picture also cancels a tool that it puts down itself, which must not take the next one away
                                queueMicrotask(() => { if (!ended) editor().takeTool(null); });
                                return true;
                            },
                            paint(surface) {
                                if (point === null) return;
                                const item = sceneItemOf({ entity_number: 0, ...entity(point) });
                                const free = surface.scene.items.every(({ rect }) => rect.max_x <= item.rect.min_x || rect.min_x >= item.rect.max_x
                                    || rect.max_y <= item.rect.min_y || rect.min_y >= item.rect.max_y);
                                const { ctx } = surface;
                                ctx.globalAlpha = 0.75;
                                surface.drawItems([item]);
                                ctx.globalAlpha = 1;
                                const at = surface.boxOf(item.rect);
                                ctx.strokeStyle = free ? CAN : CANNOT;
                                ctx.lineWidth = 3;
                                ctx.strokeRect(at.x, at.y, at.width, at.height);
                            },
                            end() { ended = true; },
                        };
                    },
                },
            };
        },
    };
}

/** The machines offered on an empty grid */
export const FIRST_MACHINES = [
    placeTool('assembling-machine-3', 'Assembling machine 3'),
    placeTool('electric-furnace', 'Electric furnace'),
    placeTool('foundry', 'Foundry'),
];
