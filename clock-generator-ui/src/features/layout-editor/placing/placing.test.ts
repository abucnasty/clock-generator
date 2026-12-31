import { expect, it } from 'vitest';
import data from 'clock-generator/resources/data-filtered.json';
import * as engine from 'clock-generator/browser';
import { moveEntities, placeEntities, type LayoutEdit } from 'clock-generator/light';
import { namesTheImportReads } from '@/test/importReads';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import { entityKey, entitySceneOf } from '@/utils/layoutEntityScene';
import { queryRouteScene, type SceneItem } from '@/utils/layoutRouteScene';
import type { PictureHandle, PictureSurface, ToolPointer } from '@/utils/layoutTools';
import type { Editor, EditorTool } from '../editorPart';
import { editorEntitiesOf } from '../model/entities';
import { GROUP_TOOLS } from './groupTool';
import { PALETTE } from './palette';

const { build: cableBuild, inputs, edit_data } = cableLayout(engine);
const NAMES: Record<string, string> = data.names.item;

/** The import reads these too, but the game has no item for them, so nobody can build them */
const WITHOUT_ITEM = [
    'blue-chest', 'crash-site-chest-1', 'crash-site-chest-2', 'crash-site-spaceship', 'crash-site-spaceship-wreck-big-1', 'crash-site-spaceship-wreck-big-2',
    'crash-site-spaceship-wreck-medium-1', 'crash-site-spaceship-wreck-medium-2', 'crash-site-spaceship-wreck-medium-3',
    'factorio-logo-11tiles', 'factorio-logo-16tiles', 'factorio-logo-22tiles', 'red-chest',
];

it('offers every entity that the import reads, but for the beacon and what the game has no item for', () => {
    expect([...PALETTE.map(({ icon }) => icon!), 'beacon', ...WITHOUT_ITEM].sort()).toEqual(namesTheImportReads().sort());
    for (const { icon, label } of PALETTE) expect(label).toBe(NAMES[icon!]);
});

/** An editor and its picture without a page: the build, the selection and what a tool draws */
function bench(build = emptyLayoutForm(inputs.research)._layout!.build) {
    let selection: ReadonlySet<string> = new Set();
    const rows = { machines: [], inserters: [], belts: [], chests: [] };
    const sceneNow = () => entitySceneOf({ entities: editorEntitiesOf(build, rows).map(({ placed }) => placed) });
    const drawn: { items: SceneItem[]; by: { x: number; y: number } }[] = [];
    const said: string[] = [];
    const undone: (typeof build)[] = [], redone: (typeof build)[] = [];
    const editor = {
        get build() { return build; },
        get entities() { return editorEntitiesOf(build, rows); },
        get scene() { return sceneNow(); },
        entityOf: (number: number) => editorEntitiesOf(build, rows).find(({ entity_number }) => entity_number === number) ?? null,
        edit_data,
        tryEdit: (edit: LayoutEdit) => edit(build, edit_data),
        edit(edit: LayoutEdit) { const outcome = edit(build, edit_data); if (outcome.kind === 'edited') { undone.push(build); build = outcome.build; } return outcome; },
        undo() { redone.push(build); build = undone.pop()!; },
        redo() { undone.push(build); build = redone.pop()!; },
        takeTool: () => {},
        select: (numbers: Iterable<number>) => { selection = new Set([...numbers].map(entityKey)); },
    } as unknown as Editor;
    const itemsIn = (rect: Parameters<PictureHandle['itemsIn']>[0]) => queryRouteScene(sceneNow(), rect).items;
    const picture = {
        redraw: () => {}, say: (text: string) => said.push(text), scene: sceneNow, selection: () => selection, itemsIn,
        select: (keys: Iterable<string>) => { selection = new Set(keys); },
        itemAt: ({ x, y }: { x: number; y: number }) => itemsIn({ min_x: x, min_y: y, max_x: x, max_y: y }).at(-1) ?? null,
    } as unknown as PictureHandle;
    const context = new Proxy({}, { get: (_, key) => key === 'measureText' ? () => ({ width: 0 }) : () => {}, set: () => true });
    return {
        editor, said, drawn,
        select: (numbers: number[]) => editor.select(numbers),
        placed: () => editorEntitiesOf(build, rows).map(({ placed }) => placed),
        take(tool: EditorTool) {
            const held = tool.start(() => editor);
            const session = held.tool.start(picture);
            const pointer = (phase: ToolPointer['phase'], x: number, y: number, more: Partial<ToolPointer> = {}) => session.pointer!({ phase, x, y, px: { x: x * 32, y: y * 32 }, shift: false, ctrl: false, by: 'pointer', ...more });
            return {
                turn: () => held.turn?.(), turns: held.turn !== undefined, pointer,
                click(x: number, y: number, more?: Partial<ToolPointer>) { pointer('down', x, y, more); pointer('up', x, y, more); },
                /** What is in hand, where it would stand */
                shown() {
                    drawn.length = 0;
                    session.paint!({ ctx: context, scene: sceneNow(), width: 800, height: 600, boxOf: () => ({ x: 0, y: 0, width: 1, height: 1 }), drawItems: (items: Iterable<SceneItem>, by = { x: 0, y: 0 }) => { drawn.push({ items: [...items], by }); } } as unknown as PictureSurface);
                    return drawn.flatMap(({ items, by }) => items.map(({ rect }) => [rect.min_x + by.x, rect.min_y + by.y, rect.max_x + by.x, rect.max_y + by.y]));
                },
            };
        },
        rects: (numbers: Iterable<string>) => [...numbers].map(key => { const { rect } = sceneNow().by_key.get(key)!; return [rect.min_x, rect.min_y, rect.max_x, rect.max_y]; }),
        selection: () => selection,
    };
}
const tool = (name: string) => [...PALETTE, ...GROUP_TOOLS].find(({ key }) => key === name || key === `place:${name}`)!;

