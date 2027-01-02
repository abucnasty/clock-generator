// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, researchTemplateOf } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import automationScaffold from 'clock-generator/resources/config-samples/science/automation/automation-240.scaffold?raw';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { belt, build, infinityChest, inserter, machine } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { shareLinkData } from '@/test/shareLink';
import { startWorker } from '@/test/simulationWorker';
import { BLUEPRINT_FAILED_PROMPT, BLUEPRINT_PROMPTS } from '@/utils/blueprintPaste';
import { BLOCKED_BANNER_MESSAGE, buildKey, LEGACY_BUILD_KEY, LIBRARY_KEY, NEW_BUILD_NOT_SAVED_MESSAGE, NEWER_SITE_BANNER_MESSAGE, NEWER_SITE_NOT_KEPT_MESSAGE, NOT_KEPT_MESSAGE, ONLY_IN_UNDO_MESSAGE, PREVIOUS_DELETED_MESSAGE, PREVIOUS_STAYS_MESSAGE, STORAGE_FULL_MESSAGE, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { openProfileStore, PROFILES_KEY } from '@/utils/researchProfiles';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { PASTE_DIALOG, PASTE_PROMPTS } from '@/utils/wayIn';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

// A pasted blueprint opens straight in the Layout view: the whole page on the real worker, whose answers a test can hold back.
vi.setConfig({ testTimeout: 30_000 });
const SLOW = { timeout: 10_000 };
const { build: cableBuild, text: cable_text } = cableLayout(engine);
const automation_text = automationScaffold.trim();

const encode = (blueprint: object) => engine.encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, ...blueprint } } as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({ entity_number, name, position: { x, y }, ...fields });
const supply = (item: string) => ({ infinity_settings: { filters: [{ index: 1, name: item, quality: 'normal', count: 100, mode: 'at-least' }] } });
const line = (first: number, y: number, item: string, recipe: string) => [
    at(first, 'infinity-chest', 0.5, y, supply(item)), at(first + 1, 'bulk-inserter', 1.5, y, { direction: 12 }), at(first + 2, 'assembling-machine-3', 3.5, y, { recipe }),
    at(first + 3, 'bulk-inserter', 5.5, y, { direction: 12 }), at(first + 4, 'infinity-chest', 6.5, y),
];
const two_products = encode({ entities: [...line(1, 0.5, 'iron-plate', 'iron-gear-wheel'), ...line(11, 8.5, 'copper-plate', 'copper-cable')] });
const with_combinator = encode({ entities: [...line(1, 0.5, 'iron-plate', 'iron-gear-wheel'), at(20, 'decider-combinator', 12.5, 1)] });
const row = (first: number, y: number) => [0, 1, 2, 3].map(index => at(first + index, 'turbo-transport-belt', index - 0.5, y, { direction: 4 }));
/** Asks for the rate of a lane, the item of a lane and the ore of a drill */
const with_questions = encode({ entities: [
    at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }), ...row(31, -1.5), ...row(41, 4.5),
    at(12, 'bulk-inserter', 1.5, -0.5, { direction: 0 }), at(13, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
    at(90, 'bulk-inserter', 2.5, -2.5, { direction: 8 }), at(91, 'infinity-chest', 2.5, -3.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
    at(20, 'electric-mining-drill', 15.5, 1.5, { direction: 8 }), at(24, 'steel-chest', 15.5, 3.5),
] });
const no_machine = encode({ entities: [at(1, 'steel-chest', 0.5, 0.5)] });

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
/** What a query waits for before the worker gets it; a rejection is the answer */
let beforeAnswer: (query: EngineQuery) => Promise<void>;
/** What the page gives its workers of a run */
let plans: number;

type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { form: Form | null } => ({ form: null }));
vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => (page.form = original.useConfigForm(...args)) };
});
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        await beforeAnswer(query);
        const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (response.type !== 'answer') throw new Error((response as { message: string }).message);
        return structuredClone(response.answer);
    },
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                if (message.type === 'initialize') queueMicrotask(() => port.onmessage?.({ data: { type: 'initialized' } }));
                else if (message.type === 'validate') void worker(message).then(data => port.onmessage?.({ data }));
                // a run never ends by itself here
                else if (message.type === 'plan') plans++;
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({ entries: () => [], put: () => {}, setPick: async () => {} }), readShownMarker: () => null, writeShownMarker: () => {},
} }));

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
    pointerHits();
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    beforeAnswer = async () => {};
    plans = 0;
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const header = () => within(document.querySelector('header')!);
/** A press moves the focus first, as in a browser */
const click = (element: Element) => act(async () => { if (element instanceof HTMLButtonElement) element.focus(); fireEvent.click(element); });
const type = (field: HTMLElement, value: string) => act(async () => { field.focus(); fireEvent.change(field, { target: { value } }); });
const message = () => document.querySelector('[data-message]')?.textContent ?? '';
const tabBuild = () => sessionStorage.getItem(TAB_BUILD_KEY)!;
const savedText = (id = tabBuild()) => localStorage.getItem(buildKey(id));
const saved = () => JSON.parse(savedText() ?? '{}') as LayoutBuild;
const listed = () => (JSON.parse(localStorage.getItem(LIBRARY_KEY)!) as { builds: { id: string }[] }).builds.map(({ id }) => id);
const editor = () => document.querySelector('[data-layout-editor]');
const rateField = () => document.getElementById('target-items-per-second') as HTMLInputElement;
const generate = () => header().getByText<HTMLButtonElement>('Generate', { selector: 'button' });
const menuItem = (name: string) => within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText(name);
const offeredUndo = () => within(document.querySelector<HTMLElement>('[data-message]')!).queryByText('Undo', { selector: 'button' });
const openItem = () => page.form!.config.setpoint.item?.name ?? null;
const settled = () => waitFor(() => expect(page.form!.layout === null || ['read', 'problem'].includes(page.form!.layout.read?.kind ?? '')).toBe(true), SLOW);

const copied = (text: string) => vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(text);
const pressPaste = () => click(header().getByText('Paste from Factorio', { selector: 'button' }));
const noDialog = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);

/** Holds the answers to pasted blueprints back, each until its own release */
function holdPastes() {
    const held: { text: string; release: (error?: Error) => Promise<void> }[] = [];
    beforeAnswer = query => query.kind !== 'layout-paste' ? Promise.resolve() : new Promise((resolve, reject) => {
        held.push({ text: query.text, release: async error => {
            await act(async () => { if (error) reject(error); else resolve(); });
            // the worker answers in its own time
            await act(async () => { await worker({ type: 'query', requestId: 2, query: { kind: 'layout-edit-data' } }); });
        } });
    });
    return held;
}

const gear_text = serializeConfig(build({
    setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 10, copies: 1 }, machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
    inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
}));
const STARTS = {
    'a blank form': () => serializeConfig(createDefaultConfig()),
    'an empty Layout build': null,
    'a form with a build': () => gear_text,
    'a Layout build': () => JSON.stringify(cableBuild(2)),
} as const;
type Start = keyof typeof STARTS;
const TOUCHED: readonly Start[] = ['a form with a build', 'a Layout build'];
const ALL_STARTS = Object.keys(STARTS) as Start[];

async function openPage(start: Start = 'a blank form') {
    const text = STARTS[start]?.() ?? null;
    if (text !== null) {
        localStorage.setItem(buildKey('open'), text);
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, builds: [{ id: 'open', name: null, item: null, createdAt: 1, openedAt: 1 }] }));
        sessionStorage.setItem(TAB_BUILD_KEY, 'open');
    }
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
    await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
    await settled();
    return { id: tabBuild(), text: savedText() };
}
async function openFile(text: string, name = 'build.json') {
    await act(async () => { fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [new File([text], name)] } }); });
}
async function openBox() {
    vi.spyOn(navigator.clipboard, 'readText').mockRejectedValue(new Error('denied'));
    await pressPaste();
    return within(await screen.findByRole('dialog', { name: PASTE_DIALOG.title }, SLOW));
}
const pasteInBox = (box: Awaited<ReturnType<typeof openBox>>, text: string) => act(async () => {
    fireEvent.paste(box.getByLabelText(PASTE_DIALOG.boxLabel), { clipboardData: { getData: () => text } });
});
async function expectOpened(item: string | null) {
    await waitFor(() => expect(editor()?.getAttribute('data-layout-editor')).toBe('layout'), SLOW);
    await waitFor(() => expect(openItem()).toBe(item), SLOW);
    await noDialog();
    expect(screen.queryByText('Import Selected')).toBeNull();
}

