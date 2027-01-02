// @vitest-environment happy-dom
import { deflateSync } from 'node:zlib';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities, removeEntities, setBeltAdditions, setEntityAdditions, setValues } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import cableFastBlueprint from 'clock-generator/resources/config-samples/intermediates/copper-cable/copper-cable-fast-build.blueprint?raw';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { pageWidth } from '@/test/fixtures';
import { cableLayout, withCircuits, withRecord } from '@/test/layoutBuild';
import { planAdmission } from '@/test/planAdmission';
import { pointerHits } from '@/test/pointerHits';
import { startWorker } from '@/test/simulationWorker';
import { TARGET_ITEM_NAME } from '@/utils/a11yLabels';
import { ANNOUNCER_ATTRIBUTE } from '@/utils/announcer';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const { build: cableBuild, edit_data, factorio_data } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
let beforeRead: () => Promise<void>;
let overrideRead: ((query: Extract<EngineQuery, { kind: 'layout-read' }>) => Promise<unknown> | null) | null;
let skip_feasible_rate = false;
type Form = ReturnType<typeof Configuration.useConfigForm>;
const page = vi.hoisted((): { layout: Form['layout'] } => ({ layout: null }));

vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof Configuration>();
    return { ...original, useConfigForm: (...args: Parameters<typeof original.useConfigForm>) => {
        const form = original.useConfigForm(...args);
        page.layout = form.layout;
        return form;
    } };
});
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (skip_feasible_rate && query.kind === 'target-rate-max') return null;
        if (query.kind === 'layout-read') {
            await beforeRead();
            if (overrideRead !== null) {
                const custom = await overrideRead(query);
                if (custom !== null) return custom;
            }
        }
        const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (response.type !== 'answer') throw new Error((response as { message: string }).message);
        return structuredClone(response.answer);
    },
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                const send = (data: WorkerResponse) => {
                    if ('ticket' in message && 'runId' in data) Object.assign(data, { ticket: message.ticket });
                    queueMicrotask(() => port.onmessage?.({ data }));
                };
                if (message.type === 'initialize') send({ type: 'initialized' });
                else if (message.type === 'plan') {
                    send({ type: 'planned', runId: message.runId, primarySignature: 'primary', admission: planAdmission(message),
                        context: { swings: 2, primary_stable: true, window_cycle_ticks: 60 }, assumptions: { startDependenceRequested: false }, tasks: [] });
                    send({ type: 'primary-completed', runId: message.runId, primary: { signature: 'primary', alternatives: [clock()] } });
                } else if (message.type === 'validate') void worker(message).then(send);
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({ entries: () => [], put: () => {}, setPick: async () => {} }), readShownMarker: () => null, writeShownMarker: () => {},
} }));

function clock(): ClockAlternativeView {
    const history = { total_duration_ticks: 60, entities: [] };
    return { ...viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index], blueprintString: '0eNoBAAAA', install: { book: false, wiring: [], drills: [], lines: {} },
        transferHistory: history, stateTransitionHistory: history, clockWindows: { 'inserter:1': [{ start: 0, end: 5 }] } } as unknown as ClockAlternativeView;
}

const own_parts = EDITOR_PARTS.length;
const withPart = (part: EditorPart) => (EDITOR_PARTS as EditorPart[]).push(part);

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
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    beforeRead = async () => {};
    overrideRead = null;
    skip_feasible_rate = false;
});
afterEach(() => {
    (EDITOR_PARTS as EditorPart[]).length = own_parts;
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    pageWidth(1280);
});

const header = () => within(document.querySelector('header')!);
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const saved = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!)) ?? '{}') as LayoutBuild;
const generateButton = () => header().getByText('Generate', { selector: 'button' }) as HTMLButtonElement;
const issuesBox = () => document.querySelector<HTMLElement>('[data-layout-issues]');
const questionEl = (prefix: string) => document.querySelector<HTMLElement>(`[data-layout-question^="${prefix}"]`);
const announcerText = () => [...document.querySelectorAll(`[${ANNOUNCER_ATTRIBUTE}]`)].map(el => el.textContent).join(' ');

async function openPage() {
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
}
async function openFile(text: string) {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => { fireEvent.change(input, { target: { files: [new File([text], 'build.json')] } }); });
}

/** Makes a format-3.0 LayoutBuild directly from a plain list of Factorio blueprint entities */
function buildFromEntities(
    entities: Record<string, unknown>[],
    setpoint_item: ReturnType<typeof itemRef> | null,
    copies = 1,
    choices: Partial<engine.PasteChoices> = {},
): LayoutBuild {
    const text = `0${deflateSync(Buffer.from(JSON.stringify({ blueprint: { item: 'blueprint', version: 562949958139904, entities } }))).toString('base64')}`;
    const research = cableBuild().research;
    const inputs = { research, answers: {}, setpoint: { ...(setpoint_item && { item: setpoint_item }), copies } };
    const imported = engine.importBlueprint(text, inputs, factorio_data);
    if (imported.kind === 'problem') throw new Error(imported.problem);
    const built = engine.layoutBuildOfPaste(text, inputs, imported, factorio_data, { items_per_second: 1, ...choices });
    if ('kind' in built) throw new Error(built.problem);
    return built;
}

const at = (entity_number: number, name: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
    ({ entity_number, name, position: { x, y }, ...extra });
const belts = (start: number, count: number, x0: number, y: number, direction = 4) =>
    Array.from({ length: count }, (_, i) => at(start + i, 'turbo-transport-belt', x0 + i, y, { direction }));

async function openBuild(build: LayoutBuild) {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ overlays: [{ key: 'spy', content: Spy }] });
    await openPage();
    await openFile(JSON.stringify(build));
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    return () => now;
}

it('answers lane-item, keeps the answer through edits elsewhere, reload and file save/open, removes on delete and restores on Undo', async () => {
    // Electronic circuit assembler taking from an unfed belt -> raises lane-item on both lanes; drops onto output belt
    const build = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'electronic-circuit' }),
        ...belts(10, 4, -0.5, -1.5),
        at(20, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(21, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        ...belts(30, 4, -0.5, 4.5),
    ], itemRef('electronic-circuit'));

    const editor = await openBuild(build);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await waitFor(() => expect(questionEl('lane-item:')).not.toBeNull(), SLOW);
    expect(generateButton().disabled).toBe(true);

    // Answer lane 1 with Copper cable -> engine infers lane 2 is Iron plate, so all lane-item questions clear
    await click(within(document.querySelector<HTMLElement>('[data-layout-question="lane-item:10:1"]')!).getByRole('button', { name: /Copper cable/i }));
    await waitFor(() => expect(questionEl('lane-item:')).toBeNull(), SLOW);
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);

    // Edit elsewhere (place a beacon far away): answers stay!
    await act(async () => { editor().edit(placeEntities([{ name: 'beacon', position: { x: 20.5, y: 20.5 } }])); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(questionEl('lane-item:')).toBeNull();

    // Reload: answers stay!
    const stored_before_reload = saved();
    cleanup();
    await openPage();
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(questionEl('lane-item:')).toBeNull();

    // Open from a file: answers stay!
    await openFile(JSON.stringify({ ...stored_before_reload, name: 'Saved circuit' }));
    await waitFor(() => expect(header().getByText('Saved circuit')).toBeTruthy(), SLOW);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(questionEl('lane-item:')).toBeNull();

    // Remove the belt -> removes the answers; Undo brings the belt and its answers back
    await act(async () => { page.layout!.edit(b => removeEntities([10, 11, 12, 13])(b, edit_data)); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(saved().entities.find(e => e.entity_number === 10)).toBeUndefined();
    await act(async () => { page.layout!.undo(); });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(saved().entities.find(e => e.entity_number === 10)).toBeDefined();
    expect(questionEl('lane-item:')).toBeNull();
});

it('answers drill-ore, lane-export, lane-sharing, output-end (non-blocking), and circuit-recipe through the panel', async () => {
    // 1. Build with drill-ore + lane-sharing + lane-export (throttle inserter)
    const build = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        ...belts(31, 4, -0.5, -1.5),
        at(12, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(13, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        ...belts(41, 4, -0.5, 4.5),
        // Throttle inserter taking from belt 31..34 into infinity chest -> triggers lane-export
        at(90, 'bulk-inserter', 2.5, -2.5, { direction: 8 }),
        at(91, 'infinity-chest', 2.5, -3.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
        // Drill into steel chest -> triggers drill-ore
        at(20, 'electric-mining-drill', 15.5, 1.5, { direction: 8 }),
        at(24, 'steel-chest', 15.5, 3.5),
    ], itemRef('iron-gear-wheel'), 2); // copies: 2 triggers lane-sharing

    await openBuild(build);
    await waitFor(() => expect(questionEl('drill-ore:')).not.toBeNull(), SLOW);
    expect(questionEl('lane-sharing:')).not.toBeNull();
    expect(generateButton().disabled).toBe(true);

    // Answer drill-ore (open ItemPickerField popover, pick Iron ore, click Apply)
    const drill_card = questionEl('drill-ore:')!;
    await click(within(drill_card).getByRole('button', { name: /Drill 1 mines/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /^Iron ore/i }), SLOW));
    await click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(questionEl('drill-ore:')).toBeNull(), SLOW);

    // Answer every lane-sharing question (both input and output belts ask when copies = 2)
    while (questionEl('lane-sharing:') !== null) {
        const sharing_card = questionEl('lane-sharing:')!;
        const key = sharing_card.dataset.layoutQuestion!;
        await click(within(sharing_card).getByLabelText('Yes, one belt for all copies'));
        await waitFor(() => expect(document.querySelector(`[data-layout-question="${key}"]`)).toBeNull(), SLOW);
    }

    // Answer lane-item if asked (for the belt with the throttle) then lane-export
    if (questionEl('lane-item:') !== null) {
        const lane_card = questionEl('lane-item:')!;
        const btn = within(lane_card).queryByRole('button', { name: /Iron plate/i });
        if (btn) await click(btn);
        await waitFor(() => expect(questionEl('lane-item:')).toBeNull(), SLOW);
    }
    await waitFor(() => expect(questionEl('lane-export:')).not.toBeNull(), SLOW);
    const export_input = within(questionEl('lane-export:')!).getByLabelText(/How many/i);
    await act(async () => {
        fireEvent.change(export_input, { target: { value: '12' } });
        fireEvent.keyDown(export_input, { key: 'Enter' });
        fireEvent.blur(export_input);
    });
    await waitFor(() => expect(questionEl('lane-export:')).toBeNull(), SLOW);

    // 2. output-end (non-blocking, with default_answer 'drain')
    const output_build = buildFromEntities([
        at(1, 'assembling-machine-3', 3.5, 0.5, { recipe: 'iron-gear-wheel' }),
        ...belts(20, 4, 1.5, -2.5),
        at(2, 'stack-inserter', 3.5, -1.5, { direction: 0 }),
        at(3, 'stack-inserter', 5.5, 0.5, { direction: 12 }),
        at(4, 'turbo-transport-belt', 6.5, 0.5, { direction: 8 }),
        at(5, 'turbo-transport-belt', 5.5, 1.5, { direction: 4 }),
        at(6, 'turbo-transport-belt', 6.5, 1.5, { direction: 4 }),
        at(7, 'turbo-underground-belt', 7.5, 1.5, { direction: 4, type: 'input' }),
    ], itemRef('iron-gear-wheel'));
    await openFile(JSON.stringify(output_build));
    await waitFor(() => expect(questionEl('output-end:')).not.toBeNull(), SLOW);
    expect(questionEl('output-end:')!.dataset.blocking).toBe('false');
    expect(questionEl('output-end:')!.textContent).toContain('Does not stop Generate');
    // Output-end alone does NOT block Generate!
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);

    // Answer output-end with 'shut', verify one Undo brings it back
    await click(within(questionEl('output-end:')!).getByLabelText(/Stops here/i));
    await waitFor(() => expect(questionEl('output-end:')).toBeNull(), SLOW);
    await act(async () => { page.layout!.undo(); });
    await waitFor(() => expect(questionEl('output-end:')).not.toBeNull(), SLOW);

    // 3. circuit-recipe: open cableBuild with circuit-set recipe on Machine 1
    const machine = cableBuild().entities.find(e => e.kind === 'machine')!;
    const wired = withRecord(withCircuits(cableBuild(), machine.entity_number, ['recipe']), machine.entity_number, { recipe: undefined });
    await openFile(JSON.stringify(wired));
    await waitFor(() => expect(questionEl('circuit-recipe:')).not.toBeNull(), SLOW);
    expect(generateButton().disabled).toBe(true);
    await click(within(questionEl('circuit-recipe:')!).getByRole('button', { name: /Machine 1 recipe/i }));
    const search = await waitFor(() => screen.getByLabelText('Search recipes'), SLOW);
    await act(async () => {
        fireEvent.change(search, { target: { value: 'copper-cable' } });
        fireEvent.keyDown(search, { key: 'Enter' });
    });
    await waitFor(() => expect(questionEl('circuit-recipe:')).toBeNull(), SLOW);
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
});

