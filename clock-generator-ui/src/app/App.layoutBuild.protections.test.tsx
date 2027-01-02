// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { EnableControlMode, itemRef, setBeltAdditions, setValues, type LayoutEdit, type SetpointRate } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout, layoutBuildOfEntities, recordIn, seedLayoutBuild, seedLayoutBuilds, withRecord } from '@/test/layoutBuild';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { TARGET_ITEM_NAME } from '@/utils/a11yLabels';
import { buildKey, LIBRARY_KEY, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const SLOW = { timeout: 10_000 };

const { build: cableBuild, factorio_data, inputs: cable_inputs } = cableLayout(engine);

const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({
    entity_number, name, position: { x, y }, ...fields,
});
const supply = (item: string) => ({
    infinity_settings: { filters: [{ index: 1, name: item, quality: 'normal', count: 100, mode: 'at-least' }] },
});
const sink = { infinity_settings: { filters: [], remove_unfiltered_items: true } };

/** Single-machine chest-to-chest gear Layout build whose crafting speed is below its inserter limit (11.33/s < 15/s -> "Use 11/s"). */
const gear_base: LayoutBuild = layoutBuildOfEntities(
    engine,
    factorio_data,
    cable_inputs.research,
    [
        at(1, 'infinity-chest', 0.5, 0.5, supply('iron-plate')),
        at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
        at(3, 'assembling-machine-3', 3.5, 0.5, { recipe: 'iron-gear-wheel' }),
        at(4, 'bulk-inserter', 5.5, 0.5, { direction: 12 }),
        at(5, 'infinity-chest', 6.5, 0.5, sink),
    ],
    { item: itemRef('iron-gear-wheel'), items_per_second: 10, copies: 1 },
);
const gearFast = (items_per_second: SetpointRate): LayoutBuild => {
    const fast = withRecord(gear_base, 3, { overrides: { crafting_speed: 5.665 } });
    return { ...fast, setpoint: { ...fast.setpoint, items_per_second } };
};

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let queryGate: ((query: EngineQuery) => Promise<void>) | null = null;
let queryOverride: ((query: EngineQuery) => Promise<unknown> | undefined) | null = null;
let afterQuery: ((query: EngineQuery, answer: unknown) => void) | null = null;

async function queryWorker(query: EngineQuery): Promise<unknown> {
    if (queryGate) await queryGate(query);
    if (queryOverride) {
        const overridden = queryOverride(query);
        if (overridden !== undefined) return overridden;
    }
    const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
    if (response.type !== 'answer') throw new Error((response as { message: string }).message);
    const answer = structuredClone(response.answer);
    afterQuery?.(query, answer);
    return answer;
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

const blobs: Blob[] = [];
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
    queryOverride = null;
    afterQuery = null;
    seen_editor = null;
    blobs.length = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:saved'; });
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
const inLayout = () => within(document.querySelector<HTMLElement>('[data-layout-editor]')!);
const inSettings = () => within(document.getElementById('layout-settings')!);
const savedBuild = (id = sessionStorage.getItem(TAB_BUILD_KEY)!) => JSON.parse(localStorage.getItem(buildKey(id))!) as LayoutBuild;

async function openLayoutPage(): Promise<() => Editor> {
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

describe('enable rule draft opened from the Layout view', () => {
    it('keeps the edited rule through a returning layout-read and asks before discarding it', async () => {
        seedLayoutBuild(gear_base);
        const now = await openLayoutPage();

        // Hold the next layout-read so it returns while the enable-rule modal has unsaved edits.
        let releaseRead!: () => void;
        let read_held = false;
        queryGate = async query => {
            if (query.kind === 'layout-read' && !read_held) {
                read_held = true;
                await new Promise<void>(resolve => { releaseRead = resolve; });
            }
        };

        // Trigger a background layout-read via a setpoint change, then immediately select inserter 2 and open Enabled override.
        const rate = screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
        await act(async () => { fireEvent.change(rate, { target: { value: '2' } }); });
        await waitFor(() => expect(read_held).toBe(true), SLOW);

        await act(async () => { now().select([2]); });
        await click(inSettings().getByRole('button', { name: /Enabled: Automatic/ }));
        const dialog = await screen.findByRole('dialog', { name: /Enabled override/ }, SLOW);

        // Edit the rule in the dialog while the layout-read is still in flight.
        await click(within(dialog).getByLabelText(/Always on/));
        expect(within(dialog).getByLabelText<HTMLInputElement>(/Always on/).checked).toBe(true);

        // Release the layout-read: the open draft must stay intact.
        await act(async () => { releaseRead(); });
        await waitFor(() => expect(now().facts.read_state).toBe('current'), SLOW);
        expect(within(dialog).getByLabelText<HTMLInputElement>(/Always on/).checked).toBe(true);

        // Closing via the close button asks before discarding the unsaved draft; Keep editing preserves it.
        await click(within(dialog).getByRole('button', { name: 'Close' }));
        const confirm = await screen.findByRole('dialog', { name: /Discard changes to .*rule\?/ }, SLOW);
        await click(within(confirm).getByRole('button', { name: 'Keep editing' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: /Discard changes/ })).toBeNull(), SLOW);
        expect(within(dialog).getByLabelText<HTMLInputElement>(/Always on/).checked).toBe(true);

        // Save persists the edited rule into the Layout build.
        await click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(inSettings().getByRole('button', { name: /Enabled: Always on/ })).toBeTruthy(), SLOW);
        expect(recordIn(savedBuild(), 2).overrides?.enable_control).toEqual({ mode: EnableControlMode.ALWAYS });
    });
});

describe('Layout Undo of setpoint fractions, highest rounded offer, and typing after Undo', () => {
    const offer = () => screen.findByRole('button', { name: 'Use 11/s' }, SLOW);
    const rateField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
    const layoutUndo = () => click(inLayout().getByRole('button', { name: 'Undo' }));

    it('brings back the fraction that stood there before Use 11/s', async () => {
        seedLayoutBuild(gearFast({ numerator: 200, denominator: 7 }));
        await openLayoutPage();
        const field = rateField();
        expect(field.value).toBe('200/7');

        await click(await offer());
        expect(field.value).toBe('11');
        expect(savedBuild().setpoint.items_per_second).toBe(11);

        await layoutUndo();
        expect(field.value).toBe('200/7');
        expect(savedBuild().setpoint.items_per_second).toEqual({ numerator: 200, denominator: 7 });
        expect(await offer()).toBeDefined();
    });

    it.each([['50', '50'], ['200/14', '100/7']])('brings back %s, typed just before Use 11/s without leaving the field, as %s', async (typed, restored) => {
        seedLayoutBuild(gearFast(30));
        await openLayoutPage();
        const field = rateField();
        await offer();

        act(() => field.focus());
        await act(async () => { fireEvent.change(field, { target: { value: typed } }); });
        await click(await offer());
        expect(field.value).toBe('11');
        expect(document.activeElement).toBe(field);

        await layoutUndo();
        expect(field.value).toBe(restored);
    });

    it('keeps what is typed right after Use 11/s as a step of its own', async () => {
        seedLayoutBuild(gearFast(30));
        await openLayoutPage();
        const field = rateField();

        await click(await offer());
        expect(field.value).toBe('11');

        await act(async () => { fireEvent.change(field, { target: { value: '6' } }); });
        expect(field.value).toBe('6');

        await layoutUndo();
        expect(field.value).toBe('11');
    });

    it('keeps what is typed right after Undo as a step of its own without joining the earlier edit', async () => {
        seedLayoutBuild(gearFast(4));
        await openLayoutPage();
        const field = rateField();

        act(() => field.focus());
        await act(async () => { fireEvent.change(field, { target: { value: '6' } }); });
        await act(async () => { fireEvent.blur(field); });
        await act(async () => { fireEvent.change(field, { target: { value: '8' } }); });

        await layoutUndo();
        expect(field.value).toBe('6');

        // Typing again right after Undo must not merge into the earlier 4 -> 6 step.
        await act(async () => { fireEvent.change(field, { target: { value: '5' } }); });
        expect(field.value).toBe('5');

        await layoutUndo();
        expect(field.value).toBe('6');

        await layoutUndo();
        expect(field.value).toBe('4');
    });
});

describe('Undo of Delete build on a Layout build', () => {
    it('brings the whole Layout build, its overrides, and its stored record back', async () => {
        const edited_gear = withRecord(gearFast(8), 2, { override_stack_size: 6 });
        const expected_json = JSON.stringify(edited_gear);
        seedLayoutBuilds([
            { id: 'gear-build', name: 'Gear line', build: edited_gear },
            { id: 'cable-build', name: 'Cable line', build: cableBuild(4) },
        ], 'gear-build');
        await openLayoutPage();

        await click(header().getByText('Gear line'));
        const menu = within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW));
        await click(menu.getByText('Delete build'));

        await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe('cable-build'), SLOW);
        expect(localStorage.getItem(buildKey('gear-build'))).toBeNull();

        const toast = document.querySelector<HTMLElement>('[data-message]')!;
        expect(toast).not.toBeNull();
        await click(within(toast).getByRole('button', { name: 'Undo' }));

        await waitFor(() => expect(sessionStorage.getItem(TAB_BUILD_KEY)).toBe('gear-build'), SLOW);
        await waitFor(() => expect(seen_editor?.facts.read_state).toBe('current'), SLOW);
        expect((document.getElementById(ELEMENT_IDS.targetRate) as HTMLInputElement).value).toBe('8');
        expect(JSON.parse(localStorage.getItem(buildKey('gear-build'))!)).toEqual(JSON.parse(expected_json));
        expect(recordIn(savedBuild('gear-build'), 2).override_stack_size).toBe(6);
        expect(recordIn(savedBuild('gear-build'), 3).overrides?.crafting_speed).toBe(5.665);
    });
});