describe('every way in opens the blueprint in the Layout view with no window between', () => {
    const WAYS: Record<string, () => Promise<unknown>> = {
        'the button in the header': async () => { await openPage(); await pressPaste(); },
        'the introduction card': async () => { await openPage(); await click(within(document.querySelector<HTMLElement>('#intro-card')!).getByText('Paste from Factorio', { selector: 'button' })); },
        'the empty register': async () => { await openPage('an empty Layout build'); await click(within(editor() as HTMLElement).getAllByText('Paste from Factorio', { selector: 'button' })[0]); },
        'a text file': async () => { await openPage(); await openFile(cable_text, 'blueprint.txt'); },
        'the box, by a paste': async () => { await openPage(); await pasteInBox(await openBox(), cable_text); },
        'the box, by Continue': async () => {
            await openPage();
            const box = await openBox();
            await type(box.getByLabelText(PASTE_DIALOG.boxLabel), cable_text);
            await click(box.getByText(PASTE_DIALOG.continue));
        },
        'the dialog of a refused file': async () => {
            await openPage();
            await openFile('{"machines": []}');
            await click(await screen.findByText('Paste a blueprint', { selector: 'button' }, SLOW));
        },
        'the dialog of a refused link': async () => {
            await openPage();
            window.history.replaceState(null, '', `#build=1.${await shareLinkData(JSON.stringify({ name: null, config: { format: '9.0' } }))}`);
            await act(async () => { window.dispatchEvent(new Event('hashchange')); });
            await click(await screen.findByText('Paste a blueprint', { selector: 'button' }, SLOW));
        },
    };
    it.each(Object.keys(WAYS))('%s', async way => {
        copied(cable_text);
        await WAYS[way]();
        await expectOpened('copper-cable');
        expect(saved()).toMatchObject({ format: '3.0', setpoint: { item: itemRef('copper-cable'), copies: 1 } });
        expect(saved().entities).toHaveLength(cableBuild().entities.length);
        expect(message()).toContain('Blueprint opened.');
        // the pressed button can be gone with what it stood on; the focus is never lost to the page
        await waitFor(() => expect(document.activeElement).not.toBe(document.body), SLOW);
    });

    it('opens a blueprint with several products or sections, and one without a machine, and says what is missing', async () => {
        for (const [text, item, said] of [
            [two_products, null, 'This build has more than one product. Choose what to clock.'],
            [automation_text, 'automation-science-pack', 'It has '],
            [no_machine, null, 'It has 1 chest. It has no setpoint yet.'],
        ] as const) {
            await openPage();
            copied(text);
            await pressPaste();
            await expectOpened(item);
            expect(message()).toContain(said);
            await waitFor(() => expect(page.form!.layout?.read?.kind).toBe('read'), SLOW);
            if (item === null) expect(generate().disabled || page.form!.config.setpoint.item === null).toBe(true);
            cleanup();
            localStorage.clear();
            sessionStorage.clear();
        }
    });
});

describe('which build a paste replaces', () => {
    it.each(['a blank form', 'an empty Layout build'] as const)('takes the place of %s, which one Undo brings back whole, and is there after a reload', async start => {
        const before = await openPage(start);
        copied(cable_text);
        await pressPaste();
        await expectOpened('copper-cable');
        expect(tabBuild()).toBe(before.id);
        expect(message()).toContain(`Research profile: ${saved().research.profile}.`);
        await click(offeredUndo()!);
        await waitFor(() => expect(openItem()).toBeNull(), SLOW);
        expect(editor() === null).toBe(start === 'a blank form');
        expect(tabBuild()).toBe(before.id);
        if (before.text !== null) expect(savedText()).toBe(before.text);

        await pressPaste();
        await expectOpened('copper-cable');
        const text = savedText();
        cleanup();
        await openPageAgain();
        expect(savedText()).toBe(text);
        expect(openItem()).toBe('copper-cable');
    });

    it.each(TOUCHED)('opens beside %s, without an offer of Undo, and both are there after a reload', async start => {
        const before = await openPage(start);
        copied(with_combinator);
        await pressPaste();
        await waitFor(() => expect(tabBuild()).not.toBe(before.id), SLOW);
        await expectOpened('iron-gear-wheel');
        expect(message()).toContain(PREVIOUS_STAYS_MESSAGE);
        // the facts are of the new build, so they stand before the sentence on the old one
        expect(message()).toContain('Opened as a new build. It has 1 machine, 2 inserters, and 2 chests.');
        expect(message().trim().endsWith(PREVIOUS_STAYS_MESSAGE)).toBe(true);
        expect(message()).toContain('Circuit wires and combinators were removed. The clock generator builds its own clock circuit.');
        expect(offeredUndo()).toBeNull();
        expect(savedText(before.id)).toBe(before.text);
        cleanup();
        await openPageAgain();
        expect(openItem()).toBe('iron-gear-wheel');
        expect(listed()).toContain(before.id);
        expect(savedText(before.id)).toBe(before.text);
    });

    it('takes the research chosen last, and no advanced setting of the build that was open', async () => {
        const text = JSON.stringify({ ...JSON.parse(gear_text), overrides: { search_for_fewer_wake_ups: true } });
        await openPage('an empty Layout build');
        await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Research' }), { button: 0 }); });
        await click(await screen.findByRole('option', { name: /^No research/ }));
        await openFile(text);
        await waitFor(() => expect(saved()).toMatchObject({ overrides: { search_for_fewer_wake_ups: true } }), SLOW);
        copied(cable_text);
        await pressPaste();
        await expectOpened('copper-cable');
        expect(saved().research.profile).toBe('No research');
        expect(message()).toContain('Research profile: No research.');
        expect(saved()).not.toHaveProperty('advanced');
    });

    async function openPageAgain() {
        render(<MessageProvider><App /></MessageProvider>);
        await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
        await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
    }
});