it('raises belt-conflict when two joined belts disagree, announces it, and holds the chosen answer for the joined belt', async () => {
    const build = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        at(10, 'turbo-transport-belt', -0.5, -1.5, { direction: 4 }),
        at(12, 'turbo-transport-belt', 1.5, -1.5, { direction: 4 }),
        at(20, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(21, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        ...belts(30, 4, -0.5, 4.5),
    ], itemRef('iron-gear-wheel'));

    const editor = await openBuild(build);
    // State different items on the two disconnected belts, then place tile 11 between them to join them
    await act(async () => {
        editor().edit(setBeltAdditions(10, { lane_1: { item: itemRef('iron-plate') } }));
        editor().edit(setBeltAdditions(12, { lane_1: { item: itemRef('copper-plate') } }));
    });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    expect(questionEl('belt-addition:')).toBeNull();

    await act(async () => {
        editor().edit(placeEntities([{ name: 'turbo-transport-belt', position: { x: 0.5, y: -1.5 }, direction: 4 }]));
    });
    await waitFor(() => expect(questionEl('belt-addition:')).not.toBeNull(), SLOW);
    expect(generateButton().disabled).toBe(true);
    expect(announcerText()).toContain('New question:');

    // Choose Iron plate -> resolves for the whole joined belt in one Undo step
    await click(within(questionEl('belt-addition:')!).getByRole('button', { name: 'Iron plate' }));
    await waitFor(() => expect(questionEl('belt-addition:')).toBeNull(), SLOW);
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);

    // One Undo brings the conflict back
    await act(async () => { page.layout!.undo(); });
    await waitFor(() => expect(questionEl('belt-addition:')).not.toBeNull(), SLOW);
});

it('shows Updating with no count while reading, keeps the last finished list pale without mixing live edits, and settles on refusal', async () => {
    const build = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'electronic-circuit' }),
        ...belts(10, 4, -0.5, -1.5),
        at(20, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(21, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        at(30, 'steel-chest', 1.5, 4.5),
    ], itemRef('electronic-circuit'));

    await openBuild(build);
    await waitFor(() => expect(document.querySelector('[data-layout-question="lane-item:10:1"]')).not.toBeNull(), SLOW);
    await waitFor(() => expect(header().getByText(/2 questions/i)).toBeTruthy(), SLOW);

    // Hold the next read while answering lane 1 and then lane 2 (the final blocking question)
    const releases: (() => void)[] = [];
    beforeRead = () => new Promise<void>(resolve => { releases.push(resolve); });
    await click(within(document.querySelector<HTMLElement>('[data-layout-question="lane-item:10:1"]')!).getByRole('button', { name: /Copper cable/i }));
    // Header shows Updating… with no number; Panel keeps the last finished list pale under Updating…; Generate is disabled
    expect(document.querySelector('[data-layout-updating]')).not.toBeNull();
    expect(document.querySelector('[data-layout-stale="true"]')).not.toBeNull();
    expect(document.querySelector('[data-layout-question="lane-item:10:1"]')).not.toBeNull();
    expect(generateButton().disabled).toBe(true);
    await waitFor(() => expect(header().getByText('Updating…')).toBeTruthy(), SLOW);
    expect(header().queryByText(/\d+\s+problem/i)).toBeNull();

    // Answer the final blocking question while the read is still held: never fabricates "The build is not complete"
    await click(within(document.querySelector<HTMLElement>('[data-layout-question="lane-item:10:2"]')!).getByRole('button', { name: /Iron plate/i }));
    expect(document.querySelector('[data-layout-updating]')).not.toBeNull();
    expect(header().getByText('Updating…')).toBeTruthy();
    expect(issuesBox()?.textContent).not.toContain('The build is not complete');

    // If the held read comes back refused, Updating… clears, stale questions do not reappear, and Header & Panel agree on 1 problem
    overrideRead = async () => ({ kind: 'refused', reason: 'Simulated read refusal.' });
    beforeRead = async () => {};
    await act(async () => { for (const release of releases) release(); });
    await waitFor(() => expect(document.querySelector('[data-layout-updating]')).toBeNull(), SLOW);
    expect(document.querySelector('[data-layout-stale="true"]')).toBeNull();
    expect(issuesBox()?.textContent).toContain('Simulated read refusal.');
    expect(document.querySelector('[data-layout-question]')).toBeNull();
    expect(header().getByText(/1 problem/i)).toBeTruthy();
});

it('keeps the last finished list pale across two rapid answers, shows a feed conflict when the final read returns one, and shows an edit refusal reason', async () => {
    // Two open questions: drill-ore (20) + lane-item (10:1, 10:2)
    const build = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'electronic-circuit' }),
        ...belts(10, 4, -0.5, -1.5),
        at(20, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(21, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        ...belts(30, 4, -0.5, 4.5),
        at(40, 'electric-mining-drill', 15.5, 1.5, { direction: 8 }),
        at(41, 'steel-chest', 15.5, 3.5),
    ], itemRef('electronic-circuit'));

    await openBuild(build);
    await waitFor(() => expect(questionEl('drill-ore:')).not.toBeNull(), SLOW);
    await waitFor(() => expect(document.querySelector('[data-layout-question="lane-item:10:1"]')).not.toBeNull(), SLOW);

    // Hold reads while answering both drill-ore and lane-item:10:1 in rapid succession
    const releases: (() => void)[] = [];
    beforeRead = () => new Promise<void>(resolve => { releases.push(resolve); });

    await click(within(questionEl('drill-ore:')!).getByRole('button', { name: /Drill 1 mines/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /^Iron ore/i }), SLOW));
    await click(screen.getByRole('button', { name: 'Apply' }));
    expect(document.querySelector('[data-layout-updating]')).not.toBeNull();
    expect(document.querySelector('[data-layout-stale="true"]')).not.toBeNull();
    await waitFor(() => expect(header().getByText('Updating…')).toBeTruthy(), SLOW);

    // Answer second question before the first read finishes: Updating… stays without jumping
    await click(within(document.querySelector<HTMLElement>('[data-layout-question="lane-item:10:1"]')!).getByRole('button', { name: /Copper cable/i }));
    expect(document.querySelector('[data-layout-updating]')).not.toBeNull();
    expect(header().getByText('Updating…')).toBeTruthy();

    // Simulate the final read returning a feed_conflict on lane-item:10:1 while drill-ore is settled
    const realFinal = async (query: Extract<EngineQuery, { kind: 'layout-read' }>) => {
        const res = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (res.type !== 'answer') return null;
        const ans = structuredClone(res.answer) as engine.LayoutBuildOutcome;
        if (ans.kind !== 'read') return ans;
        return {
            ...ans,
            questions: [
                ...ans.questions,
                {
                    key: 'lane-item:10:1', kind: 'lane-item',
                    subject: { label: 'Belt 1', entity_number: 10, lane: 1 },
                    candidates: [itemRef('copper-cable'), itemRef('iron-plate')],
                    feed_conflict: { entity_number: 20, item: itemRef('iron-plate'), source: 'inserter' as const },
                },
            ],
        };
    };
    overrideRead = realFinal;
    beforeRead = async () => {};
    await act(async () => { for (const done of releases) done(); });

    // Final read completes: Updating… clears, drill-ore stays gone, lane-item:10:1 reopens with its conflict reason!
    await waitFor(() => expect(document.querySelector('[data-layout-updating]')).toBeNull(), SLOW);
    expect(questionEl('drill-ore:')).toBeNull();
    await waitFor(() => expect(document.querySelector('[data-layout-question="lane-item:10:1"]')).not.toBeNull(), SLOW);
    expect(document.querySelector('[data-layout-question="lane-item:10:1"]')!.textContent).toContain('conflicts with that feed');

    // A refused edit shows its refusal reason and leaves the question open
    overrideRead = null;
    withPart({ editStep: () => () => ({ kind: 'refused', code: 'wrong-value', entities: [], reason: 'That answer is not allowed here.' }) });
    // Re-open with the refusing part active
    cleanup();
    await openBuild(build);
    await waitFor(() => expect(document.querySelector('[data-layout-question="lane-item:10:1"]')).not.toBeNull(), SLOW);
    await click(within(document.querySelector<HTMLElement>('[data-layout-question="lane-item:10:1"]')!).getByRole('button', { name: /Copper cable/i }));
    await waitFor(() => expect(document.querySelector('[data-message]')?.textContent).toContain('That answer is not allowed here.'), SLOW);
    expect(document.querySelector('[data-layout-question="lane-item:10:1"]')).not.toBeNull();
});

it('shows ground pickup note and mark, and allows generating a clock', async () => {
    const editor = await openBuild(cableBuild());
    // Place an inserter picking up from empty ground at (15.5, 15.5)
    await act(async () => {
        editor().edit(placeEntities([{ name: 'bulk-inserter', position: { x: 15.5, y: 15.5 }, direction: 0 }]));
    });
    await waitFor(() => expect(document.querySelector('[data-ground-notes]')).not.toBeNull(), SLOW);
    expect(document.querySelector('[data-ground-notes]')!.textContent).toContain('Left out of the clock.');
    expect(document.querySelector('[data-ground-mark]')).not.toBeNull();
    // Ground pickup does NOT stop Generate
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await click(generateButton());
    await waitFor(() => expect(document.querySelector('[data-clock-name]')).not.toBeNull(), SLOW);
});

