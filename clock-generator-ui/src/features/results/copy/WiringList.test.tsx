// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { screen, within } from '@testing-library/react';
import { describe, expect, it, beforeAll } from 'vitest';
import { inserter, machine, names, show } from '@/test/fixtures';
import { INSTALL_COPY, wiringRowKey, type WiringMoves } from '@/utils/installSteps';
import type { ClockInstallFacts } from '@/worker/installFacts';
import { WiringList, type WiringPictures } from './InstallSteps';
import { FactorioDataService } from 'clock-generator/browser';
import factorioData from '../../../../../clock-generator/resources/data-filtered.json?raw';
import { config_paths } from '../../../../../clock-generator/dist/config/config-paths.js';
import { loadConfigFromFile } from '../../../../../clock-generator/dist/config/loader.js';
import { installOf, UTILITY_320_WIRING } from '@/test/utilityWiring';
import { COMBINATOR_COLOURS } from '@/utils/combinatorColours';
import { configToFormData } from '@/utils/configForm/configMapping';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { layoutOf, type Layout } from '@/utils/layoutOf';
import { tileSizeOf } from '@/utils/layoutSizes';
import { LayoutView } from '@/components/LayoutView';
import { fraction } from 'clock-generator/light';
import { EntityId, type ReadableEntityRegistry } from '../../../../../clock-generator/dist/entities/index.js';
import { plannedDescriptionLines } from '../../../../../clock-generator/dist/crafting/installation/descriptions.js';

const noMoves = () => ({ items: [], route: '' });
const game_names = names({ car: 'Car', 'iron-ore': 'Iron ore', 'big-mining-drill': 'Big mining drill', 'iron-plate': 'Iron plate', 'iron-gear-wheel': 'Iron gear wheel' }, { 'iron-plate': 'Iron plate', 'iron-gear-wheel': 'Iron gear wheel' });
const showList = (install: ClockInstallFacts, movesOf: (id: string) => WiringMoves = noMoves) => show(<WiringList install={install} movesOf={movesOf} />, { names: game_names });
const list = () => screen.getByRole('list', { name: INSTALL_COPY.wiringCaption });
// each tag's icon, by the name a screen reader hears and the picture it shows
const icons = () => screen.queryAllByRole('img').map(icon => [icon.getAttribute('alt'), icon.getAttribute('src')]);
// the quality pips are drawn for the eye; the icon's name says the quality
const pips = () => screen.queryAllByRole('presentation').map(pip => pip.getAttribute('src'));