it('places each entry on whole tiles, turned as it was turned, where the picture showed it', () => {
    for (const entry of PALETTE) for (const turns of [0, 1]) {
        const { take, placed, rects, selection } = bench();
        const hand = take(entry);
        for (let turn = 0; turn < turns; turn++) hand.turn();
        hand.pointer('hover', 3.2, -1.7);
        const shown = hand.shown();
        hand.click(3.2, -1.7);
        expect(placed().map(({ name }) => name), entry.key).toEqual([entry.icon]);
        expect(rects(selection()), entry.key).toEqual(shown);
    }
    const { take, placed } = bench();
    const hand = take(tool('stack-inserter'));
    hand.turn();
    hand.click(3.2, -1.7);
    expect(placed()).toMatchObject([{ name: 'stack-inserter', position: { x: 3.5, y: -1.5 }, direction: 4 }]);
    expect(take(tool('steel-chest')).turns).toBe(false);
});

it('makes an underground belt the exit of an entrance in reach, and swaps its end after a whole turn', () => {
    const { take, placed } = bench();
    const hand = take(tool('underground-belt'));
    const keep = { shift: true };
    // facing north: the way runs up
    hand.click(0.5, 0.5, keep);
    hand.click(0.5, -4.5, keep);
    // behind an exit, and out of reach of the entrance
    hand.click(0.5, -9.5, keep);
    for (let turn = 0; turn < 4; turn++) hand.turn();
    hand.click(5.5, 0.5, keep);
    expect(placed().map(({ type }) => type)).toEqual(['input', 'output', 'input', 'output']);
});