it('leads from a problem link to its entity in the picture, works in List Issues tab only, and keeps Diagram read-only', async () => {
    const machine = cableBuild().entities.find(e => e.kind === 'machine')!;
    const editor = await openBuild(cableBuild());
    // Remove recipe -> problem "Choose a recipe for Machine 1."
    await act(async () => { editor().edit(setValues([machine.entity_number], { recipe: undefined })); });
    await waitFor(() => expect(issuesBox()?.textContent).toContain('Choose a recipe for Machine 1.'), SLOW);

    // Click Machine 1 link in the problem -> selects Machine 1 and opens its settings
    await click(within(issuesBox()!).getByRole('button', { name: 'Machine 1' }));
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Machine 1/ })).toBeTruthy(), SLOW);

    // Switch to List view: problems stand ONLY in the Issues tab (with count), NOT below the picture
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    expect(issuesBox()).toBeNull(); // Machines tab is open; nothing duplicated below the picture
    const issues_tab = screen.getByRole('button', { name: /Issues \(\d+\)/ });
    expect(issues_tab).toBeTruthy();

    // Clicking the header's problem button and choosing the open-questions entry opens the Issues tab in List
    await click(issues_tab);
    await waitFor(() => expect(issuesBox()?.textContent).toContain('Choose a recipe for Machine 1.'), SLOW);

    // Switch to Diagram view with an open question -> controls are read-only (LookOnly), while entity link still selects
    const q_build = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'electronic-circuit' }),
        ...belts(10, 4, -0.5, -1.5),
        at(20, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(21, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        ...belts(30, 4, -0.5, 4.5),
    ], itemRef('electronic-circuit'));
    await openFile(JSON.stringify(q_build));
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    // In List view, clicking "2 questions" -> individual question entry leads straight to the Issues tab!
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    await click(header().getByRole('button', { name: /2 questions/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /lane 1 holds/i }), SLOW));
    await waitFor(() => expect(questionEl('lane-item:')).not.toBeNull(), SLOW);

    await click(header().getByRole('button', { name: 'Diagram' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="diagram"]')).not.toBeNull(), SLOW);
    await waitFor(() => expect(questionEl('lane-item:')).not.toBeNull(), SLOW);
    const before_diagram_click = saved();
    expect(questionEl('lane-item:')!.textContent).toContain('The Diagram only shows these.');
    // Attempting to click a suggestion inside LookOnly does not mutate the build
    const suggestion = within(questionEl('lane-item:')!).getByRole('button', { name: /Copper cable/i });
    await click(suggestion);
    expect(saved()).toEqual(before_diagram_click);
    // Entity link in the question heading still selects in Diagram
    await click(within(questionEl('lane-item:')!).getByRole('button', { name: 'Belt 1' }));
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Belt 1/ })).toBeTruthy(), SLOW);
});

it('links lowercase entity names in a real 61 gears/s refusal so each selects and centres its own entity, and links missing setpoint rate', async () => {
    // 61 gears/s needs 122 iron plates/s; lane 1 of turbo belt 1 brings at most 120/s -> C2 refusal names "belt 1" and "machine 1"
    skip_feasible_rate = true;
    const build = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        ...belts(10, 4, -0.5, -1.5),
        at(20, 'stack-inserter', 0.5, -0.5, { direction: 0 }),
        at(21, 'stack-inserter', 1.5, -0.5, { direction: 0 }),
        at(22, 'stack-inserter', 0.5, 3.5, { direction: 0 }),
        at(23, 'stack-inserter', 1.5, 3.5, { direction: 0 }),
        at(30, 'infinity-chest', 1.5, 4.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
        at(31, 'infinity-chest', 0.5, 4.5, { infinity_settings: { remove_unfiltered_items: true, filters: [] } }),
    ], itemRef('iron-gear-wheel'), 1, { items_per_second: 61, machines: { 1: { crafting_speed: 1000 } } });

    const editor = await openBuild(build);
    // Answer lane 1 as iron-plate and lane 2 as nothing, then run Generate so the real worker validates and returns the C2 refusal
    await act(async () => {
        editor().edit(setBeltAdditions(10, { lane_1: { item: itemRef('iron-plate'), lane_end: 'infinite' }, lane_2: { item: null } }));
    });
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    await click(generateButton());
    await waitFor(() => expect(issuesBox()?.textContent).toContain('lane 1 of belt 1'), SLOW);
    expect(issuesBox()!.textContent).toContain('machine 1');

    // Click "belt 1" -> selects Belt 1 and centres the camera on it
    await click(within(issuesBox()!).getByRole('button', { name: 'Belt 1' }));
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Belt 1/ })).toBeTruthy(), SLOW);
    const belt_camera = editor().picture()!.camera();

    // Return to the register/issues column, then click "machine 1" -> selects Machine 1 and centres the camera on it
    await act(async () => { editor().select([]); });
    await waitFor(() => expect(issuesBox()).not.toBeNull(), SLOW);
    await click(within(issuesBox()!).getByRole('button', { name: 'Machine 1' }));
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Machine 1/ })).toBeTruthy(), SLOW);
    const machine_camera = editor().picture()!.camera();
    expect(machine_camera.y).not.toBe(belt_camera.y);

    // Setting rate to 0 shows a clickable link to the setpoint rate field even though entities exist in the build
    await act(async () => { editor().select([]); });
    await waitFor(() => expect(issuesBox()).not.toBeNull(), SLOW);
    const rate_input = screen.getByLabelText('Items per Second');
    await act(async () => {
        fireEvent.change(rate_input, { target: { value: '0' } });
        fireEvent.blur(rate_input);
    });
    await waitFor(() => expect(within(issuesBox()!).getByRole('button', { name: /Items per Second/i })).toBeTruthy(), SLOW);
});

it('shows the copy-spacing warning for differing copies and ignored names for unknown mod entities', async () => {
    // 1. Two copies with differing tank requests -> unread:copy-offset warning
    const requests = (quality: string) => ({
        request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: 'iron-plate', quality, comparator: '=', count: 5 }] }] },
    });
    const differing_copies = buildFromEntities([
        ...belts(1, 20, 0.5, 0.5),
        at(31, 'bulk-inserter', 3.5, 1.5, { direction: 0 }),
        at(32, 'tank', 3.5, 3.5, requests('rare')),
        at(41, 'bulk-inserter', 13.5, 1.5, { direction: 0 }),
        at(42, 'tank', 13.5, 3.5, requests('normal')),
    ], null, 2);

    await openBuild(differing_copies);
    await waitFor(() => expect(within(issuesBox()!).getByRole('button', { name: /Show .*note/i })).toBeTruthy(), SLOW);
    await click(within(issuesBox()!).getByRole('button', { name: /Show .*note/i }));
    await waitFor(() => expect(issuesBox()!.textContent).toContain('The next copy stands 10 tiles east. Check Next copy stands in Configure.'), SLOW);

    // 2. Paste containing unknown mod entities -> Not read line names them
    const with_mod = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        ...belts(10, 4, -0.5, -1.5),
        at(20, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(21, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        ...belts(30, 4, -0.5, 4.5),
        at(60, 'a-mod-machine', 31.5, 1.5),
        at(61, 'a-mod-inserter', 35.5, 1.5),
    ], itemRef('iron-gear-wheel'));
    await openFile(JSON.stringify(with_mod));
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    const show_notes = await waitFor(() => within(issuesBox()!).queryByRole('button', { name: /Show .*note/i }), SLOW);
    if (show_notes !== null) await click(show_notes);
    await waitFor(() => expect(issuesBox()?.textContent).toContain('Not read:'), SLOW);
    expect(issuesBox()!.textContent).toContain('a-mod-machine');
    expect(issuesBox()!.textContent).toContain('a-mod-inserter');
});

it('distinguishes fine belt-conflict rates (1.001 vs 1.002) and keeps the chosen rate after rereading', async () => {
    const build = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        at(10, 'turbo-transport-belt', -0.5, -1.5, { direction: 4 }),
        at(12, 'turbo-transport-belt', 1.5, -1.5, { direction: 4 }),
        at(20, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(21, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        ...belts(30, 4, -0.5, 4.5),
    ], itemRef('iron-gear-wheel'));

    const editor = await openBuild(build);
    await act(async () => {
        editor().edit(setBeltAdditions(10, { lane_1: { item: itemRef('iron-plate'), supply_rate: 1.001 } }));
        editor().edit(setBeltAdditions(12, { lane_1: { item: itemRef('iron-plate'), supply_rate: 1.002 } }));
    });
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);

    // Join the two belts -> supply_rate conflict with two distinct buttons
    await act(async () => {
        editor().edit(placeEntities([{ name: 'turbo-transport-belt', position: { x: 0.5, y: -1.5 }, direction: 4 }]));
    });
    await waitFor(() => expect(questionEl('belt-addition:')).not.toBeNull(), SLOW);
    const conflict_card = questionEl('belt-addition:')!;
    expect(within(conflict_card).getByRole('button', { name: '1.001 a second' })).toBeTruthy();
    const pick_1002 = within(conflict_card).getByRole('button', { name: '1.002 a second' });
    await click(pick_1002);

    await waitFor(() => expect(questionEl('belt-addition:')).toBeNull(), SLOW);
    await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
    const belt_entity = editor().entityOf(10)!;
    const lane_1_rates = editor().facts.beltOf(belt_entity)?.lanes[0].stated.supply_rate;
    expect(lane_1_rates?.map(entry => entry.value)).toEqual([1.002]);
});

it('shows a stated stack-size contradiction on copper-cable-fast belt 18 lane 2, stops Generate, and links to its belt', async () => {
    const text = cableFastBlueprint.trim();
    const research = cableBuild().research;
    const inputs = { research, answers: {}, setpoint: { item: itemRef('copper-cable'), copies: 1 } };
    const imported = engine.importBlueprint(text, inputs, factorio_data);
    if (imported.kind === 'problem') throw new Error(imported.problem);
    const build = engine.layoutBuildOfPaste(text, inputs, imported, factorio_data, { items_per_second: 1 });
    if ('kind' in build) throw new Error(build.problem);

    const editor = await openBuild(build);
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);

    // State stacks of 4 on belt 18 lane 2 (fed only by fast-inserter) -> stated_contradictions stops Generate with a belt link
    await act(async () => {
        editor().edit(setBeltAdditions(18, { lane_2: { stack_size: 4 } }));
    });
    await waitFor(() => expect(issuesBox()?.textContent).toContain('Belt 2, lane 2 is stated with stacks of 4'), SLOW);
    expect(generateButton().disabled).toBe(true);

    // Clicking "Belt 2" in the problem selects Belt 2 and opens its settings
    await click(within(issuesBox()!).getByRole('button', { name: 'Belt 2' }));
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Belt 2/ })).toBeTruthy(), SLOW);

    // Clearing the contradiction re-enables Generate
    await act(async () => {
        editor().edit(setBeltAdditions(18, { lane_2: { stack_size: undefined } }));
    });
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
});

it('shows an unused-fuel note beside the picture for an electric machine while keeping Generate enabled', async () => {
    const text = cableFastBlueprint.trim();
    const research = cableBuild().research;
    const inputs = { research, answers: {}, setpoint: { item: itemRef('copper-cable'), copies: 1 } };
    const imported = engine.importBlueprint(text, inputs, factorio_data);
    if (imported.kind === 'problem') throw new Error(imported.problem);
    const build = engine.layoutBuildOfPaste(text, inputs, imported, factorio_data, { items_per_second: 1 });
    if ('kind' in build) throw new Error(build.problem);

    const machine = build.entities.find(entity => entity.kind === 'machine')!.entity_number;
    const editor = await openBuild(build);
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);

    await act(async () => {
        editor().edit(setEntityAdditions([machine], { fuel: itemRef('coal') }));
    });
    await waitFor(() => expect(page.layout?.read?.kind === 'read' && page.layout.read.stated.some(entry => entry.state === 'unused' && entry.field !== 'override_stack_size')).toBe(true), SLOW);
    expect(generateButton().disabled).toBe(false);
    const show_notes = within(issuesBox()!).queryByRole('button', { name: /Show .*note/i });
    if (show_notes !== null) await click(show_notes);
    await waitFor(() => expect(issuesBox()?.textContent).toContain('stated fuel is not used by this build.'), SLOW);
    expect(issuesBox()!.textContent).toContain('Machine 1');
});

it('shows the Items per Second problem in the bar when rate is 0 on a complete build', async () => {
    await openBuild(cableBuild());
    await waitFor(() => expect(header().getByText('Ready')).toBeTruthy(), SLOW);

    const rate_input = screen.getByLabelText('Items per Second');
    await act(async () => {
        fireEvent.change(rate_input, { target: { value: '0' } });
        fireEvent.blur(rate_input);
    });
    await waitFor(() => expect(generateButton().disabled).toBe(true), SLOW);
    expect(header().queryByText('Ready')).toBeNull();
    expect(header().getByText(/1 problem/i)).toBeTruthy();
});

