// @vitest-environment happy-dom
import { act, cleanup, fireEvent, isInaccessible, render, screen, waitFor, within } from '@testing-library/react';
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser, type Config } from 'clock-generator/browser';
import { withoutPastedBuild } from 'clock-generator/light';
import grenadeClock from 'clock-generator/resources/config-samples/intermediates/grenade/grenade-240-fills-belt-exactly-hand-clock.blueprint?raw';
import cableScaffold from 'clock-generator/resources/config-samples/intermediates/copper-cable/copper-cable-fast.scaffold?raw';
import furnaceScaffold from 'clock-generator/resources/config-samples/intermediates/electric-furnace/electric-furnace-20.scaffold?raw';
import foundriesScaffold from 'clock-generator/resources/config-samples/science/automation/automation-120-foundries-feed-belt-to-assembler.scaffold?raw';
import automationScaffold from 'clock-generator/resources/config-samples/science/automation/automation-240.scaffold?raw';
import copiesScaffold from 'clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-330.scaffold?raw';
import siloScaffold from 'clock-generator/resources/config-samples/smelting/lithium-plate/lithium-plate-80-silo-chest.scaffold?raw';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { partOf } from '@/test/testPart';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { entityNumbers } from '@/test/pastedBuild';
import { startWorker } from '@/test/simulationWorker';
import { TARGET_ITEM_NAME } from '@/utils/a11yLabels';
import { buildKey, LOAD_OTHER_TAB_LABEL, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

const part = partOf('App.pastedBuild', 'waiting', 'edges', 'over');

// These tests mount the full page on the real worker and import whole sample builds on a shared CI runner.
vi.setConfig({ testTimeout: 30_000 });
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
/** What the page asked for a blueprint to store, and what each of those waits for before the worker answers it */
let stored_asks: EngineQuery[];
let beforeStored: () => Promise<void>;
/** What each check of a saved build waits for before the worker answers it */
let beforeSaved: () => Promise<void>;
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'stored-blueprint') {
            stored_asks.push(query);
            await beforeStored();
        }
        if (query.kind === 'saved-config') await beforeSaved();
        const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (response.type !== 'answer') throw new Error((response as { message: string }).message);
        return response.answer;
    },
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                const answer = message.type === 'initialize' ? Promise.resolve<WorkerResponse>({ type: 'initialized' }) : worker(message);
                void answer.then(data => port.onmessage?.({ data }));
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));

beforeAll(async () => {
    const start = await startWorker([]);
    vi.unstubAllGlobals();
    // one request at a time, so that each is given its own answer
    let last: Promise<unknown> = Promise.resolve();
    worker = request => {
        const answer = last.then(() => start(request));
        last = answer.catch(() => {});
        return answer;
    };
});
beforeEach(() => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    stored_asks = [];
    beforeStored = async () => {};
    beforeSaved = async () => {};
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

// ---------------------------------------------------------------- the page as a user works it

const click = (element: Element) => act(async () => { fireEvent.click(element); });
const header = () => within(document.querySelector('header')!);
const choose = async (menu: string | RegExp, entry: string) => {
    await click(header().getByLabelText(menu));
    await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText(entry));
};
/** Clicks the Undo that a user can reach. Finding it by its role would compute the name of every button of the page */
const undo = async () => {
    const button = await waitFor(() => {
        const found = screen.getByText('Undo', { selector: 'button' });
        expect(isInaccessible(found)).toBe(false);
        return found;
    }, SLOW);
    await click(button);
};
const activeKey = () => buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!);
const saved = (key = activeKey()) => JSON.parse(localStorage.getItem(key) ?? '{}') as Config;