describe('work done while the blueprint is read', () => {
    it.each(ALL_STARTS)('keeps what is still being typed in the setpoint of %s, opens nothing and says so', async start => {
        const before = await openPage(start);
        const held = holdPastes();
        copied(automation_text);
        await pressPaste();
        await waitFor(() => expect(held).toHaveLength(1), SLOW);
        // an empty Layout build asks for its rate once it has a product
        const copies = start === 'an empty Layout build', text = copies ? '12' : '12.5';
        const field = () => copies ? document.getElementById('target-copies') as HTMLInputElement : rateField();
        await type(field(), text);
        await held[0].release();

        await waitFor(() => expect(message()).toContain('The blueprint was not opened, because you edited the build'), SLOW);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(tabBuild()).toBe(before.id);
        expect(field().value).toBe(text);
        expect(document.activeElement).toBe(field());
        await act(async () => { field().blur(); });
        await waitFor(() => expect(saved()).toMatchObject({ setpoint: copies ? { copies: 12 } : { items_per_second: 12.5 } }), SLOW);
        expect(openItem()).not.toBe('automation-science-pack');
        await waitFor(() => expect(header().queryByText('Loading build…')).toBeNull());

        // the next press opens it
        beforeAnswer = async () => {};
        await pressPaste();
        await expectOpened('automation-science-pack');
    });

    const question = (kind: string) => document.querySelector<HTMLElement>(`[data-layout-question^="${kind}:"]`);
    /** Opens a build with questions by a paste, then presses Paste once more and holds its answer */
    async function pasteOverQuestions() {
        await openPage();
        copied(with_questions);
        await pressPaste();
        await waitFor(() => expect(question('drill-ore')).not.toBeNull(), SLOW);
        if (question('lane-item')) await click(within(question('lane-item')!).getByRole('button', { name: /Iron plate/i }));
        await waitFor(() => expect(question('lane-export')).not.toBeNull(), SLOW);
        await settled();
        const before = { id: tabBuild(), text: savedText() }, held = holdPastes();
        copied(automation_text);
        await pressPaste();
        await waitFor(() => expect(held).toHaveLength(1), SLOW);
        return { before, held };
    }

    it.each(['12/', '12'])('keeps "%s" in the field of a question, which goes on as it was', async text => {
        const { before, held } = await pasteOverQuestions();
        const field = within(question('lane-export')!).getByLabelText<HTMLInputElement>(/How many/i);
        await type(field, text);
        await held[0].release();
        await waitFor(() => expect(message()).toContain('The blueprint was not opened'), SLOW);
        expect(tabBuild()).toBe(before.id);
        expect(savedText()).toBe(before.text);
        expect(field.isConnected).toBe(true);
        expect(field.value).toBe(text);
        expect(document.activeElement).toBe(field);
        // the rest of the number is typed, and Enter writes it
        await type(field, `${text}5`);
        await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }); });
        await waitFor(() => expect(question('lane-export')).toBeNull(), SLOW);
        expect(tabBuild()).toBe(before.id);
    });

    it('lets the focus go on from the link of a question to its answers', async () => {
        await openPage();
        copied(with_questions);
        await pressPaste();
        await waitFor(() => expect(question('drill-ore')).not.toBeNull(), SLOW);
        await settled();
        const card = within(question('drill-ore')!), link = card.getByRole('button', { name: 'Drill 1' });
        await act(async () => { link.focus(); });
        const next = card.getByRole('button', { name: /^Calcite/ });
        // as Tab does: the link loses the focus, the page renders while nothing has it, and only then the next button has it
        const taken = vi.spyOn(document.getElementById('layout-issues')!, 'focus');
        const between = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body);
        await act(async () => { link.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: next })); });
        between.mockRestore();
        expect(taken).not.toHaveBeenCalled();
        await act(async () => { next.focus(); });
        expect(document.activeElement).toBe(next);
    });

    it('keeps an item picker with a choice that is not applied yet', async () => {
        const { before, held } = await pasteOverQuestions();
        await click(within(question('drill-ore')!).getByRole('button', { name: /Drill 1 mines/i }));
        await click(await screen.findByRole('button', { name: /^Iron ore/i }, SLOW));
        await held[0].release();
        await waitFor(() => expect(message()).toContain('The blueprint was not opened'), SLOW);
        await click(screen.getByRole('button', { name: 'Apply' }));
        await waitFor(() => expect(question('drill-ore')).toBeNull(), SLOW);
        expect(tabBuild()).toBe(before.id);
    });

    it.each(TOUCHED)('keeps the name that is being typed for %s, and gives it to that build', async start => {
        const before = await openPage(start);
        const held = holdPastes();
        copied(automation_text);
        await pressPaste();
        await waitFor(() => expect(held).toHaveLength(1), SLOW);
        await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
        await click(menuItem('Rename build…'));
        const dialog = within(await screen.findByRole('dialog', { name: 'Rename build' }, SLOW));
        await type(dialog.getByLabelText('Name'), 'Keep me');
        await held[0].release();
        await waitFor(() => expect(message()).toContain('The blueprint was not opened'), SLOW);
        expect(dialog.getByLabelText<HTMLInputElement>('Name').value).toBe('Keep me');
        await click(dialog.getByText('Save', { selector: 'button' }));
        await noDialog();
        expect(tabBuild()).toBe(before.id);
        expect(savedText()).toBe(before.text);
        expect(header().getByText('Keep me')).toBeTruthy();
        expect(listed()).toEqual([before.id]);
    });

    it('opens the blueprint when the rename dialog was closed again', async () => {
        await openPage('a Layout build');
        const held = holdPastes();
        copied(automation_text);
        await pressPaste();
        await waitFor(() => expect(held).toHaveLength(1), SLOW);
        await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
        await click(menuItem('Rename build…'));
        await click(within(await screen.findByRole('dialog', { name: 'Rename build' }, SLOW)).getByText('Cancel', { selector: 'button' }));
        await held[0].release();
        await expectOpened('automation-science-pack');
    });

    it('does not take a read of the open build for an edit of it', async () => {
        let answer: (() => void) | undefined;
        await openPage('an empty Layout build');
        const held = holdPastes(), hold = beforeAnswer;
        beforeAnswer = query => query.kind === 'layout-read' ? new Promise(resolve => { answer = resolve; }) : hold(query);
        await act(async () => { page.form!.updateSetpoint('copies', 3); });
        await waitFor(() => expect(answer).toBeTypeOf('function'), SLOW);
        copied(cable_text);
        await pressPaste();
        await waitFor(() => expect(held).toHaveLength(1), SLOW);
        await act(async () => { answer!(); });
        await settled();
        await held[0].release();
        await expectOpened('copper-cable');
    });

    /** Opens a Layout build using a custom profile "In use", with another profile "Other" also stored, and holds a paste */
    async function pasteOverProfileBuild() {
        const store = openProfileStore(localStorage, (() => { let n = 0; return () => `prof-${++n}`; })());
        const in_use = store.create('In use', 'all-finite-research');
        if (!in_use.ok) throw new Error(in_use.reason);
        const other = store.create('Other', 'no-research');
        if (!other.ok) throw new Error(other.reason);
        store.select(in_use.profile.id);
        const custom_cable = { ...cableBuild(2), research: { profile: 'In use', template: 'all-finite-research' as const, bonuses: in_use.profile.bonuses } };
        localStorage.setItem(buildKey('open'), JSON.stringify(custom_cable));
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, builds: [{ id: 'open', name: null, item: itemRef('copper-cable'), createdAt: 1, openedAt: 1 }] }));
        sessionStorage.setItem(TAB_BUILD_KEY, 'open');
        render(<MessageProvider><App /></MessageProvider>);
        await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
        await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
        await settled();
        const before = { id: tabBuild(), text: savedText() };
        const held = holdPastes();
        copied(automation_text);
        await pressPaste();
        await waitFor(() => expect(held).toHaveLength(1), SLOW);
        await click(header().getByLabelText('More options'));
        await click(menuItem('Research profiles…'));
        const dialog = within(await screen.findByRole('dialog', { name: 'Research profiles' }, SLOW));
        return { before, held, dialog };
    }

    it('opens the paste when typing a profile name in Research profiles while the paste is read', async () => {
        const { held, dialog } = await pasteOverProfileBuild();
        await click(dialog.getByRole('button', { name: 'Rename' }));
        const rename = within(await screen.findByRole('dialog', { name: 'Rename research profile' }, SLOW));
        await type(rename.getByRole('textbox', { name: 'Name' }), 'Renamed profile');
        await held[0].release();
        await waitFor(() => expect(openItem()).toBe('automation-science-pack'), SLOW);
        expect(message()).not.toContain('The blueprint was not opened');
        expect(localStorage.getItem(PROFILES_KEY)).toBeTruthy();
    });

    it('opens the paste when typing a number of another profile in Research profiles while the paste is read', async () => {
        const { held, dialog } = await pasteOverProfileBuild();
        await act(async () => { fireEvent.mouseDown(dialog.getByRole('combobox', { name: 'Profile' }), { button: 0 }); });
        await click(await screen.findByRole('option', { name: /^Other$/ }, SLOW));
        await type(dialog.getByRole('spinbutton', { name: 'Mining productivity' }), '50');
        await held[0].release();
        await waitFor(() => expect(openItem()).toBe('automation-science-pack'), SLOW);
        expect(message()).not.toContain('The blueprint was not opened');
    });

    it('opens the paste when opening the Recipe to add picker of another profile in Research profiles while the paste is read', async () => {
        const { held, dialog } = await pasteOverProfileBuild();
        await act(async () => { fireEvent.mouseDown(dialog.getByRole('combobox', { name: 'Profile' }), { button: 0 }); });
        await click(await screen.findByRole('option', { name: /^Other$/ }, SLOW));
        await click(dialog.getByRole('button', { name: 'Add a recipe' }));
        await click(dialog.getByRole('button', { name: 'Recipe to add' }));
        await screen.findByRole('dialog', { name: 'Choose a recipe for Recipe to add' }, SLOW);
        await held[0].release();
        await waitFor(() => expect(openItem()).toBe('automation-science-pack'), SLOW);
        expect(message()).not.toContain('The blueprint was not opened');
    });

    it.each(['kept open', 'committed and closed'] as const)('stops the paste when changing a number of the profile in use (%s)', async mode => {
        const { before, held, dialog } = await pasteOverProfileBuild();
        const mining = dialog.getByRole<HTMLInputElement>('spinbutton', { name: 'Mining productivity' });
        await type(mining, '500');
        if (mode === 'committed and closed') {
            await act(async () => { mining.blur(); });
            await click(dialog.getByRole('button', { name: 'Close' }));
            await noDialog();
        }
        await held[0].release();
        await waitFor(() => expect(message()).toContain('The blueprint was not opened, because you edited the build'), SLOW);
        expect(tabBuild()).toBe(before.id);
        expect(openItem()).toBe('copper-cable');
    });
});

