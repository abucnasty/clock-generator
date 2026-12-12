// @vitest-environment happy-dom
import { fireEvent, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { FactorioDataService, regionOrbitsOfConfig, type Config, type FoundOrbit } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { ConfigPaths } from '../../../clock-generator/dist/config/config-paths.js';
import { loadConfigFromFile } from '../../../clock-generator/dist/config/loader.js';
import { belt, bufferChest, build, containerChest, drill, inserter, machine, show } from '../test/fixtures';
import { configToFormData } from '../utils/configForm/configMapping';
import { duplicateEntity } from '../utils/configForm/edits';
import type { ConfigFormData } from '../utils/configForm/formData';
import { selectBuildEntity } from '../utils/buildViewContext';
import { SURFACE } from '../theme/tokens';
import { TILE_GRID_SHADE } from '../theme/tileGrid';
import { beltColour, regionColour } from '../utils/layoutColours';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { LayoutView } from './LayoutView';

let utilityConfig: Config;
let utility: ConfigFormData;
let orbits: FoundOrbit[] | null;
beforeAll(async () => {
    FactorioDataService.initialize(JSON.parse(factorioData));
    utilityConfig = await loadConfigFromFile(ConfigPaths.UTILITY_SCIENCE_320_METERED_TAKERS);
    utility = configToFormData(utilityConfig);
    // the finder's own answer for utility 320, as the worker gives it
    orbits = regionOrbitsOfConfig(utilityConfig);
});

const draw = (form: ConfigFormData, props: Partial<Parameters<typeof LayoutView>[0]> = {}) => show(
    <LayoutView machines={form.machines} inserters={form.inserters} belts={form.belts} chests={form.chests} drills={form.drills?.configs ?? []}
        orbits={null} selection={null} onSelectionChange={() => {}} {...props} />,
);
const buttons = (container: HTMLElement, label: RegExp) => within(container).getAllByRole('button', { name: label });
const rotation = (element: Element) => Number(/rotate\((-?[\d.]+)\)/.exec(element.getAttribute('transform') ?? '')?.[1]);

describe('the Layout view of utility 320', () => {
    it('shows 9 machines, 21 inserters by their numbers and 13 belt tiles, each coloured by its belt', () => {
        const { container } = draw(utility);
        expect(buttons(container, /^Machine \d+$/)).toHaveLength(9);
        expect(buttons(container, /^Inserter \d+$/)).toHaveLength(21);
        // the number of each inserter (1 to 21) and each machine (1 to 9) is drawn in native SVG text
        const numbers = [...container.querySelectorAll('svg text:not([data-box-number])')].map(text => text.textContent ?? '').filter(text => /^\d+$/.test(text));
        expect(numbers.map(Number).sort((a, b) => a - b)).toEqual(Array.from({ length: 21 }, (_, index) => index + 1));
        const boxNumbers = [...container.querySelectorAll('svg text[data-box-number]')].map(text => Number(text.textContent));
        expect(boxNumbers.sort((a, b) => a - b)).toEqual(Array.from({ length: 9 }, (_, index) => index + 1));
        const tiles = buttons(container, /^Belt \d+$/);
        expect(tiles).toHaveLength(13);
        const perBelt = new Map<number, number>();
        for (const tile of tiles) {
            const belt = Number(/\d+/.exec(tile.getAttribute('aria-label')!)![0]);
            perBelt.set(belt, (perBelt.get(belt) ?? 0) + 1);
            expect(tile.querySelector('rect')!.getAttribute('fill')).toBe(beltColour(belt));
        }
        expect([...perBelt.entries()].sort((a, b) => a[0] - b[0])).toEqual([[1, 1], [2, 3], [3, 3], [4, 3], [5, 3]]);
    });

    it('draws the belt direction on the drop tiles of inserters 1, 4, 11, 13, 18 and 19 and on no pickup tile', () => {
        const { container } = draw(utility);
        const arrows = buttons(container, /^Belt \d+$/).flatMap(tile => {
            const arrow = tile.querySelector('polygon');
            return arrow ? [{ belt: tile.getAttribute('aria-label'), turn: rotation(arrow) }] : [];
        });
        // the belt direction of each of those drops (0 north, 8 south, 12 west) times 22.5 degrees; belt 4 takes arms 1, 4 and 13, belt 3 arms 11, 18 and 19
        const direction = (id: number) => utilityConfig.inserters.find(it => it.id === id)!.sink as { belt_direction?: number };
        const expected = [1, 4, 13].map(id => ['Belt 4', direction(id).belt_direction! * 22.5]).concat([11, 18, 19].map(id => ['Belt 3', direction(id).belt_direction! * 22.5]));
        expect(arrows.map(it => [it.belt, it.turn]).sort()).toEqual(expected.sort());
        expect(arrows).toHaveLength(6);
        // the seven tiles inserters pick from carry no arrow
        expect(buttons(container, /^Belt \d+$/).filter(tile => tile.querySelector('polygon') === null)).toHaveLength(7);
    });

    it('draws no region while the answer is null, and tints machines 1, 2, 3, 5 and 6, 7, 8, 9 with the engine\'s answer', () => {
        const none = draw(utility);
        const halo = (container: HTMLElement, id: number) => within(container).getByRole('button', { name: `Machine ${id}` }).querySelectorAll('rect:not([data-box-number-bg])');
        for (const id of [1, 4, 6]) expect(halo(none.container, id)).toHaveLength(1);
        none.unmount();

        const { container } = draw(utility, { orbits });
        const tintOf = (id: number) => halo(container, id)[0].getAttribute('fill');
        for (const id of [1, 2, 3, 5]) expect(tintOf(id), `machine ${id}`).toBe(regionColour(1));
        for (const id of [6, 7, 8, 9]) expect(tintOf(id), `machine ${id}`).toBe(regionColour(2));
        // the cryogenic plant they share stands between them
        expect(tintOf(4)).toBe(regionColour(0));
        expect(container.textContent).toContain('Region 1: machines 1, 2, 3, 5');
        expect(container.textContent).toContain('Number: the inserter\'s number, as in the List.');
        expect(container.textContent).toContain('Region 2: machines 6, 7, 8, 9');
    });

    it('draws no region where the finder refused one', () => {
        const refused: FoundOrbit[] = [{ kind: 'refused', reason: 'no_map', group: 'g', anchor: ['machine:4'], regions: [{ key: 'machine:4/region:1', nodes: ['machine:1'], arms: [] }] }];
        const { container } = draw(utility, { orbits: refused });
        expect(within(container).getByRole('button', { name: 'Machine 1' }).querySelectorAll('rect:not([data-box-number-bg])')).toHaveLength(1);
        expect(container.textContent).not.toContain('Region');
    });
});

describe('the pictures of the Layout view', () => {
    it('draws a machine as native SVG images inside its box with its number and zero foreignObject elements', () => {
        const { container } = draw(utility);
        expect(container.querySelector('foreignObject')).toBeNull();
        const machine = utility.machines.find(it => it.id === 3)!;
        const box = within(container).getByRole('button', { name: 'Machine 3' });
        const footprint = box.querySelector('rect:not([data-box-number-bg])')!;
        const boxX = Number(footprint.getAttribute('x')), boxY = Number(footprint.getAttribute('y'));
        const boxW = Number(footprint.getAttribute('width')), boxH = Number(footprint.getAttribute('height'));
        const images = [...box.querySelectorAll('image')];
        expect(images.map(it => it.getAttribute('href'))).toEqual([`/icons/${machine.recipe}.png`, `/icons/${machine.prototype}.png`]);
        for (const image of images) {
            const x = Number(image.getAttribute('x')), y = Number(image.getAttribute('y'));
            const w = Number(image.getAttribute('width')), h = Number(image.getAttribute('height'));
            expect(x).toBeGreaterThanOrEqual(boxX);
            expect(y).toBeGreaterThanOrEqual(boxY);
            expect(x + w).toBeLessThanOrEqual(boxX + boxW);
            expect(y + h).toBeLessThanOrEqual(boxY + boxH);
        }
        const badge = box.querySelector('[data-box-number]')!;
        expect(badge.textContent).toBe('3');
        expect(box.querySelector('title')!.textContent).toBe(`Machine 3: ${machine.recipe}`);
    });

    it('falls back to SVG text inside the box when an icon fails to load', () => {
        const form = build({ machines: [machine(1, { recipe: 'missing-recipe', position: { x: 2.5, y: 2.5 } })] });
        const { container } = draw(form);
        const box = within(container).getByRole('button', { name: 'Machine 1' });
        const image = box.querySelector('image[href="/icons/missing-recipe.png"]')!;
        fireEvent.error(image);
        expect(box.querySelector('image[href="/icons/missing-recipe.png"]')).toBeNull();
        expect(box.querySelector('[data-box-label]')!.textContent).toContain('missing-recipe');
    });

    it('names the items of each belt in the legend by their icons', () => {
        const { container } = draw(utility);
        const legend = container.querySelector('[data-layout-legend]')!;
        const belt = utility.belts.find(it => it.id === 4)!;
        const icons = [...legend.querySelectorAll('img')].map(it => it.getAttribute('src'));
        for (const lane of belt.lanes.filter(it => it.ingredient !== '')) expect(icons).toContain(`/icons/${lane.ingredient}.png`);
    });

    it('draws a barrel recipe with its recipe icon', () => {
        const form = build({ machines: [machine(1, { recipe: 'water-barrel', position: { x: 2.5, y: 2.5 } })] });
        const { container } = draw(form);
        const box = within(container).getByRole('button', { name: 'Machine 1' });
        expect(box.querySelector('image')?.getAttribute('href')).toBe('/icons/water-barrel-recipe.png');
    });
});

describe('playback and docked layout', () => {
    const form = build({
        machines: [machine(1, { prototype: 'assembling-machine-3', position: { x: 3.5, y: 2.5 } })],
        belts: [belt(1)],
        inserters: [
            inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, position: { x: 1.5, y: 2.5 }, direction: 12 }),
            inserter(2, { position: { x: 12.5, y: 2.5 } }),
        ],
    });

    it('centres the playback outlines on entities and draws them beneath every badge', () => {
        const playback = { on: new Set<number>(), outlined: new Set(['machine:1', 'belt:1', 'inserter:1']) };
        const { container } = draw(form, { playback });
        const outlines = container.querySelector('[data-playback-outlines]')!;
        expect(outlines).not.toBeNull();
        expect(outlines.getAttribute('pointer-events')).toBe('none');
        const rects = [...outlines.querySelectorAll('rect')];
        const expected = [
            { x: 3.5, y: 2.5, size: 3.24, strokeWidth: '4', rx: '4' },
            { x: 0.5, y: 2.5, size: 1.16, strokeWidth: '3.5', rx: '3' },
            { x: 1.5, y: 2.5, size: 1.16, strokeWidth: '4', rx: '4' },
        ];
        expect(rects).toHaveLength(expected.length);
        for (const [index, rect] of rects.entries()) {
            const { x, y, size, strokeWidth, rx } = expected[index];
            const width = Number(rect.getAttribute('width'));
            const height = Number(rect.getAttribute('height'));
            expect(width).toBeCloseTo(size * LAYOUT_TILE_PX);
            expect(height).toBeCloseTo(size * LAYOUT_TILE_PX);
            expect(Number(rect.getAttribute('x')) + width / 2).toBeCloseTo(x * LAYOUT_TILE_PX);
            expect(Number(rect.getAttribute('y')) + height / 2).toBeCloseTo(y * LAYOUT_TILE_PX);
            expect(rect.getAttribute('stroke')).toBe('#FFA600');
            expect(rect.getAttribute('stroke-width')).toBe(strokeWidth);
            expect(rect.getAttribute('rx')).toBe(rx);
        }
        const badges = [...container.querySelectorAll('[data-inserter-badge]')];
        expect(badges).toHaveLength(2);
        for (const badge of badges) expect(outlines.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('marks a lit inserter with a yellow badge and a dark corner dot', () => {
        const playback = { on: new Set([1]), outlined: new Set<string>() };
        const { container } = draw(form, { playback });
        const badges = [...container.querySelectorAll('[data-inserter-badge]')];
        const badge = (id: number) => badges.find(rect => rect.parentElement?.querySelector('text')?.textContent === String(id))!;
        const lit = badge(1);
        expect(lit.getAttribute('data-on')).toBe('');
        expect(lit.getAttribute('fill')).toBe('#F0E442');
        const dot = lit.parentElement!.querySelector('circle')!;
        expect(dot).not.toBeNull();
        expect(Number(dot.getAttribute('cx'))).toBeCloseTo(Number(lit.getAttribute('x')) + 1);
        expect(Number(dot.getAttribute('cy'))).toBeCloseTo(Number(lit.getAttribute('y')) + 1);
        expect(dot.getAttribute('r')).toBe('3.2');
        expect(dot.getAttribute('fill')).toBe('#1a1a1a');
        expect(dot.getAttribute('stroke')).toBe('#F0E442');
        expect(dot.getAttribute('stroke-width')).toBe('1.3');
        const unlit = badge(2);
        expect(unlit.hasAttribute('data-on')).toBe(false);
        expect(unlit.getAttribute('fill')).toBe('#ffffff');
        expect(unlit.parentElement?.querySelector('circle')).toBeNull();
    });

    it('reports pointing at picture entities and leaves out the help during playback', () => {
        const onPoint = vi.fn();
        const playback = { on: new Set<number>(), outlined: new Set<string>(), onPoint };
        const { container } = draw(form, { playback });
        for (const [kind, name] of [['machine', 'Machine 1'], ['belt', 'Belt 1'], ['inserter', 'Inserter 1']] as const) {
            const entity = within(container).getByRole('button', { name });
            fireEvent.mouseEnter(entity);
            expect(onPoint).toHaveBeenLastCalledWith({ kind, id: 1 });
            fireEvent.mouseLeave(entity);
            expect(onPoint).toHaveBeenLastCalledWith(null);
        }
        expect(onPoint).toHaveBeenCalledTimes(6);
        const legend = container.querySelector('[data-layout-legend]')!;
        expect(legend.textContent).toContain('Belt 1');
        expect(legend.textContent).not.toContain("Number: the inserter's number");
    });

    it('puts working zoom controls in the dock header with larger belt labels and shorter help', () => {
        const zoomSlot = document.createElement('div');
        const box = { onPreview: vi.fn(), onCommit: vi.fn() };
        const view = draw(form, { zoomSlot, box });
        const canvas = within(view.container).getByRole('group', { name: 'The layout of the build' }).parentElement!;
        const controls = within(zoomSlot);
        const button = (name: string) => controls.getByRole('button', { name });
        for (const name of ['Zoom in', 'Zoom out', 'Fit View', 'Draw a box']) {
            expect(button(name)).toBeTruthy();
            expect(within(canvas).queryByRole('button', { name })).toBeNull();
        }
        const transform = () => canvas.querySelector('svg > g[transform]')?.getAttribute('transform');
        const fitted = transform();
        expect(fitted).toBeTruthy();
        fireEvent.click(button('Zoom in'));
        expect(transform()).not.toBe(fitted);
        fireEvent.click(button('Zoom out'));
        const zoomedOut = transform();
        fireEvent.click(button('Zoom out'));
        expect(transform()).not.toBe(zoomedOut);
        fireEvent.click(button('Fit View'));
        expect(transform()).toBe(fitted);
        fireEvent.click(button('Draw a box'));
        expect(button('Draw a box').getAttribute('aria-pressed')).toBe('true');
        expect(view.container.querySelector('[data-belt-label]')?.getAttribute('font-size')).toBe('11.5');
        const compactHelp = 'Numbers match the List. Inserters pick up at the dot and drop at the arrow. Belt arrows show travel direction.';
        expect(view.container.querySelector('[data-layout-legend]')?.textContent).toContain(compactHelp);
        expect(view.container.querySelector('[data-layout-legend]')?.textContent).not.toContain('Click or press Enter to edit.');
        view.unmount();

        const edit: NonNullable<Parameters<typeof LayoutView>[0]['edit']> = {
            machines: form.machines, inserters: form.inserters, belts: form.belts, chests: form.chests, drills: [],
            recipeNames: [], itemNames: [], getRecipeInfo: () => ({ ingredients: [], results: [] }),
            onPatchMachine: vi.fn(), onUpdateInserter: vi.fn(), onUpdateBelt: vi.fn(), onUpdateChest: vi.fn(), onSwitchChestType: vi.fn(), onUpdateDrill: vi.fn(),
            onDeleteMachine: vi.fn(), onDeleteInserter: vi.fn(), onDeleteBelt: vi.fn(), onDeleteChest: vi.fn(), onDeleteDrill: vi.fn(),
        };
        const editable = draw(form, { zoomSlot, edit });
        expect(editable.container.querySelector('[data-layout-legend]')?.textContent).toContain(`${compactHelp} Click or press Enter to edit.`);
        expect(controls.queryByRole('button', { name: 'Draw a box' })).toBeNull();
        editable.unmount();

        const undocked = draw(form, { box });
        const undockedCanvas = within(undocked.container).getByRole('group', { name: 'The layout of the build' }).parentElement!;
        const strip = within(undockedCanvas).getByRole('button', { name: 'Zoom in' }).parentElement!;
        const position = getComputedStyle(strip);
        expect([position.position, position.left, position.bottom, position.flexDirection]).toEqual(['absolute', '8px', '8px', 'column']);
        expect(undocked.container.querySelector('[data-belt-label]')?.getAttribute('font-size')).toBe('8.5');
    });
});

describe('the belt labels and the tiles of the Layout view', () => {
    // a box from the attributes of a drawn badge or label, in picture units (a label's text is drawn up from its baseline)
    const box = (element: Element, width: number, height: number, up = 0) => ({ x: Number(element.getAttribute('x')), y: Number(element.getAttribute('y')) - up, width, height });
    const overlaps = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

    it('puts no belt label under an inserter number or the matching number beside it', () => {
        const { container } = draw(utility, { orbits });
        const labels = [...container.querySelectorAll('[data-belt-label]')];
        expect(labels).toHaveLength(13);
        const covers = [
            ...[...container.querySelectorAll('[data-inserter-badge]')].map(it => box(it, Number(it.getAttribute('width')), 15)),
            ...[...container.querySelectorAll('[data-twin-label]')].map(it => box(it, 5.8 * (it.textContent ?? '').length, 11, 10)),
        ];
        // 21 numbers, and the matching number beside the 18 that have one (the cryogenic plant's three inserters have none)
        expect(covers).toHaveLength(21 + 18);
        for (const label of labels) {
            const mine = box(label, 5.4 * (label.textContent ?? '').length + 2, 9, 8);
            expect(covers.filter(cover => overlaps(mine, cover)), `${label.textContent} at ${mine.x}, ${mine.y}`).toEqual([]);
        }
    });

    it('draws each belt tile on the square of its tile: its corner is a whole number of tiles', () => {
        const { container } = draw(utility);
        for (const tile of buttons(container, /^Belt \d+$/)) {
            const square = tile.querySelector('rect')!;
            expect(Number(square.getAttribute('x')) % LAYOUT_TILE_PX === 0).toBe(true);
            expect(Number(square.getAttribute('y')) % LAYOUT_TILE_PX === 0).toBe(true);
            expect(Number(square.getAttribute('width'))).toBe(LAYOUT_TILE_PX);
        }
    });
});

describe('the pictures of a drill and a chest', () => {
    it('draws a drill as its ore\'s icon with its type in the corner, and a chest and a car as their types\' icons', () => {
        const form = build({
            machines: [machine(1, { position: { x: 10.5, y: 10.5 }, prototype: 'assembling-machine-3' })],
            chests: [bufferChest(1, { position: { x: 20.5, y: 10.5 } }), containerChest(2, 'car', { position: { x: 30, y: 10 } })],
            inserters: [],
            drills: { configs: [drill(1, { position: { x: 4.5, y: 10.5 }, mined_item_name: 'iron-ore', type: 'electric-mining-drill' })] },
        });
        const { container } = draw(form);
        const sources = (name: string) => [...within(container).getByRole('button', { name }).querySelectorAll('image')].map(it => it.getAttribute('href'));
        expect(sources('Drill 1')).toEqual(['/icons/iron-ore.png', '/icons/electric-mining-drill.png']);
        expect(sources('Chest 1')).toEqual(['/icons/steel-chest.png']);
        expect(sources('Car 2')).toEqual(['/icons/car.png']);
    });
});

describe('the ground of the Layout view', () => {
    it('is the checker of the icon slots, one square to a tile, and moves with the picture', () => {
        const { container } = draw(utility);
        const pattern = container.querySelector('[data-layout-ground] pattern')!;
        const squares = [...pattern.querySelectorAll('rect')];
        // two tiles by two: the dark of the diagram's canvas, with the lighter shade on the tiles whose two numbers add to an odd one
        expect(pattern.getAttribute('width')).toBe(String(2 * LAYOUT_TILE_PX));
        expect(squares.map(it => it.getAttribute('fill'))).toEqual([SURFACE.inset, TILE_GRID_SHADE, TILE_GRID_SHADE]);
        expect(squares.slice(1).map(it => [Number(it.getAttribute('x') ?? 0), Number(it.getAttribute('y') ?? 0), it.getAttribute('width')])).toEqual([[LAYOUT_TILE_PX, 0, String(LAYOUT_TILE_PX)], [0, LAYOUT_TILE_PX, String(LAYOUT_TILE_PX)]]);
        // the squares scale and move with the picture, so a square stays one tile
        const group = container.querySelector('svg > g:not([data-layout-ground])')!;
        expect(pattern.getAttribute('patternTransform')).toBe(group.getAttribute('transform'));
    });
});

describe('a build with missing positions', () => {
    it('says why and draws no picture when no entity has a position', () => {
        const { container } = draw(build({ machines: [machine(1)], inserters: [inserter(1)] }));
        expect(container.textContent).toBe('This build has no positions; paste a blueprint of it');
        expect(container.querySelector('svg')).toBeNull();
    });

    it('draws what has a position and lists the rest by id', () => {
        const form: ConfigFormData = { ...utility,
            machines: utility.machines.map(it => it.id === 3 ? { ...it, position: undefined } : it),
            inserters: utility.inserters.map(it => it.id === 5 || it.id === 6 ? { ...it, position: undefined } : it) };
        const { container } = draw(form);
        expect(buttons(container, /^Machine \d+$/)).toHaveLength(8);
        expect(buttons(container, /^Inserter \d+$/)).toHaveLength(19);
        expect(container.querySelector('[data-layout-left-out]')!.textContent).toBe('Not drawn, no position: Machine 3, Inserter 5, Inserter 6.');
    });
});

describe('two entities at one place', () => {
    it('draws both and marks each with the other', () => {
        const index = utility.inserters.findIndex(it => it.id === 4);
        const doubled = duplicateEntity(utility, 'inserters', index);
        const copy = doubled.inserters.at(-1)!;
        expect(copy.position).toEqual(utility.inserters[index].position);
        const { container } = draw(doubled);
        expect(buttons(container, /^Inserter \d+$/)).toHaveLength(22);
        expect(container.querySelectorAll('[data-same-place]')).toHaveLength(2);
        const notes = [...container.querySelectorAll('[data-layout-same-place] li')].map(it => it.textContent);
        expect([...notes].sort()).toEqual([`Inserter 4: same place as inserter ${copy.id}`, `Inserter ${copy.id}: same place as inserter 4`].sort());
    });
});

describe('selecting in the view', () => {
    it('gives the selection handler what the diagram gives for an inserter, which the page stores as the diagram does', async () => {
        const onSelectionChange = vi.fn();
        const { container, user } = draw(utility, { onSelectionChange });
        await user.click(within(container).getByRole('button', { name: 'Inserter 5' }));
        expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({ kind: 'inserter', id: 5 });
        expect(selectBuildEntity(utility, onSelectionChange.mock.calls[0][0])).toMatchObject({ kind: 'inserter', id: 5 });
    });

    it('marks the selected entity and names it', () => {
        const { container } = draw(utility, { selection: { kind: 'inserter', id: 5 } });
        expect(container.textContent).toContain('Selected: Inserter 5.');
        expect(within(container).getByRole('button', { name: 'Inserter 5' }).getAttribute('aria-pressed')).toBe('true');
    });

    it('shows a ring on the entity a keyboard user has reached, and selects it with Enter', async () => {
        const onSelectionChange = vi.fn();
        const { container, user } = draw(utility, { onSelectionChange });
        const first = buttons(container, /./)[0];
        await user.tab();
        // tab goes to the first entity of the picture or to a control before it: go on until the picture's first button
        for (let step = 0; step < 6 && document.activeElement !== first; step++) await user.tab();
        expect(document.activeElement).toBe(first);
        expect(first.hasAttribute('data-focused')).toBe(true);
        await user.keyboard('{Enter}');
        expect(onSelectionChange).toHaveBeenCalledOnce();
        await user.tab();
        expect(first.hasAttribute('data-focused')).toBe(false);
    });
});

describe('the box mode of the Layout view', () => {
    const FRAME = { left: 40, top: 30 };
    const machines = [1, 2, 3].map(id => machine(id, { prototype: 'assembling-machine-3', position: { x: id * 10, y: 0 } }));
    const boxProp = () => ({ onPreview: vi.fn(), onCommit: vi.fn() });
    function drawBox(box: ReturnType<typeof boxProp> | null = boxProp()) {
        const view = show(<LayoutView machines={machines} inserters={[]} belts={[]} chests={[]} drills={[]} orbits={null} selection={null} onSelectionChange={() => {}} box={box ?? undefined} />);
        const svg = view.container.querySelector<SVGSVGElement>('svg[aria-label="The layout of the build"]')!;
        svg.getBoundingClientRect = () => ({ left: FRAME.left, top: FRAME.top, right: FRAME.left + 800, bottom: FRAME.top + 640, width: 800, height: 640, x: FRAME.left, y: FRAME.top, toJSON: () => ({}) });
        const capture = { set: vi.fn(), release: vi.fn() };
        Object.assign(svg, { setPointerCapture: capture.set, releasePointerCapture: capture.release });
        const transform = () => {
            const [x, y, zoom] = /translate\((-?[\d.e+-]+) (-?[\d.e+-]+)\) scale\((-?[\d.e+-]+)\)/.exec(view.container.querySelector('svg g[transform^="translate"]')!.getAttribute('transform')!)!.slice(1).map(Number);
            return { x, y, zoom };
        };
        /** The client position of a machine's centre */
        const centre = (id: number) => { const t = transform(); return { x: FRAME.left + t.x + id * 10 * LAYOUT_TILE_PX * t.zoom, y: FRAME.top + t.y }; };
        const down = (at: { x: number; y: number }) => fireEvent.pointerDown(svg, { clientX: at.x, clientY: at.y, pointerId: 7, button: 0 });
        const move = (at: { x: number; y: number }) => fireEvent.pointerMove(svg, { clientX: at.x, clientY: at.y, pointerId: 7 });
        const up = (at: { x: number; y: number }) => fireEvent.pointerUp(svg, { clientX: at.x, clientY: at.y, pointerId: 7 });
        const toggle = () => within(view.container).getByRole('button', { name: 'Draw a box' });
        return { ...view, svg, capture, transform, centre, down, move, up, toggle, box };
    }
    /** From just left of machine 1's centre to just right of machine 2's, and 20 pixels down and up */
    const acrossFirstTwo = (view: ReturnType<typeof drawBox>) => ({ from: { x: view.centre(1).x - 10, y: view.centre(1).y - 20 }, to: { x: view.centre(2).x + 10, y: view.centre(2).y + 20 } });

    it('has the Draw a box toggle in the tool strip only where a box is asked for, off at first', () => {
        const { toggle } = drawBox();
        expect(toggle().getAttribute('aria-pressed')).toBe('false');
        expect(within(drawBox(null).container).queryByRole('button', { name: 'Draw a box' })).toBeNull();
    });

    it('pans on a drag while the mode is off, as before', () => {
        const view = drawBox();
        const before = view.transform();
        view.down({ x: 300, y: 300 });
        view.move({ x: 340, y: 330 });
        view.up({ x: 340, y: 330 });
        expect(view.transform()).toEqual({ ...before, x: before.x + 40, y: before.y + 30 });
        expect(view.container.querySelector('[data-layout-box]')).toBeNull();
        expect(view.box!.onCommit).not.toHaveBeenCalled();
    });

    it('draws a rectangle in frame pixels instead of panning, holds the pointer, takes the machines whose centre is inside, and is off again after one box', () => {
        const view = drawBox();
        fireEvent.click(view.toggle());
        expect(view.toggle().getAttribute('aria-pressed')).toBe('true');
        const before = view.transform();
        const { from, to } = acrossFirstTwo(view);
        view.down(from);
        expect(view.capture.set).toHaveBeenCalledWith(7);
        view.move(to);
        expect(view.transform()).toEqual(before);
        const drawn = view.container.querySelector('[data-layout-box]')!;
        expect(Number(drawn.getAttribute('x'))).toBeCloseTo(from.x - FRAME.left);
        expect(Number(drawn.getAttribute('y'))).toBeCloseTo(from.y - FRAME.top);
        expect(Number(drawn.getAttribute('width'))).toBeCloseTo(to.x - from.x);
        expect(view.box!.onPreview).toHaveBeenLastCalledWith([1, 2]);
        view.up(to);
        expect(view.capture.release).toHaveBeenCalledWith(7);
        expect(view.box!.onCommit).toHaveBeenCalledTimes(1);
        expect(view.box!.onCommit).toHaveBeenCalledWith([1, 2]);
        expect(view.box!.onPreview).toHaveBeenLastCalledWith(null);
        expect(view.container.querySelector('[data-layout-box]')).toBeNull();
        expect(view.toggle().getAttribute('aria-pressed')).toBe('false');
        expect(view.transform()).toEqual(before);
    });

    it('takes a drag under 4 pixels for a click: it takes nothing, and the mode stays on', () => {
        const view = drawBox();
        fireEvent.click(view.toggle());
        const at = view.centre(1);
        view.down(at);
        view.move({ x: at.x + 2, y: at.y + 1 });
        view.up({ x: at.x + 2, y: at.y + 1 });
        expect(view.box!.onCommit).not.toHaveBeenCalled();
        expect(view.toggle().getAttribute('aria-pressed')).toBe('true');
        expect(view.capture.release).toHaveBeenCalled();
    });

    it('ends the mode and an unfinished box on Escape, and lets go of the pointer', () => {
        const view = drawBox();
        fireEvent.click(view.toggle());
        const { from, to } = acrossFirstTwo(view);
        view.down(from);
        view.move(to);
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(view.container.querySelector('[data-layout-box]')).toBeNull();
        expect(view.toggle().getAttribute('aria-pressed')).toBe('false');
        expect(view.capture.release).toHaveBeenCalledWith(7);
        expect(view.box!.onPreview).toHaveBeenLastCalledWith(null);
        view.up(to);
        expect(view.box!.onCommit).not.toHaveBeenCalled();
    });

    it('lets go of the pointer when the browser cancels it, and commits nothing', () => {
        const view = drawBox();
        fireEvent.click(view.toggle());
        const { from, to } = acrossFirstTwo(view);
        view.down(from);
        view.move(to);
        fireEvent.pointerCancel(view.svg, { pointerId: 7 });
        expect(view.capture.release).toHaveBeenCalledWith(7);
        expect(view.box!.onCommit).not.toHaveBeenCalled();
        expect(view.container.querySelector('[data-layout-box]')).toBeNull();
    });

    it('still zooms with the buttons and the wheel in the mode, and Fit View brings the view back', () => {
        const view = drawBox();
        fireEvent.click(view.toggle());
        const fitted = view.transform();
        fireEvent.click(within(view.container).getByRole('button', { name: 'Zoom in' }));
        expect(view.transform().zoom).toBeGreaterThan(fitted.zoom);
        const zoomed = view.transform().zoom;
        const wheel = new WheelEvent('wheel', { deltaY: 200, bubbles: true, cancelable: true });
        Object.defineProperties(wheel, { clientX: { value: 300 }, clientY: { value: 300 } });
        fireEvent(view.svg, wheel);
        expect(view.transform().zoom).toBeLessThan(zoomed);
        fireEvent.click(within(view.container).getByRole('button', { name: 'Fit View' }));
        expect(view.transform()).toEqual(fitted);
        expect(view.toggle().getAttribute('aria-pressed')).toBe('true');
    });

    it('reads the box through a pan and a zoom, so the machines in it are the ones drawn there', () => {
        const view = drawBox();
        fireEvent.click(within(view.container).getByRole('button', { name: 'Zoom in' }));
        view.down({ x: 500, y: 400 });
        view.move({ x: 540, y: 380 });
        view.up({ x: 540, y: 380 });
        fireEvent.click(view.toggle());
        const { from, to } = acrossFirstTwo(view);
        view.down(from);
        view.move(to);
        view.up(to);
        expect(view.box!.onCommit).toHaveBeenCalledWith([1, 2]);
    });
});

describe('a machine that is not clocked', () => {
    it('is drawn at its place and size, marked, with the reason as its name, and a click on it selects nothing', () => {
        const onSelectionChange = vi.fn();
        const props = { notClocked: [{ entity_number: 7, name: 'assembling-machine-2', position: { x: 5.5, y: 1.5 }, direction: 0, words: 'not clocked: it has no recipe.' }] };
        const { container } = show(<LayoutView machines={[]} inserters={[]} belts={[]} chests={[]} drills={[]} orbits={null} selection={null} onSelectionChange={onSelectionChange} {...props} />);
        const mark = within(container).queryByRole('img', { name: /not clocked: it has no recipe/ });
        expect(mark).not.toBeNull();
        expect(mark?.getAttribute('aria-label')).toBe('Machine 7, not clocked: it has no recipe.');
        expect(mark?.querySelector('title')?.textContent).toBe('Machine 7, not clocked: it has no recipe.');
        expect([...mark!.querySelectorAll('tspan')].map(line => line.textContent)).toEqual(['Machine 7', 'not clocked']);
        const rect = mark?.querySelector('rect');
        expect([rect?.getAttribute('x'), rect?.getAttribute('y'), rect?.getAttribute('width'), rect?.getAttribute('height')].map(Number))
            .toEqual([4 * LAYOUT_TILE_PX, 0, 3 * LAYOUT_TILE_PX, 3 * LAYOUT_TILE_PX]);
        expect(mark?.textContent).toContain('not clocked');
        expect(within(container).queryAllByRole('button', { name: /^Machine/ })).toEqual([]);
        if (mark) fireEvent.click(mark);
        expect(onSelectionChange).not.toHaveBeenCalled();
    });
});
