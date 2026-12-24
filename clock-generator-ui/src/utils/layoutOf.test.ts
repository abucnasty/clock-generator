import { describe, expect, it, beforeAll } from 'vitest';
import ironCar from 'clock-generator/test-data/import/assemble/reads/iron.json?raw';
import lithiumSilo from 'clock-generator/test-data/import/assemble/reads/lithium.json?raw';
import steelWagon from 'clock-generator/test-data/import/assemble/reads/steel.json?raw';
import { type Config, FactorioDataService, regionOrbitsOfConfig, type FoundOrbit } from 'clock-generator/browser';
import { config_paths, loadConfigFromFile } from 'clock-generator/testing';
import { configToFormData } from './configForm/configMapping';
import { layoutOf, type LayoutLists } from './layoutOf';
import { tileSizeOf, INSERTER_REACH, TILE_SIZES, reachOf } from './layoutSizes';
import { AA, contrastRatio, parseColor } from '../theme/contrast';
import { TILE_GRID_SHADE } from '../theme/tileGrid';
import { SURFACE, tokensFor } from '../theme/tokens';
import { COMBINATOR_COLOURS, COMBINATOR_INK, combinatorColour } from './combinatorColours';
import { boundsOf, LAYOUT_TILE_PX } from './layoutBounds';
import { isBoxDrag, machineIdsInBox, pixelRectIn, tileRectOf } from './layoutBoxHits';
import { BADGE_FILL, beltColour, BOX_COLOURS, LAYOUT_MARKS, NOT_CLOCKED_COLOURS, REGION_COLOURS } from './layoutColours';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { regionTintsOf } from './layoutRegions';
import data from 'clock-generator/resources/data-filtered.json';
import { madeBuild } from '../test/madeBuild';
import { toCutRow, toEntityNumber, toWholeRow } from './selectionIds';

const listsOfForm = (config: Config): LayoutLists => {
    const form = configToFormData(config);
    return { machines: form.machines, drills: form.drills?.configs ?? [], inserters: form.inserters, belts: form.belts, chests: form.chests };
};
// a Sidecar export's lists as they are: raw entries, which have no id for an inserter; its drills under `configs`
const listsOfExport = (text: string): LayoutLists => {
    const read = JSON.parse(text) as Record<string, unknown> & { drills?: { configs?: unknown[] } | unknown[] };
    const drills = Array.isArray(read.drills) ? read.drills : Array.isArray(read.drills?.configs) ? read.drills.configs : [];
    return { machines: read.machines, drills, inserters: read.inserters, belts: read.belts ?? [], chests: read.chests ?? [] } as unknown as LayoutLists;
};

interface Counts {
    /** Inserters with a position, and without */
    placed: number;
    not_placed: number;
    /** Ends whose tile is inside the box of a machine, drill, chest, car, wagon or silo */
    inside: number;
    /** Ends on a belt, which the config holds no tile for */
    belt: number;
    /** Ends not testable: the entity has no position, or the inserter has no direction */
    untestable: number;
}

