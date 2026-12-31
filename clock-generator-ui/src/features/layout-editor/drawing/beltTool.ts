import { entityKey, sceneItemOf } from '@/utils/layoutEntityScene';
import type { SceneItem } from '@/utils/layoutRouteScene';
import type { PictureHandle, PictureSurface, ToolPointer, ToolSession } from '@/utils/layoutTools';
import type { Editor, EditorTool } from '../editorPart';
import { CAN, CANNOT, coverItems, NOT_KNOWN, outlineRects, paintWords, PICK_HINT } from '../placing/carry';
import { likeOf } from '../placing/like';
import { placeOf, pointerOn } from '../placing/pointerPlace';
import { prototypeLabel } from '../placing/prototypeLabel';
import { countOf } from '@/utils/undoSnapshot';
import { editOf, type BeltInHand } from './beltEdit';
import { tellOf } from './newsOfEdits';
import { itemsOn, keyOf, planBelt, rectOf, undergroundOf, type BeltPlan, type DrawnPiece, type Underground } from './beltPlan';
import { dragTo, startDrag, stepped, stepsOf, turnDrag, turned, type Drag, type Tile, type Way } from './dragWay';

const HINT = `Drag to draw a belt (with keys: Enter starts and places it), and turn it with R, or Shift and R, while you drag. It goes below what is in its way. ${PICK_HINT}`;
const LOADING = 'The game data is still loading.';
const WAY_NAME: Readonly<Record<Way, string>> = { 0: 'north', 4: 'east', 8: 'south', 12: 'west' };

const tileAt = ({ x, y }: { x: number; y: number }): Tile => ({ x: Math.floor(x), y: Math.floor(y) });

/** The way that a standing belt comes to the first tile from the side, where nothing comes from behind it: it bends there */
function bendAt({ tile, way }: DrawnPiece, { scene }: Editor): Way | null {
    const isFedBy = (from: Way) => itemsOn(scene, stepped(tile, from, -1)).some(item => item.kind === 'piece' && item.piece.direction === from && item.piece.end !== 'input');
    if (isFedBy(way)) return null;
    const sides = ([1, -1] as const).map(quarters => turned(way, quarters)).filter(isFedBy);
    return sides.length === 1 ? sides[0] : null;
}

/** What a drag places, as the picture draws it */
function itemOf(piece: DrawnPiece, name: string, underground: Underground | null, editor: Editor): SceneItem {
    const { kind, tile, way } = piece;
    const placed = { entity_number: 0, position: { x: tile.x + 0.5, y: tile.y + 0.5 }, direction: way };
    if (kind !== 'belt') return sceneItemOf({ ...placed, name: underground!.name, type: kind });
    const from = piece.from ?? bendAt(piece, editor);
    const shape = from === null || from === way ? 'straight' : from === turned(way, -1) ? 'right' : 'left';
    return sceneItemOf({ ...placed, name }, {}, { line: 0, shape });
}

/** What a drag would place in one build */
interface Seen extends BeltPlan { build: unknown; data: unknown; key: string; underground: Underground | null; known: boolean }

/** Turns the belt in hand to the left; null while none is */
let turnLeft: (() => void) | null = null;
/** Turns the belt in hand the other way than R does. False while no belt is in hand. */
export function turnBeltBack(): boolean {
    turnLeft?.();
    return turnLeft !== null;
}

/**
 * Draws a belt: a drag lays it, and one release is one edit. Until then all of it is in the hand, so what the pointer goes
 * back over is not drawn. A click puts down one belt. It stays in hand until it is put away.
 */