it('moves focus from a bar problem or Generate to the setpoint field or issues panel in Layout and List', async () => {
    // 1. Rate too high (validation-issue with field_target: target-rate)
    const editor = await openBuild(cableBuild());
    await waitFor(() => expect(header().getByText('Ready')).toBeTruthy(), SLOW);
    const rate_input = screen.getByLabelText('Items per Second');
    await act(async () => {
        fireEvent.change(rate_input, { target: { value: '99999' } });
        fireEvent.blur(rate_input);
    });
    await waitFor(() => expect(header().getByText(/1 problem/i)).toBeTruthy(), SLOW);

    // Select an entity so settings are open, then click the bar problem -> focuses Items per Second
    const machine = editor().entities.find(entity => entity.kind === 'machine')!;
    await act(async () => { editor().select([machine.entity_number]); });
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Machine 1/ })).toBeTruthy(), SLOW);
    await click(header().getByRole('button', { name: /1 problem/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /more than the machines can make/i }), SLOW));
    await waitFor(() => expect(document.activeElement?.id).toBe('target-items-per-second'), SLOW);

    // Rate too high disables Generate; clicking the bar problem focuses Items per Second
    expect(generateButton().disabled).toBe(true);
    await click(header().getByRole('button', { name: /1 problem/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /more than the machines can make/i }), SLOW));
    await waitFor(() => expect(document.activeElement?.id).toBe('target-items-per-second'), SLOW);

    // In List view, click the bar problem -> switches to Layout and focuses Items per Second
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    await click(header().getByRole('button', { name: /1 problem/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /more than the machines can make/i }), SLOW));
    await waitFor(() => expect(document.activeElement?.id).toBe('target-items-per-second'), SLOW);

    // Machine without a recipe disables Generate and Check only; clicking the header problem focuses its settings
    const current_rate_input = document.getElementById('target-items-per-second')!;
    await act(async () => {
        fireEvent.change(current_rate_input, { target: { value: '1' } });
        fireEvent.blur(current_rate_input);
    });
    await waitFor(() => expect(header().getByText('Ready')).toBeTruthy(), SLOW);
    await act(async () => { editor().edit(setValues([machine.entity_number], { recipe: undefined })); });
    await waitFor(() => expect(header().getByText(/problem/i)).toBeTruthy(), SLOW);
    expect(generateButton().disabled).toBe(true);
    expect((header().getByText('Check only', { selector: 'button' }) as HTMLButtonElement).disabled).toBe(true);
    await click(header().getByRole('button', { name: /problem/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /Choose a recipe/i }), SLOW));
    await waitFor(() => expect(document.activeElement?.id).toBe('layout-settings'), SLOW);

    // 2. Refusal naming no entity (validation-issue with no field_target and no entity)
    const refusal_build = cableBuild();
    const realRead = worker;
    overrideRead = async query => {
        const res = await realRead({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (res.type !== 'answer') return null;
        return structuredClone(res.answer);
    };
    const origValidate = worker;
    worker = async request => {
        if (request.type === 'validate') {
            return {
                type: 'validation-failed',
                requestId: request.requestId,
                message: 'No clock can hold this build.',
                diagnostics: [{ kind: 'refusal', problems: ['The build cannot be scheduled.'] }],
            };
        }
        return origValidate(request);
    };
    try {
        await openFile(JSON.stringify(refusal_build));
        await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
        await click(generateButton());
        await waitFor(() => expect(header().getByText(/problem/i)).toBeTruthy(), SLOW);
        expect(generateButton().disabled).toBe(true);

        // In Layout with entity settings open, clicking the refusal focuses #layout-issues
        const m2 = editor().entities.find(entity => entity.kind === 'machine')!;
        await act(async () => { editor().select([m2.entity_number]); });
        await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Machine 1/ })).toBeTruthy(), SLOW);
        await click(header().getByRole('button', { name: /problem/i }));
        await click(await waitFor(() => screen.getByRole('button', { name: /cannot be scheduled/i }), SLOW));
        await waitFor(() => expect(document.activeElement?.id).toBe('layout-issues'), SLOW);

        // Check only is also disabled while a refusal stops the clock
        expect((header().getByText('Check only', { selector: 'button' }) as HTMLButtonElement).disabled).toBe(true);

        // In List view, clicking the refusal opens Issues tab and focuses #layout-issues
        await click(header().getByRole('button', { name: 'List' }));
        await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
        await click(header().getByRole('button', { name: /problem/i }));
        await click(await waitFor(() => screen.getByRole('button', { name: /cannot be scheduled/i }), SLOW));
        await waitFor(() => expect(document.activeElement?.id).toBe('layout-issues'), SLOW);
    } finally {
        worker = origValidate;
        overrideRead = null;
    }
});

it('moves the picture camera to an out-of-view entity named by a problem in the bar', async () => {
    const machine = cableBuild().entities.find(e => e.kind === 'machine')!;
    const editor = await openBuild(cableBuild());
    await act(async () => { editor().edit(setValues([machine.entity_number], { recipe: undefined })); });
    await waitFor(() => expect(header().getByText(/problem/i)).toBeTruthy(), SLOW);

    // Move camera far away so Machine 1 is out of view
    const far = { x: -5000, y: -5000, zoom: 2 };
    await act(async () => { editor().setCamera(far); });
    await waitFor(() => expect(editor().picture()!.camera().x).toBe(-5000), SLOW);

    await click(header().getByRole('button', { name: /problem/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /Choose a recipe for Machine 1/i }), SLOW));
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Machine 1/ })).toBeTruthy(), SLOW);
    await waitFor(() => expect(editor().picture()!.camera().x).not.toBe(-5000), SLOW);
});

it('shows open question words or a link to the question inside entity settings', async () => {
    const build = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'electronic-circuit' }),
        ...belts(10, 4, -0.5, -1.5),
        at(20, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(21, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        ...belts(30, 4, -0.5, 4.5),
    ], itemRef('electronic-circuit'));

    const editor = await openBuild(build);
    await waitFor(() => expect(questionEl('lane-item:')).not.toBeNull(), SLOW);

    // Select the belt with open lane-item questions
    await act(async () => { editor().select([10]); });
    const settings = await waitFor(() => screen.getByRole('region', { name: /Settings of Belt 1/ }), SLOW);
    expect(settings.textContent).toMatch(/open question/i);
    expect(within(settings).getAllByRole('button', { name: /Go to question/i }).length).toBeGreaterThan(0);
});

it('keeps focus visible and at the settled destination after answering questions in List and Layout', async () => {
    const outputBuild = () => buildFromEntities([
        at(1, 'assembling-machine-3', 3.5, 0.5, { recipe: 'iron-gear-wheel' }),
        ...belts(20, 4, 1.5, -2.5),
        at(2, 'stack-inserter', 3.5, -1.5, { direction: 0 }),
        at(3, 'stack-inserter', 5.5, 0.5, { direction: 12 }),
        at(4, 'turbo-transport-belt', 6.5, 0.5, { direction: 8 }),
        at(5, 'turbo-transport-belt', 5.5, 1.5, { direction: 4 }),
        at(6, 'turbo-transport-belt', 6.5, 1.5, { direction: 4 }),
        at(7, 'turbo-underground-belt', 7.5, 1.5, { direction: 4, type: 'input' }),
    ], itemRef('iron-gear-wheel'));
    const twoQuestionBuild = () => buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'electronic-circuit' }),
        ...belts(10, 4, -0.5, -1.5),
        at(20, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(21, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        ...belts(30, 4, -0.5, 4.5),
    ], itemRef('electronic-circuit'));

    // 1. Last question answered in List -> Issues: #layout-issues stays mounted and keeps focus at once and after the final read
    await openBuild(outputBuild());
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    // Non-blocking output-end question keeps Header Ready and Issues tab unbadged
    await click(screen.getByRole('button', { name: 'Issues' }));
    await waitFor(() => expect(questionEl('output-end:')).not.toBeNull(), SLOW);
    const list_issues = issuesBox()!;
    const rules = [...document.styleSheets].flatMap(sheet => {
        try { return [...sheet.cssRules].map(rule => rule.cssText); } catch { return []; }
    }).join('\n');
    const cls = [...list_issues.classList].find(name => rules.includes(`.${name}:focus`));
    expect(cls).toBeDefined();
    expect(rules).toMatch(new RegExp(`\\.${cls}:focus\\s*\\{[^}]*(?:outline:\\s*2px solid|outline-width:\\s*2px)`));

    let release!: () => void;
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    const list_keep = within(questionEl('output-end:')!).getByRole('button', { name: 'Keep default' });
    await act(async () => { list_keep.focus(); });
    await click(list_keep);
    // Right after answer (while reading)
    expect(document.activeElement).toBe(list_issues);
    expect(document.activeElement).not.toBe(document.body);
    beforeRead = async () => {};
    await act(async () => { release(); });
    await waitFor(() => expect(issuesBox()?.textContent).toContain('No open questions, problems or notes.'), SLOW);
    // After final read: exact same #layout-issues element stays focused
    expect(issuesBox()).toBe(list_issues);
    expect(document.activeElement).toBe(list_issues);
    expect(document.activeElement).not.toBe(document.body);

    // 2. Last question answered in Layout: #layout-issues at once, picture after final read
    cleanup();
    await openBuild(outputBuild());
    await waitFor(() => expect(questionEl('output-end:')).not.toBeNull(), SLOW);
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    const layout_keep = within(questionEl('output-end:')!).getByRole('button', { name: 'Keep default' });
    await act(async () => { layout_keep.focus(); });
    await click(layout_keep);
    expect(document.activeElement?.id).toBe('layout-issues');
    beforeRead = async () => {};
    await act(async () => { release(); });
    await waitFor(() => expect(issuesBox()).toBeNull(), SLOW);
    expect(document.activeElement?.matches('[data-route-diagram]')).toBe(true);

    // 3. One of two questions answered in Layout -> stays on #layout-issues at once and after read
    cleanup();
    await openBuild(twoQuestionBuild());
    await waitFor(() => expect(document.querySelector('[data-layout-question="lane-item:10:1"]')).not.toBeNull(), SLOW);
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    const first_btn = within(document.querySelector<HTMLElement>('[data-layout-question="lane-item:10:1"]')!).getByRole('button', { name: /Copper cable/i });
    await act(async () => { first_btn.focus(); });
    await click(first_btn);
    expect(document.activeElement?.id).toBe('layout-issues');
    beforeRead = async () => {};
    await act(async () => { release(); });
    await waitFor(() => expect(document.querySelector('[data-layout-updating]')).toBeNull(), SLOW);
    // After final read (wait until still mounted if anything remains, else picture)
    if (issuesBox() !== null) expect(document.activeElement?.id).toBe('layout-issues');
    else expect(document.activeElement?.matches('[data-route-diagram]')).toBe(true);

    // 4. One of two questions answered in List -> stays on #layout-issues at once and after read
    cleanup();
    await openBuild(buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'electronic-circuit' }),
        ...belts(10, 4, -0.5, -1.5),
        at(20, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
        at(21, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
        ...belts(30, 4, -0.5, 4.5),
        at(40, 'electric-mining-drill', 15.5, 1.5, { direction: 8 }),
        at(41, 'steel-chest', 15.5, 3.5),
    ], itemRef('electronic-circuit')));
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    await click(screen.getByRole('button', { name: /Issues \(\d+\)/ }));
    await waitFor(() => expect(document.querySelector('[data-layout-question="lane-item:10:1"]')).not.toBeNull(), SLOW);
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    const list_first_btn = within(document.querySelector<HTMLElement>('[data-layout-question="lane-item:10:1"]')!).getByRole('button', { name: /Copper cable/i });
    await act(async () => { list_first_btn.focus(); });
    await click(list_first_btn);
    expect(document.activeElement?.id).toBe('layout-issues');
    beforeRead = async () => {};
    await act(async () => { release(); });
    await waitFor(() => expect(document.querySelector('[data-layout-updating]')).toBeNull(), SLOW);
    expect(document.activeElement?.id).toBe('layout-issues');

    // 5. Answer after which only notes remain -> stays on #layout-issues at once and after read
    cleanup();
    await openBuild(buildFromEntities([
        at(1, 'assembling-machine-3', 3.5, 0.5, { recipe: 'iron-gear-wheel' }),
        ...belts(20, 4, 1.5, -2.5),
        at(2, 'stack-inserter', 3.5, -1.5, { direction: 0 }),
        at(3, 'stack-inserter', 5.5, 0.5, { direction: 12 }),
        at(4, 'turbo-transport-belt', 6.5, 0.5, { direction: 8 }),
        at(5, 'turbo-transport-belt', 5.5, 1.5, { direction: 4 }),
        at(6, 'turbo-transport-belt', 6.5, 1.5, { direction: 4 }),
        at(7, 'turbo-underground-belt', 7.5, 1.5, { direction: 4, type: 'input' }),
        // Ground-pickup inserter leaves a non-blocking note after output-end is answered
        at(80, 'bulk-inserter', 25.5, 25.5, { direction: 0 }),
    ], itemRef('iron-gear-wheel')));
    await waitFor(() => expect(questionEl('output-end:')).not.toBeNull(), SLOW);
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    const note_keep = within(questionEl('output-end:')!).getByRole('button', { name: 'Keep default' });
    await act(async () => { note_keep.focus(); });
    await click(note_keep);
    expect(document.activeElement?.id).toBe('layout-issues');
    beforeRead = async () => {};
    await act(async () => { release(); });
    await waitFor(() => expect(document.querySelector('[data-layout-updating]')).toBeNull(), SLOW);
    expect(document.querySelector('[data-ground-notes]')).not.toBeNull();
    expect(document.activeElement?.id).toBe('layout-issues');

    // 6. User moves to the rate field before the read comes in -> focus stays on the rate field
    cleanup();
    await openBuild(outputBuild());
    await waitFor(() => expect(questionEl('output-end:')).not.toBeNull(), SLOW);
    beforeRead = () => new Promise<void>(resolve => { release = resolve; });
    const move_keep = within(questionEl('output-end:')!).getByRole('button', { name: 'Keep default' });
    await act(async () => { move_keep.focus(); });
    await click(move_keep);
    expect(document.activeElement?.id).toBe('layout-issues');
    const rate_input = screen.getByLabelText('Items per Second');
    await act(async () => { rate_input.focus(); });
    beforeRead = async () => {};
    await act(async () => { release(); });
    await waitFor(() => expect(issuesBox()).toBeNull(), SLOW);
    expect(document.activeElement).toBe(rate_input);
});