async function openPage() {
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
}
const storages = () => [localStorage, sessionStorage];
type Contents = readonly (readonly [string, string])[];
/** What the browser keeps after each `make` of `openMade` */
const made = new Map<string, readonly Contents[]>();
/** Opens the page on builds that the page itself imported and saved once, by `make`, for all tests that start from them */
async function openMade(name: string, make: () => Promise<void>, shown: string) {
    if (!made.has(name)) {
        await openPage();
        await make();
        made.set(name, Object.freeze(storages().map(storage => Object.freeze(Object.entries<string>({ ...storage })))));
        cleanup();
    }
    storages().forEach((storage, index) => {
        storage.clear();
        for (const [key, value] of made.get(name)![index]) storage.setItem(key, value);
    });
    await openPage();
    await waitFor(() => expect(document.body.textContent).toContain(shown), SLOW);
}
const importButton = () => screen.getByText<HTMLButtonElement>('Import Selected', { selector: 'button' });
const ready = () => waitFor(() => expect(importButton().disabled).toBe(false), SLOW);
/** Pastes the text and gives the dialog, on its Import settings */
async function paste(text: string) {
    await navigator.clipboard.writeText(text);
    await click(header().getByText('Paste from Factorio'));
    const dialog = within((await screen.findByText('Confirm Import from Factorio', undefined, SLOW)).closest<HTMLElement>('[role="dialog"]')!);
    await click(dialog.getByRole('button', { name: /^Import settings/ }));
    return dialog;
}
type Dialog = Awaited<ReturnType<typeof paste>>;
const closed = () => waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull(), SLOW);
/** Presses Import once it is on, and gives the build saved once the dialog is gone */
async function importIt() {
    await ready();
    await click(importButton());
    await closed();
    return saved();
}
async function pasteAndImport(text: string) {
    await paste(text);
    return importIt();
}
async function type(dialog: Dialog, field: string, value: string) {
    const input = dialog.getByLabelText(field);
    await act(async () => { fireEvent.change(input, { target: { value } }); fireEvent.blur(input); });
}
const SPLIT = '1 group × 11 copies: 1 machines';
const pickSplit = async (dialog: Dialog) => click(await dialog.findByLabelText(SPLIT, undefined, SLOW));

// ---------------------------------------------------------------- the stored blueprint and its rows

interface Piece { entity_number: number; name: string; position: { x: number; y: number }; direction?: number; type?: string }
const entitiesOf = (text: string) => decodeBlueprintFileBrowser(text.trim()).blueprint!.entities as unknown as Piece[];
const numbersOf = (text: string) => entitiesOf(text).map(entity => entity.entity_number);
const STEP: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
const tile = ({ x, y }: Piece['position'], [dx, dy] = [0, 0], length = 1) => `${Math.floor(x + dx * length)},${Math.floor(y + dy * length)}`;

/** The pieces of the belt line that `first` is on: each belt leads to the tile before it, an underground entrance to its exit; a loader is two tiles long */
function lineOf(entities: Piece[], first: Piece) {
    const isLoader = (piece: Piece) => piece.name.endsWith('loader');
    const tilesOf = (piece: Piece) => isLoader(piece) ? [0.5, -0.5].map(length => tile(piece.position, STEP[piece.direction ?? 0], length)) : [tile(piece.position)];
    const belts = new Map(entities.filter(entity => /-belt$|loader$/.test(entity.name)).flatMap(entity => tilesOf(entity).map(at => [at, entity] as const)));
    const next = (piece: Piece) => {
        const step = STEP[piece.direction ?? 0];
        if (isLoader(piece)) return piece.type === 'output' ? belts.get(tile(piece.position, step, 1.5)) : undefined;
        if (piece.type !== 'input') return belts.get(tile(piece.position, step));
        return Array.from({ length: 11 }, (_, index) => belts.get(tile(piece.position, step, index + 1)))
            .find(exit => exit?.type === 'output' && exit.direction === piece.direction);
    };
    const line = new Set([first]);
    for (let size = 0; size !== line.size;) {
        size = line.size;
        for (const piece of belts.values()) {
            const ahead = next(piece);
            if (ahead && (line.has(piece) || line.has(ahead))) line.add(piece).add(ahead);
        }
    }
    return [...line];
}

/** Checks each row of the build: the entity with its number in the stored blueprint is of its kind and stands in its place */
function expectRowsOnEntities(build: Config) {
    const entities = entitiesOf(build.pasted_build!.blueprint);
    const entityOf = (row: { entity_number?: number }) => {
        const found = entities.filter(entity => entity.entity_number === row.entity_number);
        expect(found).toHaveLength(1);
        return found[0];
    };
    for (const row of [...build.machines, ...build.inserters]) expect(entityOf(row)).toMatchObject({ name: row.prototype, position: row.position });
    for (const row of build.drills?.configs ?? []) expect(entityOf(row)).toMatchObject({ name: row.type, position: row.position });
    for (const row of build.chests ?? []) expect(entityOf(row)).toMatchObject({ name: 'prototype' in row && row.prototype ? row.prototype : row.type, position: row.position });
    for (const row of build.belts) {
        const line = lineOf(entities, entityOf(row));
        expect(Math.min(...line.map(piece => piece.entity_number))).toBe(row.entity_number);
        const tiles = line.map(piece => tile(piece.position));
        const ends = build.inserters.flatMap(({ source, sink, position, direction = 0 }) => [
            // a stack inserter takes from the side it faces, and drops on the other
            ...(source.type === 'belt' && source.id === row.id ? [tile(position!, STEP[direction])] : []),
            ...(sink.type === 'belt' && sink.id === row.id ? [tile(position!, STEP[direction], -1)] : []),
        ]);
        expect(ends.length).toBeGreaterThan(0);
        for (const end of ends) expect(tiles).toContain(end);
    }
    const numbers = Object.values(entityNumbers(build)).flat();
    expect(new Set(numbers).size).toBe(numbers.length);
}
function expectNothingStored(build: Config) {
    expect(build.machines.length).toBeGreaterThan(0);
    expect(build).not.toHaveProperty('pasted_build');
    expect(Object.values(entityNumbers(build)).flat().filter(number => number !== undefined)).toEqual([]);
}

