// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { build, infinityChest, machine, pageWidth } from '@/test/fixtures';
import { LEGACY_BUILD_KEY } from '@/utils/buildLibrary';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import { encodeShareLink } from '@/test/shareLink';
import { MessageProvider } from '@/components/Messages';
import App from './App';

vi.mock('@/features/configuration', async importOriginal => ({
    ...await importOriginal<typeof import('@/features/configuration')>(),
    SetpointForm: () => null,
    BuildSwitcher: () => null,
}));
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

/** Machine 1 of every build the page has saved */
const savedMachines = () => Object.keys(localStorage).filter(key => key === LEGACY_BUILD_KEY || key.startsWith('clock-generator-build:'))
    .filter(key => !key.endsWith('.backup'))
    .map(key => (JSON.parse(localStorage.getItem(key)!) as { machines: { id: number; crafting_speed: number }[] }).machines.find(it => it.id === 1));
const savedSpeeds = () => savedMachines().map(it => it?.crafting_speed);
const layoutMachine = (panel: HTMLElement) => panel.querySelector('svg[aria-label="The layout of the build"] [role="button"][aria-label="Machine 1"]')!;
const editDialog = () => screen.queryByRole('dialog', { name: 'Machine 1' });

/** Opens the page on its saved build, shows the view, and sets machine 1's crafting speed to 2 in the dialog that choosing it opens */
async function editSpeedFrom(view: 'Layout view' | 'Diagram view', choose: (panel: HTMLElement) => void) {
    const page = await mountApp();
    const panel = page.container.querySelector<HTMLElement>('[data-build-anchor="build"]')!;
    const toggle = within(panel).getByLabelText(view);
    if (view === 'Diagram view') expect(toggle.textContent).toBe('Diagram');
    fireEvent.click(toggle);
    choose(panel);
    const dialog = editDialog()!;
    const speed = within(dialog).getByRole('spinbutton', { name: 'Crafting Speed' });
    fireEvent.change(speed, { target: { value: '2' } });
    fireEvent.blur(speed);
    fireEvent.click(within(dialog).getByText('Save', { selector: 'button' }));
    // Run the real dialog exit before opening the same entity again.
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(editDialog()).toBeNull();
    return { panel, page };
}

