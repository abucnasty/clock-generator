// @vitest-environment happy-dom
import { itemRef as fixtureItem, recipeRef } from 'clock-generator/light';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { FactorioDataService, regionOrbitsOfConfig, type Config, type FoundOrbit } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { config_paths } from '../../../clock-generator/dist/config/config-paths.js';
import { loadConfigFromFile } from '../../../clock-generator/dist/config/loader.js';
import { belt, bufferChest, build, containerChest, drill, inserter, machine, show } from '../test/fixtures';
import { configToFormData } from '../utils/configForm/configMapping';
import { duplicateEntity } from '../utils/configForm/edits';
import type { ConfigFormData } from '../utils/configForm/formData';
import { selectBuildEntity } from '../utils/buildViewContext';
import { beltColour, regionColour } from '../utils/layoutColours';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { overlap } from '../utils/layoutMarks';
import { LayoutView } from './LayoutView';
import { type LaneEditor, type LaneEditorBelt, tileKey } from '../utils/layoutLanes';
import { installOf, UTILITY_320_WIRING } from '../test/utilityWiring';
import { COMBINATOR_COLOURS } from '../utils/combinatorColours';

let utility_config: Config;
let utility: ConfigFormData;
let orbits: FoundOrbit[] | null;
beforeAll(async () => {
    FactorioDataService.initialize(JSON.parse(factorioData));
    utility_config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
    utility = configToFormData(utility_config);
    // the finder's own answer for utility 320, as the worker gives it
    orbits = regionOrbitsOfConfig(utility_config);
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
        const box_numbers = [...container.querySelectorAll('svg text[data-box-number]')].map(text => Number(text.textContent));
        expect(box_numbers.sort((a, b) => a - b)).toEqual(Array.from({ length: 9 }, (_, index) => index + 1));
        const tiles = buttons(container, /^Belt \d+$/);
        expect(tiles).toHaveLength(13);
        const per_belt = new Map<number, number>();
        for (const tile of tiles) {
            const belt = Number(/\d+/.exec(tile.getAttribute('aria-label')!)![0]);
            per_belt.set(belt, (per_belt.get(belt) ?? 0) + 1);
            expect(tile.querySelector('rect')!.getAttribute('fill')).toBe(beltColour(belt));
        }
        expect([...per_belt.entries()].sort((a, b) => a[0] - b[0])).toEqual([[1, 1], [2, 3], [3, 3], [4, 3], [5, 3]]);
    });

    it('draws the belt direction on the drop tiles of inserters 1, 4, 11, 13, 18 and 19 and on no pickup tile', () => {
        const { container } = draw(utility);
        const arrows = buttons(container, /^Belt \d+$/).flatMap(tile => {
            const arrow = tile.querySelector('polygon');
            return arrow ? [{ belt: tile.getAttribute('aria-label'), turn: rotation(arrow) }] : [];
        });
        // the belt direction of each of those drops (0 north, 8 south, 12 west) times 22.5 degrees; belt 4 takes arms 1, 4 and 13, belt 3 arms 11, 18 and 19
        const direction = (id: number) => utility_config.inserters.find(it => it.id === id)!.sink as { belt_direction?: number };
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

it('draws non-selectable ground inserters at their real centres with their numbers beside imported inserters', () => {
    const { container } = draw(build({ inserters: [inserter(1, { position: { x: 3.5, y: 0 }, direction: 12 })] }), {
        ground_inserters: [
            { entity_number: 8, name: 'stack-inserter', end: 'drop', chained: true,
                position: { x: 2.5, y: -0.5 }, pickup: { x: 1.5, y: -0.5 }, drop: { x: 3.7, y: -0.5 } },
            { entity_number: 9, name: 'stack-inserter', end: 'pickup', chained: true,
                position: { x: 3.5, y: 0.5 }, pickup: { x: 3.5, y: -0.5 }, drop: { x: 3.5, y: 1.7 } },
        ],
    });
    const drawn = [...container.querySelectorAll('[data-ground-inserter]')];
    expect(drawn.map(mark => [
        mark.getAttribute('data-ground-inserter'), mark.querySelector('text')?.textContent,
        mark.querySelector('g[transform]')?.getAttribute('transform'), rotation(mark.querySelector('polygon')!),
    ])).toEqual([['8', '8', 'translate(60 -12)', 90], ['9', '9', 'translate(84 12)', 180]]);
    expect(drawn.every(mark => mark.getAttribute('role') === 'img')).toBe(true);
    expect(drawn[1].querySelector('title')?.textContent).toContain('9: picks up from the ground.');
    const badgeBox = (rect: Element) => ({
        x: Number(rect.getAttribute('x')), y: Number(rect.getAttribute('y')),
        width: Number(rect.getAttribute('width')), height: Number(rect.getAttribute('height')),
    });
    const active = badgeBox(container.querySelector('[data-inserter-badge]')!);
    const ground = badgeBox(drawn[1].querySelector(':scope > rect')!);
    expect(overlap(active, ground)).toBe(0);
    expect(buttons(container, /^Inserter \d+$/).map(button => button.getAttribute('aria-label'))).toEqual(['Inserter 1']);
});

describe('the pictures of the Layout view', () => {
    it('draws a machine as native SVG images inside its box with its number and zero foreignObject elements', () => {
        const { container } = draw(utility);
        expect(container.querySelector('foreignObject')).toBeNull();
        const machine = utility.machines.find(it => it.id === 3)!;
        const box = within(container).getByRole('button', { name: 'Machine 3' });
        const footprint = box.querySelector('rect:not([data-box-number-bg])')!;
        const box_x = Number(footprint.getAttribute('x')), box_y = Number(footprint.getAttribute('y'));
        const box_w = Number(footprint.getAttribute('width')), box_h = Number(footprint.getAttribute('height'));
        const images = [...box.querySelectorAll('image')];
        expect(images.map(it => it.getAttribute('href'))).toEqual([`/icons/${machine.recipe?.name}.png`, `/icons/${machine.prototype}.png`]);
        for (const image of images) {
            const x = Number(image.getAttribute('x')), y = Number(image.getAttribute('y'));
            const w = Number(image.getAttribute('width')), h = Number(image.getAttribute('height'));
            expect(x).toBeGreaterThanOrEqual(box_x);
            expect(y).toBeGreaterThanOrEqual(box_y);
            expect(x + w).toBeLessThanOrEqual(box_x + box_w);
            expect(y + h).toBeLessThanOrEqual(box_y + box_h);
        }
        const badge = box.querySelector('[data-box-number]')!;
        expect(badge.textContent).toBe('3');
        expect(box.querySelector('title')!.textContent).toBe(`Machine 3: ${machine.recipe?.name}`);
    });

    it('falls back to SVG text inside the box when an icon fails to load', () => {
        const form = build({ machines: [machine(1, { recipe: { name: 'missing-recipe', quality: 'normal' as const }, position: { x: 2.5, y: 2.5 } })] });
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
        for (const lane of belt.lanes.filter(it => it.ingredient !== null)) expect(icons).toContain(`/icons/${lane.ingredient!.name}.png`);
    });

    it('draws a barrel recipe with its recipe icon', () => {
        const form = build({ machines: [machine(1, { recipe: { name: 'water-barrel', quality: 'normal' as const }, position: { x: 2.5, y: 2.5 } })] });
        const { container } = draw(form);
        const box = within(container).getByRole('button', { name: 'Machine 1' });
        expect(box.querySelector('image')?.getAttribute('href')).toBe('/icons/water-barrel-recipe.png');
    });

    it('draws the quality pip and names the qualified machine recipe on hover', () => {
        const recipe = recipeRef('iron-gear-wheel', 'uncommon');
        const form = build({ machines: [machine(1, { recipe, position: { x: 2.5, y: 2.5 } })] });
        const { container } = draw(form);
        const box = within(container).getByRole('button', { name: 'Machine 1' });
        expect(box.querySelector('image[href$="/badge-uncommon.png"]')).not.toBeNull();
        expect(box.querySelector('title')?.textContent).toBe('Machine 1: Uncommon iron-gear-wheel');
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
        const zoom_slot = document.createElement('div');
        const box = { onPreview: vi.fn(), onCommit: vi.fn() };
        const view = draw(form, { zoom_slot, box });
        const canvas = within(view.container).getByRole('group', { name: 'The layout of the build' }).parentElement!;
        const controls = within(zoom_slot);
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
        const zoomed_out = transform();
        fireEvent.click(button('Zoom out'));
        expect(transform()).not.toBe(zoomed_out);
        fireEvent.click(button('Fit View'));
        expect(transform()).toBe(fitted);
        fireEvent.click(button('Draw a box'));
        expect(button('Draw a box').getAttribute('aria-pressed')).toBe('true');
        expect(view.container.querySelector('[data-belt-label]')?.getAttribute('font-size')).toBe('11.5');
        const compact_help = 'Numbers match the List. Inserters pick up at the dot and drop at the arrow. Belt arrows show travel direction.';
        expect(view.container.querySelector('[data-layout-legend]')?.textContent).toContain(compact_help);
        expect(view.container.querySelector('[data-layout-legend]')?.textContent).not.toContain('Click or press Enter to edit.');
        view.unmount();

        const edit: NonNullable<Parameters<typeof LayoutView>[0]['edit']> = {
            machines: form.machines, inserters: form.inserters, belts: form.belts, chests: form.chests, drills: [],
            recipe_names: [], item_names: [], mined_item_names: [], getRecipeInfo: () => ({ ingredients: [], results: [] }),
            onPatchMachine: vi.fn(), onUpdateInserter: vi.fn(), onUpdateBelt: vi.fn(), onUpdateChest: vi.fn(), onSwitchChestType: vi.fn(), onUpdateDrill: vi.fn(),
            onDeleteMachine: vi.fn(), onDeleteInserter: vi.fn(), onDeleteBelt: vi.fn(), onDeleteChest: vi.fn(), onDeleteDrill: vi.fn(),
        };
        const editable = draw(form, { zoom_slot, edit });
        expect(editable.container.querySelector('[data-layout-legend]')?.textContent).toContain(`${compact_help} Click or press Enter to edit.`);
        expect(controls.queryByRole('button', { name: 'Draw a box' })).toBeNull();
        editable.unmount();

        const undocked = draw(form, { box });
        const undocked_canvas = within(undocked.container).getByRole('group', { name: 'The layout of the build' }).parentElement!;
        const strip = within(undocked_canvas).getByRole('button', { name: 'Zoom in' }).parentElement!;
        const position = getComputedStyle(strip);
        expect([position.position, position.left, position.bottom, position.flexDirection]).toEqual(['absolute', '8px', '8px', 'column']);
        expect(undocked.container.querySelector('[data-belt-label]')?.getAttribute('font-size')).toBe('8.5');
    });
});

describe('the pictures of a drill and a chest', () => {
    it('keeps the drill ore quality when a missing sprite falls back to a plain label', () => {
        const form = build({ drills: { configs: [drill(1, {
            position: { x: 4.5, y: 10.5 }, mined_item_name: fixtureItem('iron-ore', 'uncommon'),
        })] } });
        const { container } = draw(form);
        const tile = within(container).getByRole('button', { name: 'Drill 1' });
        fireEvent.error(tile.querySelector('image[href="/icons/iron-ore.png"]')!);
        expect.soft(tile.querySelector('[data-box-label]')?.textContent).not.toContain('Uncommon');
        expect.soft(tile.querySelector('image[href$="/badge-uncommon.png"]')).not.toBeNull();
        expect(tile.querySelector('title')?.textContent).toBe('Drill 1: Uncommon iron-ore');
    });

    it('draws a drill as its ore\'s icon with its type in the corner, and a chest and a car as their types\' icons', () => {
        const form = build({
            machines: [machine(1, { position: { x: 10.5, y: 10.5 }, prototype: 'assembling-machine-3' })],
            chests: [bufferChest(1, { position: { x: 20.5, y: 10.5 } }), containerChest(2, 'car', { position: { x: 30, y: 10 } })],
            inserters: [],
            drills: { configs: [drill(1, { position: { x: 4.5, y: 10.5 }, mined_item_name: { name: "iron-ore", quality: "normal" }, type: 'electric-mining-drill' })] },
        });
        const { container } = draw(form);
        const sources = (name: string) => [...within(container).getByRole('button', { name }).querySelectorAll('image')].map(it => it.getAttribute('href'));
        expect(sources('Drill 1')).toEqual(['/icons/iron-ore.png', '/icons/electric-mining-drill.png']);
        expect(sources('Chest 1')).toEqual(['/icons/steel-chest.png']);
        expect(sources('Car 2')).toEqual(['/icons/car.png']);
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
        const props = { not_clocked: [{ entity_number: 7, name: 'assembling-machine-2', position: { x: 5.5, y: 1.5 }, direction: 0, words: 'not clocked: it has no recipe.' }] };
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

describe("Layout lane editing", () => {
    const LEFT_OF: Record<number, [number, number]> = { 0: [-1, 0], 4: [0, -1], 8: [1, 0], 12: [0, 1] };

    /** The tile of belt 1 at (0.5, 0.5), picked from by an inserter that takes its items to a chest */
    const lists = () => ({
        machines: [], drills: [],
        inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 1 }, position: { x: 1.5, y: 0.5 }, direction: 12 })],
        belts: [belt(1)],
        chests: [bufferChest(1, { position: { x: 2.5, y: 0.5 } })],
    });

    const lanesOf = (directions: ReadonlyMap<string, number>, candidates: readonly string[] | null = ['iron-plate', 'copper-plate']): LaneEditorBelt => ({
        lanes: [{ id: 1, side: 'left', item: null, candidates: candidates?.map(name => fixtureItem(name)) ?? null }, { id: 2, side: 'right', item: { name: "iron-plate", quality: "normal" }, candidates: null }],
        directions,
    });
    const editor = (belts: ReadonlyMap<number, LaneEditorBelt>, onEdit: LaneEditor['onEdit'] = () => {}, marked_lane: number | null = null): LaneEditor =>
        ({ belts, item_names: ['iron-plate', 'copper-plate', 'steel-plate'], marked_lane, onEdit });

    const draw = (lane_editor: LaneEditor | null | undefined, props: Partial<Parameters<typeof LayoutView>[0]> = {}, shown = lists()) => show(
        <LayoutView {...shown} orbits={null} selection={null} onSelectionChange={() => {}} lane_editor={lane_editor} {...props} />,
    );
    const lane = (tile: Element, side: 'left' | 'right') => tile.querySelector(`[data-lane-side="${side}"]`)!;
    const centre = (element: Element): [number, number] =>
        [Number(element.getAttribute('x')) + Number(element.getAttribute('width')) / 2, Number(element.getAttribute('y')) + Number(element.getAttribute('height')) / 2];

    describe('the lane editor mode of the Layout view', () => {
        it('places the left lane on the left of travel with native SVG icons in all four directions', () => {
for (const direction of [0, 4, 8, 12]) {
                const { container } = draw(editor(new Map([[1, lanesOf(new Map([[tileKey(0.5, 0.5), direction]]))]])));
                const tile = within(container).getByRole('button', { name: 'Belt 1' });
                const [left, right] = [centre(lane(tile, 'left')), centre(lane(tile, 'right'))];
                const [dx, dy] = LEFT_OF[direction];
                expect(Math.sign(left[0])).toBe(dx);
                expect(Math.sign(left[1])).toBe(dy);
                expect(right[0]).toBeCloseTo(-left[0]);
                expect(right[1]).toBeCloseTo(-left[1]);
                expect(lane(tile, 'left').getAttribute('data-lane')).toBe('1');
                expect(lane(tile, 'right').getAttribute('data-lane')).toBe('2');
                expect(tile.querySelector('foreignObject')).toBeNull();
                expect(tile.querySelector('image')?.getAttribute('href')).toBe('/icons/iron-plate.png');
                cleanup();
            }
        });

        it('draws an underground entrance and its exit of one belt id, each with its two lanes and one number', () => {
            const two = lists();
            two.inserters.push(inserter(2, { source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 2 }, position: { x: 11.5, y: 0.5 }, direction: 12 }));
            two.chests.push(bufferChest(2, { position: { x: 12.5, y: 0.5 } }));
            const directions = new Map([[tileKey(0.5, 0.5), 4], [tileKey(10.5, 0.5), 4]]);
            const { container } = draw(editor(new Map([[1, lanesOf(directions)]])), {}, two);
            const tiles = within(container).getAllByRole('button', { name: 'Belt 1' });
            expect(tiles).toHaveLength(2);
            for (const tile of tiles) expect(tile.querySelectorAll('[data-lane]')).toHaveLength(2);
            expect([...container.querySelectorAll('[data-belt-label]')].map(label => label.textContent)).toEqual(['b1', 'b1']);
        });

        it('draws no lane with the mode off, or on a belt the mode has no lanes for', () => {
            expect(draw(undefined).container.querySelector('[data-lane]')).toBeNull();
            expect(draw(null).container.querySelector('[data-lane]')).toBeNull();
            expect(draw(editor(new Map())).container.querySelector('[data-lane]')).toBeNull();
        });

        it('shows the editor of the selected belt: the candidates and "Another item" for a lane that has them, the item alone for a fixed lane', () => {
            const { container } = draw(editor(new Map([[1, lanesOf(new Map([[tileKey(0.5, 0.5), 4]]))]])), { selection: { kind: 'belt', id: 1 } });
            const group = within(container).getByRole('group', { name: 'Lanes of Belt 1' });
            expect(within(group).getByRole('button', { name: 'iron-plate for lane 1' })).toBeDefined();
            expect(within(group).getByRole('button', { name: 'copper-plate for lane 1' })).toBeDefined();
            expect(within(group).getByRole('button', { name: 'Another item for lane 1' })).toBeDefined();
            // lane 2 carries iron plate and has no control
            expect(within(group).queryByRole('button', { name: /for lane 2/ })).toBeNull();
            expect(within(group).queryByRole('combobox', { name: /lane 2/ })).toBeNull();
            expect(group.querySelector('[data-lane-editor="2"]')?.textContent).toContain('iron-plate');
        });

        it('shows a fixed lane item with its pip and plain name', () => {
            const belt_lanes = lanesOf(new Map([[tileKey(0.5, 0.5), 4]]));
            const fixed = { ...belt_lanes, lanes: belt_lanes.lanes.map(lane =>
                lane.id === 2 ? { ...lane, item: fixtureItem('iron-plate', 'uncommon') } : lane) };
            const { container } = draw(editor(new Map([[1, fixed]])), { selection: { kind: 'belt', id: 1 } });
            const row = container.querySelector('[data-lane-editor="2"]')!;
            expect.soft(row.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
            expect.soft(within(row as HTMLElement).queryByText('iron-plate')?.getAttribute('aria-hidden')).toBe('true');
            expect.soft(within(row as HTMLElement).queryByTitle('Uncommon iron-plate (iron-plate)')).not.toBeNull();
        });

        it('opens the item picker of "Another item" over the editor with the focus in it, and calls back with the item and quality', async () => {
            const onEdit = vi.fn();
            const { container, user } = draw(editor(new Map([[1, lanesOf(new Map([[tileKey(0.5, 0.5), 4]]))]]), onEdit), { selection: { kind: 'belt', id: 1 } });
            const group = within(container).getByRole('group', { name: 'Lanes of Belt 1' });
            await user.click(within(group).getByRole('button', { name: 'Another item for lane 1' }));
            const picker = screen.getByRole('dialog', { name: 'Choose an item for Another item for lane 1' });
            expect(picker.contains(document.activeElement)).toBe(true);
            await user.click(within(picker).getByRole('radio', { name: 'Uncommon' }));
            await user.click(within(picker).getByRole('button', { name: 'copper-plate' }));
            await user.click(within(picker).getByRole('button', { name: 'Apply' }));
            expect(onEdit).toHaveBeenCalledExactlyOnceWith(1, 1, fixtureItem('copper-plate', 'uncommon'));
        });

        it('calls back with the belt id, the lane and the item on an edit, and changes none of the lists it was given', async () => {
            const onEdit = vi.fn();
            const shown = lists();
            const before = JSON.stringify(shown);
            const { container, user } = draw(editor(new Map([[1, lanesOf(new Map([[tileKey(0.5, 0.5), 4]]))]]), onEdit), { selection: { kind: 'belt', id: 1 } }, shown);
            await user.click(within(container).getByRole('button', { name: 'copper-plate for lane 1' }));
            expect(onEdit).toHaveBeenCalledTimes(1);
            expect(onEdit).toHaveBeenCalledWith(1, 1, fixtureItem('copper-plate'));
            expect(JSON.stringify(shown)).toBe(before);
        });

        it('calls back with the belt id, the lane and the rate typed, when the field is left', async () => {
            const onRate = vi.fn();
            const rated: LaneEditorBelt = { directions: new Map([[tileKey(0.5, 0.5), 4]]), lanes: [
                { id: 1, side: 'left', item: { name: "iron-plate", quality: "normal" }, candidates: null, rate: 40 }, { id: 2, side: 'right', item: { name: "iron-plate", quality: "normal" }, candidates: null },
            ] };
            const { container, user } = draw({ ...editor(new Map([[1, rated]])), onRate }, { selection: { kind: 'belt', id: 1 } });
            const field = within(container).getByRole('spinbutton', { name: 'Items a second for lane 1' }) as HTMLInputElement;
            expect(field.value).toContain('40');
            await user.clear(field);
            await user.type(field, '25');
            await user.tab();
            expect(onRate).toHaveBeenLastCalledWith(1, 1, 25);
        });
    });
});

it('treats touching label boxes as clear of each other', () => {
    const box = { x: 0, y: 0, width: 10, height: 10 };
    expect(overlap(box, { ...box, x: 10 })).toBe(0);
    expect(overlap(box, { ...box, x: 9 })).toBe(10);
});

const tags = (container: HTMLElement) => [...container.querySelectorAll('[data-combinator-tag]')];
const tagsOf = (container: HTMLElement, letter: string) => tags(container).filter(tag => tag.getAttribute('data-combinator-tag') === letter).map(tag => tag.getAttribute('data-tag-for')).sort();

describe('the Layout view of a clock that is current for the build (utility 320)', () => {
    const install = installOf(UTILITY_320_WIRING);

    it('gives each inserter the tag of its combinator, in the colour of its letter: 5 and 14 carry E, 6 and 16 carry F', () => {
        const { container } = draw(utility, { install });
        expect(tags(container)).toHaveLength(21);
        expect(tagsOf(container, 'E')).toEqual(['inserter:14', 'inserter:5']);
        expect(tagsOf(container, 'F')).toEqual(['inserter:16', 'inserter:6']);
        expect(tagsOf(container, 'G')).toEqual(['inserter:7']);
        // eleven combinators, eleven colours, every tag square
        for (const [index, ids] of UTILITY_320_WIRING.entries()) {
            for (const id of ids) {
                const tag = container.querySelector(`[data-tag-for="inserter:${id}"]`)!;
                expect(tag.querySelector('rect')!.getAttribute('fill'), `inserter ${id}`).toBe(COMBINATOR_COLOURS[index]);
                expect(tag.getAttribute('data-tag-shape')).toBe('square');
                expect(tag.textContent).toBe(`Combinator ${String.fromCharCode(65 + index)}${String.fromCharCode(65 + index)}`);
            }
        }
    });

    it('shows each combinator’s letter, icons and route summary, and describes its individual inserters', async () => {
        const { container, user } = draw(utility, { install });
        const lines = [...container.querySelectorAll('[data-layout-combinator]')];
        expect(lines).toHaveLength(11);
        const e = lines.find(line => line.getAttribute('data-layout-combinator') === 'E')!;
        expect(e.textContent).toContain('2 inserters · ');
        expect(e.textContent).not.toContain('inserters 5, 14');
        expect(e.getAttribute('aria-description')).toBe('inserters 5, 14');
        await user.hover(e as HTMLElement);
        expect((await screen.findByRole('tooltip')).textContent).toBe('inserters 5, 14');
        expect(within(e as HTMLElement).getByRole('img', { name: 'Combinator E' })).toBeTruthy();
        expect([...e.querySelectorAll('img')].map(icon => icon.getAttribute('src'))).toEqual(['/icons/decider-combinator.png', '/icons/iron-plate.png']);
        expect(lines.find(line => line.getAttribute('data-layout-combinator') === 'G')!.textContent).toContain('1 inserter · ');
    });

    it('is exactly the view of the build alone while there is no clock, a stale one, or one with no letters', () => {
        const alone = draw(utility, { orbits });
        const with_null = draw(utility, { orbits, install: null });
        const no_letters = draw(utility, { orbits, install: { ...install, letters: undefined } });
        // the ground's pattern has an id of its own in each render
        const html = (container: HTMLElement) => container.innerHTML.replace(/(:r[0-9a-z]+:|_r_[0-9a-z]+_)/g, ':id:');
        expect(html(with_null.container)).toBe(html(alone.container));
        expect(html(no_letters.container)).toBe(html(alone.container));
        expect(tags(alone.container)).toHaveLength(0);
        expect(alone.container.querySelectorAll('[data-twin-label]').length).toBeGreaterThan(0);
        expect(alone.container.textContent).toContain('=N: the matching inserter of another region');
    });

});

describe('the combinator of a selection', () => {
    const install = installOf(UTILITY_320_WIRING);

    it('says the combinator and its inserters on the selected line, and joins them by a line in its colour for that combinator only', () => {
        const { container } = draw(utility, { install, selection: { kind: 'inserter', id: 5 } });
        expect(container.textContent).toContain('Selected: Inserter 5. Combinator E: 2 inserters · ');
        const joins = [...container.querySelectorAll('[data-combinator-join]')];
        expect(joins.map(join => join.getAttribute('data-combinator-join'))).toEqual(['E']);
        const lines = joins[0].querySelectorAll('polyline');
        // a dark casing under the dashed line in the colour of E
        expect(lines[0].getAttribute('stroke')).toBe('#1a1a1a');
        expect(lines[1].getAttribute('stroke')).toBe(COMBINATOR_COLOURS[4]);
        expect(lines[1].getAttribute('stroke-dasharray')).toBeTruthy();
        expect(lines[1].getAttribute('points')!.split(' ')).toHaveLength(2);
    });

    it('selects the combinator\'s first inserter from its legend line, and a tag\'s own inserter from a click on it', () => {
        const onSelectionChange = vi.fn();
        const { container } = draw(utility, { install, onSelectionChange });
        fireEvent.click(container.querySelector('[data-layout-combinator="F"]')!);
        expect(onSelectionChange).toHaveBeenLastCalledWith({ kind: 'inserter', id: 6 });
        fireEvent.click(within(container).getByRole('button', { name: 'Inserter 14' }));
        expect(onSelectionChange).toHaveBeenLastCalledWith({ kind: 'inserter', id: 14 });
    });

    it('does the same for a drill: its tag follows the inserters\' letters, and selecting it selects its combinator', () => {
        const form: ConfigFormData = {
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 }, machines: [{ ...machine(1), prototype: 'assembling-machine-3', position: { x: 10.5, y: 10.5 } }],
            inserters: [inserter(1, { position: { x: 7.5, y: 9.5 }, direction: 12 })], belts: [], chests: [],
            drills: { configs: [drill(1, { position: { x: 3, y: 3 } }), drill(2, { position: { x: 3, y: 8 } })] },
        } as unknown as ConfigFormData;
        const { container } = draw(form, { install: installOf([[1]], [[1, 2]]), selection: { kind: 'drill', id: 2 } });
        expect(tags(container).map(tag => [tag.getAttribute('data-tag-for'), tag.getAttribute('data-combinator-tag')])).toEqual([['inserter:1', 'A'], ['drill:1', 'B'], ['drill:2', 'B']]);
        expect(container.textContent).toContain('Selected: Drill 2. Combinator B: 2 drills');
        expect(container.querySelectorAll('[data-combinator-join="B"]')).toHaveLength(1);
    });
});