// ---------------------------------------------------------------- the tests

if (part === 'main') it.each([
    ['drills, belts and chests', furnaceScaffold, { machines: 5, inserters: 8, belts: 2, chests: 2, drills: 3 }],
    ['a rocket silo as a chest', siloScaffold, { machines: 8, inserters: 16, belts: 1, chests: 3, drills: 0 }],
    ['a clock and its wires', grenadeClock, { machines: 5, inserters: 8, belts: 1, chests: 0, drills: 4 }],
])('stores a whole paste with %s, and keeps it over a reload', async (_name, text, counts) => {
    await openPage();
    const build = await pasteAndImport(text);
    expect(Object.fromEntries(Object.entries(entityNumbers(build)).map(([list, numbers]) => [list, numbers.length]))).toEqual(counts);
    expectRowsOnEntities(build);
    expect(build.pasted_build).not.toHaveProperty('changed');
    const pasted = entitiesOf(text).filter(entity => !entity.name.endsWith('-combinator'));
    expect(numbersOf(build.pasted_build!.blueprint)).toEqual(pasted.map(entity => entity.entity_number));
    expect(stored_asks).toHaveLength(1);

    cleanup();
    await openPage();
    await waitFor(() => expect(document.body.textContent).toContain(`Machines (${counts.machines})`), SLOW);
    expect(saved()).toEqual(build);
});

if (part === 'main') it('imports a lane answered with Nothing empty, and keeps it empty over a reload', async () => {
    const entity = (entity_number: number, name: string, x: number, y: number, more: object = {}) => ({ entity_number, name, position: { x, y }, ...more });
    // a belt of the two ingredients of the machine: each lane is asked
    const dialog = (await openPage(), await paste(encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities: [
        ...[0.5, 1.5].map((y, i) => entity(i + 1, 'transport-belt', 0.5, y, { direction: 8 })),
        entity(3, 'stack-inserter', 1.5, 0.5, { direction: 12 }), entity(4, 'assembling-machine-3', 3.5, 0.5, { recipe: 'logistic-science-pack' }),
        entity(5, 'stack-inserter', 5.5, 0.5, { direction: 12 }), entity(6, 'steel-chest', 6.5, 0.5),
    ] } } as never)));
    await click(dialog.getByRole('button', { name: 'Next: Belt 1' }));
    const lane = (number: number) => within(dialog.getByRole('group', { name: new RegExp(`^Belt 1, south, lane ${number},`) }));
    await click(lane(1).getByRole('button', { name: 'Nothing' }));
    await waitFor(() => expect(lane(1).getByRole('button', { name: 'Nothing, selected' })).toBeDefined(), SLOW);
    expect(importButton().disabled).toBe(true);
    await click(lane(2).getByRole('button', { name: 'Inserter' }));
    const build = await importIt();
    const ingredients = () => saved().belts.map(belt => belt.lanes.map(({ ingredient }) => ingredient));
    expect(ingredients()).toEqual([[null, { name: 'inserter', quality: 'normal' }]]);

    cleanup();
    await openPage();
    await waitFor(() => expect(document.body.textContent).toContain('Machines (1)'), SLOW);
    expect(saved()).toEqual(build);
    expect(ingredients()).toEqual([[null, { name: 'inserter', quality: 'normal' }]]);
});

if (part === 'main') it.each([[1, 8], [2, 1]])('stores part %i of a paste without the entities of the other part', async (part, assemblers) => {
    await openPage();
    const dialog = await paste(automationScaffold);
    await click(dialog.getByRole('button', { name: 'Change the section to clock' }));
    await click(dialog.getByRole('radio', { name: new RegExp(`^Section ${part}: `) }));
    const build = await importIt();
    expectRowsOnEntities(build);
    // the eight alike of the first part are imported as copies of one, and all of them are stored
    expect(build.machines.length * build.setpoint.copies).toBe(assemblers);
    const assemblersOf = (text: string) => entitiesOf(text).filter(entity => entity.name === 'assembling-machine-3');
    expect(assemblersOf(automationScaffold)).toHaveLength(9);
    expect(assemblersOf(build.pasted_build!.blueprint)).toHaveLength(assemblers);
});

