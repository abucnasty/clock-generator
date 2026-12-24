// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { decodeBlueprintFileBrowser, type Config } from 'clock-generator/browser';
import grenadeClock from 'clock-generator/resources/config-samples/intermediates/grenade/grenade-240-fills-belt-exactly-hand-clock.blueprint?raw';
import cableScaffold from 'clock-generator/resources/config-samples/intermediates/copper-cable/copper-cable-fast.scaffold?raw';
import furnaceScaffold from 'clock-generator/resources/config-samples/intermediates/electric-furnace/electric-furnace-20.scaffold?raw';
import automationScaffold from 'clock-generator/resources/config-samples/science/automation/automation-240.scaffold?raw';
import copiesScaffold from 'clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-330.scaffold?raw';
import siloScaffold from 'clock-generator/resources/config-samples/smelting/lithium-plate/lithium-plate-80-silo-chest.scaffold?raw';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { entityNumbers } from '@/test/pastedBuild';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

// These tests mount the full page on the real worker and import whole sample builds on a shared CI runner.
vi.setConfig({ testTimeout: 30_000 });
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
/** What the page asked for a blueprint to store, and what each of those waits for before the worker answers it */
let stored_asks: EngineQuery[];
let beforeStored: () => Promise<void>;
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'stored-blueprint') {
            stored_asks.push(query);
            await beforeStored();
        }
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
const undo = async () => click(await screen.findByRole('button', { name: 'Undo' }, SLOW));
const activeKey = () => buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!);
const saved = (key = activeKey()) => JSON.parse(localStorage.getItem(key) ?? '{}') as Config;

async function openPage() {
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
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

it.each([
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

it.each([[1, 8], [2, 1]])('stores part %i of a paste without the entities of the other part', async (part, assemblers) => {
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

it('stores all copies of a paste turned into copies, each kept row on its own entity', async () => {
    await openPage();
    await pickSplit(await paste(copiesScaffold));
    const build = await importIt();
    expect(build.setpoint.copies).toBe(11);
    expect(build.machines).toHaveLength(1);
    expectRowsOnEntities(build);
    expect(numbersOf(build.pasted_build!.blueprint)).toEqual(numbersOf(copiesScaffold));
    expect(build.pasted_build).not.toHaveProperty('changed');
});

it('takes the rows and the blueprint of a second paste, and of a Reset, back in one Undo, and never saves one without the other', async () => {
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

it.each([
    ['the user unticks a list', cableScaffold, automationScaffold, /^Chests/],
    ['chests of the build before stay beside a paste without any', furnaceScaffold, grenadeClock, null],
])('keeps no blueprint and no numbers where %s', async (_name, before, text, unticked) => {
    await openPage();
    expect((await pasteAndImport(before)).chests).toHaveLength(2);
    const dialog = await paste(text);
    if (unticked) {
        await click(dialog.getByRole('checkbox', { name: unticked }));
        await click(dialog.getByRole('checkbox', { name: /^I understand/ }));
    }
    const build = await importIt();
    expect(build.chests).toHaveLength(2);
    expectNothingStored(build);
    // only the first paste asked
    expect(stored_asks).toHaveLength(1);
});

it('marks the blueprint as changed by a typed speed or productivity, not by a value typed back or a setpoint', async () => {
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

it.each(['before', 'after'])('marks the blueprint as changed by a speed typed %s the paste is turned into copies', async when => {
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

it('imports without a blueprint and numbers when the worker cannot make the string', async () => {
    await openPage();
    await pasteAndImport(copiesScaffold);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    beforeStored = () => Promise.reject(new Error('no string'));
    const build = await pasteAndImport(cableScaffold);
    expect(build.machines).toHaveLength(1);
    expectNothingStored(build);
    expect(error).toHaveBeenCalled();
});

it.each(['closes the dialog', 'opens another build'])('writes nothing when the user %s before the blueprint is there', async leave => {
    await openPage();
    const first = await pasteAndImport(copiesScaffold);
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