// The ends of the placed inserters are inside or on a belt, twice as many as placed.
const BUILDS: { name: string; lists: () => Promise<LayoutLists> | LayoutLists; counts: Counts }[] = [
    { name: 'grenade-240-fills-belt-exactly', lists: async () => listsOfForm(await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY)), counts: { placed: 8, not_placed: 0, inside: 12, belt: 4, untestable: 0 } },
    { name: 'processing-unit-80-circuit-export', lists: async () => listsOfForm(await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT)), counts: { placed: 22, not_placed: 2, inside: 40, belt: 4, untestable: 0 } },
    { name: 'productivity-module-80-chest-chain', lists: async () => listsOfForm(await loadConfigFromFile(config_paths.PRODUCTIVITY_MODULE_80_CHEST_CHAIN)), counts: { placed: 14, not_placed: 0, inside: 26, belt: 2, untestable: 0 } },
    { name: 'electromagnetic-240-recycler-belt-fed', lists: async () => listsOfForm(await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED)), counts: { placed: 12, not_placed: 0, inside: 18, belt: 6, untestable: 0 } },
    { name: 'logistic-240', lists: async () => listsOfForm(await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240)), counts: { placed: 2, not_placed: 0, inside: 2, belt: 2, untestable: 0 } },
    { name: 'utility-320-metered-takers', lists: async () => listsOfForm(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS)), counts: { placed: 21, not_placed: 0, inside: 29, belt: 13, untestable: 0 } },
    { name: 'stone-brick-120-drill-direct-insert', lists: async () => listsOfForm(await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT)), counts: { placed: 1, not_placed: 0, inside: 1, belt: 1, untestable: 0 } },
    { name: 'stone-brick-half-drill-belt', lists: async () => listsOfForm(await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT)), counts: { placed: 2, not_placed: 0, inside: 3, belt: 1, untestable: 0 } },
    { name: 'iron-plate-80-car-chest (Sidecar export)', lists: () => listsOfExport(ironCar), counts: { placed: 4, not_placed: 0, inside: 6, belt: 2, untestable: 0 } },
    { name: 'lithium-plate-80-silo-chest (Sidecar export)', lists: () => listsOfExport(lithiumSilo), counts: { placed: 16, not_placed: 0, inside: 26, belt: 6, untestable: 0 } },
    { name: 'steel-plate-26-wagon-chest (Sidecar export)', lists: () => listsOfExport(steelWagon), counts: { placed: 5, not_placed: 0, inside: 9, belt: 1, untestable: 0 } },
];

describe('the layout of a build with positions', () => {
    it('keeps tested inserter ends inside their entities across the shipped builds', async () => {
        for (const { lists, counts, name } of BUILDS) {
            const layout = layoutOf(await lists(), tileSizeOf);
            const ends = layout.inserters.flatMap(inserter => inserter.ends.map(end => ({ ...end, inserter: inserter.number })));
            const outside = ends.filter(end => end.check === 'outside');
            expect(outside, `${name}: ends outside the box`).toEqual([]);
            const found: Counts = {
                placed: layout.inserters.length,
                not_placed: layout.left_out.filter(it => it.kind === 'inserter').length,
                inside: ends.filter(end => end.check === 'inside').length,
                belt: ends.filter(end => end.check === 'belt').length,
                untestable: ends.filter(end => end.check !== 'inside' && end.check !== 'belt').length,
            };
            expect(found).toEqual(counts);
        }
    });

    it('holds 107 inserters with a position across the eleven builds', async () => {
        const placed = await Promise.all(BUILDS.map(async build => layoutOf(await build.lists(), tileSizeOf).inserters.length));
        expect(placed.reduce((sum, count) => sum + count, 0)).toBe(107);
    });
});

it('maps a left-out ground inserter at its real centre and includes it in the picture bounds', () => {
    const row = {
        entity_number: 8, name: 'stack-inserter', end: 'drop', chained: true,
        position: { x: -25.5, y: -0.5 }, pickup: { x: -25.5, y: 0.5 }, drop: { x: -25.5, y: -1.7 },
    } as const;
    const { position, pickup, drop } = row;
    const layout = layoutOf({ machines: [], drills: [], inserters: [], belts: [], chests: [],
        ground_inserters: [row, { entity_number: 9, name: 'stack-inserter', end: 'pickup', chained: true }],
    }, tileSizeOf);
    expect(layout.inserters).toEqual([]);
    expect(layout.ground_inserters).toMatchObject([{ entity_number: 8, position, pickup, drop }]);
    expect(boundsOf(layout)).toEqual({ min_x: -27.5, min_y: -2.5, max_x: -23.5, max_y: 1.5 });
});