describe('the wiring list\'s rows', () => {
    const drill_line = '1 drill [item=iron-ore] (1)';
    const inserter_line = '1 inserter [item=iron-ore] (1)';
    const install: ClockInstallFacts = {
        book: false,
        wiring: [[1]],
        drills: [[1]],
        lines: { 'inserter:1': inserter_line, 'drill:1': drill_line },
    };

    it('shows each combinator\'s first line with its tags as the icons the game draws, drills included', () => {
        showList(install);
        expect(icons()).toEqual([['Iron ore', '/icons/iron-ore.png'], ['Iron ore', '/icons/iron-ore.png']]);
        // the line's words, then what to wire to it
        for (const words of ['1 inserter', '(1)', 'Inserter 1', '1 drill', 'Drill 1']) expect(screen.getAllByText(words, { exact: false }).length).toBeGreaterThan(0);
        expect(list().textContent).not.toMatch(/\[(entity|item|recipe)=/);
    });

    it('shows each inserter as source, then item, then sink with the recipe of a machine, and a drill from itself', () => {
        const moves: Record<string, WiringMoves> = {
            'inserter:1': { items: [fixtureItem('iron-ore')], route: 'Belt 1 to Machine 2', from: { label: 'Belt 1' }, to: { label: 'Machine 2', recipe: 'iron-gear-wheel' } },
            'drill:1': { items: [fixtureItem('iron-ore')], route: 'into Car 1', to: { label: 'Car 1' } },
        };
        showList(install, id => moves[id] ?? noMoves());
        const lines = Array.from(document.querySelectorAll('[data-wiring-moves]'));
        // the commas are for a screen reader; the pictures are the items and the recipe
        expect(lines.map(line => line.textContent)).toEqual([
            'Inserter 1\u2014, Belt\u00a01\u2192, \u2192, Machine\u00a02()',
            'Drill 1\u2192, \u2192, Car\u00a01',
        ]);
        expect(lines.map(line => Array.from(line.querySelectorAll('img')).map(icon => icon.getAttribute('alt')))).toEqual([['Iron ore', 'Iron gear wheel'], ['Iron ore']]);
        expect(lines.map(line => Array.from(line.querySelectorAll('img')).map(icon => icon.getAttribute('src')))).toEqual([['/icons/iron-ore.png', '/icons/iron-gear-wheel.png'], ['/icons/iron-ore.png']]);
    });

    it('draws a quality as the game\'s pip on the icon', () => {
        showList({ ...install, wiring: [[1]], drills: [], lines: { 'inserter:1': '[entity=car,quality=legendary] → [item=iron-ore,quality=rare] (inserter 1)' } });
        expect(icons()).toEqual([['Car (Legendary)', '/icons/car.png'], ['Iron ore (Rare)', '/icons/iron-ore.png']]);
        expect(pips()).toEqual(['/images/inserter-preview/badge-legendary.png', '/images/inserter-preview/badge-rare.png']);
        expect(list().textContent).not.toContain('quality=');
    });

    it('keeps the earlier rows for a clock whose combinators have no line', () => {
        showList({ ...install, lines: {} });
        expect(screen.getAllByRole('listitem').map(row => row.textContent)).toEqual(['Inserter 1', 'Drill 1']);
        expect(icons()).toEqual([]);
    });
});

let utility: ConfigFormData;
beforeAll(async () => {
    FactorioDataService.initialize(JSON.parse(factorioData));
    const utility_config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
    utility = configToFormData(utility_config);
});

const omitPosition = <T extends object>(row: T) => Object.fromEntries(Object.entries(row).filter(([name]) => name !== 'position')) as T;
const layoutOfForm = (form: ConfigFormData): Layout => layoutOf({ machines: form.machines, drills: form.drills?.configs ?? [], inserters: form.inserters, belts: form.belts, chests: form.chests }, tileSizeOf);
const showWiringPictures = (install: ClockInstallFacts, pictures?: WiringPictures) => show(<WiringList install={install} movesOf={noMoves} pictures={pictures} />);
const rowOf = (container: HTMLElement, combinator: string) => container.querySelector(`[data-wiring-row="${combinator}"]`) as HTMLElement;

describe('wiring group summaries and details', () => {
    const first = [1, 2, 3, 4, 5, 6, 7];
    const second = [8, 9, 10, 11, 12, 13];
    const first_key = wiringRowKey('inserter', first);
    const second_key = wiringRowKey('inserter', second);
    const install: ClockInstallFacts = {
        book: false, wiring: [first, second], drills: [],
        lines: { [first_key]: '7 inserters (1, 2, 3, 4, 5, 6, 7) (A)' },
        letters: { [first_key]: { letter: 'A', colour: 0, round: false }, [second_key]: { letter: 'B', colour: 1, round: false } },
    };
    const layout = layoutOf({
        machines: [{ id: 1, position: { x: 0, y: 0 } }],
        inserters: [], drills: [], belts: [], chests: [],
    }, tileSizeOf);

    it('summarises routes and starts the diagram before the numbered details, with its existing accessible name', () => {
        show(<WiringList install={install} pictures={{ layout, regions: null }} movesOf={id => {
            const number = Number(id.split(':')[1]);
            return { items: [], route: '', from: { label: `Machine ${number}` }, to: { label: number % 2 === 0 ? 'Belt 5' : 'Belt 4' } };
        }} />);
        expect(screen.getByText('· 7 inserters · machines → Belt 4 and Belt 5')).toBeTruthy();
        const picture = screen.getByRole('img', { name: 'Where inserters 1, 2, 3, 4, 5, 6, 7 are in the build' });
        const details = screen.getByText('Show the 7 inserters').closest('details')!;
        expect(picture.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(details.textContent).toContain('7 inserters (1, 2, 3, 4, 5, 6, 7) (A)');
        expect(details.querySelectorAll('[data-wiring-entry]')).toHaveLength(7);
    });

    it('starts with seven inserters collapsed and six expanded', () => {
        showWiringPictures(install, { layout, regions: null });
        expect(screen.getByText('Show the 7 inserters').closest('details')?.open).toBe(false);
        expect(screen.getByText('Show the 6 inserters').closest('details')?.open).toBe(true);
    });

    it('folds the numbered details of a large group even when the build has no picture', () => {
        showWiringPictures(install);
        expect(screen.queryByRole('img', { name: /^Where inserters/ })).toBeNull();
        const details = screen.getByText('Show the 7 inserters').closest('details')!;
        expect(details.open).toBe(false);
        expect(details.querySelectorAll('[data-wiring-entry]')).toHaveLength(7);
    });

    it('uses the same group summary in the legend, wiring reference, and game description', () => {
        const arms = first.map(id => inserter(id, {
            source: { type: 'machine', id }, sink: { type: 'belt', id: id % 2 === 0 ? 5 : 4 },
        }));
        const ids = arms.map(arm => EntityId.forInserter(arm.id));
        const models = arms.map((arm, index) => ({
            entity_id: ids[index], source: { entity_id: EntityId.forMachine(arm.source.id) }, sink: { entity_id: EntityId.forBelt(arm.sink.id) },
        }));
        const registry = { getEntityById: (id: EntityId) => models.find(model => model.entity_id.id === id.id) ?? null } as unknown as ReadableEntityRegistry;
        const [description] = plannedDescriptionLines(ids, registry, [], ids.map(entity_id => ({ entity_id, swings: fraction(2) })),
            { count: 1, listed: null }, '60', undefined, 'A');
        const view = show(<>
            <WiringList install={install} movesOf={id => {
                const arm = arms.find(arm => id === `inserter:${arm.id}`);
                return arm ? { items: [], route: '', from: { label: `Machine ${arm.source.id}` }, to: { label: `Belt ${arm.sink.id}` } } : noMoves();
            }} />
            <LayoutView install={install} machines={[machine(1, { position: { x: 0, y: 0 } })]} inserters={arms}
                belts={[]} chests={[]} drills={[]} orbits={null} selection={null} onSelectionChange={() => {}} />
        </>);
        const text = '7 inserters · machines → Belt 4 and Belt 5';
        expect(description).toBe(`${text} (A)`);
        expect(within(list()).getByText(`· ${text}`)).toBeTruthy();
        expect(view.container.querySelector('[data-layout-combinator="A"]')?.textContent).toContain(text);
    });
});

describe('the rows of the wiring list of a clock with letters (utility 320)', () => {
    const install = installOf(UTILITY_320_WIRING);

    it('starts each row with its swatch and letter, in its colour, and keeps the first line under it', () => {
        const { container } = showWiringPictures(install);
        const rows = [...container.querySelectorAll('[data-wiring-row]')];
        expect(rows).toHaveLength(11);
        rows.forEach((row, index) => {
            const swatch = row.querySelector('[data-combinator-swatch]')!;
            expect(swatch.getAttribute('data-combinator-swatch')).toBe(String.fromCharCode(65 + index));
            expect(swatch.textContent).toBe(String.fromCharCode(65 + index));
            expect(getComputedStyle(swatch).backgroundColor).not.toBe('');
            expect(row.querySelector('[data-wiring-line]')!.textContent).toContain(`(${String.fromCharCode(65 + index)})`);
        });
        expect(rowOf(container, 'Inserters 5, 14').querySelector('[data-combinator-swatch]')!.getAttribute('data-combinator-swatch')).toBe('E');
        expect(rowOf(container, 'Inserters 6, 16').querySelector('[data-combinator-swatch]')!.getAttribute('data-combinator-swatch')).toBe('F');
    });

    it('puts the swatch in place of the bare heading where the clock has no line, and keeps the earlier rows where it has no letter', () => {
        const no_lines = showWiringPictures({ ...install, lines: {} });
        const row = rowOf(no_lines.container, 'Inserters 5, 14');
        expect(row.textContent).toContain('E');
        expect(row.textContent).toContain('Inserters 5, 14');
        expect(row.textContent).not.toContain('one combinator for all of these');
        no_lines.unmount();
        const no_letters = showWiringPictures({ ...install, lines: {}, letters: undefined });
        expect(rowOf(no_letters.container, 'Inserters 5, 14').textContent).toBe('Inserters 5, 14 (one combinator for all of these)Inserter 5Inserter 14');
        expect(no_letters.container.querySelector('[data-combinator-swatch]')).toBeNull();
    });
});

describe('the pictures in the wiring list (utility 320)', () => {
    const install = installOf(UTILITY_320_WIRING);

    it('draws a large picture for each row, with the inserters of its combinator ringed in its colour and the rest dimmed, no icons', () => {
        const pictures = { layout: layoutOfForm(utility), regions: null };
        const { container } = showWiringPictures(install, pictures);
        const drawn = [...container.querySelectorAll('[data-row-picture]')];
        expect(drawn).toHaveLength(11);
        const ringsOf = (combinator: string) => [...rowOf(container, combinator).querySelectorAll('[data-ring]')].map(ring => ring.getAttribute('data-ring')).sort();
        expect(ringsOf('Inserters 5, 14')).toEqual(['inserter:14', 'inserter:5']);
        expect(ringsOf('Inserters 6, 16')).toEqual(['inserter:16', 'inserter:6']);
        expect(ringsOf('Inserter 7')).toEqual(['inserter:7']);
        // the ring of row E in the colour of E, over a dark casing
        const ring = rowOf(container, 'Inserters 5, 14').querySelector('[data-ring="inserter:5"]')!;
        const circles = ring.querySelectorAll('circle');
        expect(circles[0].getAttribute('stroke')).toBe('#1a1a1a');
        expect(circles[1].getAttribute('stroke')).toBe(COMBINATOR_COLOURS[4]);
        // the layout gets room to read, with no icons
        for (const picture of drawn) {
            expect(Math.max(Number(picture.getAttribute('width')), Number(picture.getAttribute('height')))).toBeGreaterThan(400);
            expect(picture.querySelector('img, image, foreignObject')).toBeNull();
        }
        expect(within(rowOf(container, 'Inserters 5, 14')).getByRole('img', { name: 'Where inserters 5, 14 are in the build' })).toBeTruthy();
        expect(within(rowOf(container, 'Inserter 7')).getByRole('img', { name: 'Where inserter 7 is in the build' })).toBeTruthy();
    });

    it('names an inserter with no position under the picture of its row, and draws no ring for it', () => {
        const without = { ...utility, inserters: utility.inserters.map(row => row.id === 14 ? omitPosition(row) : row) } as ConfigFormData;
        const { container } = showWiringPictures(install, { layout: layoutOfForm(without), regions: null });
        const row = rowOf(container, 'Inserters 5, 14');
        expect(row.querySelector('[data-wiring-not-drawn]')!.textContent).toBe('Not drawn, no position: Inserter 14.');
        expect([...row.querySelectorAll('[data-ring]')].map(ring => ring.getAttribute('data-ring'))).toEqual(['inserter:5']);
        expect(rowOf(container, 'Inserters 6, 16').querySelector('[data-wiring-not-drawn]')).toBeNull();
    });

});