describe('refused build kept with full storage', () => {
    it('keeps a refused build untouched byte for byte, opens a new id, and still downloads and removes it when storage is full', async () => {
        const { research, setpoint } = cableBuild(4);
        const draft = {
            format: 3,
            blueprint: { item: 'blueprint', entities: [{ entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'copper-cable' }] },
            setpoint,
            research,
            additions: { entities: { 1: { crafting_speed: 12.5 } } },
            numbers: { machines: { 1: 1 } },
        };
        const draft_text = `${JSON.stringify({ ...draft, name: 'Kabel' }, null, 3)}\n`;
        localStorage.setItem(LIBRARY_KEY, JSON.stringify({
            version: 1,
            builds: [{ id: 'draft', name: 'Old draft', item: null, createdAt: 1, openedAt: 100 }],
        }));
        localStorage.setItem(buildKey('draft'), draft_text);
        sessionStorage.setItem(TAB_BUILD_KEY, 'draft');

        const setItem = Storage.prototype.setItem;
        const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
            if (this === localStorage) throw new DOMException('QuotaExceededError', 'QuotaExceededError');
            return setItem.call(this, key, value);
        });

        render(<MessageProvider><App /></MessageProvider>);
        await waitFor(() => expect(header().getByText('Paste from Factorio')).toBeTruthy(), SLOW);

        const open_id = sessionStorage.getItem(TAB_BUILD_KEY)!;
        expect(open_id).not.toBe('draft');
        expect(localStorage.getItem(buildKey('draft'))).toBe(draft_text);

        await click(header().getByText('Untitled build'));
        const menu = within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW));
        await click(menu.getByLabelText('Download Old draft'));
        expect(new Uint8Array(await blobs[0].arrayBuffer())).toEqual(new TextEncoder().encode(draft_text));
        expect(localStorage.getItem(buildKey('draft'))).toBe(draft_text);

        await click(header().getByText('Untitled build'));
        const menu_again = within(await waitFor(() => document.querySelector<HTMLElement>('[role="menu"]')!, SLOW));
        await click(menu_again.getByLabelText('Remove Old draft'));
        expect(localStorage.getItem(buildKey('draft'))).toBeNull();
        quota.mockRestore();
    });
});