if (part === 'main') it('stores all copies of a paste turned into copies, each kept row on its own entity', async () => {
    await openPage();
    await pickSplit(await paste(copiesScaffold));
    const build = await importIt();
    expect(build.setpoint.copies).toBe(11);
    expect(build.machines).toHaveLength(1);
    expectRowsOnEntities(build);
    expect(numbersOf(build.pasted_build!.blueprint)).toEqual(numbersOf(copiesScaffold));
    expect(build.pasted_build).not.toHaveProperty('changed');
});

if (part === 'main') it('takes the rows and the blueprint of a second paste, and of a Reset, back in one Undo, and never saves one without the other', async () => {
    await openPage();
    const first = await pasteAndImport(cableScaffold);
    const writes = vi.spyOn(localStorage, 'setItem');
    const second = await pasteAndImport(copiesScaffold);
    expectRowsOnEntities(second);
    expect(numbersOf(second.pasted_build!.blueprint)).toEqual(numbersOf(copiesScaffold));
    expect(writes.mock.calls.filter(([key]) => key === activeKey()).map(([, text]) => JSON.parse(text) as Config)).toEqual([second]);
    await undo();
    expect(saved()).toEqual(first);

    await choose('More options', 'Reset configuration');
    expectNothingStored(saved());
    await undo();
    expect(saved()).toEqual(first);
});

if (part === 'edges') it.each([
    ['the user unticks a list', cableScaffold, automationScaffold, true],
    ['the user unticks a list that the paste has nothing for', furnaceScaffold, grenadeClock, false],
])('keeps no blueprint and no numbers where %s', async (_name, before, text, warns) => {
    await openPage();
    expect((await pasteAndImport(before)).chests).toHaveLength(2);
    const dialog = await paste(text);
    await click(dialog.getByRole('checkbox', { name: /^Chests/ }));
    if (warns) await click(dialog.getByRole('checkbox', { name: /^I understand/ }));
    const build = await importIt();
    expect(build.chests).toHaveLength(2);
    expectNothingStored(build);
    // only the first paste asked
    expect(stored_asks).toHaveLength(1);
});

if (part === 'main') it('marks the blueprint as changed by a typed speed or productivity, not by a value typed back or a setpoint', async () => {
    await openPage();
    const changedBy = async (edit: (dialog: Dialog, speed: string) => Promise<void>) => {
        const dialog = await paste(cableScaffold);
        await edit(dialog, dialog.getByLabelText<HTMLInputElement>('Speed, Machine 1').value);
        const build = await importIt();
        expectRowsOnEntities(build);
        return build;
    };
    const speed = await changedBy(dialog => type(dialog, 'Speed, Machine 1', '7.5'));
    expect([speed.machines[0].crafting_speed, speed.pasted_build!.changed]).toEqual([7.5, true]);
    expect((await changedBy(dialog => type(dialog, 'Productivity, Machine 1', '33'))).pasted_build!.changed).toBe(true);
    const same = await changedBy(async (dialog, pasted) => {
        await type(dialog, 'Speed, Machine 1', '7.5');
        await type(dialog, 'Speed, Machine 1', pasted);
        const rate = dialog.getByLabelText(/^Items per Second/);
        await act(async () => { fireEvent.change(rate, { target: { value: '0.5' } }); fireEvent.blur(rate); });
    });
    expect(same.setpoint.items_per_second).toBe(0.5);
    expect(same.pasted_build).not.toHaveProperty('changed');
});

if (part === 'edges') it.each(['before', 'after'])('marks the blueprint as changed by a speed typed %s the paste is turned into copies', async when => {
    await openPage();
    const dialog = await paste(copiesScaffold);
    const pasted = Number(dialog.getByLabelText<HTMLInputElement>('Speed, Machine 1').value);
    // typed on the whole paste, on a machine that the split leaves out; or on the one machine that the split keeps
    if (when === 'before') await type(dialog, 'Speed, Machine 2', String(2 * pasted));
    await pickSplit(dialog);
    if (when === 'after') await type(dialog, 'Speed, Machine 1', String(2 * pasted));
    const build = await importIt();
    expect(build.setpoint.copies).toBe(11);
    expect(build.machines.map(machine => machine.crafting_speed)).toEqual([when === 'before' ? pasted : 2 * pasted]);
    expect(build.pasted_build!.changed).toBe(true);
    expectRowsOnEntities(build);
});

