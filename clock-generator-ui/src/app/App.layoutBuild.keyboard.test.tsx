// @vitest-environment happy-dom
import { deflateSync } from 'node:zlib';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import type * as Configuration from '@/features/configuration';
import { EDITOR_PARTS, useEditor, type Editor, type EditorPart } from '@/features/layout-editor';
import { pageWidth } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import { pointerHits } from '@/test/pointerHits';
import { recordingContext } from '@/test/routeScenes';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

vi.setConfig({ testTimeout: 30_000 });
const { build: cableBuild, factorio_data } = cableLayout(engine);
const SLOW = { timeout: 10_000 };

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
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
        const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (response.type !== 'answer') throw new Error((response as { message: string }).message);
        return structuredClone(response.answer);
    },
    createSimulationWorker: () => ({
        onmessage: null, onerror: null, terminate() {}, postMessage(message: WorkerRequest) {
            if (message.type === 'initialize') queueMicrotask(() => (this.onmessage as ((e: { data: WorkerResponse }) => void) | null)?.({ data: { type: 'initialized' } }));
        },
    }),
    loadFactorioData: async () => '{}',
}));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({ entries: () => [], put: () => {}, setPick: async () => {} }), readShownMarker: () => null, writeShownMarker: () => {},
} }));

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
const picture = () => document.querySelector<HTMLElement>('[data-route-diagram]')!;
const spoken = () => {
    const id = picture().getAttribute('aria-describedby')!.split(' ')[0];
    return document.getElementById(id)?.textContent ?? '';
};
const guide = () => {
    const id = picture().getAttribute('aria-describedby')!.split(' ')[1];
    return document.getElementById(id)?.textContent ?? '';
};
const press = (target: Element, key: string, more: object = {}) => act(async () => { fireEvent.keyDown(target, { key, ...more }); });
const saved = () => JSON.parse(localStorage.getItem(buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!)) ?? '{}') as LayoutBuild;

function buildFromEntities(entities: Record<string, unknown>[], setpoint_item: ReturnType<typeof itemRef> | null = null): LayoutBuild {
    const text = `0${deflateSync(Buffer.from(JSON.stringify({ blueprint: { item: 'blueprint', version: 562949958139904, entities } }))).toString('base64')}`;
    const research = cableBuild().research;
    const inputs = { research, answers: {}, setpoint: { ...(setpoint_item && { item: setpoint_item }), copies: 1 } };
    const imported = engine.importBlueprint(text, inputs, factorio_data);
    if (imported.kind === 'problem') throw new Error(imported.problem);
    const built = engine.layoutBuildOfPaste(text, inputs, imported, factorio_data, { items_per_second: 1 });
    if ('kind' in built) throw new Error(built.problem);
    return built;
}

async function openBuild(build: LayoutBuild) {
    let now!: Editor;
    const Spy = () => { now = useEditor(); return null; };
    withPart({ overlays: [{ key: 'spy', content: Spy }] });
    render(<MessageProvider><App /></MessageProvider>);
    await waitFor(() => header().getByText('Paste from Factorio'), SLOW);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => { fireEvent.change(input, { target: { files: [new File([JSON.stringify(build)], 'build.json')] } }); });
    await waitFor(() => expect(build.entities.length === 0 ? page.layout?.read !== null : page.layout?.read?.kind === 'read'), SLOW);
    return () => now;
}

it('lists keyboard shortcuts in a dialog via button and ?, names Q and Tab in the picture guide', async () => {
    await openBuild(cableBuild());
    expect(guide()).toContain('Press ? for all keys.');
    expect(guide()).toContain('Tab leaves the picture.');
    expect(document.querySelectorAll('[role="application"]')).toHaveLength(1);

    // Toolbar button opens the list including Q
    await click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Keyboard shortcuts' }), SLOW);
    expect(dialog.textContent).toContain('Copy what is under the pointer, else the selection; put away what is in hand');
    expect(dialog.textContent).toContain('Tab / Shift+Tab');
    await click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull(), SLOW);

    // ? toggles the dialog only when focus is in the picture
    await press(document.body, '?', { shiftKey: true });
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
    await act(async () => { picture().focus(); });
    await press(picture(), '?', { shiftKey: true });
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy(), SLOW);
});

