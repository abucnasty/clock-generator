// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { describe, expect, it, beforeAll } from 'vitest';
import { names, show } from '../test/fixtures';
import { INSTALL_COPY, type WiringMoves } from '../utils/installSteps';
import type { ClockInstallFacts } from '../worker/installFacts';
import { WiringList, type WiringPictures } from './InstallSteps';
import { FactorioDataService } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { ConfigPaths } from '../../../clock-generator/dist/config/config-paths.js';
import { loadConfigFromFile } from '../../../clock-generator/dist/config/loader.js';
import { installOf, UTILITY_320_WIRING } from '../test/utilityWiring';
import { COMBINATOR_COLOURS } from '../utils/combinatorColours';
import { configToFormData } from '../utils/configForm/configMapping';
import type { ConfigFormData } from '../utils/configForm/formData';
import { layoutOf, type Layout } from '../utils/layoutOf';
import { tileSizeOf } from '../utils/layoutSizes';

const noMoves = () => ({ items: [], route: '' });
const gameNames = names({ car: 'Car', 'iron-ore': 'Iron ore', 'big-mining-drill': 'Big mining drill', 'iron-plate': 'Iron plate', 'iron-gear-wheel': 'Iron gear wheel' }, { 'iron-plate': 'Iron plate', 'iron-gear-wheel': 'Iron gear wheel' });
const showList = (install: ClockInstallFacts, movesOf: (id: string) => WiringMoves = noMoves) => show(<WiringList install={install} movesOf={movesOf} />, { names: gameNames });
const list = () => screen.getByRole('list', { name: INSTALL_COPY.wiringCaption });
// each tag's icon, by the name a screen reader hears and the picture it shows
const icons = () => screen.queryAllByRole('img').map(icon => [icon.getAttribute('alt'), icon.getAttribute('src')]);
// the quality pips are drawn for the eye; the icon's name says the quality
const pips = () => screen.queryAllByRole('presentation').map(pip => pip.getAttribute('src'));

describe('the wiring list\'s rows', () => {
    const drillLine = '1 drill [item=iron-ore] (1)';
    const inserterLine = '1 inserter [item=iron-ore] (1)';
    const install: ClockInstallFacts = {
        book: false,
        wiring: [[1]],
        drills: [[1]],
        lines: { 'inserter:1': inserterLine, 'drill:1': drillLine },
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
            'inserter:1': { items: ['iron-ore'], route: 'Belt 1 to Machine 2', from: { label: 'Belt 1' }, to: { label: 'Machine 2', recipe: 'iron-gear-wheel' } },
            'drill:1': { items: ['iron-ore'], route: 'into Car 1', to: { label: 'Car 1' } },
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
    const utilityConfig = await loadConfigFromFile(ConfigPaths.UTILITY_SCIENCE_320_METERED_TAKERS);
    utility = configToFormData(utilityConfig);
});

const omitPosition = <T extends object>(row: T) => Object.fromEntries(Object.entries(row).filter(([name]) => name !== 'position')) as T;
const layoutOfForm = (form: ConfigFormData): Layout => layoutOf({ machines: form.machines, drills: form.drills?.configs ?? [], inserters: form.inserters, belts: form.belts, chests: form.chests }, tileSizeOf);
const showWiringPictures = (install: ClockInstallFacts, pictures?: WiringPictures) => show(<WiringList install={install} movesOf={noMoves} pictures={pictures} />);
const rowOf = (container: HTMLElement, combinator: string) => container.querySelector(`[data-wiring-row="${combinator}"]`) as HTMLElement;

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
        const noLines = showWiringPictures({ ...install, lines: {} });
        const row = rowOf(noLines.container, 'Inserters 5, 14');
        expect(row.textContent).toContain('E');
        expect(row.textContent).toContain('Inserters 5, 14');
        expect(row.textContent).not.toContain('one combinator for all of these');
        noLines.unmount();
        const noLetters = showWiringPictures({ ...install, lines: {}, letters: undefined });
        expect(rowOf(noLetters.container, 'Inserters 5, 14').textContent).toBe('Inserters 5, 14 (one combinator for all of these)Inserter 5Inserter 14');
        expect(noLetters.container.querySelector('[data-combinator-swatch]')).toBeNull();
    });
});

describe('the pictures beside the rows of the wiring list (utility 320)', () => {
    const install = installOf(UTILITY_320_WIRING);

    it('draws a small picture for each row, with the inserters of its combinator ringed in its colour and the rest dimmed, no icons', () => {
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
        // about 200 pixels on the longer side, and no icons in it
        for (const picture of drawn) {
            expect(Math.max(Number(picture.getAttribute('width')), Number(picture.getAttribute('height')))).toBeLessThanOrEqual(200.5);
            expect(Math.max(Number(picture.getAttribute('width')), Number(picture.getAttribute('height')))).toBeGreaterThan(150);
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