describe('the machines that are not clocked', () => {
    it('are drawn at their place, at the size of their prototype turned by their direction, and as a one-tile marker where it has none', () => {
        const lists = {
            machines: [], drills: [], inserters: [], belts: [], chests: [],
            not_clocked: [
                { entity_number: 2, name: 'assembling-machine-2', position: { x: 5.5, y: 1.5 }, direction: 0, words: 'not clocked: it has no recipe.' },
                { entity_number: 3, name: 'crusher', position: { x: 10.5, y: 2 }, direction: 4, words: 'w' },
                { entity_number: 4, name: 'unknown-machine', position: { x: 20.5, y: 1.5 }, direction: 0, words: 'w' },
            ],
        };
        expect(layoutOf(lists, tileSizeOf)).toMatchObject({ not_clocked: [
            { entity_number: 2, x: 5.5, y: 1.5, width: 3, height: 3, unsized: false, words: 'not clocked: it has no recipe.' },
            { entity_number: 3, x: 10.5, y: 2, width: 3, height: 2, unsized: false },
            { entity_number: 4, x: 20.5, y: 1.5, width: 1, height: 1, unsized: true },
        ] });
    });

    it('add no box, so a paste with none draws the same boxes as before', () => {
        const lists = { machines: [{ id: 1, prototype: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } }], drills: [], inserters: [], belts: [], chests: [] };
        expect(layoutOf(lists, tileSizeOf).boxes).toEqual([
            { kind: 'machine', id: 1, name: 'assembling-machine-2', x: 1.5, y: 1.5, width: 3, height: 3, unsized: false, free_facing: false, same_place: [] },
        ]);
    });
});

describe('the drills that are left out', () => {
    const lists = {
        machines: [], drills: [], inserters: [], belts: [], chests: [],
        left_out_drills: [
            { entity_number: 5, name: 'electric-mining-drill', position: { x: 21.5, y: -8.5 }, direction: 4, words: 'left out: w' },
            { entity_number: 6, name: 'unknown-drill', position: { x: 25.5, y: -8.5 }, direction: 0, words: 'w' },
        ],
    };

    it('are drawn at their place and size, and are no box, drill or missing entity of the build', () => {
        const layout = layoutOf(lists, tileSizeOf);
        expect(layout).toMatchObject({ boxes: [], left_out: [], not_clocked: [], left_out_drills: [
            { entity_number: 5, x: 21.5, y: -8.5, width: 3, height: 3, unsized: false, words: 'left out: w' },
            { entity_number: 6, x: 25.5, y: -8.5, width: 1, height: 1, unsized: true },
        ] });
    });

    it('are inside the bounds of the view', () => {
        expect(boundsOf(layoutOf(lists, tileSizeOf), 0)).toEqual({ min_x: 20, min_y: -10, max_x: 26, max_y: -7 });
    });
});

/** The lighter square of the Layout view's ground: the shared checker's shade over the dark square, as an opaque colour */
function lighterSquare(): string {
    const shade = parseColor(TILE_GRID_SHADE);
    const under = parseColor(SURFACE.inset);
    const mix = (over: number, below: number) => Math.round(over * shade.a + below * (1 - shade.a));
    return `rgb(${mix(shade.r, under.r)}, ${mix(shade.g, under.g)}, ${mix(shade.b, under.b)})`;
}

describe('combinator colours', () => {
    it('uses eleven distinct colours in letter slot order', () => {
        expect(COMBINATOR_COLOURS).toHaveLength(11);
        expect(new Set(COMBINATOR_COLOURS).size).toBe(11);
        expect(combinatorColour({ letter: 'A', colour: 0, round: false })).toBe(COMBINATOR_COLOURS[0]);
        expect(combinatorColour({ letter: 'L', colour: 0, round: true })).toBe(COMBINATOR_COLOURS[0]);
        expect(combinatorColour({ letter: 'K', colour: 10, round: false })).toBe(COMBINATOR_COLOURS[10]);
    });

    it('keeps letters, rings, joins and swatch edges readable', () => {
        const squares = [SURFACE.inset, lighterSquare()];
        for (const colour of COMBINATOR_COLOURS) {
            expect(contrastRatio(COMBINATOR_INK, colour), colour).toBeGreaterThanOrEqual(AA.text);
            expect(contrastRatio(colour, COMBINATOR_INK), colour).toBeGreaterThanOrEqual(AA.nonText);
            for (const square of squares) {
                expect(contrastRatio(colour, square), `${colour} on ${square}`).toBeGreaterThanOrEqual(AA.nonText);
            }
        }

        for (const mode of ['dark', 'light'] as const) {
            const { text, surface } = tokensFor(mode);
            expect(contrastRatio(text.primary, surface.panel), mode).toBeGreaterThanOrEqual(AA.nonText);
        }
    });
});

