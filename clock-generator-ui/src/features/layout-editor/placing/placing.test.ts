import { expect, it } from 'vitest';
import data from 'clock-generator/resources/data-filtered.json';
import * as engine from 'clock-generator/browser';
import { moveEntities, placeEntities, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { namesTheImportReads } from '@/test/importReads';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import { entityKey, entitySceneOf } from '@/utils/layoutEntityScene';
import { queryRouteScene, type SceneItem } from '@/utils/layoutRouteScene';
import type { PictureHandle, PictureSurface, ToolPointer } from '@/utils/layoutTools';
import { takeNews } from '../drawing/newsOfEdits';
import type { Editor, EditorTool } from '../editorPart';
import { stateBeltEdit } from '../model/belts';
import { editorEntitiesOf } from '../model/entities';
import { factsOf } from '../model/facts';
import { GROUP_TOOLS } from './groupTool';
import { PALETTE } from './palette';

const { build: cableBuild, inputs, edit_data, factorio_data } = cableLayout(engine);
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
        get facts() {
            const read = engine.readLayoutBuild(build, factorio_data);
            return factsOf(build, read.kind === 'read' ? read : null);
        },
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
    const written: string[] = [];
    const context = new Proxy({}, { get: (_, key) => key === 'measureText' ? () => ({ width: 0 }) : key === 'fillText' ? (text: string) => written.push(text) : () => {}, set: () => true });
    return {
        editor, said, drawn,
        build: () => build,
        select: (numbers: number[]) => editor.select(numbers),
        placed: () => editorEntitiesOf(build, rows).map(({ placed }) => placed),
        take(tool: EditorTool) {
            const held = tool.start(() => editor);
            const session = held.tool.start(picture);
            const pointer = (phase: ToolPointer['phase'], x: number, y: number, more: Partial<ToolPointer> = {}) => session.pointer!({ phase, x, y, px: { x: x * 32, y: y * 32 }, shift: false, ctrl: false, by: 'pointer', ...more });
            return {
                turn: (by: 1 | -1 = 1) => held.turn?.(by), cancel: () => session.cancel?.(), turns: held.turn !== undefined, pointer,
                click(x: number, y: number, more?: Partial<ToolPointer>) { pointer('down', x, y, more); pointer('up', x, y, more); },
                /** What the picture wrote with it, when it was shown last */
                words: () => written,
                /** What is in hand, where it would stand */
                shown() {
                    drawn.length = 0;
                    written.length = 0;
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
        const hand = take(entry), stays = entry.group!.label === 'Belts' || entry.group!.label === 'Undergrounds';
        for (let turn = 0; turn < turns; turn++) hand.turn();
        hand.pointer('hover', 3.2, -1.7);
        const shown = hand.shown();
        hand.click(3.2, -1.7);
        expect(placed().map(({ name }) => name), entry.key).toEqual([entry.icon]);
        expect(rects(placed().map(({ entity_number }) => entityKey(entity_number))), entry.key).toEqual(shown);
        // what stays in hand is not selected
        expect(selection().size, entry.key).toBe(stays ? 0 : 1);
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

it('announces the same underground-belt end that placement computes when turning near an entrance or exit', () => {
    const { take, placed, said } = bench();
    const hand = take(tool('underground-belt'));
    // Place entrance facing north at (0, 0), move two tiles north, turn CW then CCW -> must announce exit and place output
    hand.click(0.5, 0.5, { shift: true });
    hand.pointer('hover', 0.5, -1.5, { by: 'keys' });
    hand.turn(1);
    expect(said.at(-1)).toBe('Facing east, entrance');
    hand.turn(-1);
    expect(said.at(-1)).toBe('Facing north, exit');
    hand.click(0.5, -1.5, { shift: true });
    expect(placed().at(-1)).toMatchObject({ type: 'output' });
    expect(placed().at(-1)?.direction ?? 0).toBe(0);

    // Reverse case: swapped (would normally be exit), but behind an entrance -> flips back to input and announces entrance
    hand.click(5.5, 0.5, { shift: true });
    for (let turn = 0; turn < 4; turn++) hand.turn(1);
    hand.pointer('hover', 5.5, -1.5, { by: 'keys' });
    hand.turn(1);
    hand.turn(-1);
    expect(said.at(-1)).toBe('Facing north, entrance');
    hand.click(5.5, -1.5, { shift: true });
    expect(placed().at(-1)).toMatchObject({ type: 'input' });
});

it('announces loader direction changes matching the placed type', () => {
    const { take, placed, said } = bench();
    const hand = take(tool('loader'));
    hand.pointer('hover', 0.5, 0.5, { by: 'keys' });
    hand.turn(1);
    expect(said.at(-1)).toBe('Facing east, from the belt to the chest');
    for (let turn = 0; turn < 4; turn++) hand.turn(1);
    expect(said.at(-1)).toBe('Facing east, from the chest to the belt');
    hand.click(0.5, 0.5);
    expect(placed().at(-1)).toMatchObject({ name: 'loader', type: 'output', direction: 4 });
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

const tileAt = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x: x + 0.5, y: y + 0.5 }, ...more });
const chest = (x: number, y = 0) => tileAt('steel-chest', x, y);
const belt = (x: number, y: number, direction = 4) => tileAt('transport-belt', x, y, { direction });
const end = (type: 'input' | 'output', x: number) => tileAt('underground-belt', x, 0, { type, direction: 4 });

/** A belt in hand over these entities */
function drawing(...standing: NewEntity[]) {
    const made = bench();
    const { editor } = made;
    if (standing.length > 0) editor.edit(placeEntities(standing));
    const refused: string[] = [];
    const { edit } = editor;
    editor.edit = (...wanted) => {
        const outcome = edit(...wanted);
        if (outcome?.kind === 'refused') refused.push(outcome.reason);
        return outcome;
    };
    const hand = made.take(tool('transport-belt'));
    const move = (...tiles: [number, number][]) => { for (const [x, y] of tiles) hand.pointer('move', x + 0.5, y + 0.5); };
    return {
        ...made, hand, move, refused,
        /** Each piece as its tile and an arrow, `(` for an entrance and `)` for an exit */
        pieces: () => editor.entities.filter(({ kind }) => kind === 'belt').map(({ placed: { position: { x, y }, direction = 0, type } }) =>
            `${x - 0.5},${y - 0.5}${'^>v<'[direction / 4]}${type === undefined ? '' : type === 'input' ? '(' : ')'}`),
        /** Presses on the first tile, passes the others, and lets go on the last */
        draw(...tiles: [number, number][]) {
            hand.pointer('down', tiles[0][0] + 0.5, tiles[0][1] + 0.5);
            move(...tiles);
            hand.pointer('up', tiles.at(-1)![0] + 0.5, tiles.at(-1)![1] + 0.5);
        },
        shownTiles: () => hand.shown().map(([x, y]) => [x, y]),
    };
}

it('keeps to its line, turns where the pointer leaves it by two tiles, and is straight again where the pointer comes back', () => {
    const { hand, move, pieces, editor, draw, shownTiles } = drawing();
    draw([0, 0], [1, 1], [3, -1], [3, 0]);
    expect(pieces()).toEqual(['0,0>', '1,0>', '2,0>', '3,0>']);
    editor.undo();
    hand.pointer('down', 0.5, 0.5);
    move([2, 0], [2, 2], [2, 3]);
    expect(shownTiles()).toEqual([[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [2, 3]]);
    move([2, 0]);
    expect(shownTiles()).toEqual([[0, 0], [1, 0], [2, 0]]);
    move([1, 0]);
    hand.pointer('up', 1.5, 0.5);
    expect(pieces()).toEqual(['0,0>', '1,0>']);
});

it('turns at its end with R, and takes the way on to the next belt', () => {
    const { hand, move, pieces } = drawing();
    hand.pointer('down', 0.5, 0.5);
    move([2, 0]);
    hand.turn();
    // one tile beside is enough after R
    move([2, 1]);
    hand.turn();
    move([1, 1]);
    hand.pointer('up', 1.5, 1.5);
    expect(pieces()).toEqual(['0,0>', '1,0>', '2,0v', '2,1<', '1,1<']);
    hand.click(9.5, 9.5);
    expect(pieces().at(-1)).toBe('9,9<');
});

it('gives up the drag with Escape and keeps the belt in hand', () => {
    const { hand, move, pieces } = drawing();
    hand.pointer('down', 0.5, 0.5);
    move([4, 0]);
    expect(hand.cancel()).toBe(true);
    hand.pointer('up', 4.5, 0.5);
    expect(pieces()).toEqual([]);
    hand.click(0.5, 0.5);
    expect(pieces()).toEqual(['0,0^']);
});

it.each([
    ['as far as its reach', [2, 3, 4, 5], 8, ['0,0>', '7,0>', '8,0>', '1,0>(', '6,0>)'], null],
    ['in one go where the thing after it is too close', [2, 4], 6, ['0,0>', '6,0>', '1,0>(', '5,0>)'], null],
    ['up to there where no exit is in reach', [2, 3, 4, 5, 6], 9, ['0,0>', '1,0>'], 'No exit in reach. The other end of this underground belt can be 5 tiles away at most.'],
    ['up to there where the drag ends on it', [2], 2, ['0,0>', '1,0>'], 'Something stands in the way. Drag on past it, and the belt goes below it.'],
])('goes below what is in its way, %s', (_, chests, to, drawn, reason) => {
    const { build, draw, pieces, editor, hand, move } = drawing(...chests.map(x => chest(x)));
    const before = build();
    draw([0, 0], [to, 0]);
    expect(pieces()).toEqual(drawn);
    editor.undo();
    expect(build()).toBe(before);
    // the reason is with what is drawn, as an edit that was made tells it
    hand.pointer('down', 0.5, 0.5);
    move([to, 0]);
    expect(hand.shown()).toHaveLength(drawn.length);
    expect(hand.words()).toEqual(reason === null ? [] : [reason]);
});

it('goes below nothing between the ends of another underground belt, and not on its corner', () => {
    const inside = drawing(end('input', 0), chest(3), end('output', 5));
    inside.draw([1, 0], [2, 0]);
    expect(inside.pieces()).toEqual(['0,0>(', '5,0>)', '1,0>', '2,0>']);
    inside.editor.undo();
    inside.draw([1, 0], [4, 0]);
    expect(inside.pieces()).toEqual(['0,0>(', '5,0>)', '1,0>', '2,0>']);
    const corner = drawing(chest(2, 1));
    corner.draw([0, 0], [2, 0], [2, 4]);
    expect(corner.pieces()).toEqual(['0,0>', '1,0>', '2,0v']);
    const nothing = drawing(chest(0));
    nothing.draw([0, 0], [3, 0]);
    expect(nothing.pieces()).toEqual([]);
    expect(nothing.refused).toEqual(['Something else stands there.']);
});

it('joins a belt along its way, goes below one across it, and runs into the one that it ends on', () => {
    const line = [-1, 0, 1].map(y => belt(3, y, 8)), stood = ['3,-1v', '3,0v', '3,1v'];
    const across = drawing(...line);
    across.draw([0, 0], [6, 0]);
    expect(across.pieces()).toEqual([...stood, '0,0>', '1,0>', '5,0>', '6,0>', '2,0>(', '4,0>)']);
    const into = drawing(...line);
    into.draw([0, 0], [3, 0]);
    expect(into.pieces()).toEqual([...stood, '0,0>', '1,0>', '2,0>']);
    const along = drawing(belt(1, 0), belt(2, 0, 12));
    along.draw([0, 0], [4, 0]);
    expect(along.pieces()).toEqual(['1,0>', '2,0>', '0,0>', '3,0>', '4,0>']);
    // from the end of a belt to the side
    const on = drawing(belt(0, 0), belt(1, 0));
    on.draw([1, 0], [1, 3]);
    expect(on.pieces()).toEqual(['0,0>', '1,0v', '1,1v', '1,2v', '1,3v']);
});

it('makes no step of Undo where all of it stands there', () => {
    const { draw, build } = drawing(belt(0, 0), belt(1, 0));
    const before = build();
    draw([0, 0], [1, 0]);
    expect(build()).toBe(before);
});

const IRON = { name: 'iron-plate', quality: 'normal' as const };
const STATED = { item: [{ value: IRON }], supply_rate: [{ value: 7 }] };

it.each(['splitter', 'underground-belt', 'loader'])('puts a %s in the place of the belts under it, and keeps what is stated of them', name => {
    for (const tiles of [[0, 1, 2, 3, 4], [2]]) {
        const { editor, take, build } = bench();
        editor.edit(placeEntities(tiles.map(x => belt(x, 0))));
        const under = editor.entities.find(({ placed }) => placed.position.x === 2.5)!.entity_number;
        editor.edit(stateBeltEdit(under, { lanes: { 1: { item: IRON, supply_rate: 7 } } }));
        const hand = take(tool(name));
        hand.turn();
        hand.click(name === 'loader' ? 2.1 : 2.5, name === 'splitter' ? 1 : 0.5);
        expect(editor.entities.filter(({ prototype }) => prototype === name)).toHaveLength(1);
        expect(editor.entities.filter(({ placed: { name: other, position } }) => other === 'transport-belt' && position.x === 2.5)).toEqual([]);
        // on what is left of the belt, or on what stands there now
        const [first] = editor.entities;
        expect(editor.facts.beltOf(first)!.lanes[0].stated, tiles.join()).toMatchObject(STATED);
        expect(takeNews(build())?.words ?? []).toEqual(name === 'splitter' && tiles.length === 1 ? ['What was stated for the belt here is now stated for the splitter alone.'] : []);
    }
});

/** Belts that each state a rate of iron for lane 1, by the tile that states it */
const rated = (...belts: [NewEntity, number][]) => {
    const made = drawing(...belts.map(([entity]) => entity));
    const numbers = made.editor.entities.map(({ entity_number }) => entity_number);
    for (const [index, [, supply_rate]] of belts.entries()) made.editor.edit(stateBeltEdit(numbers[index], { lanes: { 1: { item: IRON, supply_rate } } }));
    /** The rates of the belt that a tile is of */
    const ratesAt = (x: number, y = 0) => made.editor.entities.flatMap(entity => entity.placed.position.x === x + 0.5 && entity.placed.position.y === y + 0.5
        ? made.editor.facts.beltOf(entity)!.lanes[0].stated.supply_rate?.map(({ value }) => value) : []);
    return { ...made, ratesAt };
};

it('keeps both values where an underground belt in the place of a stated belt joins another stated one', () => {
    const drawn = rated([belt(0, 0), 7], [belt(3, 0), 3]);
    drawn.editor.edit(placeEntities([chest(1)]));
    drawn.draw([0, 0], [2, 0]);
    expect(drawn.pieces()).toEqual(['3,0>', '0,0>(', '2,0>)']);
    expect(drawn.ratesAt(3)!.sort()).toEqual([3, 7]);
    const placed = rated([belt(0, 0), 7], [belt(3, 0), 3]);
    placed.editor.edit(placeEntities([end('output', 2)]));
    const hand = placed.take(tool('underground-belt'));
    hand.turn();
    hand.click(0.5, 0.5);
    expect(placed.pieces()).toEqual(['3,0>', '2,0>)', '0,0>(']);
    expect(placed.ratesAt(3)!.sort()).toEqual([3, 7]);
});

it.each([
    ['splitter', [belt(0, 0), belt(0, 1)], [0.5, 1]],
    ['loader', [belt(0, 0, 12), belt(1, 0)], [1, 0.5]],
] as const)('puts no %s in the place of two belts with different values, and says why', (name, belts, [x, y]) => {
    for (const second of [3, 7]) {
        const { take, build, refused, editor } = rated([belts[0], 7], [belts[1], second]);
        const before = build();
        const hand = take(tool(name));
        hand.turn();
        hand.click(x, y);
        expect(build() === before).toBe(second === 3);
        expect(refused).toEqual(second === 3 ? ['The belts here have different values stated, and what you place can keep only one of them. Give them the same values first, or remove one of them.'] : []);
        if (second === 7) expect(editor.facts.beltOf(editor.entities[0])!.lanes[0].stated).toMatchObject(STATED);
    }
});

it.each([
    ['an exit', 1, 'This parts another underground belt: its exit is left without an entrance.'],
    ['an entrance', 5, 'This parts another underground belt: its entrance is left without an exit.'],
    ['one that faces back', 3, 'This parts another underground belt: its two ends are not joined any more.'],
])('says what is left of an underground belt that %s parts', (_, turns, told) => {
    const { take, build } = drawing(end('input', 0), end('output', 4));
    const hand = take(tool('underground-belt'));
    for (let turn = 0; turn < turns; turn++) hand.turn();
    hand.pointer('hover', 2.5, 0.5);
    hand.shown();
    expect(hand.words().join()).toContain(told);
    hand.click(2.5, 0.5);
    expect(takeNews(build())?.words).toEqual([told]);
});

it('goes below what stands between the exit of one underground belt and the entrance of another', () => {
    const { draw, pieces } = drawing(end('input', -2), end('output', 0), chest(2), end('input', 4), end('output', 6));
    draw([1, 0], [3, 0]);
    expect(pieces().slice(4)).toEqual(['1,0>(', '3,0>)']);
});

it('takes no value from a belt that it does not replace, however far apart the build is', () => {
    for (const far of [1000, 999_998, 1_000_000]) {
        for (const by of ['drag', 'hand']) {
            const made = rated([belt(0, 0), 7], ...[far - 1000, far, far + 1000].map((y, index): [NewEntity, number] => [belt(-1, y + 1), index + 1]));
            made.editor.edit(placeEntities([chest(1)]));
            const before = made.build();
            if (by === 'drag') made.draw([0, 0], [2, 0]);
            else {
                const hand = made.take(tool('underground-belt'));
                hand.turn();
                hand.click(0.5, 0.5);
            }
            expect([far - 1000, far, far + 1000].map(y => made.ratesAt(-1, y + 1)), `${by} ${far}`).toEqual([[1], [2], [3]]);
            expect(made.ratesAt(0)).toEqual([7]);
            // the place where the value was stated is not in the build, and Undo has one step
            expect(Math.max(...made.placed().map(({ position }) => position.y))).toBe(far + 1001.5);
            made.editor.undo();
            expect(made.build()).toBe(before);
        }
    }
});