describe('another tab between the press and the answer', () => {
    /** What the browser tells this tab of a write of another; without it the page finds out by itself */
    const tell = (key: string, new_value: string | null) => act(() => { window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key, newValue: new_value })); });

    it.each(ALL_STARTS.flatMap(start => [true, false].map(told => ({ start, told }))))('keeps what it saved over $start (told: $told)', async ({ start, told }) => {
        const before = await openPage(start);
        const held = holdPastes();
        copied(cable_text);
        await pressPaste();
        await waitFor(() => expect(held).toHaveLength(1), SLOW);
        const theirs = gear_text.replace('"items_per_second":10', '"items_per_second":15');
        localStorage.setItem(buildKey(before.id), theirs);
        if (told) tell(buildKey(before.id), theirs);
        await held[0].release();
        await waitFor(() => expect(tabBuild()).not.toBe(before.id), SLOW);
        await expectOpened('copper-cable');
        expect(savedText(before.id)).toBe(theirs);
        expect(message()).toContain(PREVIOUS_STAYS_MESSAGE);
    });

    describe.each(['a blank form', 'an empty Layout build'] as const)('and %s, while the paste is being saved', start => {
        it('opens beside what the other tab saved after the page looked for it', async () => {
            const before = await openPage(start), key = buildKey(before.id);
            const held = holdPastes();
            copied(cable_text);
            await pressPaste();
            await waitFor(() => expect(held).toHaveLength(1), SLOW);
            // the page looks once whether to replace; the other tab saves right after that look
            const getItem = localStorage.getItem.bind(localStorage), setItem = localStorage.setItem.bind(localStorage);
            let looks = 0;
            vi.spyOn(localStorage, 'getItem').mockImplementation(asked => {
                if (asked === key && ++looks === 2) setItem(key, gear_text);
                return getItem(asked);
            });
            await held[0].release();
            await expectOpened('copper-cable');
            expect(looks).toBeGreaterThan(1);
            expect(tabBuild()).not.toBe(before.id);
            expect(getItem(key)).toBe(gear_text);
            expect(message()).toContain(PREVIOUS_STAYS_MESSAGE);
        });

        it('takes back only its own text when the list of builds cannot be written', async () => {
            const before = await openPage(start), key = buildKey(before.id);
            const setItem = localStorage.setItem.bind(localStorage);
            let full = true, theirs = false;
            onTestFinished(() => { full = false; });
            vi.spyOn(localStorage, 'setItem').mockImplementation((written, value) => {
                if (full && written === LIBRARY_KEY) {
                    if (!theirs) { theirs = true; setItem(key, gear_text); }
                    throw new DOMException('quota', 'QuotaExceededError');
                }
                setItem(written, value);
            });
            copied(cable_text);
            await pressPaste();
            await waitFor(() => expect(message()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE), SLOW);
            expect(theirs).toBe(true);
            expect(savedText(before.id)).toBe(gear_text);
            expect(openItem()).toBeNull();
        });
    });

    it.each(ALL_STARTS.flatMap(start => [true, false].map(told => ({ start, told }))))('deleted $start (told: $told)', async ({ start, told }) => {
        const before = await openPage(start);
        // a blank form is listed once it was saved
        const held = holdPastes();
        copied(cable_text);
        await pressPaste();
        await waitFor(() => expect(held).toHaveLength(1), SLOW);
        localStorage.removeItem(buildKey(before.id));
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, builds: [] }));
        if (told) { tell(buildKey(before.id), null); tell(LIBRARY_KEY, localStorage.getItem(LIBRARY_KEY)); }
        await held[0].release();
        await expectOpened('copper-cable');
        await waitFor(() => expect(saved()).toMatchObject({ setpoint: { item: itemRef('copper-cable') } }), SLOW);
        expect(listed()).toEqual([tabBuild()]);
        if (TOUCHED.includes(start)) expect(message()).toContain(PREVIOUS_DELETED_MESSAGE);
        expect(message()).not.toContain(PREVIOUS_STAYS_MESSAGE);
    });
});

describe('the newest press counts', () => {
    it.each(['first', 'last'])('takes the second text of the box when its answer comes %s', async order => {
        await openPage();
        const held = holdPastes();
        const box = await openBox();
        await pasteInBox(box, automation_text);
        await pasteInBox(box, cable_text);
        await waitFor(() => expect(held.map(({ text }) => text)).toEqual([automation_text, cable_text]), SLOW);
        for (const one of order === 'first' ? [held[1], held[0]] : held) await one.release();
        await expectOpened('copper-cable');
        expect(listed()).toHaveLength(1);
    });

    it('says nothing of a first text that failed after the second was pasted, and opens nothing once the box is closed', async () => {
        const before = await openPage('a form with a build');
        const held = holdPastes();
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const box = await openBox();
        await pasteInBox(box, automation_text);
        await pasteInBox(box, cable_text);
        await waitFor(() => expect(held).toHaveLength(2), SLOW);
        await held[0].release(new Error('stopped'));
        expect(screen.queryByText(BLUEPRINT_FAILED_PROMPT.text)).toBeNull();
        expect(error).not.toHaveBeenCalled();
        await click(box.getByText(PASTE_DIALOG.cancel, { selector: 'button' }));
        await held[1].release();
        await noDialog();
        expect(tabBuild()).toBe(before.id);
        expect(savedText()).toBe(before.text);
        expect(message()).toBe('');
    });

    /** What the user does besides the paste, and what the page shows when it was the last */
    const OTHERS: Record<string, { act: () => Promise<unknown>; won: (before: { id: string; text: string | null }) => Promise<unknown> | void }> = {
        'a new build': {
            act: async () => { await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!); await click(menuItem('New build')); },
            won: async before => { expect(tabBuild()).not.toBe(before.id); expect(saved().entities).toEqual([]); expect(savedText(before.id)).toBe(before.text); },
        },
        'a file': { act: () => openFile(JSON.stringify(cableBuild(7))), won: () => waitFor(() => expect(saved()).toMatchObject({ setpoint: { items_per_second: 7 } }), SLOW) },
        'a reset': {
            act: async () => { await click(header().getByLabelText('More options')); await click(menuItem('Reset build')); },
            won: async before => { expect(tabBuild()).toBe(before.id); expect(openItem()).toBeNull(); expect(offeredUndo()).not.toBeNull(); },
        },
        'a name': {
            act: () => act(async () => { page.form!.library.renameBuild('Keep me'); }),
            won: async before => { expect(tabBuild()).toBe(before.id); expect(savedText()).toBe(before.text); expect(header().getByText('Keep me')).toBeTruthy(); },
        },
    };
    it.each(TOUCHED.flatMap(start => Object.keys(OTHERS).map(other => ({ start, other }))))('$other after the press of a paste, over $start', async ({ start, other }) => {
        const before = await openPage(start);
        const held = holdPastes();
        copied(automation_text);
        await pressPaste();
        await waitFor(() => expect(held).toHaveLength(1), SLOW);
        expect(generate().disabled).toBe(true);
        await OTHERS[other].act();
        await held[0].release();
        await OTHERS[other].won(before);
        expect(openItem()).not.toBe('automation-science-pack');
        expect(screen.queryByRole('dialog')).toBeNull();
    });
    it.each(TOUCHED.flatMap(start => Object.keys(OTHERS).map(other => ({ start, other }))))('a paste after $other, over $start', async ({ start, other }) => {
        await openPage(start);
        await OTHERS[other].act();
        copied(automation_text);
        await pressPaste();
        await expectOpened('automation-science-pack');
    });

    it('lets an Undo stop the paste, and a paste end the offer', async () => {
        const before = await openPage('a form with a build');
        await OTHERS['a reset'].act();
        const held = holdPastes();
        copied(cable_text);
        await pressPaste();
        await waitFor(() => expect(held).toHaveLength(1), SLOW);
        await click(offeredUndo()!);
        await held[0].release();
        expect(openItem()).toBe('iron-gear-wheel');
        expect(savedText(before.id)).toBe(before.text);
    });

    it.each(['Generate', 'Check only'])('lets %s, pressed while the browser asks for the clipboard, end the paste', async name => {
        const before = await openPage('a Layout build');
        let allow!: (text: string) => void;
        vi.spyOn(navigator.clipboard, 'readText').mockReturnValue(new Promise(resolve => { allow = resolve; }));
        const held = holdPastes();
        await pressPaste();
        await waitFor(() => expect(generate().disabled).toBe(false), SLOW);
        await click(header().getByText(name, { selector: 'button' }));
        if (name === 'Generate') await waitFor(() => expect(plans).toBe(1), SLOW);
        await act(async () => { allow(automation_text); });
        await settled();
        expect(held).toHaveLength(0);
        expect(tabBuild()).toBe(before.id);
        expect(savedText()).toBe(before.text);
        // the run goes on
        if (name === 'Generate') expect(header().getByText('Cancel', { selector: 'button' })).toBeTruthy();
        // and the next press opens the blueprint
        beforeAnswer = async () => {};
        copied(automation_text);
        await pressPaste();
        await expectOpened('automation-science-pack');
        expect(document.querySelector('[data-clock-name]')).toBeNull();
    });
});