it('moves the camera to an offscreen machine when clicking a circuit-recipe problem in Layout and List', async () => {
    const machine = cableBuild().entities.find(e => e.kind === 'machine')!;
    const wired = withRecord(withCircuits(cableBuild(), machine.entity_number, ['recipe']), machine.entity_number, { recipe: undefined });
    const editor = await openBuild(wired);
    await waitFor(() => expect(questionEl('circuit-recipe:')).not.toBeNull(), SLOW);

    // Layout view: pan away, click circuit-recipe problem -> focuses its question card AND moves camera
    await act(async () => { editor().setCamera({ x: -5000, y: -5000, zoom: 2 }); });
    await waitFor(() => expect(editor().picture()!.camera().x).toBe(-5000), SLOW);
    await click(header().getByRole('button', { name: /question/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /recipe from the circuit network/i }), SLOW));
    await waitFor(() => expect(document.activeElement?.getAttribute('data-layout-question')).toMatch(/^circuit-recipe:/), SLOW);
    await waitFor(() => expect(editor().picture()!.camera().x).not.toBe(-5000), SLOW);

    // List view: pan away, click circuit-recipe problem -> opens Issues, focuses its question card AND moves camera
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    await act(async () => { editor().setCamera({ x: -5000, y: -5000, zoom: 2 }); });
    await waitFor(() => expect(editor().picture()!.camera().x).toBe(-5000), SLOW);
    await click(header().getByRole('button', { name: /question/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /recipe from the circuit network/i }), SLOW));
    await waitFor(() => expect(document.activeElement?.getAttribute('data-layout-question')).toMatch(/^circuit-recipe:/), SLOW);
    await waitFor(() => expect(editor().picture()!.camera().x).not.toBe(-5000), SLOW);
});

it('expands the questions page so Go to question reaches a question beyond the first page', async () => {
    // Three separated electronic-circuit machines with unfed belts -> 6+ lane-item questions (> QUESTIONS_PAGE = 5)
    const entities: Record<string, unknown>[] = [];
    for (let i = 0; i < 3; i++) {
        const dx = i * 12;
        const base = i * 100;
        entities.push(
            at(base + 1, 'assembling-machine-3', dx + 1.5, 1.5, { recipe: 'electronic-circuit' }),
            ...belts(base + 10, 4, dx - 0.5, -1.5),
            at(base + 20, 'bulk-inserter', dx + 1.5, -0.5, { direction: 0 }),
            at(base + 21, 'bulk-inserter', dx + 1.5, 3.5, { direction: 0 }),
            ...belts(base + 30, 4, dx - 0.5, 4.5),
        );
    }
    const build = buildFromEntities(entities, itemRef('electronic-circuit'));
    const editor = await openBuild(build);
    await waitFor(() => expect(document.querySelectorAll('[data-layout-question]').length).toBe(5), SLOW);

    const scroll_calls: Element[] = [];
    Element.prototype.scrollIntoView = function () { scroll_calls.push(this); };
    // Select the last machine's unfed input belt (its question is beyond index 4)
    await act(async () => { editor().select([210]); });
    const settings = await waitFor(() => screen.getByRole('region', { name: /Settings of Belt/ }), SLOW);
    const links = within(settings).getAllByRole('button', { name: /Go to question/i });
    await click(links.at(-1)!);
    await waitFor(() => expect(document.querySelectorAll('[data-layout-question]').length).toBeGreaterThan(5), SLOW);
    await waitFor(() => expect(document.activeElement?.hasAttribute('data-layout-question')).toBe(true), SLOW);
    expect(scroll_calls.at(-1)).toBe(document.activeElement);
});

it('keeps entity settings open and focused when clicking bar problems for a missing inserter, a chest, and an inserter refusal in Layout and List', async () => {
    // 1. Missing inserter (coverage) on Machine 1
    const missing_inserter = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        at(2, 'stack-inserter', 1.5, 3.5, { direction: 0 }),
        at(3, 'steel-chest', 1.5, 4.5),
    ], itemRef('iron-gear-wheel'));
    await openBuild(missing_inserter);
    await waitFor(() => expect(header().getByText(/problem/i)).toBeTruthy(), SLOW);

    // Layout: clicking missing-input-inserter bar problem keeps Machine 1 settings open and focused
    await click(header().getByRole('button', { name: /problem/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /has no source of iron plate/i }), SLOW));
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Machine 1/ })).toBeTruthy(), SLOW);
    expect(document.activeElement?.id).toBe('layout-settings');

    // List: same
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    await click(header().getByRole('button', { name: /problem/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /has no source of iron plate/i }), SLOW));
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Machine 1/ })).toBeTruthy(), SLOW);
    expect(document.activeElement?.id).toBe('layout-settings');

    // 2. Output chest issue (chest) on an infinity chest with remove_unfiltered_items: false
    const chest_build = buildFromEntities([
        at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
        at(2, 'requester-chest', 1.5, -1.5, { request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', count: 100 }] }] } }),
        at(3, 'stack-inserter', 1.5, -0.5, { direction: 0 }),
        at(4, 'stack-inserter', 1.5, 3.5, { direction: 0 }),
        at(5, 'infinity-chest', 1.5, 4.5, { infinity_settings: { remove_unfiltered_items: false, filters: [] } }),
    ], itemRef('iron-gear-wheel'));
    cleanup();
    await openBuild(chest_build);
    await waitFor(() => expect(header().getByText(/problem/i)).toBeTruthy(), SLOW);

    await click(header().getByRole('button', { name: /problem/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /Chest|infinity|removal|remove/i }), SLOW));
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Chest/ })).toBeTruthy(), SLOW);
    expect(document.activeElement?.id).toBe('layout-settings');

    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    await click(header().getByRole('button', { name: /problem/i }));
    await click(await waitFor(() => screen.getByRole('button', { name: /Chest|infinity|removal|remove/i }), SLOW));
    await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Chest/ })).toBeTruthy(), SLOW);
    expect(document.activeElement?.id).toBe('layout-settings');

    // 3. Inserter refusal (validation-issue naming an inserter)
    const origValidate = worker;
    worker = async request => {
        if (request.type === 'validate') {
            return {
                type: 'validation-failed',
                requestId: request.requestId,
                message: 'Inserter refusal.',
                diagnostics: [{ kind: 'inserters', ids: [1], message: 'Inserter 1 cannot hold this rate.' }],
            };
        }
        return origValidate(request);
    };
    try {
        cleanup();
        await openBuild(cableBuild());
        await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
        await click(generateButton());
        await waitFor(() => expect(header().getByText(/problem/i)).toBeTruthy(), SLOW);

        await click(header().getByRole('button', { name: /problem/i }));
        await click(await waitFor(() => screen.getByRole('button', { name: /Inserter 1 cannot hold/i }), SLOW));
        await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Inserter 1/ })).toBeTruthy(), SLOW);
        expect(document.activeElement?.id).toBe('layout-settings');

        await click(header().getByRole('button', { name: 'List' }));
        await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
        await click(header().getByRole('button', { name: /problem/i }));
        await click(await waitFor(() => screen.getByRole('button', { name: /Inserter 1 cannot hold/i }), SLOW));
        await waitFor(() => expect(screen.getByRole('region', { name: /Settings of Inserter 1/ })).toBeTruthy(), SLOW);
        expect(document.activeElement?.id).toBe('layout-settings');
    } finally {
        worker = origValidate;
    }
});

