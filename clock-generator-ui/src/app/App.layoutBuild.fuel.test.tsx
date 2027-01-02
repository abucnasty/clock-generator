// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, setBeltAdditions, setEntityAdditions, type ItemRef, type LayoutEdit } from 'clock-generator/light';
import rocketFuelAnswers from 'clock-generator/resources/config-samples/gleba/rocket-fuel/rocket-fuel-60-build.answers?raw';
import rocketFuelBlueprint from 'clock-generator/resources/config-samples/gleba/rocket-fuel/rocket-fuel-60-build.blueprint?raw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildExampleLayout, type ExampleAnswers } from '../../scripts/example-layout';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout, layoutBuildOfEntities, recordIn, seedLayoutBuild, withRecord } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const SLOW = { timeout: 10_000 };

const { factorio_data, inputs: base_inputs, edit_data } = cableLayout(engine);

const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({
    entity_number, name, position: { x, y }, ...fields,
});
const supply = (...items: (string | ItemRef)[]) => ({
    infinity_settings: {
        filters: items.map((entry, index) => {
            const item = typeof entry === 'string' ? itemRef(entry) : entry;
            return { index: index + 1, name: item.name, quality: item.quality, count: 100, mode: 'at-least' };
        }),
        remove_unfiltered_items: false,
    },
});
const sink = { infinity_settings: { filters: [], remove_unfiltered_items: true } };

function applyEdit(build: LayoutBuild, edit: LayoutEdit): LayoutBuild {
    const outcome = edit(build, edit_data);
    if (outcome.kind === 'refused') throw new Error(outcome.reason);
    return outcome.build;
}

/** Steel (or electric) furnace smelting iron-plate from a supply chest, with optional extra entities and belt edits. */
function furnaceLayout(opts: {
    stock: (string | ItemRef)[];
    prototype?: 'steel-furnace' | 'electric-furnace';
    fuel?: ItemRef;
    extra_entities?: object[];
    belt_items?: { belt: number; item: ItemRef }[];
} = { stock: ['iron-ore', 'coal'] }): LayoutBuild {
    const prototype = opts.prototype ?? 'steel-furnace';
    const is_electric = prototype === 'electric-furnace';
    let build = layoutBuildOfEntities(
        engine,
        factorio_data,
        base_inputs.research,
        [
            at(1, 'infinity-chest', 0.5, 0.5, supply(...opts.stock)),
            at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
            is_electric
                ? at(3, 'electric-furnace', 3.5, 0.5, { recipe: 'iron-plate' })
                : at(3, 'steel-furnace', 3, 1, { recipe: 'iron-plate' }),
            at(4, 'bulk-inserter', is_electric ? 5.5 : 4.5, 0.5, { direction: 12 }),
            at(5, 'infinity-chest', is_electric ? 6.5 : 5.5, 0.5, sink),
            ...(opts.extra_entities ?? []),
        ],
        { item: itemRef('iron-plate'), items_per_second: 1, copies: 1 },
    );
    for (const { belt, item } of opts.belt_items ?? []) {
        build = applyEdit(build, setBeltAdditions(belt, { lane_1: { item }, lane_2: { item: null } }));
    }
    if (opts.fuel) {
        build = applyEdit(build, setEntityAdditions([3], { fuel: opts.fuel }));
    }
    return build;
}

/** Steel furnace with chest 1 (iron-ore, coal) plus wood arriving through a belt -> car -> tank -> filtered inserter. */
function woodThroughTwoChestsLayout(): LayoutBuild {
    return furnaceLayout({
        stock: ['iron-ore', 'coal'],
        extra_entities: [
            at(10, 'transport-belt', 2.5, 11.5, { direction: 4 }),
            at(11, 'bulk-inserter', 2.5, 10.5, { direction: 8 }),
            at(12, 'car', 2.5, 8.5, { orientation: 0 }),
            at(13, 'bulk-inserter', 2.5, 6.5, { direction: 8 }),
            at(14, 'tank', 2.5, 4.5, { orientation: 0 }),
            at(15, 'bulk-inserter', 2.5, 2.5, {
                direction: 8,
                use_filters: true,
                filters: [{ index: 1, name: 'wood', quality: 'normal', comparator: '=' }],
            }),
        ],
        belt_items: [{ belt: 10, item: itemRef('wood') }],
    });
}

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let queryGate: ((query: EngineQuery) => Promise<void>) | null = null;