it.each(['move', 'copy'])('shows a group in hand where %s puts it, for each turn', key => {
    for (const turns of [0, 1, 2, 3]) {
        const { select, take, placed, rects, said } = bench(cableBuild());
        const before = placed();
        const numbers = before.map(({ entity_number }) => entity_number);
        select(numbers);
        const hand = take(tool(key));
        for (let turn = 0; turn < turns; turn++) hand.turn();
        hand.pointer('hover', 200.3, 100.9);
        const shown = hand.shown();
        hand.click(200.3, 100.9);
        const there = key === 'move' ? numbers : placed().slice(before.length).map(({ entity_number }) => entity_number);
        expect(there).toHaveLength(before.length);
        expect(rects(there.map(entityKey))).toEqual(shown);
        expect(said.at(-1)).toBe(`${before.length} entities ${key === 'move' ? 'moved' : 'copied'}`);
    }
});

it.each(['move', 'copy'])('puts what is in hand where it is shown, also when Undo or Redo changes the build meanwhile: %s', key => {
    for (const turns of [0, 1]) for (const count of [1, 2]) for (const way of ['undo', 'redo'] as const) {
        const { editor, select, take, rects } = bench();
        const placed = editor.edit(placeEntities([{ name: 'steel-chest', position: { x: 0.5, y: 0.5 } }, { name: 'steel-chest', position: { x: 2.5, y: 0.5 } }].slice(0, count)));
        const numbers = placed?.kind === 'edited' ? placed.placed : [];
        editor.edit(moveEntities(numbers, { by: { x: 5, y: 0 } }));
        if (way === 'redo') editor.undo();
        select(numbers);
        const hand = take(tool(key));
        for (let turn = 0; turn < turns; turn++) hand.turn();
        hand.pointer('hover', 20.5, 0.5);
        hand.shown();
        editor[way]();
        hand.pointer('hover', 30.5, 0.5);
        const shown = hand.shown();
        const before = editor.entities.length;
        hand.click(30.5, 0.5);
        const there = key === 'move' ? numbers : editor.entities.slice(before).map(({ entity_number }) => entity_number);
        expect(there).toHaveLength(count);
        expect(shown.every(([left, , right]) => left > 28 && right < 33)).toBe(true);
        expect(rects(there.map(entityKey))).toEqual(shown);
    }
});

it('has nothing in hand once Undo takes it away', () => {
    const { editor, select, take, placed } = bench();
    editor.edit(placeEntities([{ name: 'steel-chest', position: { x: 0.5, y: 0.5 } }]));
    select(editor.entities.map(({ entity_number }) => entity_number));
    const hand = take(tool('copy'));
    editor.undo();
    hand.pointer('hover', 5.5, 0.5);
    expect(hand.shown()).toEqual([]);
    hand.click(5.5, 0.5);
    expect(placed()).toEqual([]);
});

it('tells what an inserter in hand would take from and drop into, and why something cannot stand there', () => {
    const { editor, take, said } = bench();
    editor.edit(placeEntities([{ name: 'steel-chest', position: { x: 0.5, y: -1.5 } }, { name: 'assembling-machine-3', position: { x: 0.5, y: 3.5 } }]));
    const hand = take(tool('long-handed-inserter'));
    const at = (x: number, y: number) => { hand.pointer('hover', x, y, { by: 'keys' }); return said.at(-1); };
    expect(at(0.5, 0.5)).toBe('0, 0: From Steel chest to Assembling machine 3');
    expect(at(9.5, 0.5)).toBe('9, 0: From the ground to the ground');
    expect(at(0.5, 3.5)).toBe('0, 3: Something else stands there.');
});

it('names at the ends of an inserter only what the import reads there, a car over a part of the tile included', () => {
    const { editor, take, said } = bench();
    editor.edit(placeEntities([{ name: 'stack-inserter', position: { x: 0.5, y: 0.5 } }, { name: 'car', position: { x: 11.5, y: -0.5 } }]));
    const hand = take(tool('stack-inserter'));
    const at = (x: number, y: number) => { hand.pointer('hover', x, y, { by: 'keys' }); return said.at(-1); };
    expect(at(0.5, 1.5)).toBe('0, 1: From the ground to the ground');
    expect(at(0.5, -0.5)).toBe('0, -1: From the ground to the ground');
    expect(at(10.5, 1.5)).toBe('10, 1: From Car to the ground');
});