describe('highest rate offer waits for the real build limit', () => {
    /** Machine makes 121.33 gears/s, while its normal bulk inserter brings plates for at most 15 gears/s. */
    const inserterLimited = (items_per_second: SetpointRate): LayoutBuild => {
        const fast = withRecord(gear_base, 3, { overrides: { crafting_speed: 60.665 } });
        return { ...fast, setpoint: { ...fast.setpoint, items_per_second } };
    };
    const rateField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
    const offerButton = () => screen.queryByRole('button', { name: /^Use / });

    it('offers no preliminary machine-only rate while the real limit answer is held, then sets the real limit on click', async () => {
        let releaseMax!: () => void;
        let max_held = false;
        let facts_answered = false;
        queryGate = async query => {
            if (query.kind === 'machine-facts') {
                facts_answered = true;
            }
            if (query.kind === 'target-rate-max' && !max_held) {
                max_held = true;
                await new Promise<void>(resolve => { releaseMax = resolve; });
            }
        };
        seedLayoutBuild(inserterLimited(300));
        await openLayoutPage();

        await waitFor(() => {
            expect(facts_answered).toBe(true);
            expect(max_held).toBe(true);
        }, SLOW);

        // Machine facts have already resolved (121.33/s), yet the real limit (15/s) is still held: never offer "Use 121/s".
        expect(offerButton()).toBeNull();
        expect(screen.queryByText(/At most 121/)).toBeNull();
        expect(screen.getByText('Checking rate limit…')).toBeDefined();

        await act(async () => { releaseMax(); });
        const real_offer = await screen.findByRole('button', { name: 'Use 15/s' }, SLOW);
        expect(screen.queryByText('Checking rate limit…')).toBeNull();
        expect(screen.getByText(/At most 15\/s/)).toBeDefined();

        await click(real_offer);
        expect(rateField().value).toBe('15');
        expect(savedBuild().setpoint.items_per_second).toBe(15);
    });

    it('drops the older build limit immediately when the build is edited and offers the newer limit only after it settles', async () => {
        seedLayoutBuild(inserterLimited(300));
        const now = await openLayoutPage();
        expect(await screen.findByRole('button', { name: 'Use 15/s' }, SLOW)).toBeDefined();

        let releaseRead!: () => void;
        let read_held = false;
        let releaseNextMax!: () => void;
        let next_max_held = false;
        queryGate = async query => {
            if (query.kind === 'layout-read' && !read_held) {
                read_held = true;
                await new Promise<void>(resolve => { releaseRead = resolve; });
            }
            if (query.kind === 'target-rate-max' && !next_max_held) {
                next_max_held = true;
                await new Promise<void>(resolve => { releaseNextMax = resolve; });
            }
        };

        // Halve the input inserter's hand size from 12 to 6 -> new real limit will be 7.5/s.
        await act(async () => { now().edit(setValues([2], { override_stack_size: 6 })); });
        await waitFor(() => expect(read_held).toBe(true), SLOW);

        // Older state's 15/s offer must disappear immediately while layout-read is still in flight.
        expect(offerButton()).toBeNull();
        expect(screen.queryByText(/At most 15/)).toBeNull();
        expect(screen.getByText('Checking rate limit…')).toBeDefined();

        await act(async () => { releaseRead(); });
        await waitFor(() => expect(next_max_held).toBe(true), SLOW);
        expect(offerButton()).toBeNull();
        expect(screen.queryByText(/At most 121/)).toBeNull();
        expect(screen.getByText('Checking rate limit…')).toBeDefined();

        await act(async () => { releaseNextMax(); });
        const next_offer = await screen.findByRole('button', { name: 'Use 7.5/s' }, SLOW);
        await click(next_offer);
        expect(rateField().value).toBe('7.5');
        expect(savedBuild().setpoint.items_per_second).toBe(7.5);
    });

    it('keeps the offer button anchored above the changing explanation across a 300 to 301 rate edit with a held reply', async () => {
        seedLayoutBuild(inserterLimited(300));
        await openLayoutPage();
        const button = await screen.findByRole('button', { name: 'Use 15/s' }, SLOW);
        const problem = () => document.getElementById(`${ELEMENT_IDS.targetRate}-problem`)!;
        await waitFor(() => expect(problem().textContent).toContain('300 crafts a second'), SLOW);
        expect(button.compareDocumentPosition(problem()) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);

        let release301!: () => void;
        let held_301 = false;
        queryGate = async query => {
            if (query.kind === 'target-rate-max' && query.config.setpoint.items_per_second === 301 && !held_301) {
                held_301 = true;
                await new Promise<void>(resolve => { release301 = resolve; });
            }
        };

        await act(async () => { fireEvent.change(rateField(), { target: { value: '301' } }); });
        await waitFor(() => expect(held_301).toBe(true), SLOW);

        // While 301's explanation is pending, the offer stays the same button above the shorter generic line.
        expect(screen.getByRole('button', { name: 'Use 15/s' })).toBe(button);
        expect(problem().textContent).toBe('At most 15/s. Lower the rate or raise Copies. Describe only one copy of the build.');
        expect(button.compareDocumentPosition(problem()) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);

        // Pointer held across the returning reply still releases onto the same anchored button and sets 15.
        act(() => {
            fireEvent.pointerDown(button);
            fireEvent.mouseDown(button);
        });
        await act(async () => { release301(); });
        await waitFor(() => expect(problem().textContent).toContain('301 crafts a second'), SLOW);
        expect(screen.getByRole('button', { name: 'Use 15/s' })).toBe(button);
        expect(button.compareDocumentPosition(problem()) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);

        await act(async () => {
            fireEvent.pointerUp(button);
            fireEvent.mouseUp(button);
            fireEvent.click(button);
        });
        expect(rateField().value).toBe('15');
        expect(savedBuild().setpoint.items_per_second).toBe(15);
    });

    it('says the rate limit could not be checked and offers nothing when target-rate-max fails, and offers nothing when it returns null', async () => {
        queryOverride = query => query.kind === 'target-rate-max' ? Promise.reject(new Error('rate limit boom')) : undefined;
        seedLayoutBuild(inserterLimited(300));
        await openLayoutPage();

        expect(await screen.findByText('The rate limit could not be checked.', {}, SLOW)).toBeDefined();
        expect(await screen.findByText('The rate limit could not be checked. Press Generate to try again.', {}, SLOW)).toBeDefined();
        expect(offerButton()).toBeNull();
        expect(screen.queryByText(/At most 121/)).toBeNull();

        cleanup();
        let null_max_answered = false;
        queryOverride = query => {
            if (query.kind !== 'target-rate-max') return undefined;
            null_max_answered = true;
            return Promise.resolve(null);
        };
        seedLayoutBuild(inserterLimited(300));
        await openLayoutPage();

        await waitFor(() => expect(null_max_answered).toBe(true), SLOW);
        await waitFor(() => expect(header().getByText('Ready')).toBeTruthy(), SLOW);
        expect(offerButton()).toBeNull();
        expect(screen.queryByText(/At most 121/)).toBeNull();
        expect(screen.queryByText('Checking rate limit…')).toBeNull();
    });
});