async function queryWorker(query: EngineQuery): Promise<unknown> {
    if (queryGate) await queryGate(query);
    const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
    if (response.type !== 'answer') throw new Error((response as { message: string }).message);
    return structuredClone(response.answer);
}

const own_parts = EDITOR_PARTS.length;
let seen_editor: Editor | null = null;

vi.mock('@/utils/previewBuild', () => ({ IS_PREVIEW_BUILD: false }));
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: (query: EngineQuery) => queryWorker(query),
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void),
            onerror: null,
            terminate() {},
            postMessage(message: WorkerRequest) {
                if (message.type === 'initialize') queueMicrotask(() => port.onmessage?.({ data: { type: 'initialized' } }));
                else if (message.type === 'validate') void worker(message).then(data => port.onmessage?.({ data }));
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({
    page_results: {
        open: async () => ({ entries: () => [], put: async () => {}, updateMatching: async () => false, setPick: async () => {} }),
        readShownMarker: () => null,
        writeShownMarker: () => {},
    },
}));

beforeAll(async () => {
    const start = await startWorker([]);
    vi.unstubAllGlobals();
    let last: Promise<unknown> = Promise.resolve();
    worker = request => {
        const answer = last.then(() => start(request));
        last = answer.catch(() => {});
        return answer;
    };
});

beforeEach(() => {
    pointerHits();
    pageWidth(1280);
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    queryGate = null;
    seen_editor = null;
    vi.stubGlobal('fetch', () => new Promise(() => {}));
});

afterEach(() => {
    cleanup();
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    pageWidth(1024);
});

const click = (element: Element) => act(async () => { fireEvent.click(element); });
const header = () => within(document.querySelector('header')!);
const inSettings = () => within(document.getElementById('layout-settings')!);
const savedBuild = (id = sessionStorage.getItem(TAB_BUILD_KEY)!) => JSON.parse(localStorage.getItem(buildKey(id))!) as LayoutBuild;

async function openLayoutPage(build: LayoutBuild): Promise<() => Editor> {
    seedLayoutBuild(build);
    seen_editor = null;
    function Probe() { seen_editor = useEditor(); return null; }
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    (EDITOR_PARTS as EditorPart[]).push({ key: 'probe', overlays: [{ key: 'probe', content: Probe }] } as EditorPart);
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => {
        expect(seen_editor?.facts.read_state).toBe('current');
        expect(document.getElementById(ELEMENT_IDS.targetRate)).not.toBeNull();
    }, SLOW);
    return () => seen_editor!;
}

/** Switches to the real List view and opens the expanded details cell of Machine `id`. */
async function openMachineListDetails(id = 1): Promise<HTMLElement> {
    await click(header().getByRole('button', { name: 'List' }));
    const details_button = await screen.findByRole('button', { name: new RegExp(`^Details of Machine ${id}(?:,|$)`) }, SLOW);
    if (details_button.getAttribute('aria-expanded') !== 'true') {
        await click(details_button);
    }
    const row = details_button.closest('tr')!;
    return row.nextElementSibling as HTMLElement;
}

/** Reads the `<dd>` text for the `Fuel` fact inside the expanded `MachinesTable` details panel. */
function fuelFactText(details: HTMLElement): string | null {
    const dt = [...details.querySelectorAll('dt')].find(el => el.textContent === 'Fuel');
    return dt?.nextElementSibling?.textContent ?? null;
}

/** Reads the Input routes group text for `item` inside `MachinesTable` details. */
function routeOf(details: HTMLElement, item: string): string | undefined {
    const section = details.querySelector('section')!;
    return within(section).queryByRole('group', { name: item })?.textContent ?? undefined;
}

/** Reads the `Unassigned configured connections` block inside `MachinesTable` details. */
function unassignedText(details: HTMLElement): string | undefined {
    const section = details.querySelector('section')!;
    return within(section).queryByText('Unassigned configured connections')?.parentElement?.textContent ?? undefined;
}