if (part === 'main') it('imports without a blueprint and numbers when the worker cannot make the string', async () => {
    await openPage();
    await pasteAndImport(foundriesScaffold);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    beforeStored = () => Promise.reject(new Error('no string'));
    const build = await pasteAndImport(cableScaffold);
    expect(build.machines).toHaveLength(1);
    expectNothingStored(build);
    expect(error).toHaveBeenCalled();
});

if (part === 'edges') it.each(['closes the dialog', 'opens another build'])('writes nothing when the user %s before the blueprint is there', async leave => {
    await openPage();
    const first = await pasteAndImport(foundriesScaffold);
    const key = activeKey();
    await paste(cableScaffold);
    await ready();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    beforeStored = () => held;
    await click(importButton());
    expect(stored_asks).toHaveLength(2);
    expect(saved()).toEqual(first);

    if (leave === 'closes the dialog') await click(screen.getByRole('button', { name: 'Cancel' }));
    else await choose(/^Build: /, 'New build');
    await closed();
    const open = activeKey();
    expect(open === key).toBe(leave === 'closes the dialog');
    const before = localStorage.getItem(open);
    await act(async () => { release(); await held; });
    // the worker answers in order: once it has answered this, the held answer has reached the page
    await act(async () => { await worker({ type: 'query', requestId: 1, query: { kind: 'lookups' } }); });
    expect(saved(key)).toEqual(first);
    expect(localStorage.getItem(open)).toBe(before);
});

/** An answer that waits until it is let go; the page has it once `release` is done */
function hold() {
    let letGo!: () => void;
    const held = new Promise<void>(resolve => { letGo = resolve; });
    const release = async () => {
        await act(async () => { letGo(); await held; });
        // the worker answers in order: once it has answered this, the held answer has reached the page
        await act(async () => { await worker({ type: 'query', requestId: 1, query: { kind: 'lookups' } }); });
    };
    return { wait: () => held, release };
}
/** Leaves a typed value in its field, not yet committed by Enter or by leaving the field */
const typeOnly = (input: HTMLElement, value: string) => act(async () => { fireEvent.change(input, { target: { value } }); });
const rateField = (dialog: Dialog) => dialog.getByLabelText<HTMLInputElement>(/^Items per Second/);

interface WaitingEdit { text: string; edit: (dialog: Dialog) => Promise<void>; expectEdit: (build: Config) => void }
const WAITING_EDITS: Record<string, WaitingEdit> = {
    'unticks a list': {
        text: automationScaffold,
        edit: async dialog => {
            await click(dialog.getByRole('checkbox', { name: /^Chests/ }));
            await click(dialog.getByRole('checkbox', { name: /^I understand/ }));
        },
        expectEdit: expectNothingStored,
    },
    'picks another section': {
        text: automationScaffold,
        edit: async dialog => {
            await click(dialog.getByRole('button', { name: 'Change the section to clock' }));
            await click(dialog.getByRole('radio', { name: /^Section 2: / }));
        },
        expectEdit: build => expect(entitiesOf(build.pasted_build!.blueprint).filter(entity => entity.name === 'assembling-machine-3')).toHaveLength(1),
    },
    'picks a split': {
        text: copiesScaffold,
        edit: pickSplit,
        expectEdit: build => expect([build.machines.length, build.setpoint.copies]).toEqual([1, 11]),
    },
    'types a speed': {
        text: furnaceScaffold,
        edit: dialog => type(dialog, 'Speed, Machine 1', '7.5'),
        expectEdit: build => expect([build.machines[0].crafting_speed, build.pasted_build!.changed]).toEqual([7.5, true]),
    },
    'types a rate': {
        text: furnaceScaffold,
        edit: async dialog => { await typeOnly(rateField(dialog), '0.5'); fireEvent.blur(rateField(dialog)); },
        expectEdit: build => expect(build.setpoint.items_per_second).toBe(0.5),
    },
};
/** Pastes over the open build and presses Import, whose blueprint is held */
async function pressAndHold(text: string) {
    const before = saved();
    stored_asks = [];
    const dialog = await paste(text);
    await ready();
    const stored = hold();
    beforeStored = stored.wait;
    await click(importButton());
    expect(stored_asks).toHaveLength(1);
    beforeStored = async () => {};
    return { before, dialog, stored };
}