describe('a paste that opens nothing', () => {
    it.each(ALL_STARTS.flatMap(start => ['the button', 'the box'].map(way => ({ start, way }))))('keeps $start when the storage is full, by $way', async ({ start, way }) => {
        const before = await openPage(start), list = localStorage.getItem(LIBRARY_KEY), item = openItem(), view = editor() === null;
        const setItem = localStorage.setItem.bind(localStorage);
        let full = true;
        onTestFinished(() => { full = false; });
        vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
            if (full && (key.startsWith('clock-generator-build:') || key === LIBRARY_KEY)) throw new DOMException('quota', 'QuotaExceededError');
            setItem(key, value);
        });
        if (way === 'the box') await pasteInBox(await openBox(), cable_text);
        else { copied(cable_text); await pressPaste(); }
        await waitFor(() => expect(message()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE), SLOW);
        await noDialog();
        expect(tabBuild()).toBe(before.id);
        expect(savedText()).toBe(before.text);
        expect(localStorage.getItem(LIBRARY_KEY)).toBe(list);
        expect(openItem()).toBe(item);
        expect(editor() === null).toBe(view);
        expect(offeredUndo()).toBeNull();
    });

    it.each(['a blank form', 'an empty Layout build'] as const)('keeps %s when only the list of builds cannot be written', async start => {
        const before = await openPage(start);
        const setItem = localStorage.setItem.bind(localStorage);
        let full = true;
        onTestFinished(() => { full = false; });
        vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
            if (full && key === LIBRARY_KEY) throw new DOMException('quota', 'QuotaExceededError');
            setItem(key, value);
        });
        copied(cable_text);
        await pressPaste();
        await waitFor(() => expect(message()).toContain(NEW_BUILD_NOT_SAVED_MESSAGE), SLOW);
        expect(savedText()).toBe(before.text);
        expect(openItem()).toBeNull();
    });

    // a browser that blocks the storage of the site: each call throws, or already the way to it
    it.each(['each call', 'localStorage itself'] as const)('takes the place of the empty Layout start where the browser lets the site save nothing (%s throws), and says so', async what => {
        const blocked = () => { throw new DOMException('denied', 'SecurityError'); };
        let on = true;
        onTestFinished(() => { on = false; });
        const storage = window.localStorage;
        if (what === 'each call') {
            for (const name of ['getItem', 'setItem', 'removeItem', 'key'] as const) {
                const call = storage[name].bind(storage) as (...args: unknown[]) => never;
                vi.spyOn(storage, name).mockImplementation((...args: unknown[]) => on ? blocked() : call(...args));
            }
        } else vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => on ? blocked() : storage);
        render(<MessageProvider><App /></MessageProvider>);
        await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
        await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
        await waitFor(() => expect(editor()).not.toBeNull(), SLOW);
        await settled();
        const id = tabBuild();
        copied(cable_text);
        await pressPaste();
        await expectOpened('copper-cable');
        await settled();
        expect(tabBuild()).toBe(id);
        expect(message()).toContain('Blueprint opened.');
        expect(message()).toContain(NOT_KEPT_MESSAGE);
        await click(offeredUndo()!);
        await waitFor(() => expect(openItem()).toBeNull(), SLOW);
        expect(editor()).not.toBeNull();
    });

    describe('when this page cannot save at all (blocked storage or a list of builds of a newer site)', () => {
        function blockLocalStorage() {
            const blocked = () => { throw new DOMException('denied', 'SecurityError'); };
            let on = true;
            onTestFinished(() => { on = false; });
            const storage = window.localStorage;
            for (const name of ['getItem', 'setItem', 'removeItem', 'key'] as const) {
                const call = storage[name].bind(storage) as (...args: unknown[]) => never;
                vi.spyOn(storage, name).mockImplementation((...args: unknown[]) => on ? blocked() : call(...args));
            }
            return () => { on = false; };
        }

        const newer_saved_text = JSON.stringify(cableBuild(2));
        const newer_index_text = JSON.stringify({
            version: 2,
            builds: [{ id: 'open', name: null, item: itemRef('copper-cable'), createdAt: 1, openedAt: 1 }],
        });

        async function openTouchedUnsaved(mode: 'blocked storage' | 'newer site') {
            if (mode === 'blocked storage') {
                blockLocalStorage();
                render(<MessageProvider><App /></MessageProvider>);
                await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
                await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
                copied(cable_text);
                await pressPaste();
                await expectOpened('copper-cable');
                await settled();
                return { before_entities: page.form!.layout!.build.entities.length, before_rate: page.form!.config.setpoint.items_per_second };
            }
            localStorage.setItem(buildKey('open'), newer_saved_text);
            localStorage.setItem(LIBRARY_KEY, newer_index_text);
            sessionStorage.setItem(TAB_BUILD_KEY, 'open');
            render(<MessageProvider><App /></MessageProvider>);
            await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
            await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
            await settled();
            return { before_entities: page.form!.layout!.build.entities.length, before_rate: page.form!.config.setpoint.items_per_second };
        }

        it.each(['blocked storage', 'newer site'] as const)('says once on load that this page does not save (%s), and editing does not write or blame full storage', async mode => {
            if (mode === 'blocked storage') {
                blockLocalStorage();
            } else {
                localStorage.setItem(buildKey('open'), newer_saved_text);
                localStorage.setItem(LIBRARY_KEY, newer_index_text);
                sessionStorage.setItem(TAB_BUILD_KEY, 'open');
            }
            render(<MessageProvider><App /></MessageProvider>);
            await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
            await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
            await settled();
            await waitFor(() => expect(message()).toBe(mode === 'blocked storage' ? BLOCKED_BANNER_MESSAGE : NEWER_SITE_BANNER_MESSAGE), SLOW);
            expect(message()).not.toContain('Delete builds you no longer need');
            // closing the one-time notice and editing a field does not show it again, blame full storage, or overwrite saved builds
            await click(within(document.querySelector<HTMLElement>('[data-message]')!).getByLabelText('Close'));
            await waitFor(() => expect(message()).toBe(''), SLOW);
            await act(async () => { page.form!.updateSetpoint('copies', 4); });
            await settled();
            expect(message()).not.toContain(STORAGE_FULL_MESSAGE);
            expect(message()).not.toBe(mode === 'blocked storage' ? BLOCKED_BANNER_MESSAGE : NEWER_SITE_BANNER_MESSAGE);
            if (mode === 'newer site') {
                expect(localStorage.getItem(buildKey('open'))).toBe(newer_saved_text);
                expect(localStorage.getItem(LIBRARY_KEY)).toBe(newer_index_text);
            }
        });

        const ACTIONS = ['a second paste', 'a file', 'an example', 'New build'] as const;
        it.each((['blocked storage', 'newer site'] as const).flatMap(mode => ACTIONS.map(action => ({ mode, action }))))(
            '$action opens over a touched build with $mode, one Undo brings it back whole, and the message is true',
            async ({ mode, action }) => {
                const { before_entities, before_rate } = await openTouchedUnsaved(mode);
                const id = tabBuild();
                if (action === 'a second paste') {
                    copied(with_combinator);
                    await pressPaste();
                    await expectOpened('iron-gear-wheel');
                } else if (action === 'a file') {
                    await openFile(JSON.stringify(cableBuild(7)), 'cable-7.json');
                    await waitFor(() => expect(page.form!.config.setpoint.items_per_second).toBe(7), SLOW);
                    await settled();
                } else if (action === 'an example') {
                    const manifest = JSON.stringify([{
                        id: 'gear', file: 'gear.json', item: itemRef('iron-gear-wheel'), items_per_second: 10,
                        copies: 1, machines: 1, inserters: 2, belts: 1, chests: 1,
                    }]);
                    vi.stubGlobal('fetch', async (url: string) => ({
                        ok: true,
                        text: async () => url.endsWith('index.json') ? manifest : gear_text,
                    }));
                    await click(header().getByLabelText('More options'));
                    await click(menuItem('Try an example…'));
                    const examples = within(await screen.findByRole('dialog', { name: 'Try an example' }, SLOW));
                    await click(await examples.findByRole('button', { name: /Iron gear wheel/i }, SLOW));
                    await waitFor(() => expect(openItem()).toBe('iron-gear-wheel'), SLOW);
                    await noDialog();
                } else {
                    await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
                    await click(menuItem('New build'));
                    await waitFor(() => expect(openItem()).toBeNull(), SLOW);
                    await settled();
                    expect(page.form!.layout?.build.entities).toEqual([]);
                }

                expect(tabBuild()).toBe(id);
                expect(message()).not.toContain('Delete builds you no longer need');
                expect(message()).toContain(ONLY_IN_UNDO_MESSAGE);
                expect(message()).toContain(mode === 'blocked storage' ? NOT_KEPT_MESSAGE : NEWER_SITE_NOT_KEPT_MESSAGE);
                expect(offeredUndo()).not.toBeNull();

                // one Undo brings the touched build back whole
                await click(offeredUndo()!);
                await waitFor(() => expect(openItem()).toBe('copper-cable'), SLOW);
                await settled();
                expect(page.form!.layout?.build.entities).toHaveLength(before_entities);
                expect(page.form!.config.setpoint.items_per_second).toBe(before_rate);
                expect(tabBuild()).toBe(id);

                if (mode === 'newer site') {
                    expect(localStorage.getItem(buildKey('open'))).toBe(newer_saved_text);
                    expect(localStorage.getItem(LIBRARY_KEY)).toBe(newer_index_text);
                    const build_keys = Object.keys(localStorage).filter(key =>
                        key === LIBRARY_KEY || key === LEGACY_BUILD_KEY || key.startsWith('clock-generator-build:')).sort();
                    expect(build_keys).toEqual([buildKey('open'), LIBRARY_KEY].sort());
                }
            },
        );

        it.each(['newer site', 'blocked storage'] as const)('keeps Undo on the first replacement after saving becomes unavailable mid-session (%s)', async mode => {
            const before = await openPage('a Layout build');
            const before_entities = page.form!.layout!.build.entities.length;
            const before_rate = page.form!.config.setpoint.items_per_second;
            const upgraded_index = JSON.stringify({
                version: 2,
                builds: [{ id: before.id, name: null, item: itemRef('copper-cable'), createdAt: 1, openedAt: 1 }],
            });
            if (mode === 'newer site') {
                localStorage.setItem(LIBRARY_KEY, upgraded_index);
            } else {
                blockLocalStorage();
            }

            await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
            await click(menuItem('New build'));
            await waitFor(() => expect(openItem()).toBeNull(), SLOW);
            await settled();

            expect(message()).toContain(ONLY_IN_UNDO_MESSAGE);
            expect(message()).toContain(mode === 'blocked storage' ? NOT_KEPT_MESSAGE : NEWER_SITE_NOT_KEPT_MESSAGE);
            expect(offeredUndo()).not.toBeNull();

            await click(offeredUndo()!);
            await waitFor(() => expect(openItem()).toBe('copper-cable'), SLOW);
            await settled();
            expect(page.form!.layout?.build.entities).toHaveLength(before_entities);
            expect(page.form!.config.setpoint.items_per_second).toBe(before_rate);
            expect(tabBuild()).toBe(before.id);
            if (mode === 'newer site') {
                expect(localStorage.getItem(LIBRARY_KEY)).toBe(upgraded_index);
                expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
            }
        });

        it('disables Duplicate, Rename and Delete under blocked storage so no unstored second row can discard work, while keeping New build available', async () => {
            await openTouchedUnsaved('blocked storage');
            await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
            expect(menuItem('Duplicate build').closest('[role="menuitem"]')!.getAttribute('aria-disabled')).toBe('true');
            expect(menuItem('Rename build…').closest('[role="menuitem"]')!.getAttribute('aria-disabled')).toBe('true');
            expect(menuItem('Delete build').closest('[role="menuitem"]')!.getAttribute('aria-disabled')).toBe('true');
            expect(menuItem('New build').closest('[role="menuitem"]')!.getAttribute('aria-disabled')).not.toBe('true');
        });

        it.each(['blocked storage', 'newer site'] as const)('never overwrites the saved original if saving returns after an unsaved replacement (%s)', async mode => {
            const before = await openPage('a Layout build');
            const original_index = localStorage.getItem(LIBRARY_KEY)!;
            let restoreStorage: () => void;
            if (mode === 'blocked storage') {
                restoreStorage = blockLocalStorage();
            } else {
                const upgraded_index = JSON.stringify({
                    version: 2,
                    builds: [{ id: before.id, name: null, item: itemRef('copper-cable'), createdAt: 1, openedAt: 1 }],
                });
                localStorage.setItem(LIBRARY_KEY, upgraded_index);
                restoreStorage = () => { localStorage.setItem(LIBRARY_KEY, original_index); };
            }

            copied(with_combinator);
            await pressPaste();
            await expectOpened('iron-gear-wheel');
            await settled();
            expect(message()).toContain(ONLY_IN_UNDO_MESSAGE);
            expect(message()).toContain(mode === 'blocked storage' ? NOT_KEPT_MESSAGE : NEWER_SITE_NOT_KEPT_MESSAGE);

            // storage access / v1 list returns without reloading, then the user edits the replacement
            restoreStorage();
            await act(async () => { page.form!.updateSetpoint('copies', 7); });
            await settled();

            // the original saved build must remain intact
            expect(localStorage.getItem(buildKey(before.id))).toBe(before.text);
        });

        it.each(['blocked storage', 'newer site'] as const)('warns in the share-link confirmation that accepting replaces the open build when saving is unavailable (%s)', async mode => {
            const { before_entities, before_rate } = await openTouchedUnsaved(mode);
            const data = await shareLinkData(JSON.stringify({ name: 'Shared gear', config: JSON.parse(gear_text) }));
            window.history.replaceState(null, '', `#build=1.${data}`);
            await act(async () => { window.dispatchEvent(new Event('hashchange')); });

            const dialog = within(await screen.findByRole('dialog', { name: 'Open a shared build?' }, SLOW));
            const place = dialog.getByText(/takes the place of the build open now, Copper cable/i);
            expect(place.textContent).not.toContain('added to Your builds');
            expect(place.textContent).not.toContain('stays as it is');
            expect(place.textContent).toContain(mode === 'blocked storage'
                ? 'this browser does not let the site save builds'
                : 'a newer version of the site wrote your saved builds');
            expect(place.textContent).toContain('only in Undo');
            expect(place.textContent).toContain('save it to a file');

            await click(dialog.getByRole('button', { name: 'Open build' }));
            await waitFor(() => expect(openItem()).toBe('iron-gear-wheel'), SLOW);
            await settled();
            expect(message()).toContain(ONLY_IN_UNDO_MESSAGE);
            expect(message()).toContain(mode === 'blocked storage' ? NOT_KEPT_MESSAGE : NEWER_SITE_NOT_KEPT_MESSAGE);
            expect(offeredUndo()).not.toBeNull();

            await click(offeredUndo()!);
            await waitFor(() => expect(openItem()).toBe('copper-cable'), SLOW);
            await settled();
            expect(page.form!.layout?.build.entities).toHaveLength(before_entities);
            expect(page.form!.config.setpoint.items_per_second).toBe(before_rate);
            if (mode === 'newer site') {
                expect(localStorage.getItem(buildKey('open'))).toBe(newer_saved_text);
                expect(localStorage.getItem(LIBRARY_KEY)).toBe(newer_index_text);
            }
        });

        it('offers Undo when switching away from an unsaved build on a newer-site list, and leaves untouched switches without Undo', async () => {
            const two_builds_index = JSON.stringify({
                version: 2,
                builds: [
                    { id: 'open', name: null, item: itemRef('copper-cable'), createdAt: 1, openedAt: 2 },
                    { id: 'other', name: 'Gear line', item: itemRef('iron-gear-wheel'), createdAt: 2, openedAt: 1 },
                ],
            });
            localStorage.setItem(buildKey('open'), newer_saved_text);
            localStorage.setItem(buildKey('other'), gear_text);
            localStorage.setItem(LIBRARY_KEY, two_builds_index);
            sessionStorage.setItem(TAB_BUILD_KEY, 'open');

            render(<MessageProvider><App /></MessageProvider>);
            await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
            await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
            await settled();

            // untouched saved A -> switch to C: switch is as today (no Undo)
            const switcher = () => document.querySelector<HTMLElement>('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!;
            await click(switcher());
            await click(menuItem('Gear line'));
            await waitFor(() => expect(openItem()).toBe('iron-gear-wheel'), SLOW);
            await settled();
            expect(document.querySelector('[data-message]')?.querySelector('button')?.textContent ?? '').not.toBe('Undo');

            // switch back to A, paste B (two_products -> iron-gear-wheel/copper-cable) over A, then pick C ("Gear line")
            await click(switcher());
            await click(menuItem('Copper cable'));
            await waitFor(() => expect(openItem()).toBe('copper-cable'), SLOW);
            await settled();

            copied(with_combinator);
            await pressPaste();
            await expectOpened('iron-gear-wheel');
            await settled();
            const b_entities = page.form!.layout!.build.entities.length;
            const b_rate = page.form!.config.setpoint.items_per_second;

            await click(switcher());
            await click(menuItem('Gear line'));
            await waitFor(() => expect(page.form!.layout).toBeNull(), SLOW);
            await settled();
            expect(message()).toContain('Opened build: Gear line.');
            expect(message()).toContain(ONLY_IN_UNDO_MESSAGE);
            expect(offeredUndo()).not.toBeNull();

            // Undo brings B back whole without touching storage
            await click(offeredUndo()!);
            await waitFor(() => expect(page.form!.layout).not.toBeNull(), SLOW);
            await settled();
            expect(page.form!.layout?.build.entities).toHaveLength(b_entities);
            expect(page.form!.config.setpoint.items_per_second).toBe(b_rate);
            expect(localStorage.getItem(buildKey('open'))).toBe(newer_saved_text);
            expect(localStorage.getItem(buildKey('other'))).toBe(gear_text);
            expect(localStorage.getItem(LIBRARY_KEY)).toBe(two_builds_index);
        });

        it('offers Undo when switching away from a configured empty layout on a newer-site list, and restores its settings', async () => {
            const two_builds_index = JSON.stringify({
                version: 2,
                builds: [
                    { id: 'open', name: null, item: itemRef('copper-cable'), createdAt: 1, openedAt: 2 },
                    { id: 'other', name: 'Gear line', item: itemRef('iron-gear-wheel'), createdAt: 2, openedAt: 1 },
                ],
            });
            localStorage.setItem(buildKey('open'), newer_saved_text);
            localStorage.setItem(buildKey('other'), gear_text);
            localStorage.setItem(LIBRARY_KEY, two_builds_index);
            sessionStorage.setItem(TAB_BUILD_KEY, 'open');

            render(<MessageProvider><App /></MessageProvider>);
            await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
            await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
            await settled();

            const switcher = () => document.querySelector<HTMLElement>('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!;
            await click(switcher());
            await click(menuItem('New build'));
            await waitFor(() => expect(openItem()).toBeNull(), SLOW);
            await settled();
            await act(async () => { page.form!.updateSetpoint('copies', 4); });
            await settled();
            expect(page.form!.config.setpoint.copies).toBe(4);

            await click(switcher());
            await click(menuItem('Gear line'));
            await waitFor(() => expect(openItem()).toBe('iron-gear-wheel'), SLOW);
            await settled();
            expect(message()).toContain('Opened build: Gear line.');
            expect(message()).toContain(ONLY_IN_UNDO_MESSAGE);
            expect(offeredUndo()).not.toBeNull();

            await click(offeredUndo()!);
            await waitFor(() => expect(openItem()).toBeNull(), SLOW);
            await settled();
            expect(page.form!.layout?.build.entities).toEqual([]);
            expect(page.form!.config.setpoint.copies).toBe(4);
            expect(localStorage.getItem(buildKey('open'))).toBe(newer_saved_text);
            expect(localStorage.getItem(buildKey('other'))).toBe(gear_text);
            expect(localStorage.getItem(LIBRARY_KEY)).toBe(two_builds_index);
        });

        it('offers Undo when switching away from a build replaced with the same layout under a different name on a newer-site list', async () => {
            const two_builds_index = JSON.stringify({
                version: 2,
                builds: [
                    { id: 'open', name: null, item: itemRef('copper-cable'), createdAt: 1, openedAt: 2 },
                    { id: 'other', name: 'Gear line', item: itemRef('iron-gear-wheel'), createdAt: 2, openedAt: 1 },
                ],
            });
            localStorage.setItem(buildKey('open'), newer_saved_text);
            localStorage.setItem(buildKey('other'), gear_text);
            localStorage.setItem(LIBRARY_KEY, two_builds_index);
            sessionStorage.setItem(TAB_BUILD_KEY, 'open');

            render(<MessageProvider><App /></MessageProvider>);
            await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
            await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
            await settled();

            const switcher = () => document.querySelector<HTMLElement>('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!;
            await openFile(JSON.stringify({ ...cableBuild(2), name: 'Renamed cable' }), 'renamed-cable.json');
            await waitFor(() => expect(switcher().textContent).toContain('Renamed cable'), SLOW);
            await settled();

            await click(switcher());
            await click(menuItem('Gear line'));
            await waitFor(() => expect(openItem()).toBe('iron-gear-wheel'), SLOW);
            await settled();
            expect(message()).toContain('Opened build: Gear line.');
            expect(message()).toContain(ONLY_IN_UNDO_MESSAGE);
            expect(offeredUndo()).not.toBeNull();

            await click(offeredUndo()!);
            await waitFor(() => expect(openItem()).toBe('copper-cable'), SLOW);
            await settled();
            expect(switcher().textContent).toContain('Renamed cable');
            expect(localStorage.getItem(buildKey('open'))).toBe(newer_saved_text);
            expect(localStorage.getItem(LIBRARY_KEY)).toBe(two_builds_index);
        });

        it('keeps the open build and warns when switching to a saved build whose text cannot be read because storage is blocked', async () => {
            const index = JSON.stringify({
                version: 1,
                builds: [
                    { id: 'open', name: null, item: itemRef('copper-cable'), createdAt: 1, openedAt: 2 },
                    { id: 'other', name: 'Gear line', item: itemRef('iron-gear-wheel'), createdAt: 2, openedAt: 1 },
                ],
            });
            localStorage.setItem(buildKey('open'), newer_saved_text);
            localStorage.setItem(buildKey('other'), gear_text);
            localStorage.setItem(LIBRARY_KEY, index);
            sessionStorage.setItem(TAB_BUILD_KEY, 'open');

            render(<MessageProvider><App /></MessageProvider>);
            await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
            await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
            await settled();
            const before_entities = page.form!.layout!.build.entities.length;

            blockLocalStorage();
            const switcher = document.querySelector<HTMLElement>('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!;
            await click(switcher);
            await click(menuItem('Gear line'));
            await waitFor(() => expect(message()).toContain('This browser does not let the site read saved builds, so the open build stays.'), SLOW);
            expect(openItem()).toBe('copper-cable');
            expect(page.form!.layout?.build.entities).toHaveLength(before_entities);
        });

        it.each(['New build', 'a paste'] as const)('gives a replacement its own name instead of keeping the old name in no-save mode (%s), and Undo restores the old name', async action => {
            const named_index = JSON.stringify({
                version: 2,
                builds: [{ id: 'open', name: 'Main mall', item: itemRef('copper-cable'), createdAt: 1, openedAt: 1 }],
            });
            localStorage.setItem(buildKey('open'), newer_saved_text);
            localStorage.setItem(LIBRARY_KEY, named_index);
            sessionStorage.setItem(TAB_BUILD_KEY, 'open');

            render(<MessageProvider><App /></MessageProvider>);
            await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
            await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
            await settled();
            const switcher = () => document.querySelector<HTMLElement>('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!;
            expect(switcher().textContent).toContain('Main mall');

            if (action === 'New build') {
                await click(switcher());
                await click(menuItem('New build'));
                await waitFor(() => expect(openItem()).toBeNull(), SLOW);
                await settled();
                expect(switcher().textContent).toContain('Untitled build');
                expect(switcher().textContent).not.toContain('Main mall');
            } else {
                copied(with_combinator);
                await pressPaste();
                await expectOpened('iron-gear-wheel');
                await settled();
                expect(switcher().textContent).toContain('Iron gear wheel');
                expect(switcher().textContent).not.toContain('Main mall');
            }

            await click(offeredUndo()!);
            await waitFor(() => expect(openItem()).toBe('copper-cable'), SLOW);
            await settled();
            expect(switcher().textContent).toContain('Main mall');
            expect(localStorage.getItem(LIBRARY_KEY)).toBe(named_index);
        });

        it.each(['blocked storage', 'newer site'] as const)('keeps Undo for an ordinary form edit when saving ends mid-session (%s) and shows the notice once', async mode => {
            const before = await openPage('a form with a build');
            const expected_notice = mode === 'blocked storage' ? BLOCKED_BANNER_MESSAGE : NEWER_SITE_BANNER_MESSAGE;
            if (mode === 'blocked storage') {
                blockLocalStorage();
            } else {
                localStorage.setItem(LIBRARY_KEY, JSON.stringify({
                    version: 2,
                    builds: [{ id: before.id, name: null, item: itemRef('iron-gear-wheel'), createdAt: 1, openedAt: 1 }],
                }));
            }

            await act(async () => { page.form!.updateSetpoint('copies', 4); });
            await waitFor(() => expect(message()).toContain(expected_notice), SLOW);
            expect(offeredUndo()).not.toBeNull();

            await click(offeredUndo()!);
            await waitFor(() => expect(page.form!.config.setpoint.copies).toBe(1), SLOW);

            // later edit does not repeat the one-time notice
            await act(async () => { page.form!.updateSetpoint('copies', 5); });
            await waitFor(() => expect(page.form!.config.setpoint.copies).toBe(5), SLOW);
            expect(message()).not.toContain(expected_notice);
            expect(offeredUndo()).not.toBeNull();
        });

        it.each([
            ['blocked storage', 'copies'],
            ['blocked storage', 'research'],
            ['blocked storage', 'advanced'],
            ['newer site', 'copies'],
            ['newer site', 'research'],
            ['newer site', 'advanced'],
        ] as const)('says the build before is only in Undo when New build or a shared link replaces a configured empty Layout build (%s, %s)', async (mode, setting) => {
            if (mode === 'blocked storage') {
                blockLocalStorage();
                render(<MessageProvider><App /></MessageProvider>);
                await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
                await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
                await settled();
            } else {
                const empty_saved = JSON.stringify({
                    format: '3.0',
                    setpoint: { item: null, items_per_second: 1, copies: 1 },
                    research: cableBuild().research,
                    entities: [],
                });
                localStorage.setItem(buildKey('open'), empty_saved);
                localStorage.setItem(LIBRARY_KEY, JSON.stringify({
                    version: 2,
                    builds: [{ id: 'open', name: null, item: null, createdAt: 1, openedAt: 1 }],
                }));
                sessionStorage.setItem(TAB_BUILD_KEY, 'open');
                render(<MessageProvider><App /></MessageProvider>);
                await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
                await waitFor(() => expect(page.form!.is_loaded).toBe(true), SLOW);
                await settled();
            }
            expect(page.form!.layout).not.toBeNull();

            const applySetting = async () => {
                if (setting === 'copies') {
                    await act(async () => { page.form!.updateSetpoint('copies', 4); });
                } else if (setting === 'research') {
                    const no_research = researchTemplateOf('no-research')!;
                    await act(async () => {
                        page.form!.layout!.setResearch({
                            profile: no_research.name,
                            template: no_research.id,
                            bonuses: no_research.bonuses,
                        });
                    });
                } else {
                    await act(async () => { page.form!.updateOverrides('judged_start', 'cold'); });
                }
                await settled();
            };

            // 1. New build says the configured empty Layout build before is only in Undo, and Undo restores it
            await applySetting();
            await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
            await click(menuItem('New build'));
            await settled();
            expect(message()).toContain(ONLY_IN_UNDO_MESSAGE);
            expect(offeredUndo()).not.toBeNull();
            await click(offeredUndo()!);
            await settled();
            if (setting === 'copies') expect(page.form!.config.setpoint.copies).toBe(4);
            else if (setting === 'research') expect(page.form!.layout?.build.research.profile).toBe('No research');
            else expect(page.form!.config.overrides?.judged_start).toBe('cold');

            // 2. Shared link warns and says only in Undo too
            const data = await shareLinkData(JSON.stringify({ name: 'Shared gear', config: JSON.parse(gear_text) }));
            window.history.replaceState(null, '', `#build=1.${data}`);
            await act(async () => { window.dispatchEvent(new Event('hashchange')); });
            const dialog = within(await screen.findByRole('dialog', { name: 'Open a shared build?' }, SLOW));
            expect(dialog.getByText(/only in Undo/i)).toBeTruthy();
            await click(dialog.getByRole('button', { name: 'Open build' }));
            await waitFor(() => expect(openItem()).toBe('iron-gear-wheel'), SLOW);
            await settled();
            expect(message()).toContain(ONLY_IN_UNDO_MESSAGE);
            await click(offeredUndo()!);
            await settled();
            if (setting === 'copies') expect(page.form!.config.setpoint.copies).toBe(4);
            else if (setting === 'research') expect(page.form!.layout?.build.research.profile).toBe('No research');
            else expect(page.form!.config.overrides?.judged_start).toBe('cold');
        });

        it('shows the one-time notice immediately when another tab upgrades the build list to a newer version', async () => {
            const before = await openPage('a Layout build');
            const upgraded_index = JSON.stringify({
                version: 2,
                builds: [{ id: before.id, name: null, item: itemRef('copper-cable'), createdAt: 1, openedAt: 1 }],
            });
            localStorage.setItem(LIBRARY_KEY, upgraded_index);
            await act(async () => {
                window.dispatchEvent(new StorageEvent('storage', {
                    key: LIBRARY_KEY,
                    newValue: upgraded_index,
                    storageArea: window.localStorage,
                }));
            });

            await waitFor(() => expect(message()).toBe(NEWER_SITE_BANNER_MESSAGE), SLOW);
            await click(document.querySelector('header h1 ~ [aria-haspopup="menu"], header h1 ~ * [aria-haspopup="menu"]')!);
            expect(menuItem('Duplicate build').closest('[role="menuitem"]')!.getAttribute('aria-disabled')).toBe('true');
            expect(menuItem('Rename build…').closest('[role="menuitem"]')!.getAttribute('aria-disabled')).toBe('true');
            expect(menuItem('Delete build').closest('[role="menuitem"]')!.getAttribute('aria-disabled')).toBe('true');
        });
    });

    it.each([
        ['words', 'hello', /^Your clipboard does not hold a blueprint\./],
        ['JSON that is cut off', '{"blueprint": ', /^Your clipboard does not hold a blueprint\./],
        ['a book', engine.encodeBlueprintFileBrowser({ blueprint_book: { blueprints: [], item: 'blueprint-book', active_index: 0, version: 562949954076673 } } as never), BLUEPRINT_PROMPTS.book.text],
        ['only what the site does not know', encode({ entities: [at(1, 'modded-thing', 0.5, 0.5)] }), PASTE_PROMPTS['nothing-known'].text],
        ['an empty blueprint', encode({ entities: [] }), BLUEPRINT_PROMPTS['no-entities'].text],
        ['a build of labs', encode({ entities: [at(1, 'infinity-chest', 0.5, 0.5, supply('automation-science-pack')), at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }), at(3, 'lab', 3.5, 0.5)] }), BLUEPRINT_PROMPTS.labs.text],
        ['a build file', gear_text, PASTE_PROMPTS['build-file'].text],
        ['nothing', '  ', /^Your clipboard has no text\./],
    ])('opens the box for %s, leaves the build, and keeps a text typed there', async (_name, text, said) => {
        const before = await openPage('a form with a build');
        copied(text);
        await pressPaste();
        const box = within(await screen.findByRole('dialog', { name: PASTE_DIALOG.title }, SLOW));
        expect(box.getByText(said)).toBeTruthy();
        const field = box.getByLabelText<HTMLTextAreaElement>(PASTE_DIALOG.boxLabel);
        await type(field, 'my text');
        await click(box.getByText(PASTE_DIALOG.continue));
        await waitFor(() => expect(box.getByText(/^This text is not a blueprint\./)).toBeTruthy(), SLOW);
        expect(field.value).toBe('my text');
        expect(tabBuild()).toBe(before.id);
        expect(savedText()).toBe(before.text);
    });

    it('says of a text file that its text is not a blueprint, and names no clipboard', async () => {
        const before = await openPage('a form with a build');
        await openFile('hello', 'notes.txt');
        const box = within(await screen.findByRole('dialog', { name: PASTE_DIALOG.title }, SLOW));
        expect(box.getByText(/^This text is not a blueprint\./)).toBeTruthy();
        expect(box.queryByText(/clipboard/i)).toBeNull();
        expect(savedText()).toBe(before.text);
    });

    it('opens the box when the worker gives no answer, and takes the text from there again', async () => {
        const before = await openPage('a form with a build');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        beforeAnswer = async query => { if (query.kind === 'layout-paste') throw new Error('The worker stopped.'); };
        copied(cable_text);
        await pressPaste();
        const box = within(await screen.findByRole('dialog', { name: PASTE_DIALOG.title }, SLOW));
        expect(box.getByText(BLUEPRINT_FAILED_PROMPT.text)).toBeTruthy();
        expect(savedText(before.id)).toBe(before.text);
        beforeAnswer = async () => {};
        await pasteInBox(box, cable_text);
        await expectOpened('copper-cable');
    });
});