describe('the page\'s Layout view opens the edit dialog with the page\'s changes', () => {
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

    it('saves an edit made from the Layout view to the build, as the same edit from the Diagram does', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        onTestFinished(() => { vi.useRealTimers(); });
        expect(savedSpeeds()).toEqual([1]);
        const { panel, page } = await editSpeedFrom('Layout view', panel => fireEvent.click(layoutMachine(panel)));
        expect(savedSpeeds()).toEqual([2]);
        const from_layout = savedMachines();
        // the build itself changed: opened again from the Layout view, the dialog shows the new speed
        fireEvent.click(layoutMachine(panel));
        expect(within(editDialog()!).getByRole('spinbutton', { name: 'Crafting Speed' })).toHaveProperty('value', '2');
        page.unmount();

        localStorage.clear();
        sessionStorage.clear();
        saveLayoutBuild();
        await editSpeedFrom('Diagram view', panel => {
            const node = panel.querySelector<HTMLElement>('.react-flow__node[data-id]');
            expect(node).not.toBeNull();
            // a click alone: the Diagram's pan handler reads a mouse-down's window, which the test page's events lack
            fireEvent.click(node!);
        });
        expect(savedSpeeds()).toEqual([2]);
        expect(savedMachines()).toEqual(from_layout);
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

// The page holds the selection, and each open edit dialog holds the entity it was opened for
describe('the selected entity and the entity of the edit dialog', () => {
    const at = (x: number) => ({ prototype: 'assembling-machine-3', position: { x, y: 0.5 } });
    const rows = [machine(1, at(3.5)), machine(2, at(9.5))];
    const saveRows = () => localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({ machines: rows })));
    const buildPanel = () => document.querySelector<HTMLElement>('[data-build-anchor="build"]')!;
    const fullscreen = () => document.querySelector<HTMLElement>('[data-fullscreen-diagram]')!;
    const node = (host: HTMLElement, id: number) => host.querySelector<HTMLElement>(`.react-flow__node[data-id="machine-${id}"]`)!;
    const box = (host: HTMLElement, id: number) => host.querySelector<HTMLElement>(`svg[aria-label="The layout of the build"] [role="button"][aria-label="Machine ${id}"]`)!;
    const selected = (host: HTMLElement) => /Selected: [^.]*\./.exec(host.textContent)?.[0] ?? null;
    /** Every edit dialog on the page, one that is fading out too, by its title */
    const editors = () => [...document.querySelectorAll('#entity-edit-title')].map(title => title.textContent);
    const editor = () => within(document.querySelector<HTMLElement>('[aria-labelledby="entity-edit-title"]')!);
    const press = (name: string) => fireEvent.click(editor().getByRole('button', { name, hidden: true }));
    const setSpeed = (value: string) => {
        const speed = editor().getByRole('spinbutton', { name: 'Crafting Speed' });
        fireEvent.change(speed, { target: { value } });
        fireEvent.blur(speed);
    };
    const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    /** The page on a build of two machines, in a view, with timers that hold a closing dialog half faded */
    async function openView(view: 'Layout view' | 'Diagram view') {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        onTestFinished(() => { vi.useRealTimers(); });
        saveRows();
        await mountApp();
        fireEvent.click(within(buildPanel()).getByLabelText(view));
        return view === 'Layout view' ? box : node;
    }
    const views = ['Layout view', 'Diagram view'] as const;

    it.each(views)('keeps the saved entity in the dialog that fades out, while the page selects nothing (%s)', async view => {
        const pick = await openView(view);
        fireEvent.click(pick(buildPanel(), 2));
        expect(selected(buildPanel())).toBe('Selected: Machine 2.');
        setSpeed('2');
        press('Save');
        // the row changed, so the page drops its selection at once
        expect(selected(buildPanel())).toBeNull();
        await pass(50);
        expect(editors()).toEqual(['Machine 2']);
        expect(editor().getByRole('spinbutton', { name: 'Crafting Speed', hidden: true })).toHaveProperty('value', '2');
        // Undo while it still fades puts the row back, and neither the selection nor the dialog
        fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
        expect(savedSpeeds()).toEqual([1]);
        expect(editors()).toEqual(['Machine 2']);
        expect(selected(buildPanel())).toBeNull();
        await pass(300);
        expect(editors()).toEqual([]);
    });

    it.each(views)('keeps the title and the typed values of a deleted entity while its dialog fades out (%s)', async view => {
        const pick = await openView(view);
        fireEvent.click(pick(buildPanel(), 1));
        setSpeed('3');
        press('Delete entity');
        expect(savedMachines()).toHaveLength(1);
        expect(selected(buildPanel())).toBeNull();
        const keepsDeleted = () => {
            expect(editors()).toEqual(['Machine 1']);
            // not the speed of the next machine, which has the number 1 now
            expect(editor().getByRole('spinbutton', { name: 'Crafting Speed', hidden: true })).toHaveProperty('value', '3');
            expect(editor().queryByText('Entity not found.')).toBeNull();
        };
        await pass(50);
        keepsDeleted();
        // a second click on the button deletes nothing more
        press('Delete entity');
        expect(pick(buildPanel(), 1)).not.toBeNull();
        expect(pick(buildPanel(), 2)).toBeNull();
        fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
        expect(pick(buildPanel(), 2)).not.toBeNull();
        keepsDeleted();
        expect(selected(buildPanel())).toBeNull();
        await pass(300);
        expect(editors()).toEqual([]);
        // opened again, it starts from the saved row
        fireEvent.click(pick(buildPanel(), 1));
        expect(editor().getByRole('spinbutton', { name: 'Crafting Speed' })).toHaveProperty('value', '1');
    });

    it.each(views)('starts from the saved row when a deleted entity is put back and opened before its dialog is gone (%s)', async view => {
        const pick = await openView(view);
        fireEvent.click(pick(buildPanel(), 1));
        setSpeed('3');
        press('Delete entity');
        await pass(50);
        fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
        fireEvent.click(pick(buildPanel(), 1));
        expect(editors()).toEqual(['Machine 1']);
        expect(editor().getByRole('spinbutton', { name: 'Crafting Speed', hidden: true })).toHaveProperty('value', '1');
        await pass(300);
        expect(editors()).toEqual(['Machine 1']);
    });

    it('shares the selection between the page\'s diagram and the fullscreen one, and opens one dialog', async () => {
        await openView('Diagram view');
        fireEvent.click(node(buildPanel(), 1));
        press('Cancel');
        await pass(300);
        fireEvent.click(within(buildPanel()).getByRole('button', { name: 'Fullscreen' }));
        await pass(300);
        expect(selected(fullscreen())).toBe('Selected: Machine 1.');
        fireEvent.click(node(fullscreen(), 2));
        expect(editors()).toEqual(['Machine 2']);
        expect([selected(buildPanel()), selected(fullscreen())]).toEqual(['Selected: Machine 2.', 'Selected: Machine 2.']);
        press('Cancel');
        await pass(300);
        fireEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
        await pass(300);
        // the selection made in the other view stays, and opens nothing by itself
        fireEvent.click(within(buildPanel()).getByLabelText('Layout view'));
        expect(selected(buildPanel())).toBe('Selected: Machine 2.');
        expect(editors()).toEqual([]);
        fireEvent.click(box(buildPanel(), 1));
        expect(editors()).toEqual(['Machine 1']);
        expect(selected(buildPanel())).toBe('Selected: Machine 1.');
    });

    it.each([
        ['diagram on the page', 'diagram'],
        ['fullscreen diagram', 'fullscreen'],
        ['Layout view', 'layout'],
        ['layout beside the list', 'dock'],
    ] as const)('closes the dialog of the %s when a share link opens another build', async (_name, place) => {
        const pick = place === 'dock' || place === 'layout' ? box : node;
        if (place === 'dock') {
            pageWidth(1366);
            onTestFinished(() => pageWidth(1024));
        }
        saveRows();
        await mountApp();
        if (place !== 'dock') fireEvent.click(within(buildPanel()).getByLabelText(place === 'layout' ? 'Layout view' : 'Diagram view'));
        if (place === 'fullscreen') fireEvent.click(within(buildPanel()).getByRole('button', { name: 'Fullscreen' }));
        const host = () => place === 'dock' ? document.querySelector<HTMLElement>('[data-configure-layout-dock]')! : place === 'fullscreen' ? fullscreen() : buildPanel();
        fireEvent.click(pick(host(), 1));
        setSpeed('3');
        const shared = formDataToConfig(build({ machines: [machine(1, { ...at(3.5), crafting_speed: 7 })] }));
        window.location.hash = new URL(await encodeShareLink({ name: 'Shared', config: shared }, 'https://example.com/')).hash;
        fireEvent(window, new Event('hashchange'));
        fireEvent.click(await screen.findByRole('button', { name: 'Open build' }));
        await act(async () => {});
        expect(editors()).toEqual([]);
        // the page selects nothing, and the draft of the build before is gone without a question
        expect(screen.queryByRole('dialog', { name: /^Discard changes/, hidden: true })).toBeNull();
        // the new build opens on Configure's list or stays in the view: its machine opens with its own speed
        if (place === 'diagram' || place === 'layout') fireEvent.click(within(buildPanel()).getByLabelText(place === 'layout' ? 'Layout view' : 'Diagram view'));
        expect(selected(host())).toBeNull();
        fireEvent.click(pick(host(), 1));
        expect(editors()).toEqual(['Machine 1']);
        expect(editor().getByRole('spinbutton', { name: 'Crafting Speed', hidden: true })).toHaveProperty('value', '7');
    });
});