if (part === 'waiting') it.each(Object.keys(WAITING_EDITS))('imports the edited dialog when the user %s and presses again before the blueprint is there', async name => {
    const { text, edit, expectEdit } = WAITING_EDITS[name];
    await openPage();
    const { before, dialog, stored } = await pressAndHold(text);
    await edit(dialog);
    await ready();
    expect(saved()).toEqual(before);
    const build = await importIt();
    expectEdit(build);
    await stored.release();
    expect(saved()).toEqual(build);
    await undo();
    expect(saved()).toEqual(before);
});

// one edit of each state that a late reply could set back: the ticks are in `import_selections`, a split is in `planned`, and a rate,
// like a section or a typed speed, is in `pending_import`
if (part === 'waiting') it.each(['unticks a list', 'picks a split', 'types a rate'])('keeps the dialog open with the edit when the user %s before the blueprint is there', async name => {
    const { text, edit, expectEdit } = WAITING_EDITS[name];
    await openPage();
    const { before, dialog, stored } = await pressAndHold(text);
    await edit(dialog);
    await stored.release();
    await ready();
    expect(saved()).toEqual(before);
    expect(stored_asks).toHaveLength(1);
    expectEdit(await importIt());
    await undo();
    expect(saved()).toEqual(before);
});

if (part === 'waiting') it('keeps the dialog open when the blueprint comes while the user is still typing a rate', async () => {
    await openPage();
    const { before, dialog, stored } = await pressAndHold(furnaceScaffold);
    await typeOnly(rateField(dialog), '0.5');
    await stored.release();
    expect(saved()).toEqual(before);
    expect(rateField(dialog).value).toBe('0.5');
    fireEvent.blur(rateField(dialog));
    expect((await importIt()).setpoint.items_per_second).toBe(0.5);
});

if (part === 'waiting') it('asks once and imports once when the user presses again without an edit', async () => {
    await openPage();
    const { before, stored } = await pressAndHold(furnaceScaffold);
    await click(importButton());
    await stored.release();
    await closed();
    expect(stored_asks).toHaveLength(1);
    expectRowsOnEntities(saved());
    await undo();
    expect(saved()).toEqual(before);
});

/** The build of the copper cables open, and the one of the electric furnaces saved beside it */
async function openTwoBuilds() {
    await openMade('two builds', async () => {
        await pasteAndImport(furnaceScaffold);
        await choose(/^Build: /, 'New build');
        await pasteAndImport(cableScaffold);
    }, 'Machines (1)');
    const other_key = Object.keys({ ...localStorage }).find(key => key !== activeKey() && saved(key).machines?.length === 5)!;
    return { other: saved(other_key), other_key };
}

if (part === 'edges') it.each(['opens a saved build', 'deletes the build', "loads the other tab's version"])('writes nothing into the build being left when the user %s and the blueprint comes first', async leave => {
    const { other, other_key } = await openTwoBuilds();
    const { before, stored } = await pressAndHold(copiesScaffold);
    const key = activeKey();
    // as the other tab saves it: pickup path positions go with more than one copy
    const theirs = JSON.parse(serializeConfig({ ...before, setpoint: { ...before.setpoint, copies: 3 } } as unknown as ConfigFormData)) as Config;
    const checked = hold();
    beforeSaved = checked.wait;
    if (leave === 'opens a saved build') {
        await click(header().getByLabelText(/^Build: /));
        await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText(/furnace/i));
    } else if (leave === 'deletes the build') {
        await choose(/^Build: /, 'Delete build');
    } else {
        const their_text = JSON.stringify(theirs);
        localStorage.setItem(key, their_text);
        await act(async () => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: their_text })); });
        await click(await screen.findByText(LOAD_OTHER_TAB_LABEL));
    }
    const text = localStorage.getItem(key);
    await stored.release();
    expect(localStorage.getItem(key)).toBe(text);
    await checked.release();
    if (leave === "loads the other tab's version") {
        expect(activeKey()).toBe(key);
        expect(saved()).toEqual(theirs);
    } else {
        await closed();
        expect(activeKey()).toBe(other_key);
        expect(saved()).toEqual(other);
        expect(localStorage.getItem(key)).toBe(leave === 'deletes the build' ? null : text);
    }
});

if (part === 'edges') it('imports on a new press after an opening that failed stopped the first one', async () => {
    const { other_key } = await openTwoBuilds();
    const { before, stored } = await pressAndHold(foundriesScaffold);
    localStorage.setItem(other_key, 'no build');
    await click(header().getByLabelText(/^Build: /));
    await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText(/furnace/i));
    expectRowsOnEntities(await importIt());
    await stored.release();
    // both presses import the same build: a late second import shows only in what Undo gives back
    await undo();
    expect(saved()).toEqual(before);
});