it('scopes new and editing keys to the picture while leaving text fields, pickers, dialogs and Alt alone', async () => {
    const editor = await openBuild(cableBuild());
    const machine = editor().entities.find(entity => entity.kind === 'machine')!;
    await act(async () => { editor().select([machine.entity_number]); });
    const before = saved();

    // Outside the picture, m/c/f/e/Delete/Backspace/? do nothing
    for (const [key, more] of [['m'], ['c'], ['f'], ['e'], ['Delete'], ['Backspace'], ['?', { shiftKey: true }]] as const) {
        await press(document.body, key, more);
    }
    expect(editor().tool).toBeNull();
    expect(saved()).toEqual(before);
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();

    // Inside a combobox picker or with Alt held, no layout key runs
    const picker = document.body.appendChild(document.createElement('div'));
    picker.setAttribute('role', 'combobox');
    picker.tabIndex = 0;
    picker.focus();
    for (const key of ['r', 'q', 'm', 'c', 'f', 'e']) await press(picker, key);
    picker.remove();
    await act(async () => { picture().focus(); });
    await press(picture(), 'f', { altKey: true });
    await press(picture(), 'r', { altKey: true });
    expect(editor().tool).toBeNull();
    expect(saved()).toEqual(before);

    // In the picture, Shift+R turns selection counter-clockwise when no tool is in hand
    const inserter = editor().entities.find(entity => entity.kind === 'inserter')!;
    const before_dir = inserter.placed.direction ?? 0;
    await act(async () => { editor().select([inserter.entity_number]); });
    await press(picture(), 'R', { shiftKey: true });
    await waitFor(() => expect(editor().entityOf(inserter.entity_number)?.placed.direction ?? 0).toBe(((before_dir - 4) % 16 + 16) % 16), SLOW);

    // In the picture, E focuses settings for the selected entity with a visible focus rule
    await press(picture(), 'e');
    await waitFor(() => expect(document.activeElement?.id).toBe('layout-settings'), SLOW);
    const rules = [...document.styleSheets].flatMap(sheet => {
        try { return [...sheet.cssRules].map(rule => rule.cssText); } catch { return []; }
    }).join('\n');
    const settings_class = [...document.getElementById('layout-settings')!.classList].find(name => rules.includes(`.${name}:focus`));
    expect(settings_class).toBeDefined();
    expect(rules).toMatch(new RegExp(`\\.${settings_class}:focus\\s*\\{[^}]*(?:outline:\\s*2px solid|outline-width:\\s*2px)`));
});

it('draws a belt with a corner using keyboard alone as one Undo step, cancels with Escape, and avoids per-tile spam', async () => {
    const empty = emptyLayoutForm(cableBuild().research)._layout!.build;
    const editor = await openBuild(empty);

    // Pick Transport belt via Add entity -> Belts -> Transport belt (focus moves to picture)
    await click(screen.getByRole('button', { name: 'Belts' }));
    await click(screen.getByRole('button', { name: 'Transport belt' }));
    await waitFor(() => expect(editor().tool).toBe('place:transport-belt'), SLOW);
    await waitFor(() => expect(document.activeElement).toBe(picture()), SLOW);

    // Move cursor rapidly across tiles with no immediate per-tile announcement
    vi.useFakeTimers();
    try {
        await press(picture(), 'ArrowRight');
        await press(picture(), 'ArrowRight');
        await press(picture(), 'ArrowRight');
        expect(spoken()).toBe('');
        await act(async () => { vi.advanceTimersByTime(300); });
        expect(spoken()).not.toBe('');
    } finally {
        vi.useRealTimers();
    }

    // Start belt drag -> move 2 right, turn clockwise (R) to go down, move 2 down -> Escape cancels drag (keeps belt in hand)
    await press(picture(), 'Enter');
    expect(spoken()).toContain('Belt started');
    await press(picture(), 'ArrowRight');
    await press(picture(), 'ArrowRight');
    await press(picture(), 'r');
    expect(spoken()).toContain('Facing');
    await press(picture(), 'ArrowDown');
    await press(picture(), 'Escape');
    expect(spoken()).toBe('Belt cancelled');
    expect(editor().tool).toBe('place:transport-belt');
    expect(editor().entities).toHaveLength(0);

    // Start again, draw an L-shape, press Enter to place -> ONE edit, ONE Undo
    await press(picture(), 'Enter');
    await press(picture(), 'ArrowRight');
    await press(picture(), 'ArrowRight');
    await press(picture(), 'r');
    await press(picture(), 'ArrowDown');
    await press(picture(), 'ArrowDown');
    await press(picture(), 'Enter');
    expect(editor().entities.length).toBeGreaterThanOrEqual(4);
    expect(spoken()).toMatch(/belts drawn/);

    await act(async () => { editor().undo(); });
    await waitFor(() => expect(editor().entities).toHaveLength(0), SLOW);
    // Focus stays on the picture, never lost to body
    expect(document.activeElement).toBe(picture());

    // Second Escape puts belt away
    await press(picture(), 'Escape');
    expect(editor().tool).toBeNull();
});

