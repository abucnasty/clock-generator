// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { build, infinityChest, machine, pageWidth } from '@/test/fixtures';
import { LEGACY_BUILD_KEY } from '@/utils/buildLibrary';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { MessageProvider } from '@/components/Messages';
import App from './App';

vi.mock('@/features/configuration', async importOriginal => {
    const original = await importOriginal<typeof import('@/features/configuration')>();
    const { withSavedForm } = await import('@/test/openForm');
    return { ...original, useConfigForm: withSavedForm(original.useConfigForm), SetpointForm: () => null, BuildSwitcher: () => null };
});
vi.mock('@/components/OverridesForm', () => ({
    OverridesForm: ({ expanded, onExpandedChange }: { expanded: boolean; onExpandedChange: (open: boolean) => void }) => (
        <button type="button" aria-expanded={expanded} onClick={() => onExpandedChange(!expanded)}>Advanced</button>
    ),
}));
vi.mock('@/components/BuildResearchLine', () => ({ BuildResearchLine: () => null }));
vi.mock('@/features/import', () => ({ ConfigImportExport: () => null }));

// The page with no engine: a saved build is read as it is, the lookups know one recipe, the workers start at once, and
// every other question is never answered
vi.mock('@/worker/coreClient', () => ({ generationCore: () => Promise.resolve({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: { kind: string; config?: Record<string, unknown> }) => {
        if (query.kind === 'saved-config') {
            const { format: _format, ...form } = query.config!;
            void _format;
            return { problem: null, form };
        }
        if (query.kind === 'config-file') return query.config;
        if (query.kind === 'lookups') {
            return { recipeNames: ['iron-gear-wheel'], hiddenRecipes: [], itemNames: ['iron-plate', 'iron-gear-wheel'], resourceNames: [],
                names: { item: {}, recipe: {} }, recipes: new Map([['iron-gear-wheel', { ingredients: ['iron-plate'], results: ['iron-gear-wheel'] }]]),
                craftingMachines: { machines: [], recipeCategories: {} } };
        }
        return new Promise(() => {});
    },
    createSimulationWorker: () => {
        const worker = {
            onmessage: null as null | ((event: { data: unknown }) => void), onerror: null, terminate() {},
            postMessage(message: { type: string }) { if (message.type === 'initialize') queueMicrotask(() => worker.onmessage?.({ data: { type: 'initialized' } })); },
        };
        return worker;
    },
    loadFactorioData: () => Promise.resolve('{}'),
}));
vi.mock('./pageResults', () => ({ page_results: {
    open: async () => ({ entries: () => [], put: async () => {}, setPick: async () => {} }),
    readShownMarker: () => null, writeShownMarker: () => {},
} }));

/** Saves the least build the Layout view draws: one machine with a position */
const saveLayoutBuild = () => localStorage.setItem(LEGACY_BUILD_KEY,
    serializeConfig(build({ machines: [machine(1, { prototype: 'assembling-machine-3', position: { x: 3.5, y: 0.5 } })] })));

async function mountApp() {
    const page = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    return page;
}

beforeEach(() => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    saveLayoutBuild();
});

describe('imported fluid connections note', () => {
    it('shows a note when a changed machine makes imported fluid connections unusable', async () => {
        const position = { x: 3.5, y: 0.5 };
        const current = build({ machines: [machine(1, { prototype: 'foundry', position })] });
        current.fluid_topology = {
            prototype_version: '2.1.24', prototype_build: 87808, blueprint_version: '2.1.24.0',
            machines: [{ entity_number: 10, machine_id: 1, prototype: 'foundry', recipe: 'casting-iron',
                quality: 'normal', recipe_quality: 'normal', crafting_speed: 1, productivity: 0,
                position, direction: 0, mirror: false, boxes: [] }],
            systems: [], segments: [], connections: [], pumps: [], boundaries: [], diagnostics: [],
        };
        localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(current));
        render(<MessageProvider><App /></MessageProvider>);
        const note = await screen.findByText('Dropped the imported fluid connections and storage because the machines changed.');
        expect(note.closest('[role="alert"]')).not.toBeNull();
    });

    it('keeps the fluid connections when a machine without fluids is deleted, and shows the note when a fluid machine is', async () => {
        const position = { x: 3.5, y: 0.5 };
        const current = build({ machines: [machine(1), machine(2, { prototype: 'foundry', position }), machine(3)] });
        current.fluid_topology = {
            prototype_version: '2.1.24', prototype_build: 87808, blueprint_version: '2.1.24.0',
            machines: [{ entity_number: 10, machine_id: 2, prototype: 'foundry', recipe: 'iron-gear-wheel',
                quality: 'normal', recipe_quality: 'normal', crafting_speed: 1, productivity: 0,
                position, direction: 0, mirror: false, boxes: [] }],
            systems: [], segments: [], connections: [], pumps: [], boundaries: [], diagnostics: [],
        };
        localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(current));
        render(<MessageProvider><App /></MessageProvider>);
        const note = () => screen.queryByText('Dropped the imported fluid connections and storage because the machines changed.');
        const deleteMachine1 = async () => {
            const button = await screen.findByRole('button', { name: 'Delete Machine 1' });
            await act(async () => { fireEvent.click(button); });
        };
        await deleteMachine1();
        expect(screen.queryByRole('button', { name: 'Delete Machine 3' })).toBeNull();
        expect(note()).toBeNull();
        await deleteMachine1();
        expect(screen.queryByRole('button', { name: 'Delete Machine 2' })).toBeNull();
        expect(note()).not.toBeNull();
    });
});