describe('Layout view protections ported from form tests', () => {
    const { edit_data } = cableLayout(engine);

    function applyEdit(build: LayoutBuild, edit: LayoutEdit): LayoutBuild {
        const outcome = edit(build, edit_data);
        if (outcome.kind === 'refused') throw new Error(outcome.reason);
        return outcome.build;
    }

    function beltGearBuild(inserter_name: 'inserter' | 'bulk-inserter', opts?: { mixed_ends?: boolean; stack_size?: number }): LayoutBuild {
        let base = layoutBuildOfEntities(
            engine,
            factorio_data,
            cable_inputs.research,
            [
                at(1, 'turbo-transport-belt', 0.5, 0.5, { direction: 8 }),
                at(2, 'turbo-transport-belt', 0.5, 1.5, { direction: 8 }),
                at(3, 'turbo-transport-belt', 0.5, 2.5, { direction: 8 }),
                at(4, inserter_name, 1.5, 1.5, { direction: 12, quality: 'normal' }),
                at(5, 'assembling-machine-3', 3.5, 1.5, { recipe: 'iron-gear-wheel' }),
                at(6, 'bulk-inserter', 5.5, 1.5, { direction: 12 }),
                at(7, 'infinity-chest', 6.5, 1.5, sink),
            ],
            { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 },
        );
        base = applyEdit(base, setBeltAdditions(1, {
            lane_1: { item: itemRef('iron-plate'), ...(opts?.mixed_ends ? { lane_end: 'dead_end' } : { lane_end: 'infinite' }) },
            lane_2: { item: itemRef('iron-plate'), lane_end: 'infinite' },
        }));
        if (opts?.stack_size !== undefined) {
            base = applyEdit(base, setValues([4], { override_stack_size: opts.stack_size }));
        }
        return base;
    }

    it('blocks Generate on a Normal inserter picking up from a mixed-end turbo belt and clears when switched to a stack inserter', async () => {
        seedLayoutBuild(beltGearBuild('inserter', { mixed_ends: true }));
        await openLayoutPage();

        await waitFor(() => expect(document.body.textContent).toMatch(/picking up from a belt with a normal inserter/i), SLOW);
        expect((header().getByText('Generate', { selector: 'button' }) as HTMLButtonElement).disabled).toBe(true);

        await act(async () => { seen_editor!.edit(setValues([4], { name: 'stack-inserter', quality: 'legendary' })); });
        await waitFor(() => expect(header().getByText('Ready')).toBeTruthy(), SLOW);
        expect(document.body.textContent).not.toMatch(/picking up from a belt with a normal inserter/i);
        expect((header().getByText('Generate', { selector: 'button' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('shows the Normal bulk pickup advisory as a non-blocking note in Layout view, permits Check, and clears after edited coverage settles', async () => {
        seedLayoutBuild(beltGearBuild('bulk-inserter', { stack_size: 11 }));
        await openLayoutPage();

        await waitFor(() => expect(header().getByText('Ready')).toBeTruthy(), SLOW);
        await click(screen.getByRole('button', { name: 'Show 1 note' }));
        expect(document.body.textContent).toContain('Belt pickup not tested');

        await click(header().getByText('Check only', { selector: 'button' }));
        await waitFor(() => expect(header().getByText('Check passed')).toBeTruthy(), SLOW);
        expect(document.body.textContent).toContain('Belt pickup not tested');

        let edited_coverage_settled = false;
        afterQuery = query => {
            if (query.kind === 'inserter-coverage' && query.config.inserters.every(ins => ins.stack_size !== 11)) {
                edited_coverage_settled = true;
            }
        };
        await act(async () => { seen_editor!.edit(setValues([4], { override_stack_size: undefined })); });
        await waitFor(() => {
            expect(edited_coverage_settled).toBe(true);
            expect(header().getByText('Ready')).toBeTruthy();
        }, SLOW);
        expect(document.body.textContent).not.toContain('Belt pickup not tested');
        expect(screen.queryByRole('button', { name: /Show \d+ note/ })).toBeNull();
    });

    it('handles qualified items, fluid setpoint units, no resource choices, and Counts switching in Layout SetpointBar', async () => {
        const normal_plate = itemRef('iron-plate');
        const uncommon_plate = itemRef('iron-plate', 'uncommon');
        const furnace_build = layoutBuildOfEntities(
            engine,
            factorio_data,
            cable_inputs.research,
            [
                at(1, 'infinity-chest', 0.5, 0.5, supply('iron-ore')),
                at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
                at(3, 'electric-furnace', 3.5, 0.5, { recipe: 'iron-plate' }),
                at(4, 'bulk-inserter', 5.5, 0.5, { direction: 12 }),
                at(5, 'infinity-chest', 6.5, 0.5, sink),
                at(6, 'electric-furnace', 3.5, 4.5, { recipe: 'iron-plate', recipe_quality: 'uncommon' }),
            ],
            { item: uncommon_plate, items_per_second: 1, copies: 1 },
        );
        seedLayoutBuild(furnace_build);
        await openLayoutPage();

        const itemField = () => screen.getByRole<HTMLInputElement>('button', { name: TARGET_ITEM_NAME });
        expect(itemField().value).toBe('Iron plate');
        expect(itemField().closest('[title]')?.getAttribute('title')).toBe('Uncommon iron plate');
        expect(savedBuild().setpoint.item).toEqual(uncommon_plate);

        const pickFromTab = async (tab: string, name: string) => {
            await click(itemField());
            const dialog = screen.getByRole('dialog');
            await click(within(dialog).getByRole('tab', { name: tab }));
            expect(within(dialog).getAllByRole('tab')[0].getAttribute('aria-label')).toBe(tab);
            await click(within(dialog).getByRole('button', { name }));
            await click(within(dialog).getByRole('button', { name: 'Apply' }));
        };
        const searchItems = async (query: string) => {
            const dialog = screen.getByRole('dialog');
            await act(async () => { fireEvent.change(within(dialog).getByRole('textbox', { name: 'Search items' }), { target: { value: query } }); });
            return within(within(dialog).getByRole('group', { name: 'Choose an item' })).queryAllByRole('button').map(tile => tile.getAttribute('aria-label'));
        };

        await pickFromTab('Made by this build', 'Iron plate');
        expect(savedBuild().setpoint.item).toEqual(normal_plate);
        await pickFromTab('Made by this build', 'Uncommon iron plate');
        expect(savedBuild().setpoint.item).toEqual(uncommon_plate);

        await click(itemField());
        expect(await searchItems('fluorine vent')).not.toContain('Fluorine vent');
        expect(await searchItems('sulfuric acid geyser')).not.toContain('Sulfuric acid geyser');
        expect(await searchItems('molten iron')).toContain('Molten iron');
        await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Molten iron' }));
        await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' }));
        expect(savedBuild().setpoint.item).toEqual(itemRef('molten-iron'));
        expect(screen.getByRole('textbox', { name: 'Fluid per Second' })).toBeDefined();

        // Picking an ingredient-only item (iron ore) reveals Counts; switching to Items destroyed excludes fluids and offers qualified inputs
        await click(itemField());
        await searchItems('iron ore');
        await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Iron ore' }));
        await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' }));
        const counts = screen.getByRole('combobox', { name: 'Counts' });
        fireEvent.mouseDown(counts, { button: 0 });
        await click(screen.getByRole('option', { name: 'Items destroyed' }));
        expect(savedBuild().setpoint.counts).toBe('destroyed');
        await click(itemField());
        expect(within(screen.getByRole('dialog')).queryByRole('tab', { name: 'Fluids' })).toBeNull();
        expect(await searchItems('molten iron')).not.toContain('Molten iron');
        await act(async () => { fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Search items' }), { target: { value: '' } }); });
        const destroyed_dialog = screen.getByRole('dialog');
        await click(within(destroyed_dialog).getByRole('tab', { name: 'Used by this build' }));
        expect(within(destroyed_dialog).getAllByRole('tab')[0].getAttribute('aria-label')).toBe('Used by this build');
        await click(within(destroyed_dialog).getByRole('button', { name: 'Uncommon iron ore' }));
        await click(within(destroyed_dialog).getByRole('button', { name: 'Apply' }));
        expect(savedBuild().setpoint.item).toEqual(itemRef('iron-ore', 'uncommon'));
    });
});