// ---------------------------------------------------------------- a paste over an open build

/** The build of the electric furnaces, with drills, belts and chests, imported and then set to 3 copies */
async function openFullBuild() {
    await openMade('the full build', async () => {
        await pasteAndImport(furnaceScaffold);
        const copies = screen.getByLabelText<HTMLInputElement>(/^Copies/);
        await act(async () => { fireEvent.change(copies, { target: { value: '3' } }); fireEvent.blur(copies); });
        await waitFor(() => expect(saved().setpoint.copies).toBe(3), SLOW);
    }, 'Machines (5)');
    const build = saved();
    expect(rowCounts(build)).toEqual({ machines: 5, inserters: 8, belts: 2, chests: 2, drills: 3 });
    expect(build.setpoint).toMatchObject({ item: { name: 'electric-furnace' }, copies: 3 });
    return build;
}
const rowCounts = (build: Config) => Object.fromEntries(Object.entries(entityNumbers(build)).map(([list, numbers]) => [list, numbers.length]));
/** A build of 3 machines without a chest or a drill */
const FOUNDRIES = { machines: 3, inserters: 4, belts: 2, chests: 0, drills: 0 };
const box = (dialog: Dialog, name: string | RegExp) => dialog.getByRole<HTMLInputElement>('checkbox', { name });
/** The text of a blueprint of the entities, as the game copies it */
const blueprintOf = (entities: object[]) => encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities } } as never);

/** Two inserters that hand over on the ground: a paste that gives no row */
const GROUND_CHAIN = [
    { entity_number: 8, name: 'stack-inserter', position: { x: 2.5, y: -0.5 }, direction: 12 },
    { entity_number: 9, name: 'stack-inserter', position: { x: 3.5, y: 0.5 }, direction: 0 },
];

if (part === 'over') it('replaces the whole open build, with its setpoint and copies, and Undo brings all of it back', async () => {
    const before = await openFullBuild();
    const dialog = await paste(foundriesScaffold);
    await ready();
    expect(box(dialog, 'Setpoint').checked).toBe(true);
    expect(dialog.getByLabelText<HTMLInputElement>(/^Copies/).value).toBe('1');
    expect(dialog.getByText('2 in your build → 0 after import.')).toBeDefined();
    expect(dialog.getByText('3 in your build → 0 after import.')).toBeDefined();
    const build = await importIt();
    expect(rowCounts(build)).toEqual(FOUNDRIES);
    expect(build.setpoint).toMatchObject({ item: { name: 'automation-science-pack' }, copies: 1 });
    expect(screen.getByText('Imported Setpoint, 3 machines, 4 inserters, 2 belts from Factorio.')).toBeDefined();
    expectRowsOnEntities(build);
    expect(numbersOf(build.pasted_build!.blueprint)).toEqual(numbersOf(foundriesScaffold));
    await undo();
    expect(saved()).toEqual(before);
});

if (part === 'over') it.each([
    ['Chests', 'chests', 2, false],
    // the kept drills put their ore into parts of the old build
    ['Drills', 'drills', 3, true],
] as const)('keeps the %s of the open build where the user unticks them over a paste without any', async (title, list, count, warns) => {
    await openFullBuild();
    const dialog = await paste(foundriesScaffold);
    await ready();
    expect(box(dialog, `${title} (0)`).disabled).toBe(false);
    await click(box(dialog, `${title} (0)`));
    expect(dialog.getByText(`None in this export. Your ${count} stay unchanged.`)).toBeDefined();
    expect(dialog.queryByRole('region', { name: 'Cross-category references' }) !== null).toBe(warns);
    if (warns) {
        expect(importButton().disabled).toBe(true);
        await click(box(dialog, /^I understand/));
    }
    const build = await importIt();
    expect(rowCounts(build)).toEqual({ ...FOUNDRIES, [list]: count });
    expectNothingStored(build);
});

if (part === 'over') it('keeps the setpoint and the copies of the open build where the user unticks Setpoint', async () => {
    const before = await openFullBuild();
    const dialog = await paste(foundriesScaffold);
    await ready();
    await click(box(dialog, 'Setpoint'));
    expect(dialog.queryByText(/your current setpoint/)).toBeNull();
    // the paste is read for the 3 copies that stay: it asks for each of its two belts if they share it
    const line = () => document.getElementById('paste-import-line');
    for (const open of ['Answer the 2 open questions.', 'Answer the 1 open question.']) {
        await waitFor(() => expect(line()?.textContent).toBe(open), SLOW);
        await click(line()!);
        await click(dialog.getByRole('radio', { name: 'No, each copy has its own' }));
    }
    const { item, items_per_second, copies } = before.setpoint;
    const build = await importIt();
    expect(build.setpoint).toMatchObject({ item, items_per_second, copies });
    expect(rowCounts(build)).toEqual(FOUNDRIES);
});