it('filters the list beside the layout dock and offers Layout view at a narrower width', async () => {
    pageWidth(1366);
    onTestFinished(() => pageWidth(1024));
    const page = await mountApp();
    const sections = within(screen.getByRole('navigation', { name: 'Build sections' }));
    expect(screen.getByRole('complementary', { name: 'Build layout preview' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Layout view' })).toBeNull();
    fireEvent.click(sections.getByRole('button', { name: /Belts & Chests/ }));
    expect(screen.queryByRole('group', { name: 'Machine 1' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add chest' })).toBeDefined();
    fireEvent.click(sections.getByRole('button', { name: 'All' }));
    expect(screen.getByRole('group', { name: 'Machine 1' })).toBeDefined();
    page.unmount();
    pageWidth(1180);
    await mountApp();
    expect(screen.queryByRole('complementary', { name: 'Build layout preview' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Layout view' })).toBeDefined();
});

it('keeps the first belt visible when starting a build by hand', async () => {
    localStorage.clear();
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(createDefaultConfig()));
    await mountApp();
    fireEvent.click(screen.getByRole('button', { name: 'Hide this introduction' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Belt' }));
    expect(screen.getByRole('group', { name: 'Belt 1' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'All', pressed: true })).toBeDefined();
});

it('nests the entity section headings directly under Build', async () => {
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({ chests: [infinityChest(1)] })));
    await mountApp();
    const heading = screen.getByRole('heading', { name: 'Build', level: 2 });
    const panel = heading.closest('[data-build-anchor="build"]')!;
    const all = within(panel as HTMLElement).queryByRole('button', { name: 'All' });
    if (all) fireEvent.click(all);
    expect(panel.getAttribute('aria-labelledby')).toBe(heading.id);
    for (const name of [/^Machines/, /^Belts/, /^Chests/, /^Mining drills/]) {
        expect(within(panel as HTMLElement).getByRole('heading', { name, level: 3 })).toBeDefined();
    }
    expect(within(panel as HTMLElement).queryAllByRole('heading', { level: 4 })).toEqual([]);
});

it('keeps Machines selected when expanding Advanced from the default section', async () => {
    pageWidth(1366);
    onTestFinished(() => pageWidth(1024));
    await mountApp();
    const sections = within(screen.getByRole('navigation', { name: 'Build sections' }));
    expect(sections.getByRole('button', { name: /^Machines/, pressed: true })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Add chest' })).toBeNull();
    const advanced = document.querySelector<HTMLElement>('[data-build-anchor="advanced"]')!;
    fireEvent.click(within(advanced).getByRole('button', { name: /Advanced/ }));
    expect(sections.getByRole('button', { name: /^Machines/, pressed: true })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Add chest' })).toBeNull();
});

describe('the selected entity in the diagram and fullscreen diagram', () => {
    const at = (x: number) => ({ prototype: 'assembling-machine-3', position: { x, y: 0.5 } });
    const rows = [machine(1, at(3.5)), machine(2, at(9.5))];
    const saveRows = () => localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({ machines: rows })));
    const buildPanel = () => document.querySelector<HTMLElement>('[data-build-anchor="build"]')!;
    const fullscreen = () => document.querySelector<HTMLElement>('[data-fullscreen-diagram]')!;
    const node = (host: HTMLElement, id: number) => host.querySelector<HTMLElement>(`.react-flow__node[data-id="machine-${id}"]`)!;
    const box = (host: HTMLElement, id: number) => host.querySelector<HTMLElement>(`svg[aria-label="The layout of the build"] [role="button"][aria-label="Machine ${id}"]`)!;
    const selected = (host: HTMLElement) => /Selected: [^.]*\./.exec(host.textContent)?.[0] ?? null;
    const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    it('shares the selection between the page\'s diagram, the fullscreen diagram, and the Layout view without opening a dialog', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        onTestFinished(() => { vi.useRealTimers(); });
        saveRows();
        await mountApp();
        fireEvent.click(within(buildPanel()).getByLabelText('Diagram view'));
        fireEvent.click(node(buildPanel(), 1));
        expect(node(buildPanel(), 1).classList.contains('selected')).toBe(true);
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(within(buildPanel()).getByRole('button', { name: 'Fullscreen' }));
        await pass(300);
        expect(node(fullscreen(), 1).classList.contains('selected')).toBe(true);
        fireEvent.click(node(fullscreen(), 2));
        expect([node(buildPanel(), 2).classList.contains('selected'), node(fullscreen(), 2).classList.contains('selected')]).toEqual([true, true]);
        expect(document.querySelector('[aria-labelledby="entity-edit-title"]')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
        await pass(300);
        // the selection made in the other view stays
        fireEvent.click(within(buildPanel()).getByLabelText('Layout view'));
        expect(selected(buildPanel())).toBe('Selected: Machine 2.');
        fireEvent.click(box(buildPanel(), 1));
        expect(selected(buildPanel())).toBe('Selected: Machine 1.');
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});