it('surfaces a retryable failure instead of Ready when inserter-coverage rejects, and retries on Generate', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const no_output_gear = buildFromEntities([
        at(1, 'requester-chest', 0.5, -2.5, { request_filters: { sections: [{ index: 1, active: true, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', count: 100 }] }] } }),
        at(2, 'stack-inserter', 0.5, -1.5, { direction: 0 }),
        at(3, 'assembling-machine-3', 0.5, 0.5, { recipe: 'iron-gear-wheel' }),
    ], itemRef('iron-gear-wheel'));
    let fail_coverage = true;
    const origWorker = worker;
    worker = async request => {
        if (request.type === 'query' && request.query.kind === 'inserter-coverage' && fail_coverage) {
            return { type: 'query-failed', requestId: request.requestId, message: 'coverage worker failed' };
        }
        return origWorker(request);
    };
    try {
        await openBuild(no_output_gear);
        await waitFor(() => expect(header().getByText('1 problem')).toBeTruthy(), SLOW);
        expect(header().queryByText('Ready')).toBeNull();
        expect(screen.getByText('Connections could not be checked. Press Generate to try again.')).toBeTruthy();
        expect(generateButton().disabled).toBe(false);
        expect((header().getByText('Check only', { selector: 'button' }) as HTMLButtonElement).disabled).toBe(true);

        // Retry while coverage still fails -> the second failure shows the error text
        await click(generateButton());
        await waitFor(() => expect(screen.getByText('Connections could not be checked: coverage worker failed. Press Generate to try again.')).toBeTruthy(), SLOW);

        // Allow the retried coverage query to succeed -> Generate retries coverage and surfaces the missing output inserter
        fail_coverage = false;
        await click(generateButton());
        await waitFor(() => expect(screen.getByText(/has no inserter taking iron gear wheel out/i)).toBeTruthy(), SLOW);
        expect(header().getByText('1 problem')).toBeTruthy();
        expect(generateButton().disabled).toBe(true);

        // Even with an excessive setpoint rate, failed coverage keeps Generate enabled to retry only coverage, then leaves the rate blocking Generate
        fail_coverage = true;
        let validate_calls = 0;
        worker = async request => {
            if (request.type === 'validate') validate_calls++;
            if (request.type === 'query' && request.query.kind === 'inserter-coverage' && fail_coverage) {
                return { type: 'query-failed', requestId: request.requestId, message: 'coverage worker failed' };
            }
            return origWorker(request);
        };
        const high_rate = cableBuild();
        high_rate.setpoint = { ...high_rate.setpoint!, items_per_second: 99999 };
        cleanup();
        await openBuild(high_rate);
        await waitFor(() => expect(screen.getByText('Connections could not be checked. Press Generate to try again.')).toBeTruthy(), SLOW);
        expect(generateButton().disabled).toBe(false);

        fail_coverage = false;
        await click(generateButton());
        await waitFor(() => expect(screen.queryByText('Connections could not be checked. Press Generate to try again.')).toBeNull(), SLOW);
        expect(validate_calls).toBe(0);
        expect(generateButton().disabled).toBe(true);

        // In the Form view, a failed coverage query never intercepts Check only or Generate
        fail_coverage = true;
        const form_build = {
            format: 2,
            setpoint: { item: { name: 'iron-gear-wheel', quality: 'normal' }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' }, prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 }],
            chests: [
                { id: 1, type: 'infinity-chest', item_filter: [{ item_name: { name: 'iron-plate', quality: 'normal' }, request_count: 200 }], remove_unfiltered_items: false },
                { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
            ],
            belts: [],
            inserters: [
                { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16 },
                { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, stack_size: 16 },
            ],
        };
        await openFile(JSON.stringify(form_build));
        await waitFor(() => expect(document.querySelector('[data-layout-editor]')).toBeNull(), SLOW);
        // Wait for the debounced coverage query (200 ms) to reject
        await new Promise(resolve => setTimeout(resolve, 300));
        await click(header().getByText('Check only', { selector: 'button' }));
        await waitFor(() => expect(validate_calls).toBe(1), SLOW);
    } finally {
        worker = origWorker;
        err.mockRestore();
    }
});

it('keeps Updating until target-rate-max settles, and flags a chosen section that does not make the setpoint item', async () => {
    let releaseMax!: () => void;
    let hold_max = true;
    const origWorker = worker;
    worker = async request => {
        if (request.type === 'query' && request.query.kind === 'target-rate-max' && hold_max) {
            await new Promise<void>(resolve => { releaseMax = resolve; });
        }
        return origWorker(request);
    };
    try {
        await openBuild(cableBuild());
        await waitFor(() => expect(releaseMax).toBeDefined(), SLOW);
        expect(header().getByText('Updating…')).toBeTruthy();
        expect(header().queryByText('Ready')).toBeNull();
        expect(generateButton().disabled).toBe(true);

        hold_max = false;
        await act(async () => { releaseMax(); });
        await waitFor(() => expect(header().getByText('Ready')).toBeTruthy(), SLOW);
        expect(generateButton().disabled).toBe(false);

        const wrong_section = cableBuild();
        const machine = wrong_section.entities.find(e => e.kind === 'machine')!;
        wrong_section.section = { entities: [machine.entity_number] };
        wrong_section.setpoint = { ...wrong_section.setpoint!, item: itemRef('transport-belt') };
        cleanup();
        await openBuild(wrong_section);
        await waitFor(() => expect(screen.getByText('No machine makes Transport belt. Choose another item in Setpoint.')).toBeTruthy(), SLOW);
        expect(header().getByText('1 problem')).toBeTruthy();
        expect(header().queryByText('Ready')).toBeNull();
        expect(generateButton().disabled).toBe(true);

        // Two-product machine (jellynut-processing) with non-counted output selected: show schema refusal, never "No machine makes Jellynut seed"
        const jelly_build = buildFromEntities([
            at(1, 'requester-chest', 0.5, -2.5, { request_filters: { sections: [{ index: 1, active: true, filters: [{ index: 1, name: 'jellynut', quality: 'normal', comparator: '=', count: 100 }] }] } }),
            at(2, 'stack-inserter', 0.5, -1.5, { direction: 0 }),
            at(3, 'assembling-machine-3', 0.5, 0.5, { recipe: 'jellynut-processing' }),
            at(4, 'stack-inserter', 0.5, 2.5, { direction: 0, use_filters: true, filters: [{ index: 1, name: 'jelly', quality: 'normal', comparator: '=' }] }),
            at(5, 'steel-chest', 0.5, 3.5),
            at(6, 'stack-inserter', 1.5, 2.5, { direction: 0, use_filters: true, filters: [{ index: 1, name: 'jellynut-seed', quality: 'normal', comparator: '=' }] }),
            at(7, 'steel-chest', 1.5, 3.5),
        ], itemRef('jellynut-seed'));
        cleanup();
        await openBuild(jelly_build);
        await waitFor(() => expect(within(issuesBox()!).getByText('Jellynut seed is not counted yet; choose Jelly')).toBeTruthy(), SLOW);
        expect(issuesBox()!.textContent).not.toContain('No machine makes Jellynut seed');
        expect(header().getByText('1 problem')).toBeTruthy();
        expect(header().queryByText('Ready')).toBeNull();
        expect(generateButton().disabled).toBe(true);

        // Real section switch: gear assembler + ice-melting chemical plant, switch to ice-melting keeping Iron gear wheel
        const two_sections = buildFromEntities([
            at(1, 'requester-chest', 0.5, -2.5, { request_filters: { sections: [{ index: 1, active: true, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', count: 100 }] }] } }),
            at(2, 'stack-inserter', 0.5, -1.5, { direction: 0 }),
            at(3, 'assembling-machine-3', 0.5, 0.5, { recipe: 'iron-gear-wheel' }),
            at(4, 'stack-inserter', 0.5, 2.5, { direction: 0 }),
            at(5, 'steel-chest', 0.5, 3.5),
            at(11, 'requester-chest', 10.5, -2.5, { request_filters: { sections: [{ index: 1, active: true, filters: [{ index: 1, name: 'ice', quality: 'normal', comparator: '=', count: 100 }] }] } }),
            at(12, 'stack-inserter', 10.5, -1.5, { direction: 0 }),
            at(13, 'chemical-plant', 10.5, 0.5, { recipe: 'ice-melting' }),
        ], itemRef('iron-gear-wheel'));
        cleanup();
        await openBuild(two_sections);
        await waitFor(() => expect(screen.getByRole('combobox', { name: 'Section to clock' })).toBeTruthy(), SLOW);
        await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Section to clock' })); });
        const options = await waitFor(() => screen.getAllByRole('option'), SLOW);
        await click(options.find(option => /Section 2/i.test(option.textContent ?? ''))!);
        await waitFor(() => expect(within(issuesBox()!).getByText(/Ice melting has no output a setpoint can count; choose another item, or another section in Section to clock\./i)).toBeTruthy(), SLOW);
        expect(header().getByText('1 problem')).toBeTruthy();
        expect(header().queryByText('Ready')).toBeNull();
        expect(generateButton().disabled).toBe(true);
    } finally {
        worker = origWorker;
    }
});

it('re-waits on a late coverage query when Generate is pressed without asking twice, and shows Ready when the late answer arrives', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const late_timers = new Map<ReturnType<typeof setTimeout>, () => void>();
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        if (typeof fn === 'function' && (ms === 30_000 || ms === 30_200)) {
            const id = realSetTimeout(() => {}, 60_000);
            late_timers.set(id, () => fn(...args));
            return id;
        }
        return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((id: ReturnType<typeof setTimeout>) => {
        late_timers.delete(id);
        realClearTimeout(id);
    }) as typeof clearTimeout);
    let coverage_calls = 0;
    let releaseCoverage!: () => void;
    const origWorker = worker;
    try {
        await openPage();
        worker = async request => {
            if (request.type === 'query' && request.query.kind === 'inserter-coverage') {
                coverage_calls++;
                await new Promise<void>(resolve => { releaseCoverage = resolve; });
            }
            return origWorker(request);
        };
        await openFile(JSON.stringify(cableBuild()));
        await waitFor(() => expect(page.layout?.build.entities.length).toBeGreaterThan(0), SLOW);
        await waitFor(() => expect(page.layout?.read?.kind).toBe('read'), SLOW);
        await waitFor(() => expect(coverage_calls).toBe(1), SLOW);
        await waitFor(() => expect(late_timers.size).toBeGreaterThanOrEqual(1), SLOW);
        await act(async () => {
            const pending = [...late_timers.values()];
            late_timers.clear();
            for (const fire of pending) fire();
        });
        await waitFor(() => expect(screen.getByText('Connections could not be checked. Press Generate to try again.')).toBeTruthy(), SLOW);
        expect(generateButton().disabled).toBe(false);

        await click(generateButton());
        await waitFor(() => expect(header().getByText('Updating…')).toBeTruthy(), SLOW);
        expect(coverage_calls).toBe(1);
        expect(generateButton().disabled).toBe(true);

        await act(async () => { releaseCoverage(); });
        await waitFor(() => expect(header().getByText('Ready')).toBeTruthy(), SLOW);
        expect(coverage_calls).toBe(1);
        expect(generateButton().disabled).toBe(false);
    } finally {
        worker = origWorker;
        err.mockRestore();
    }
});

/** Opens the Setpoint Item picker, checks that "Made by this build" is the first selected tab, picks `item_name`, and clicks Apply. */
async function pickSetpointFromBuild(item_name: string) {
    const field = await waitFor(() => screen.getByRole('button', { name: TARGET_ITEM_NAME }), SLOW);
    await click(field);
    const picker = await waitFor(() => screen.getByRole('dialog'), SLOW);
    const tabs = within(picker).getAllByRole('tab');
    expect(tabs[0].getAttribute('aria-label')).toBe('Made by this build');
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    await click(within(picker).getByRole('button', { name: item_name }));
    await click(within(picker).getByRole('button', { name: 'Apply' }));
}

it('asks the circuit-recipe question with the blueprint recipe offered first and leaves an empty setpoint empty until chosen (one machine and circuit-only)', async () => {
    const bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949958139904,
            entities: [
                at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'copper-cable', control_behavior: { set_recipe: true } }),
                at(2, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
                at(3, 'infinity-chest', 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: 'copper-plate', quality: 'normal', count: 100, mode: 'exactly' }], remove_unfiltered_items: false } }),
                at(4, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
                at(5, 'infinity-chest', 1.5, 4.5, { infinity_settings: { filters: [], remove_unfiltered_items: true } }),
                at(6, 'constant-combinator', 5.5, 1.5),
            ],
            wires: [[1, 1, 6, 1]],
        },
    };
    const blueprint_text = `0${deflateSync(Buffer.from(JSON.stringify(bp))).toString('base64')}`;
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(blueprint_text);

    await openPage();
    await click(header().getByText('Paste from Factorio'));

    // Opens with the existing circuit-recipe question, never "The build is not complete" and never takes the recipe silently
    await waitFor(() => expect(questionEl('circuit-recipe:')).not.toBeNull(), SLOW);
    expect(issuesBox()?.textContent).not.toContain('The build is not complete');
    expect(generateButton().disabled).toBe(true);
    const card = questionEl('circuit-recipe:')!;
    expect(within(card).getByRole('button', { name: 'Machine 1' })).toBeDefined();
    expect(card.textContent).toContain('The circuit sets this machine’s recipe in game. Choose a fixed recipe for the clock.');
    // The blueprint's recipe is offered first as an immediate suggestion and in the picker's first tab
    const offered_button = within(card).getByRole('button', { name: 'Copper cable' });
    await click(within(card).getByRole('button', { name: /Machine 1 recipe/i }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: /Choose a recipe for Machine 1 recipe/i }), SLOW);
    const tabs = within(dialog).getAllByRole('tab');
    expect(tabs[0].getAttribute('aria-label')).toBe('Found in the blueprint');
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(within(dialog).getByRole('button', { name: 'Copper cable' })).toBeDefined();
    await click(within(dialog).getByRole('button', { name: 'Cancel recipe selection' }));

    // Answering states only the recipe: setpoint stays empty, the page names the missing setpoint item, and choosing it turns Generate on
    await click(offered_button);
    await waitFor(() => expect(questionEl('circuit-recipe:')).toBeNull(), SLOW);
    expect(saved().setpoint.item).toBeNull();
    expect(saved().entities.find(entity => entity.entity_number === 1)).toMatchObject({
        recipe: 'copper-cable',
        circuit_set: { recipe: { name: 'copper-cable', quality: 'normal' } },
    });
    await waitFor(() => expect(issuesBox()?.textContent).toContain('Set the item in Setpoint'), SLOW);
    expect(issuesBox()?.textContent).not.toContain('The build is not complete');
    expect(generateButton().disabled).toBe(true);

    await pickSetpointFromBuild('Copper cable');
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    expect(saved().setpoint.item).toEqual(itemRef('copper-cable'));

    // Circuit-only machine acts as on master: no blueprint suggestion, empty setpoint stays empty until chosen
    cleanup();
    const circuit_only_bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949958139904,
            entities: [
                at(1, 'assembling-machine-3', 1.5, 1.5, { control_behavior: { set_recipe: true } }),
                ...bp.blueprint.entities.slice(1),
            ],
            wires: [[1, 1, 6, 1]],
        },
    };
    const circuit_only_text = `0${deflateSync(Buffer.from(JSON.stringify(circuit_only_bp))).toString('base64')}`;
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(circuit_only_text);

    await openPage();
    await click(header().getByText('Paste from Factorio'));
    await waitFor(() => expect(questionEl('circuit-recipe:')).not.toBeNull(), SLOW);
    const circuit_card = questionEl('circuit-recipe:')!;
    expect(within(circuit_card).queryByRole('button', { name: 'Copper cable' })).toBeNull();
    await click(within(circuit_card).getByRole('button', { name: /Machine 1 recipe/i }));
    const search = await waitFor(() => screen.getByLabelText('Search recipes'), SLOW);
    await act(async () => {
        fireEvent.change(search, { target: { value: 'copper-cable' } });
        fireEvent.keyDown(search, { key: 'Enter' });
    });
    await waitFor(() => expect(questionEl('circuit-recipe:')).toBeNull(), SLOW);
    expect(saved().setpoint.item).toBeNull();
    expect(saved().entities.find(entity => entity.entity_number === 1)).toMatchObject({
        circuit_set: { recipe: { name: 'copper-cable', quality: 'normal' } },
    });
    await waitFor(() => expect(issuesBox()?.textContent).toContain('Set the item in Setpoint'), SLOW);
    await pickSetpointFromBuild('Copper cable');
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
});