if (part === 'over') it.each([true, false])('clears the setpoint of the open build where the paste suggests none, only while Setpoint is ticked: %s', async ticked => {
    const before = await openFullBuild();
    const dialog = await paste(blueprintOf([
        { entity_number: 1, name: 'infinity-chest', position: { x: 0.5, y: -0.5 },
            infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', count: 50, mode: 'at-least' }] } },
        { entity_number: 2, name: 'fast-inserter', position: { x: 0.5, y: 0.5 }, direction: 0 },
        { entity_number: 3, name: 'steel-chest', position: { x: 0.5, y: 1.5 } },
    ]));
    await ready();
    expect(dialog.getByText(/^Clears your current setpoint \(electric furnace at 11\/s\)\.$/)).toBeDefined();
    if (!ticked) {
        await click(box(dialog, 'Setpoint'));
        await ready();
        expect(dialog.queryByText(/your current setpoint/)).toBeNull();
    }
    await click(importButton());
    await closed();
    const field = screen.getAllByLabelText<HTMLInputElement>(TARGET_ITEM_NAME)[0];
    expect(field.value).toBe(ticked ? '' : 'Electric furnace');
    expect(screen.getByLabelText<HTMLInputElement>(/^Copies/).value).toBe(ticked ? '1' : '3');
    await undo();
    expect(saved()).toEqual(before);
});

if (part === 'over') it('keeps Import off for a paste with no usable row, which would only empty the open build', async () => {
    const before = await openFullBuild();
    const dialog = await paste(blueprintOf(GROUND_CHAIN));
    expect(dialog.getByText('5 in your build → 0 after import.')).toBeDefined();
    expect(importButton().disabled).toBe(true);
    expect(document.getElementById('paste-import-line')?.dataset.importCause).toBe('nothing');
    await click(importButton());
    expect(saved()).toEqual(before);
});

if (part === 'over') it('keeps Import off where a typed setpoint would come with emptied lists only, and imports it alone once they are unticked', async () => {
    const before = await openFullBuild();
    const dialog = await paste(blueprintOf(GROUND_CHAIN));
    await click(dialog.getByRole('button', { name: 'Setpoint item' }));
    const picker = within(screen.getByRole('dialog', { name: /^Choose an item/ }));
    await act(async () => { fireEvent.change(picker.getByRole('textbox', { name: 'Search items' }), { target: { value: 'iron gear' } }); });
    await click(picker.getByRole('button', { name: /^Iron gear wheel$/i }));
    await click(picker.getByRole('button', { name: 'Apply' }));
    await act(async () => { fireEvent.change(rateField(dialog), { target: { value: '2' } }); fireEvent.blur(rateField(dialog)); });
    expect(box(dialog, 'Setpoint').checked).toBe(true);
    const line = () => document.getElementById('paste-import-line');
    // the paste is read again for the item: once that is done, the emptied lists alone keep Import off
    await waitFor(() => expect(line()?.dataset.importCause).toBe('nothing'), SLOW);
    expect(dialog.queryByText('Reading the blueprint again…')).toBeNull();
    expect(importButton().disabled).toBe(true);
    await click(importButton());
    expect(saved()).toEqual(before);

    for (const title of ['Machines', 'Drills', 'Inserters', 'Belts', 'Chests']) {
        expect(importButton().disabled).toBe(true);
        await click(box(dialog, `${title} (0)`));
    }
    const build = await importIt();
    expect(build.setpoint).toMatchObject({ item: { name: 'iron-gear-wheel' }, items_per_second: 2, copies: 1 });
    expect({ ...build, setpoint: before.setpoint }).toEqual(withoutPastedBuild(before));
    await undo();
    expect(saved()).toEqual(before);
});

if (part === 'over') it('offers the copies of a paste without drills over a build with drills, and imports them alone', async () => {
    await openFullBuild();
    await pickSplit(await paste(copiesScaffold));
    const build = await importIt();
    expect(build.setpoint.copies).toBe(11);
    expect([build.machines.length, build.drills?.configs.length ?? 0]).toEqual([1, 0]);
    expectRowsOnEntities(build);
});