export function beltTool(name: string, group: EditorTool['group']): EditorTool {
    const key = `place:${name}`, label = prototypeLabel(name);
    return {
        key, label, icon: name, adds: true, hint: HINT, group,
        start(editor: () => Editor) {
            const like = likeOf(name);
            const hand: BeltInHand = { name, ...(like?.quality !== undefined && { quality: like.quality }) };
            let way = ((like?.placed.direction ?? 0) - (like?.placed.direction ?? 0) % 4) as Way;
            let drag: Drag | null = null;
            let key_dragging = false;
            let just_started = false;
            let last_trouble: string | null = null;
            let redraw = () => {};
            let announceTurn: ((text: string) => void) | null = null;
            const turn = (quarters: 1 | -1) => {
                if (drag === null) way = turned(way, quarters);
                else drag = turnDrag(drag, quarters);
                redraw();
                announceTurn?.(`Facing ${WAY_NAME[drag?.way ?? way]}`);
            };
            return {
                turn: (by = 1) => turn(by),
                tool: {
                    key, cursor: 'crosshair', guide: `${label} is in hand. ${HINT} Escape gives up the drag, then puts it away.`,
                    start(picture: PictureHandle): ToolSession {
                        redraw = picture.redraw;
                        announceTurn = text => picture.say(text);
                        const turnBack = () => turn(-1);
                        turnLeft = turnBack;
                        let last: Pick<ToolPointer, 'by' | 'x' | 'y'> | null = null;
                        let ended = false;
                        let seen: Seen | null = null;
                        /** The drag as it is with the pointer where it is now, or one belt under it; null where the pointer is not on the picture */
                        const dragNow = (): Drag | null => {
                            const place = last === null ? pointerOn(picture) ?? null : placeOf(picture, last);
                            if (drag === null) return place === null ? null : startDrag(tileAt(place), way);
                            if (place !== null) drag = dragTo(drag, tileAt(place));
                            return drag;
                        };
                        const see = (shown: Drag): Seen => {
                            const now = editor();
                            const steps = stepsOf(shown);
                            const of = { build: now.build, data: now.edit_data, key: steps.map(step => `${keyOf(step.tile)},${step.way}`).join(' ') };
                            if (seen?.build === of.build && seen.data === of.data && seen.key === of.key) return seen;
                            const underground = now.edit_data === null ? null : undergroundOf(name, now.edit_data);
                            const taken = new Set<string>();
                            for (;;) {
                                const plan = planBelt(steps, now.scene, underground, taken);
                                const edit = plan.pieces.length === 0 ? null : editOf(plan.pieces, hand, underground, now);
                                const outcome = edit === null ? null : now.tryEdit(edit);
                                seen = { ...of, ...plan, underground, known: now.edit_data !== null };
                                if (outcome?.kind !== 'refused') return seen;
                                // the edit knows more than the picture, such as the box of a vehicle
                                if (outcome.tile === undefined || taken.has(keyOf(outcome.tile))) {
                                    seen = { ...seen, pieces: [], trouble: { reason: outcome.reason, tiles: steps.map(({ tile }) => tile) } };
                                    return seen;
                                }
                                taken.add(keyOf(outcome.tile));
                            }
                        };
                        const place = (made: Drag) => {
                            const now = editor();
                            const { pieces, trouble, underground, known } = see(made);
                            if (!known) return;
                            const edit = pieces.length === 0 ? null : editOf(pieces, hand, underground, now);
                            const outcome = edit === null ? null : now.edit(edit);
                            if (outcome?.kind === 'edited') {
                                if (trouble !== null) tellOf(outcome, [trouble.reason]);
                                picture.say(`${countOf(pieces.length, 'belt', 'belts')} drawn`);
                            } else if (trouble !== null && outcome === null) {
                                // nothing to make: the editor tells the user why
                                now.edit(() => ({ kind: 'refused', code: 'occupied', reason: trouble.reason, entities: [] }));
                            }
                        };
                        return {
                            pointer({ phase, x, y, by }) {
                                last = { by, x, y };
                                if (by === 'keys') {
                                    if (phase === 'down') {
                                        if (!key_dragging) {
                                            const pressed = dragNow();
                                            if (pressed === null) return;
                                            drag = pressed;
                                            key_dragging = true;
                                            just_started = true;
                                            last_trouble = null;
                                            picture.say(`Belt started at ${Math.floor(x)}, ${Math.floor(y)}. Move with arrows, R turns, Enter places, Escape cancels.`);
                                            picture.redraw();
                                            return true;
                                        }
                                        just_started = false;
                                        return true;
                                    }
                                    if (phase === 'up') {
                                        if (just_started) {
                                            just_started = false;
                                            return true;
                                        }
                                        if (!key_dragging) return;
                                        const made = drag === null ? null : dragNow();
                                        drag = null;
                                        key_dragging = false;
                                        last_trouble = null;
                                        if (made === null) return;
                                        ({ way } = made);
                                        place(made);
                                        queueMicrotask(() => { if (!ended) picture.redraw(); });
                                        return;
                                    }
                                    const shown = dragNow();
                                    picture.redraw();
                                    if (shown !== null && key_dragging) {
                                        const next_trouble = see(shown).trouble?.reason ?? null;
                                        if (next_trouble !== last_trouble) {
                                            last_trouble = next_trouble;
                                            picture.say(next_trouble ?? 'Clear');
                                        }
                                    }
                                    return true;
                                }
                                if (phase === 'down') {
                                    const pressed = dragNow();
                                    if (pressed === null) return;
                                    drag = pressed;
                                }
                                if (phase === 'up') {
                                    const made = drag === null ? null : dragNow();
                                    drag = null;
                                    if (made === null) return;
                                    ({ way } = made);
                                    place(made);
                                    // the picture has the new build only after this event
                                    queueMicrotask(() => { if (!ended) picture.redraw(); });
                                    return;
                                }
                                // each place counts, also between two frames
                                dragNow();
                                picture.redraw();
                                return true;
                            },
                            cancel() {
                                if (drag !== null) {
                                    const was_key = key_dragging;
                                    drag = null;
                                    key_dragging = false;
                                    just_started = false;
                                    last_trouble = null;
                                    picture.redraw();
                                    if (was_key) picture.say('Belt cancelled');
                                    return true;
                                }
                                // the picture also cancels a tool that it puts down itself, which must not take the next one away
                                queueMicrotask(() => { if (!ended) editor().takeTool(null); });
                                return true;
                            },
                            paint(surface: PictureSurface) {
                                const shown = dragNow();
                                if (shown === null) return;
                                const now = editor();
                                const { pieces, trouble, underground, known } = see(shown);
                                coverItems(surface, pieces.flatMap(({ over }) => over).map(entityKey));
                                surface.ctx.globalAlpha = 0.75;
                                surface.drawItems(pieces.map(piece => itemOf(piece, name, underground, now)));
                                surface.ctx.globalAlpha = 1;
                                outlineRects(surface, pieces.map(({ tile }) => rectOf(tile)), known ? CAN : NOT_KNOWN, 2);
                                if (trouble !== null) {
                                    const rects = trouble.tiles.map(rectOf);
                                    surface.ctx.globalAlpha = 0.5;
                                    surface.ctx.fillStyle = CANNOT;
                                    for (const rect of rects) {
                                        const { x, y, width, height } = surface.boxOf(rect);
                                        surface.ctx.fillRect(x, y, width, height);
                                    }
                                    surface.ctx.globalAlpha = 1;
                                    outlineRects(surface, rects, CANNOT, 2);
                                }
                                const words = known ? trouble?.reason : LOADING;
                                if (words !== undefined) paintWords(surface, words, surface.boxOf(rectOf(trouble?.tiles.at(-1) ?? shown.end)));
                            },
                            end() {
                                ended = true;
                                announceTurn = null;
                                key_dragging = false;
                                just_started = false;
                                last_trouble = null;
                                if (turnLeft === turnBack) turnLeft = null;
                            },
                        };
                    },
                },
            };
        },
    };
}