describe('a box drawn on the layout', () => {
    it('projects box drags into tile coordinates regardless of drag direction or view transform', () => {
        expect(pixelRectIn({ left: 100, top: 40 }, { x: 160, y: 140 }, { x: 130, y: 90 })).toEqual({ x0: 30, y0: 50, x1: 60, y1: 100 });
        expect(pixelRectIn({ left: 0, top: 0 }, { x: 5, y: 6 }, { x: 25, y: 36 })).toEqual({ x0: 5, y0: 6, x1: 25, y1: 36 });

        const rect = { x0: 30, y0: 50, x1: 60, y1: 100 };
        expect(tileRectOf(rect, { x: 0, y: 0, zoom: 1 })).toEqual({ min_x: 30 / LAYOUT_TILE_PX, max_x: 60 / LAYOUT_TILE_PX, min_y: 50 / LAYOUT_TILE_PX, max_y: 100 / LAYOUT_TILE_PX });
        // panned by (10, -20) and zoomed 2: the frame offset is already out of the pixels, and the pan and zoom come out here
        expect(tileRectOf(rect, { x: 10, y: -20, zoom: 2 })).toEqual({ min_x: 20 / 2 / LAYOUT_TILE_PX, max_x: 50 / 2 / LAYOUT_TILE_PX, min_y: 70 / 2 / LAYOUT_TILE_PX, max_y: 120 / 2 / LAYOUT_TILE_PX });
    });

    it('is a box only from 4 pixels of drag; less is a click', () => {
        expect(isBoxDrag({ x0: 10, y0: 10, x1: 12, y1: 12 })).toBe(false);
        expect(isBoxDrag({ x0: 10, y0: 10, x1: 10, y1: 13.9 })).toBe(false);
        expect(isBoxDrag({ x0: 10, y0: 10, x1: 14, y1: 10 })).toBe(true);
        expect(isBoxDrag({ x0: 10, y0: 10, x1: 20, y1: 22 })).toBe(true);
    });

    it('holds a machine when its centre is inside the box, edges included, and no other', () => {
        const machines = [{ id: 1, x: 2, y: 2 }, { id: 2, x: 5, y: 2 }, { id: 3, x: 8, y: 8 }, { id: 4, x: 3.5, y: 3 }];
        const box = { min_x: 1, min_y: 1, max_x: 5, max_y: 3 };
        expect(machineIdsInBox(machines, box)).toEqual([1, 2, 4]);
        // a box that touches the machine's body but not its centre holds nothing
        expect(machineIdsInBox([{ id: 9, x: 6, y: 2 }], box)).toEqual([]);
    });
});

describe('the belt colours of the Layout view', () => {
    it('keeps every belt colour visible on both ground tiles', () => {
        for (const square of [SURFACE.inset, lighterSquare()]) {
            for (let id = 0; id < 8; id++) {
                expect(contrastRatio(beltColour(id), square), `belt ${id} ${beltColour(id)}`).toBeGreaterThanOrEqual(AA.nonText);
            }
        }
    });

    it('are eight different colours, and repeat after the eighth', () => {
        expect(new Set(Array.from({ length: 8 }, (_, id) => beltColour(id))).size).toBe(8);
        expect(beltColour(8)).toBe(beltColour(0));
    });
});