it('leaves empty setpoint empty after answering two same-product dual-recipe machines (by question and by settings) and preserves a chosen setpoint item', async () => {
    const pair_bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949958139904,
            entities: [
                at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'copper-cable', control_behavior: { set_recipe: true } }),
                at(3, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
                at(4, 'infinity-chest', 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: 'copper-plate', quality: 'normal', count: 100, mode: 'exactly' }], remove_unfiltered_items: false } }),
                at(5, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
                at(6, 'infinity-chest', 1.5, 4.5, { infinity_settings: { filters: [], remove_unfiltered_items: true } }),
                at(2, 'assembling-machine-3', 7.5, 1.5, { recipe: 'copper-cable', control_behavior: { set_recipe: true } }),
                at(7, 'bulk-inserter', 7.5, -0.5, { direction: 0 }),
                at(8, 'infinity-chest', 7.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: 'copper-plate', quality: 'normal', count: 100, mode: 'exactly' }], remove_unfiltered_items: false } }),
                at(9, 'bulk-inserter', 7.5, 3.5, { direction: 0 }),
                at(10, 'infinity-chest', 7.5, 4.5, { infinity_settings: { filters: [], remove_unfiltered_items: true } }),
                at(20, 'constant-combinator', 4.5, 1.5),
            ],
            wires: [[1, 1, 20, 1], [2, 1, 20, 1]],
        },
    };
    const pair_text = `0${deflateSync(Buffer.from(JSON.stringify(pair_bp))).toString('base64')}`;
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(pair_text);

    await openPage();
    await click(header().getByText('Paste from Factorio'));
    await waitFor(() => expect(questionEl('circuit-recipe:1')).not.toBeNull(), SLOW);
    expect(questionEl('circuit-recipe:2')).not.toBeNull();
    expect(generateButton().disabled).toBe(true);

    // Answer Machine 1 via question and Machine 2 via machine settings: setpoint stays empty after both
    await click(within(questionEl('circuit-recipe:1')!).getByRole('button', { name: 'Copper cable' }));
    await waitFor(() => expect(questionEl('circuit-recipe:1')).toBeNull(), SLOW);
    expect(saved().setpoint.item).toBeNull();
    await click(within(questionEl('circuit-recipe:2')!).getByRole('button', { name: 'Machine 2' }));
    const settings_recipe = await waitFor(() => screen.getByRole('button', { name: 'Recipe' }), SLOW);
    await click(settings_recipe);
    const settings_dialog = await waitFor(() => screen.getByRole('dialog', { name: /Choose a recipe for Recipe/i }), SLOW);
    expect(within(settings_dialog).getAllByRole('tab')[0].getAttribute('aria-label')).toBe('Found in the blueprint');
    await click(within(settings_dialog).getByRole('button', { name: 'Copper cable' }));
    await click(within(settings_dialog).getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(saved().entities.find(entity => entity.entity_number === 2)).toMatchObject({
        recipe: 'copper-cable',
        circuit_set: { recipe: { name: 'copper-cable', quality: 'normal' } },
    }), SLOW);
    expect(saved().setpoint.item).toBeNull();
    expect(generateButton().disabled).toBe(true);
    await click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(issuesBox()?.textContent).toContain('Set the item in Setpoint'), SLOW);
    expect(issuesBox()?.textContent).not.toContain('The build is not complete');

    await pickSetpointFromBuild('Copper cable');
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    expect(saved().setpoint.item).toEqual(itemRef('copper-cable'));

    // An item chosen before answering the remaining question stays set
    cleanup();
    await openPage();
    await click(header().getByText('Paste from Factorio'));
    await waitFor(() => expect(questionEl('circuit-recipe:1')).not.toBeNull(), SLOW);
    await click(within(questionEl('circuit-recipe:1')!).getByRole('button', { name: 'Copper cable' }));
    await waitFor(() => expect(questionEl('circuit-recipe:1')).toBeNull(), SLOW);
    await pickSetpointFromBuild('Copper cable');
    expect(saved().setpoint.item).toEqual(itemRef('copper-cable'));
    await click(within(questionEl('circuit-recipe:2')!).getByRole('button', { name: 'Copper cable' }));
    await waitFor(() => expect(questionEl('circuit-recipe:2')).toBeNull(), SLOW);
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
    expect(saved().setpoint.item).toEqual(itemRef('copper-cable'));
});

it('handles a dual-recipe gears to transport belts chain in both answer orders and offers Transport belt in Made by this build', async () => {
    const chain_bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949958139904,
            entities: [
                at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel', control_behavior: { set_recipe: true } }),
                at(11, 'infinity-chest', 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 50, mode: 'at-least' }] } }),
                at(12, 'fast-inserter', 1.5, -0.5, { direction: 0 }),
                at(13, 'fast-inserter', 1.5, 3.5, { direction: 0 }),
                at(2, 'assembling-machine-2', 4.5, 7.5, { recipe: 'transport-belt', control_behavior: { set_recipe: true } }),
                at(21, 'infinity-chest', 4.5, 10.5, { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 50, mode: 'at-least' }] } }),
                at(22, 'fast-inserter', 4.5, 9.5, { direction: 8 }),
                at(23, 'fast-inserter', 4.5, 5.5, { direction: 0 }),
                at(24, 'fast-inserter', 6.5, 7.5, { direction: 12 }),
                at(25, 'steel-chest', 7.5, 7.5),
                ...[0.5, 1.5, 2.5, 3.5, 4.5, 5.5].map((x, index) => at(30 + index, 'fast-transport-belt', x, 4.5, { direction: 4 })),
                at(40, 'constant-combinator', 7.5, 1.5),
            ],
            wires: [[1, 1, 40, 1], [2, 1, 40, 1]],
        },
    };
    const chain_text = `0${deflateSync(Buffer.from(JSON.stringify(chain_bp))).toString('base64')}`;
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(chain_text);

    for (const order of [[1, 2], [2, 1]] as const) {
        cleanup();
        await openPage();
        await click(header().getByText('Paste from Factorio'));
        await waitFor(() => expect(questionEl('circuit-recipe:1')).not.toBeNull(), SLOW);
        expect(questionEl('circuit-recipe:2')).not.toBeNull();
        expect(generateButton().disabled).toBe(true);

        const label_of: Record<1 | 2, string> = { 1: 'Iron gear wheel', 2: 'Transport belt' };
        for (const entity_number of order) {
            const key = `circuit-recipe:${entity_number}`;
            await click(within(questionEl(key)!).getByRole('button', { name: label_of[entity_number] }));
            await waitFor(() => expect(questionEl(key)).toBeNull(), SLOW);
            expect(saved().setpoint.item).toBeNull();
            expect(generateButton().disabled).toBe(true);
        }

        await waitFor(() => expect(issuesBox()?.textContent).toContain('Set the item in Setpoint'), SLOW);
        expect(issuesBox()?.textContent).not.toContain('The build is not complete');
        await pickSetpointFromBuild('Transport belt');
        await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
        expect(saved().setpoint.item).toEqual(itemRef('transport-belt'));
    }
});