/** Switches to the real Diagram view and reads the `aria-label` of `inserter-<id>`. */
async function openDiagram(): Promise<(id: number) => string | null> {
    await click(header().getByRole('button', { name: 'Diagram' }));
    await waitFor(() => expect(document.querySelector('[data-id^="inserter-"]')).not.toBeNull(), SLOW);
    return (id: number) => document.querySelector(`[data-id="inserter-${id}"]`)?.getAttribute('aria-label') ?? null;
}

describe('Layout List, fuel picker and Diagram fuel protections', () => {
    it.each([['Automatic', false], ['chosen', true]] as const)(
        'routes and draws the nutrients of the rocket fuel sample in List and Diagram (%s)',
        async (_, chosen) => {
            const rf = buildExampleLayout('rocket-fuel', rocketFuelBlueprint, JSON.parse(rocketFuelAnswers) as ExampleAnswers, factorio_data);
            const machine_numbers = rf.build.entities.filter(e => e.prototype === 'biochamber').map(e => e.entity_number);
            const build = chosen ? applyEdit(rf.build, setEntityAdditions(machine_numbers, { fuel: itemRef('nutrients') })) : rf.build;
            const nutrient_inserters = rf.read.config.inserters.filter(
                ins => ins.source.type === 'belt' && ins.sink.type === 'machine'
                    && rf.read.config.belts.find(b => b.id === ins.source.id)?.lanes.some(l => l.ingredient?.name === 'nutrients'),
            );
            expect(nutrient_inserters.length).toBeGreaterThanOrEqual(3);
            const m1_inserter = nutrient_inserters.find(ins => ins.sink.type === 'machine' && ins.sink.id === 1)!;
            expect(m1_inserter).toBeDefined();

            await openLayoutPage(build);
            const details = await openMachineListDetails(1);
            await waitFor(() => {
                expect(fuelFactText(details)).toBe(chosen ? 'Nutrients' : 'Automatic: Nutrients');
                expect(routeOf(details, 'Nutrients')).toContain(`Inserter ${m1_inserter.id}`);
            }, SLOW);
            expect(unassignedText(details) ?? '').not.toContain('Nutrients');

            const drawn = await openDiagram();
            await waitFor(() => {
                for (const ins of nutrient_inserters) {
                    expect(ins.id).toBeDefined();
                    expect(drawn(ins.id!)).toContain(`takes nutrients from Belt ${ins.source.id}`);
                }
            }, SLOW);
        },
    );

    it('names the coal of an automatic furnace in List and Diagram, flags copper plate unassigned, and saves no stated fuel', async () => {
        const build = furnaceLayout({
            stock: ['iron-ore', 'coal'],
            extra_entities: [
                at(10, 'transport-belt', 2.5, -1.5, { direction: 4 }),
                at(11, 'bulk-inserter', 2.5, -0.5, { direction: 0 }),
            ],
            belt_items: [{ belt: 10, item: itemRef('copper-plate') }],
        });
        await openLayoutPage(build);

        const details = await openMachineListDetails(1);
        await waitFor(() => {
            expect(fuelFactText(details)).toBe('Automatic: Coal');
            expect(routeOf(details, 'Coal')).toBe('CoalFrom Chest 1Inserter 1');
        }, SLOW);
        expect(unassignedText(details)).toContain('Copper plate · Configured source connection: Belt 1 → Machine 1 · item not in known inputs');
        expect(unassignedText(details)).not.toContain('Coal');

        const drawn = await openDiagram();
        await waitFor(() => expect(drawn(1)).toContain('takes coal and iron ore from'), SLOW);

        expect(recordIn(savedBuild(), 3)).not.toHaveProperty('fuel');
    });

    it('keeps automatic fuel out of unassigned in List while machine-facts is pending and draws it in Diagram', async () => {
        queryGate = async query => {
            if (query.kind === 'machine-facts') await new Promise<void>(() => {});
        };
        const build = furnaceLayout({
            stock: ['iron-ore', 'coal', 'copper-plate'],
        });
        // Vary productivity so cached facts from another test cannot answer this machine synchronously
        const unique = withRecord(build, 3, { overrides: { productivity: 17 } });
        await openLayoutPage(unique);

        const details = await openMachineListDetails(1);
        await waitFor(() => {
            expect(unassignedText(details)).toContain('Copper plate');
        }, SLOW);
        expect(unassignedText(details)).not.toContain('Coal');

        const drawn = await openDiagram();
        await waitFor(() => expect(drawn(1)).toContain('takes coal and iron ore from'), SLOW);
    });

    it('routes fuel made by another machine once transfers settle and does not mark it unassigned while transfers load', async () => {
        const machine_fuel_build = layoutBuildOfEntities(
            engine,
            factorio_data,
            base_inputs.research,
            [
                at(1, 'infinity-chest', 0.5, 0.5, supply('jelly', 'bioflux')),
                at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
                at(3, 'biochamber', 3.5, 0.5, { recipe: 'rocket-fuel-from-jelly' }),
                at(4, 'bulk-inserter', 5.5, 0.5, { direction: 12 }),
                at(5, 'infinity-chest', 6.5, 0.5, sink),
                at(6, 'infinity-chest', 0.5, 4.5, supply('bioflux', 'nutrients')),
                at(7, 'bulk-inserter', 1.5, 4.5, { direction: 12 }),
                at(8, 'biochamber', 3.5, 4.5, { recipe: 'nutrients-from-bioflux' }),
                at(9, 'bulk-inserter', 3.5, 2.5, { direction: 8 }),
            ],
            { item: itemRef('rocket-fuel'), items_per_second: 1, copies: 1 },
        );
        const read = engine.readLayoutBuild(machine_fuel_build, factorio_data);
        if (read.kind !== 'read' || read.status !== 'ready') throw new Error('expected ready read');
        const rocket_machine = read.config.machines.find(m => m.recipe.name === 'rocket-fuel-from-jelly')!;
        const fuel_machine = read.config.machines.find(m => m.recipe.name === 'nutrients-from-bioflux')!;
        const nutrient_arm = read.config.inserters.find(
            ins => ins.source.type === 'machine' && ins.source.id === fuel_machine.id
                && ins.sink.type === 'machine' && ins.sink.id === rocket_machine.id,
        )!;
        expect(nutrient_arm).toBeDefined();

        for (const hold_fuels of [true, false]) {
            queryGate = async query => {
                if (query.kind === 'output-transfers' || (hold_fuels && query.kind === 'machine-row-fuels')) {
                    await new Promise<void>(() => {});
                }
            };
            await openLayoutPage(machine_fuel_build);
            const details = await openMachineListDetails(rocket_machine.id);
            await waitFor(() => expect(within(details).getByText('Input routes')).toBeTruthy(), SLOW);
            expect(unassignedText(details) ?? '').not.toContain(`Inserter ${nutrient_arm.id}`);
            cleanup();
        }

        queryGate = null;
        await openLayoutPage(machine_fuel_build);
        const details = await openMachineListDetails(rocket_machine.id);
        await waitFor(() => {
            expect(routeOf(details, 'Nutrients')).toContain(`Inserter ${nutrient_arm.id}`);
        }, SLOW);
        expect(unassignedText(details) ?? '').not.toContain(`Inserter ${nutrient_arm.id}`);
    });

    it('names legendary coal that alone reaches an automatic furnace in List and Diagram', async () => {
        await openLayoutPage(furnaceLayout({ stock: ['iron-ore', itemRef('coal', 'legendary')] }));

        const details = await openMachineListDetails(1);
        await waitFor(() => {
            expect(fuelFactText(details)).toBe('Automatic: Legendary coal');
            expect(routeOf(details, 'Legendary coal')).toContain('Legendary coalFrom Chest 1Inserter 1');
        }, SLOW);
        expect(unassignedText(details) ?? '').not.toContain('coal');

        const drawn = await openDiagram();
        await waitFor(() => expect(drawn(1)).toContain('takes legendary coal and iron ore from'), SLOW);
    });

    it('takes a fuel of a higher quality from the Layout fuel picker, saves it on the record, and updates List and Diagram', async () => {
        const now = await openLayoutPage(furnaceLayout({ stock: ['iron-ore', 'coal', itemRef('coal', 'legendary')] }));

        await act(async () => { now().select([3]); });
        await waitFor(() => expect(document.getElementById('layout-settings')?.textContent).toContain('Automatic: Coal'), SLOW);
        await click(inSettings().getByRole('button', { name: 'Fuel' }));
        const dialog = await screen.findByRole('dialog', {}, SLOW);
        await click(within(dialog).getByRole('button', { name: 'Coal' }));
        await click(within(dialog).getByRole('radio', { name: 'Legendary' }));
        await click(within(dialog).getByRole('button', { name: 'Apply' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);

        expect(recordIn(savedBuild(), 3).fuel).toEqual(itemRef('coal', 'legendary'));

        const details = await openMachineListDetails(1);
        await waitFor(() => {
            expect(fuelFactText(details)).toBe('Legendary coal');
            expect(routeOf(details, 'Legendary coal')).toContain('Legendary coalFrom Chest 1Inserter 1');
        }, SLOW);

        const drawn = await openDiagram();
        await waitFor(() => expect(drawn(1)).toContain('takes legendary coal and iron ore from'), SLOW);
    });

    it('names wood traced through two chests (car and tank) in List and Diagram', async () => {
        const build = woodThroughTwoChestsLayout();
        const read = engine.readLayoutBuild(build, factorio_data);
        if (read.kind !== 'read' || read.status !== 'ready') throw new Error('expected ready read');
        const wood_arm = read.config.inserters.find(ins => ins.filters?.some(f => f.name === 'wood'))!;
        expect(wood_arm?.id).toBeDefined();
        const tank_id = wood_arm.source.type === 'chest' ? wood_arm.source.id : null;
        expect(tank_id).not.toBeNull();

        await openLayoutPage(build);

        const details = await openMachineListDetails(1);
        await waitFor(() => {
            expect(fuelFactText(details)).toBe('Automatic: Wood');
            expect(routeOf(details, 'Wood')).toBe(`WoodFrom Tank ${tank_id}Inserter ${wood_arm.id}`);
        }, SLOW);
        expect(unassignedText(details)).not.toContain('Wood');
        expect(unassignedText(details)).toContain('Coal');

        const drawn = await openDiagram();
        await waitFor(() => {
            expect(drawn(1)).toContain('takes iron ore from');
            expect(drawn(1)).not.toContain('coal');
            expect(drawn(wood_arm.id!)).toContain('takes wood from');
        }, SLOW);
    });

    it('draws the fuel in Diagram even when an inserter brings more ingredients than fit in the summary slots', async () => {
        const recipe = factorio_data.recipe['overgrowth-yumako-soil'];
        const solids = recipe.ingredients.map(i => i.name).filter(name => name !== 'water');
        const build = layoutBuildOfEntities(
            engine,
            factorio_data,
            base_inputs.research,
            [
                at(1, 'infinity-chest', 0.5, 0.5, supply(...solids, 'nutrients')),
                at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
                at(3, 'biochamber', 3.5, 0.5, { recipe: 'overgrowth-yumako-soil' }),
                at(4, 'bulk-inserter', 5.5, 0.5, { direction: 12 }),
                at(5, 'infinity-chest', 6.5, 0.5, sink),
            ],
            { item: itemRef('overgrowth-yumako-soil'), items_per_second: 1, copies: 1 },
        );
        await openLayoutPage(build);
        const drawn = await openDiagram();
        await waitFor(() => {
            expect(drawn(1)).toMatch(/^Inserter 1, takes .+ and .+ and nutrients from/);
        }, SLOW);
    });

    it('leaves an electric furnace without a fuel in List and Diagram, with its coal unassigned', async () => {
        await openLayoutPage(furnaceLayout({ stock: ['iron-ore', 'coal'], prototype: 'electric-furnace' }));

        const details = await openMachineListDetails(1);
        await waitFor(() => {
            expect(unassignedText(details)).toContain('Coal');
        }, SLOW);
        expect(fuelFactText(details)).toBeNull();
        expect(routeOf(details, 'Coal')).toBeUndefined();

        const drawn = await openDiagram();
        await waitFor(() => {
            expect(drawn(1)).toContain('takes iron ore from');
            expect(drawn(1)).not.toContain('coal');
        }, SLOW);
    });
});