describe('the focus and the selection of the Layout view', () => {
    /** Every colour that a mark can lie on */
    const under: [string, string][] = [
        ['ground', SURFACE.inset], ['lighter ground', lighterSquare()],
        ...Array.from({ length: 8 }, (_, id): [string, string] => [`belt ${id}`, beltColour(id)]),
        ...REGION_COLOURS.map((colour, region): [string, string] => [`region ${region}`, colour]),
        ...Object.entries(BOX_COLOURS), ...Object.entries(NOT_CLOCKED_COLOURS), ...Object.entries(BADGE_FILL),
        ...COMBINATOR_COLOURS.map((colour, slot): [string, string] => [`combinator ${slot}`, colour]),
    ];

    for (const [name, { light, dark }] of Object.entries(LAYOUT_MARKS)) {
        it(`keeps one stroke of the ${name} mark at 3 to 1 on every colour of the picture`, () => {
            const low = under.map(([place, colour]) => ({ place, colour, best: Math.max(contrastRatio(light, colour), contrastRatio(dark, colour)) }))
                .filter(({ best }) => best < AA.nonText).map(({ place, colour, best }) => `${place} ${colour}: ${best.toFixed(2)}`);
            expect(low).toEqual([]);
        });

        it(`keeps the ${name} mark at 3 to 1 on any grey, so also where a translucent fill mixes two colours, and its strokes apart`, () => {
            for (let grey = 0; grey <= 255; grey++) {
                const colour = `rgb(${grey}, ${grey}, ${grey})`;
                expect(Math.max(contrastRatio(light, colour), contrastRatio(dark, colour)), colour).toBeGreaterThanOrEqual(AA.nonText);
            }
            expect(contrastRatio(light, dark)).toBeGreaterThanOrEqual(AA.nonText);
        });
    }

    it('gives the two marks different colours', () => {
        expect(LAYOUT_MARKS.focus.light).not.toBe(LAYOUT_MARKS.selection.light);
    });
});

describe('layout regions', () => {
    beforeAll(() => { FactorioDataService.initialize(JSON.parse(factorioData)); });

    const machinesIn = (tints: NonNullable<ReturnType<typeof regionTintsOf>>, region: number) =>
        [...tints.of].flatMap(([key, number]) => number === region && key.startsWith('machine:') ? [Number(key.slice(8))] : []).sort((a, b) => a - b);

    describe('the region tints of the finder\'s answers', () => {
        it('tints utility 320 as two regions about its cryogenic plant and pairs their inserters', async () => {
            const tints = regionTintsOf(regionOrbitsOfConfig(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS)))!;
            expect([machinesIn(tints, 1), machinesIn(tints, 2), machinesIn(tints, 0)]).toEqual([[1, 2, 3, 5], [6, 7, 8, 9], [4]]);
            expect(tints.count).toBe(2);
            // inserter 5 stands where 14 does in the other region; the cryogenic plant's own inserters have no twin
            expect([tints.twins.get(5), tints.twins.get(14), tints.twins.get(1), tints.twins.get(7)]).toEqual([[14], [5], [11], undefined]);
        });

        it('tints grenade 240 as machines 1, 2 and 4, 5 around machine 3', async () => {
            const tints = regionTintsOf(regionOrbitsOfConfig(await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY)))!;
            expect([machinesIn(tints, 1), machinesIn(tints, 2), machinesIn(tints, 0)]).toEqual([[1, 2], [4, 5], [3]]);
        });

        it('tints nothing where there is no answer, no orbit or only a refused one', () => {
            const refused: FoundOrbit = { kind: 'refused', reason: 'capacity_short', group: 'g', anchor: ['machine:1'], regions: [] };
            expect(regionTintsOf(null)).toBeNull();
            expect(regionTintsOf([])).toBeNull();
            expect(regionTintsOf([refused])).toBeNull();
        });
    });
});