it('surfaces the machine and reason at panel level instead of only "The build is not complete" for a lone recycler or crusher', async () => {
    const recycler_bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949958139904,
            entities: [at(1, 'recycler', 1, 2)],
        },
    };
    const recycler_text = `0${deflateSync(Buffer.from(JSON.stringify(recycler_bp))).toString('base64')}`;
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(recycler_text);

    await openPage();
    await click(header().getByText('Paste from Factorio'));
    await waitFor(() => expect(issuesBox()?.textContent).toContain('its results go into nothing the site reads.'), SLOW);
    expect(issuesBox()?.textContent).not.toContain('The build is not complete');
    expect(within(issuesBox()!).getByRole('button', { name: 'Machine 1' })).toBeDefined();

    cleanup();
    const crusher_bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949958139904,
            entities: [at(1, 'crusher', 1, 1.5, { recipe: 'carbonic-asteroid-crushing' })],
        },
    };
    const crusher_text = `0${deflateSync(Buffer.from(JSON.stringify(crusher_bp))).toString('base64')}`;
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(crusher_text);

    await openPage();
    await click(header().getByText('Paste from Factorio'));
    await waitFor(() => expect(issuesBox()?.textContent).toContain('a crusher: left out, as the site makes no clock for it.'), SLOW);
    expect(issuesBox()?.textContent).not.toContain('The build is not complete');
    expect(within(issuesBox()!).getByRole('button', { name: 'Crusher' })).toBeDefined();

    // Two crushers and nothing else: both are reachable from Problems and neither falls into collapsed notes
    cleanup();
    const two_crushers_bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949958139904,
            entities: [
                at(1, 'crusher', 1, 1.5, { recipe: 'carbonic-asteroid-crushing' }),
                at(2, 'crusher', 6, 1.5, { recipe: 'carbonic-asteroid-crushing' }),
            ],
        },
    };
    const two_crushers_text = `0${deflateSync(Buffer.from(JSON.stringify(two_crushers_bp))).toString('base64')}`;
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(two_crushers_text);

    await openPage();
    await click(header().getByText('Paste from Factorio'));
    await waitFor(() => expect(within(issuesBox()!).getAllByRole('button', { name: 'Crusher' })).toHaveLength(2), SLOW);
    expect(within(issuesBox()!).queryByRole('button', { name: /Show .*note/i })).toBeNull();
});

it('leaves a wired crusher out without a recipe question beside an ordinary machine so Generate stays on (with or without a saved recipe)', async () => {
    for (const saved_recipe of ['carbonic-asteroid-crushing', undefined] as const) {
        cleanup();
        const bp = {
            blueprint: {
                item: 'blueprint',
                version: 562949958139904,
                entities: [
                    at(1, 'assembling-machine-3', 1.5, 1.5, { recipe: 'copper-cable' }),
                    at(2, 'bulk-inserter', 1.5, -0.5, { direction: 0 }),
                    at(3, 'infinity-chest', 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: 'copper-plate', quality: 'normal', count: 100, mode: 'exactly' }], remove_unfiltered_items: false } }),
                    at(4, 'bulk-inserter', 1.5, 3.5, { direction: 0 }),
                    at(5, 'infinity-chest', 1.5, 4.5, { infinity_settings: { filters: [], remove_unfiltered_items: true } }),
                    at(10, 'crusher', 8, 1.5, { control_behavior: { set_recipe: true }, ...(saved_recipe !== undefined && { recipe: saved_recipe }) }),
                    at(11, 'constant-combinator', 11.5, 1.5),
                ],
                wires: [[10, 1, 11, 1]],
            },
        };
        const text = `0${deflateSync(Buffer.from(JSON.stringify(bp))).toString('base64')}`;
        vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(text);

        await openPage();
        await click(header().getByText('Paste from Factorio'));
        await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
        expect(questionEl('circuit-recipe:')).toBeNull();
        const show_notes = await waitFor(() => within(issuesBox()!).getByRole('button', { name: /Show .*note/i }), SLOW);
        await click(show_notes);
        await waitFor(() => expect(issuesBox()?.textContent).toContain('Crusher: not read: a circuit wire sets its recipe, so the site cannot tell what it makes.'), SLOW);
    }
});

it('lets an independent section generate while another machine has an open circuit-recipe question, and keeps the question listed', async () => {
    const bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949958139904,
            entities: [
                // Section 1: independent copper-cable assembler
                at(2, 'infinity-chest', 0.5, -2.5, { infinity_settings: { filters: [{ index: 1, name: 'copper-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                at(3, 'bulk-inserter', 0.5, -1.5, { direction: 0 }),
                at(1, 'assembling-machine-3', 0.5, 0.5, { recipe: 'copper-cable' }),
                at(4, 'bulk-inserter', 0.5, 2.5, { direction: 0 }),
                at(5, 'steel-chest', 0.5, 3.5),
                // Section 2: iron-gear-wheel assembler connected through chest 14 to wired machine 20
                at(11, 'infinity-chest', 20.5, -2.5, { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                at(12, 'bulk-inserter', 20.5, -1.5, { direction: 0 }),
                at(10, 'assembling-machine-3', 20.5, 0.5, { recipe: 'iron-gear-wheel' }),
                at(13, 'bulk-inserter', 20.5, 2.5, { direction: 0 }),
                at(14, 'steel-chest', 20.5, 3.5),
                at(22, 'bulk-inserter', 20.5, 4.5, { direction: 0 }),
                at(20, 'assembling-machine-3', 20.5, 6.5, { recipe: 'transport-belt', control_behavior: { set_recipe: true } }),
                at(21, 'constant-combinator', 24.5, 6.5),
            ],
            wires: [[20, 1, 21, 1]],
        },
    };
    const text = `0${deflateSync(Buffer.from(JSON.stringify(bp))).toString('base64')}`;
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(text);

    await openPage();
    await click(header().getByText('Paste from Factorio'));

    // Whole build stays blocked by machine 20's open circuit-recipe question
    await waitFor(() => expect(questionEl('circuit-recipe:20')).not.toBeNull(), SLOW);
    expect(questionEl('circuit-recipe:20')!.dataset.blocking).toBe('true');
    expect(generateButton().disabled).toBe(true);

    // Choose Section 1 (Copper cable): Generate turns on, question stays listed and marked non-blocking
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Section to clock' })).toBeTruthy(), SLOW);
    await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Section to clock' })); });
    const options = await waitFor(() => screen.getAllByRole('option'), SLOW);
    await click(options.find(option => /Section 1/i.test(option.textContent ?? ''))!);

    await waitFor(() => expect(questionEl('circuit-recipe:20')?.dataset.blocking).toBe('false'), SLOW);
    expect(questionEl('circuit-recipe:20')!.textContent).toContain('Outside section');
    expect(questionEl('circuit-recipe:20')!.textContent).toContain('Outside the chosen section. Does not stop Generate.');
    if (saved().setpoint.item === null) await pickSetpointFromBuild('Copper cable');
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);

    // Turning on "Lane rates at target" settles while only an outside-section question is open
    await click(screen.getByRole('button', { name: 'Layers' }));
    const rates_switch = await screen.findByRole('checkbox', { name: 'Lane rates at target' });
    await click(rates_switch);
    fireEvent.keyDown(rates_switch, { key: 'Escape' });
    await waitFor(() => expect(document.querySelector('[data-belt-rates-scope]')?.textContent).toBe('Lane rates at target · no belts in build'), SLOW);
    expect(document.querySelector('[data-belt-rates-error]')).toBeNull();

    await click(generateButton());
    await waitFor(() => expect(document.querySelector('[data-clock-name]')).not.toBeNull(), SLOW);

    // Return to Configure and choose Section 2 (holds machine 20): question blocks again, Generate turns off, and lane rates notice reports open questions
    await click(screen.getByRole('button', { name: 'Configure' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Section to clock' })).toBeTruthy(), SLOW);
    await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Section to clock' })); });
    const options2 = await waitFor(() => screen.getAllByRole('option'), SLOW);
    await click(options2.find(option => /Section 2/i.test(option.textContent ?? ''))!);

    await waitFor(() => expect(questionEl('circuit-recipe:20')?.dataset.blocking).toBe('true'), SLOW);
    expect(questionEl('circuit-recipe:20')!.textContent).toContain('can affect the chosen section');
    expect(generateButton().disabled).toBe(true);
    await waitFor(() => expect(document.querySelector('[data-belt-rates-error]')?.textContent).toContain('answer open questions first'), SLOW);
});

it('shows a non-blocking shared-supply note naming left-out machines on a shared input belt and none on an independent section', async () => {
    const bp = {
        blueprint: {
            item: 'blueprint',
            version: 562949958139904,
            entities: [
                // Shared input belt 101..110 fed with iron-plate
                ...Array.from({ length: 10 }, (_, i) => at(101 + i, 'turbo-transport-belt', 0.5 + i, 0.5, { direction: 4 })),
                at(90, 'infinity-chest', 0.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                at(91, 'bulk-inserter', 0.5, -0.5, { direction: 0 }),
                // Section 1: iron-gear-wheel machine taking from belt 101
                at(11, 'bulk-inserter', 2.5, 1.5, { direction: 0 }),
                at(10, 'assembling-machine-3', 2.5, 3.5, { recipe: 'iron-gear-wheel' }),
                at(12, 'bulk-inserter', 2.5, 5.5, { direction: 0 }),
                at(14, 'steel-chest', 2.5, 6.5),
                // Section 2: iron-stick machine taking downstream from the same belt 101
                at(21, 'bulk-inserter', 7.5, 1.5, { direction: 0 }),
                at(20, 'assembling-machine-3', 7.5, 3.5, { recipe: 'iron-stick' }),
                at(22, 'bulk-inserter', 7.5, 5.5, { direction: 0 }),
                at(24, 'steel-chest', 7.5, 6.5),
                // Section 3: independent copper-cable machine on its own chest supply
                at(30, 'infinity-chest', 20.5, -2.5, { infinity_settings: { filters: [{ index: 1, name: 'copper-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                at(31, 'bulk-inserter', 20.5, -1.5, { direction: 0 }),
                at(32, 'assembling-machine-3', 20.5, 0.5, { recipe: 'copper-cable' }),
                at(33, 'bulk-inserter', 20.5, 2.5, { direction: 0 }),
                at(34, 'steel-chest', 20.5, 3.5),
            ],
        },
    };
    const text = `0${deflateSync(Buffer.from(JSON.stringify(bp))).toString('base64')}`;
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(text);

    await openPage();
    await click(header().getByText('Paste from Factorio'));

    // Whole build has no shared-supply note
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Section to clock' })).toBeTruthy(), SLOW);
    expect(document.querySelector('[data-layout-issue^="shared-supply:"]')).toBeNull();

    // Choose Section 1 (Iron gear wheel): shows shared-supply note naming the left-out machine, Generate stays on
    await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Section to clock' })); });
    const options1 = await waitFor(() => screen.getAllByRole('option'), SLOW);
    await click(options1.find(option => /Iron gear wheel/i.test(option.textContent ?? ''))!);

    const note = await waitFor(() => {
        const el = document.querySelector('[data-layout-issue^="shared-supply:"]');
        expect(el).not.toBeNull();
        return el as HTMLElement;
    }, SLOW);
    expect(note.textContent).toBe('Belt 1: Machine 2 also takes from this belt and is left out. The clock assumes this section gets all it needs.');
    expect(within(note).getByRole('button', { name: 'Belt 1' })).toBeDefined();
    expect(within(note).getByRole('button', { name: 'Machine 2' })).toBeDefined();
    if (saved().setpoint.item === null) await pickSetpointFromBuild('Iron gear wheel');
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);

    // Choose Section 3 (Copper cable, independent): shared-supply note disappears
    await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Section to clock' })); });
    const options2 = await waitFor(() => screen.getAllByRole('option'), SLOW);
    await click(options2.find(option => /Copper cable/i.test(option.textContent ?? ''))!);

    await waitFor(() => expect(document.querySelector('[data-layout-issue^="shared-supply:"]')).toBeNull(), SLOW);
    if (saved().setpoint.item?.name !== 'copper-cable') {
        await click(await waitFor(() => screen.getByRole('button', { name: TARGET_ITEM_NAME }), SLOW));
        const picker = await waitFor(() => screen.getByRole('dialog'), SLOW);
        await click(within(picker).getByRole('tab', { name: 'Made by this build' }));
        await click(within(picker).getByRole('button', { name: 'Copper cable' }));
        await click(within(picker).getByRole('button', { name: 'Apply' }));
    }
    await waitFor(() => expect(generateButton().disabled).toBe(false), SLOW);
});