it('keeps focus alive after removing an entity from the picture and reaches every entity with arrows including isolated and between-machine entities', async () => {
    // Machine 1 (top), Inserter 1 (between), Machine 2 (bottom), and Steel chest 1 far away to the east
    const build = buildFromEntities([
        { entity_number: 1, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 2, name: 'stack-inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 3, name: 'assembling-machine-3', position: { x: 1.5, y: 5.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 4, name: 'steel-chest', position: { x: 40.5, y: 3.5 } },
    ], itemRef('iron-gear-wheel'));

    const editor = await openBuild(build);
    await act(async () => { picture().focus(); });

    // Walk down to reach Machine 1, Inserter 1 between the machines, and Machine 2
    const seen_arrows = new Set<string>();
    for (let i = 0; i < 4; i++) {
        await press(picture(), 'ArrowDown');
        seen_arrows.add(spoken());
    }
    // Walk right -> reaches the lone chest far away at x=40.5
    await press(picture(), 'ArrowRight');
    seen_arrows.add(spoken());
    for (const name of ['Machine 1', 'Inserter 1', 'Machine 2', 'Chest 1']) {
        expect([...seen_arrows].some(label => label.includes(name)), `expected ${name} in ${[...seen_arrows].join(' | ')}`).toBe(true);
    }

    // PageDown and PageUp together visit every entity in the build
    const visited = new Set<string>();
    for (const key of ['PageDown', 'PageUp']) for (let i = 0; i < 6; i++) {
        await press(picture(), key);
        visited.add(spoken());
    }
    for (const name of ['Machine 1', 'Inserter 1', 'Machine 2', 'Chest 1']) {
        expect([...visited].some(label => label.includes(name))).toBe(true);
    }

    // Select and delete with Delete key -> entity removed, focus stays on picture (never body)
    await press(picture(), 'Enter');
    expect(editor().selection.size).toBe(1);
    const before_count = editor().entities.length;
    await press(picture(), 'Delete');
    await waitFor(() => expect(editor().entities).toHaveLength(before_count - 1), SLOW);
    expect(document.activeElement).toBe(picture());

    // Undo restores it and keeps focus on the picture
    await act(async () => { editor().undo(); });
    await waitFor(() => expect(editor().entities).toHaveLength(before_count), SLOW);
    expect(document.activeElement).toBe(picture());
});

it('undoes and redoes layout edits with Ctrl/Cmd+Z and Ctrl+Shift+Z / Ctrl+Y, turns held inserters and groups with R/Shift+R, suppresses turn announcement on refusal, and opens shortcuts with ? in List', async () => {
    const build = buildFromEntities([
        { entity_number: 1, name: 'steel-chest', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'steel-chest', position: { x: 2.5, y: 0.5 } },
        // Rotating [1, 2] around (1.5, 0.5) moves them to (1.5, -0.5) and (1.5, 1.5); chest 3 blocks the rotated footprint
        { entity_number: 3, name: 'steel-chest', position: { x: 1.5, y: -0.5 } },
    ]);
    const editor = await openBuild(build);
    await act(async () => { picture().focus(); });

    // Refused Shift+R on two chests must NOT announce "2 entities turned"
    await act(async () => { editor().select([1, 2]); });
    await press(picture(), 'R', { shiftKey: true });
    await waitFor(() => expect(spoken()).not.toContain('entities turned'), SLOW);
    expect(editor().entityOf(1)?.placed.position).toEqual({ x: 0.5, y: 0.5 });

    // Delete chest 3, then Ctrl+Z restores it, Ctrl+Shift+Z redoes, Cmd+Z restores, Ctrl+Y redoes
    await act(async () => { editor().select([3]); });
    await press(picture(), 'Delete');
    await waitFor(() => expect(editor().entities).toHaveLength(2), SLOW);
    await press(picture(), 'z', { ctrlKey: true });
    await waitFor(() => expect(editor().entities).toHaveLength(3), SLOW);
    await press(picture(), 'z', { ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(editor().entities).toHaveLength(2), SLOW);
    await press(picture(), 'z', { metaKey: true });
    await waitFor(() => expect(editor().entities).toHaveLength(3), SLOW);
    await press(picture(), 'y', { ctrlKey: true });
    await waitFor(() => expect(editor().entities).toHaveLength(2), SLOW);

    // Held Move group turns CW/CCW with R / Shift+R and announces
    await act(async () => { editor().select([1, 2]); });
    await press(picture(), 'm');
    await waitFor(() => expect(editor().tool).toBe('move'), SLOW);
    await press(picture(), 'r');
    expect(spoken()).toBe('Turned clockwise');
    await press(picture(), 'R', { shiftKey: true });
    expect(spoken()).toBe('Turned counter-clockwise');
    await press(picture(), 'Escape');

    // Held inserter turns CW/CCW with R / Shift+R and announces facing
    await click(screen.getByRole('button', { name: 'Add entity' }));
    await click(screen.getByRole('button', { name: 'Inserters' }));
    await click(screen.getByRole('button', { name: 'Stack inserter' }));
    await waitFor(() => expect(editor().tool).toBe('place:stack-inserter'), SLOW);
    await press(picture(), 'r');
    expect(spoken()).toBe('Facing east');
    await press(picture(), 'R', { shiftKey: true });
    expect(spoken()).toBe('Facing north');
    await press(picture(), 'Escape');

    // ? opens keyboard shortcuts dialog in List view too
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    await act(async () => { picture().focus(); });
    await press(picture(), '?', { shiftKey: true });
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy(), SLOW);
});

it('moves the ring to the nearest entity on Delete, speaks one combined message, returns to restored entity on Undo, and says empty when none remain', async () => {
    const build = buildFromEntities([
        { entity_number: 1, name: 'steel-chest', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'steel-chest', position: { x: 20.5, y: 0.5 } },
        { entity_number: 3, name: 'steel-chest', position: { x: 22.5, y: 0.5 } },
    ]);
    const editor = await openBuild(build);
    await act(async () => { picture().focus(); });

    // Walk to chest 2 (middle, at x=20.5), select and delete it
    await press(picture(), 'ArrowRight'); // focuses chest 1 (x=0.5)
    await press(picture(), 'ArrowRight'); // focuses chest 2 (x=20.5)
    expect(spoken()).toContain('Chest 2');
    await press(picture(), 'Enter');
    const before_camera = editor().picture()!.camera();
    await press(picture(), 'Delete');
    await waitFor(() => expect(editor().entities).toHaveLength(2), SLOW);

    // One combined announcement naming the nearest remaining entity (Chest 3, Steel chest), nothing selected, no jump to top-left Chest 1
    expect(editor().selection.size).toBe(0);
    expect(spoken()).toBe('1 entity removed, Chest 3, Steel chest');
    expect(editor().picture()!.camera()).toEqual(before_camera);

    // Undo restores Chest 2 and puts the ring back on it
    await press(picture(), 'z', { ctrlKey: true });
    await waitFor(() => expect(editor().entities).toHaveLength(3), SLOW);
    await press(picture(), 'ArrowRight'); // from restored Chest 2 (20.5) -> Chest 3 (22.5)
    expect(spoken()).toContain('Chest 3');

    // Deleting the last remaining entity keeps focus on the picture and says the build is empty
    await act(async () => { editor().select([1, 2, 3]); });
    await press(picture(), 'Delete');
    await waitFor(() => expect(editor().entities).toHaveLength(0), SLOW);
    expect(document.activeElement).toBe(picture());
    expect(spoken()).toBe('3 entities removed, the build is empty');
});

it('moves focus from disabled toolbar buttons (Remove, Undo, Redo) to the picture while keeping focus on buttons that stay enabled', async () => {
    const build = buildFromEntities([
        { entity_number: 1, name: 'steel-chest', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'steel-chest', position: { x: 4.5, y: 0.5 } },
    ]);
    const editor = await openBuild(build);
    const toolbar = within(screen.getByRole('toolbar', { name: 'Edit the layout' }));

    // Select chest 1 -> click Remove via keyboard (focus on Remove, press Enter): Remove becomes disabled -> focus goes to picture
    await act(async () => { editor().select([1]); });
    const remove_btn = toolbar.getByRole<HTMLButtonElement>('button', { name: 'Remove' });
    await act(async () => { remove_btn.focus(); });
    await click(remove_btn);
    await waitFor(() => expect(editor().entities).toHaveLength(1), SLOW);
    expect(remove_btn.disabled).toBe(true);
    expect(document.activeElement).toBe(picture());

    // Only 1 edit on stack -> Undo becomes disabled -> focus goes to picture
    const undo_btn = toolbar.getByRole<HTMLButtonElement>('button', { name: 'Undo' });
    await act(async () => { undo_btn.focus(); });
    await click(undo_btn);
    await waitFor(() => expect(editor().entities).toHaveLength(2), SLOW);
    expect(undo_btn.disabled).toBe(true);
    expect(document.activeElement).toBe(picture());

    // Redo becomes disabled -> focus goes to picture
    const redo_btn = toolbar.getByRole<HTMLButtonElement>('button', { name: 'Redo' });
    await act(async () => { redo_btn.focus(); });
    await click(redo_btn);
    await waitFor(() => expect(editor().entities).toHaveLength(1), SLOW);
    expect(redo_btn.disabled).toBe(true);
    expect(document.activeElement).toBe(picture());

    // With 2 edits on stack, Undo stays enabled -> focus stays on Undo
    await act(async () => { editor().select([2]); });
    await click(toolbar.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(editor().entities).toHaveLength(0), SLOW);
    await act(async () => { undo_btn.focus(); });
    await click(undo_btn);
    await waitFor(() => expect(editor().entities).toHaveLength(1), SLOW);
    expect(undo_btn.disabled).toBe(false);
    expect(document.activeElement).toBe(undo_btn);
});

it('speaks the blocking reason when belt steps under 250 ms stop on an obstacle, and Clear after stepping off it', async () => {
    // A 6-tile wall of chests at x=2..7 exceeds underground belt reach so dragging to x=7 or x=8 is blocked
    const build = buildFromEntities([2, 3, 4, 5, 6, 7].map((x, index) => ({
        entity_number: index + 1, name: 'steel-chest', position: { x: x + 0.5, y: 0.5 },
    })));
    const editor = await openBuild(build);
    await click(screen.getByRole('button', { name: 'Add entity' }));
    await click(screen.getByRole('button', { name: 'Belts' }));
    await click(screen.getByRole('button', { name: 'Transport belt' }));
    await waitFor(() => expect(editor().tool).toBe('place:transport-belt'), SLOW);
    await waitFor(() => expect(document.activeElement).toBe(picture()), SLOW);

    vi.useFakeTimers();
    try {
        // Cursor starts centered on wall (5, 0); step left to (0, 0) and start belt drag
        for (let i = 0; i < 6; i++) await press(picture(), 'ArrowLeft');
        await press(picture(), 'Enter');
        // Rapid steps across the wall (<250 ms apart): second step cancels first timer while still blocked
        for (let i = 0; i < 7; i++) {
            await press(picture(), 'ArrowRight');
            await act(async () => { vi.advanceTimersByTime(50); });
        }
        await press(picture(), 'ArrowRight');
        await act(async () => { vi.advanceTimersByTime(300); });
        expect(spoken()).toMatch(/No exit in reach|stands in the way/i);

        // Step back off the wall to a clear tile (1, 0) and pause -> Clear is spoken
        for (let i = 0; i < 7; i++) await press(picture(), 'ArrowLeft');
        await act(async () => { vi.advanceTimersByTime(300); });
        expect(spoken()).toBe('Clear');
    } finally {
        vi.useRealTimers();
    }
});

it('keeps entity focus on Delete after switching views and does not replay a consumed removal after Undo and view switch', async () => {
    const build = buildFromEntities([
        { entity_number: 1, name: 'steel-chest', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'steel-chest', position: { x: 4.5, y: 0.5 } },
    ]);
    const editor = await openBuild(build);

    // 1. Select Chest 2 in Layout, switch to List (fresh picture with focus_key null), Delete -> focuses Chest 1, NOT empty!
    await act(async () => { editor().select([2]); });
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    await act(async () => { picture().focus(); });
    await press(picture(), 'Delete');
    await waitFor(() => expect(editor().entities).toHaveLength(1), SLOW);
    expect(spoken()).toBe('1 entity removed, Chest 1, Steel chest');
    expect(spoken()).not.toContain('empty');
    // Enter selects the focused surviving Chest 1
    await press(picture(), 'Enter');
    expect(editor().selection.has(1)).toBe(true);

    // 2. Delete in Layout, Ctrl+Z (Undo), switch to List -> old removal must NOT be announced again!
    await click(header().getByRole('button', { name: 'Layout' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="layout"]')).not.toBeNull(), SLOW);
    await act(async () => { editor().select([1]); });
    await act(async () => { picture().focus(); });
    await press(picture(), 'Delete');
    await waitFor(() => expect(editor().entities).toHaveLength(0), SLOW);
    expect(spoken()).toContain('the build is empty');
    await press(picture(), 'z', { ctrlKey: true });
    await waitFor(() => expect(editor().entities).toHaveLength(1), SLOW);
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    expect(spoken()).not.toContain('removed');
});

it('draws the focus ring before Enter on keyboard Delete, view switch, Tab back, toolbar Remove by Enter, out-of-view survivor, and Undo, but not on mouse Remove', async () => {
    const contexts = new Map<HTMLCanvasElement, ReturnType<typeof recordingContext>>();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        const ctx = contexts.get(this) ?? recordingContext();
        contexts.set(this, ctx);
        return ctx as never;
    });
    const lastMarksHasRing = () => {
        const marks = document.querySelector<HTMLCanvasElement>('[data-picture-marks]');
        if (marks === null) return false;
        const calls = contexts.get(marks)?.calls ?? [];
        return calls.some(([name, args]) => name === 'set:strokeStyle' && String(args[0]).toLowerCase() === '#4fc3f7');
    };
    const clearStrokes = () => { for (const ctx of contexts.values()) ctx.calls.length = 0; };

    const build = buildFromEntities([
        { entity_number: 1, name: 'steel-chest', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'steel-chest', position: { x: 4.5, y: 0.5 } },
        { entity_number: 3, name: 'steel-chest', position: { x: 40.5, y: 0.5 } },
    ]);
    const editor = await openBuild(build);

    // 1. Switch to List and back to Layout, select Chest 2, press Delete -> ring drawn BEFORE Enter
    await click(header().getByRole('button', { name: 'List' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="list"]')).not.toBeNull(), SLOW);
    await click(header().getByRole('button', { name: 'Layout' }));
    await waitFor(() => expect(document.querySelector('[data-layout-editor="layout"]')).not.toBeNull(), SLOW);
    await act(async () => { editor().select([2]); picture().focus(); });
    clearStrokes();
    await press(picture(), 'Delete');
    await waitFor(() => expect(editor().entities).toHaveLength(2), SLOW);
    expect(lastMarksHasRing()).toBe(true);

    // 2. Undo by Ctrl+Z -> ring returns to restored Chest 2
    clearStrokes();
    await press(picture(), 'z', { ctrlKey: true });
    await waitFor(() => expect(editor().entities).toHaveLength(3), SLOW);
    expect(lastMarksHasRing()).toBe(true);

    // 3. Tab away (blur clears by_keys) and Shift+Tab back (focus with :focus-visible), then Delete -> ring drawn BEFORE Enter
    const origMatches = Element.prototype.matches;
    const matchSpy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
        if (selector === ':focus-visible' && this === picture()) return true;
        return origMatches.call(this, selector);
    });
    try {
        await act(async () => { picture().blur(); });
        await act(async () => { editor().select([2]); });
        await act(async () => { picture().focus(); });
        clearStrokes();
        await press(picture(), 'Delete');
        await waitFor(() => expect(editor().entities).toHaveLength(2), SLOW);
        expect(lastMarksHasRing()).toBe(true);

        // 4. Out-of-view survivor: pan camera so Chest 3 (40.5, 0.5) is offscreen, delete Chest 1 -> camera pans to bring Chest 3 in view + ring drawn
        await act(async () => {
            editor().setCamera({ x: 40, y: 200, zoom: 2 });
            editor().select([1]);
            picture().focus();
        });
        const far_x = editor().picture()!.camera().x;
        clearStrokes();
        await press(picture(), 'Delete');
        await waitFor(() => expect(editor().entities).toHaveLength(1), SLOW);
        expect(lastMarksHasRing()).toBe(true);
        expect(editor().picture()!.camera().x).not.toBe(far_x);

        // 5. Toolbar Remove by Enter (focus enters picture with :focus-visible) -> ring drawn
        await press(picture(), 'z', { ctrlKey: true });
        await waitFor(() => expect(editor().entities).toHaveLength(2), SLOW);
        await act(async () => { editor().select([1]); });
        const remove_btn = within(screen.getByRole('toolbar', { name: 'Edit the layout' })).getByRole('button', { name: 'Remove' });
        await act(async () => { remove_btn.focus(); });
        clearStrokes();
        await click(remove_btn);
        await waitFor(() => expect(editor().entities).toHaveLength(1), SLOW);
        expect(document.activeElement).toBe(picture());
        expect(lastMarksHasRing()).toBe(true);
    } finally {
        matchSpy.mockRestore();
    }

    // 6. Counter-check: Remove by mouse (:focus-visible is false in real browsers; happy-dom always returns true) -> NO ring and camera unchanged
    await act(async () => { editor().undo(); });
    await waitFor(() => expect(editor().entities).toHaveLength(2), SLOW);
    await act(async () => { editor().setCamera({ x: 40, y: 200, zoom: 2 }); editor().select([1]); });
    const mouse_camera = editor().picture()!.camera();
    const remove_btn_mouse = within(screen.getByRole('toolbar', { name: 'Edit the layout' })).getByRole('button', { name: 'Remove' });
    const mouseMatchSpy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
        if (selector === ':focus-visible' && this === picture()) return false;
        return origMatches.call(this, selector);
    });
    try {
        await act(async () => { picture().blur(); remove_btn_mouse.focus(); });
        clearStrokes();
        await click(remove_btn_mouse);
        await waitFor(() => expect(editor().entities).toHaveLength(1), SLOW);
        expect(lastMarksHasRing()).toBe(false);
        expect(editor().picture()!.camera()).toEqual(mouse_camera);
    } finally {
        mouseMatchSpy.mockRestore();
    }
});