type Sized = Record<string, { tile_width: number; tile_height: number }>;
type Inserters = Record<string, { pickup_position: number[]; insert_position: number[] }>;

describe('the tile sizes of the Layout view', () => {
    it('reads the tile counts from the game data and handles unknown prototypes', () => {
        const cases = [['crafting_machine', data.crafting_machine as Sized], ['mining-drill', data['mining-drill'] as Sized]] satisfies [unknown, unknown, ...unknown[]][];
        for (const [, rows] of cases) {
            for (const [name, row] of Object.entries(rows)) expect(tileSizeOf(name), name).toEqual([row.tile_width, row.tile_height]);
        }

        expect(tileSizeOf('buffer-chest')).toEqual([1, 1]);
        expect(tileSizeOf('infinity-chest')).toEqual([1, 1]);
        expect(tileSizeOf('toString')).toBeNull();
        expect(tileSizeOf('beacon')).toBeNull();
        expect(Object.keys(TILE_SIZES)).toHaveLength(Object.keys(data.crafting_machine).length + Object.keys(data['mining-drill']).length + 6);
    });
});

describe('the reach of the inserters of the Layout view', () => {
    it('reads the reach from the game data and uses one tile for unknown inserters', () => {
        const rows = data.inserter as Inserters;
        expect(Object.keys(INSERTER_REACH).sort()).toEqual(Object.keys(rows).sort());
        for (const [name, row] of Object.entries(rows)) {
            expect(reachOf(name), name).toEqual({ pickup: Math.abs(row.pickup_position[1]), drop: Math.round(Math.abs(row.insert_position[1])) });
        }

        expect(reachOf(undefined)).toEqual({ pickup: 1, drop: 1 });
        expect(reachOf('modded-inserter')).toEqual({ pickup: 1, drop: 1 });
    });
});

const PART_100 = [100, 105, 110];

describe('the identities of an entity in a selection', () => {
    const cut = madeBuild({ selection: PART_100 });
    const whole = madeBuild();
    const rowOf = (build: { entities: readonly { entity_number: number; row?: unknown }[] }, number: number) => build.entities.find(entity => entity.entity_number === number)?.row as { list: 'machines'; id: number };

    it('maps the cut row of entity 100 to its whole row and back, by the entity number', () => {
        const cut_row = rowOf(cut, 100), whole_row = rowOf(cut.whole!, 100);
        expect(cut_row).toBeDefined();
        // the cut renumbers its machines: the two ids differ, so a label by the wrong one would show
        expect(cut_row.id).not.toBe(whole_row.id);
        expect(toEntityNumber(cut, cut_row)).toBe(100);
        expect(toWholeRow(cut, cut_row)).toEqual(whole_row);
        expect(toCutRow(cut, whole_row)).toEqual(cut_row);
    });

    it('agrees between the whole and cut layouts for both retained and removed entities', () => {
        const removed = rowOf(cut.whole!, 63);
        expect(removed).toBeDefined();
        expect(rowOf(cut, 63)).toBeUndefined();
        expect(toCutRow(cut, removed)).toBeNull();
        expect(toEntityNumber(cut.whole!, removed)).toBe(63);

        const kept = cut.entities.filter(entity => entity.row !== undefined);
        expect(kept.length).toBeGreaterThan(0);
        for (const entity of kept) {
            const counterpart = cut.whole!.entities.find(other => other.entity_number === entity.entity_number);
            expect(counterpart?.name).toBe(entity.name);
            expect(counterpart?.row?.list).toBe(entity.row!.list);
            expect(toWholeRow(cut, entity.row!)).toEqual(counterpart!.row);
        }
    });

    it('is the identity where the paste has no selection', () => {
        const row = rowOf(whole, 100);
        expect(whole.whole).toBeNull();
        expect(toWholeRow(whole, row)).toEqual(row);
        expect(toCutRow(whole, row)).toEqual(row);
        expect(toEntityNumber(whole, row)).toBe(100);
    });
});
